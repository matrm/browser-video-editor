import {
	ALL_FORMATS,
	BlobSource,
	Input,
	VideoSampleSink,
	type VideoSample,
	type VideoSampleTransformOptions
} from 'mediabunny';
import type { Asset } from '../core/types';

// A frame a reader hands out: an element for a source the browser plays, a
// decoded frame for one the browser hands over directly, and a canvas copy for
// a browser that can only draw the frame it is playing.
export type FrameSource = HTMLVideoElement | VideoFrame | HTMLCanvasElement;

/**
 * Reads the frames of one clip, oldest first, whenever the export asks. A frame
 * stays valid until the next call, so the reader owns whatever it hands out.
 */
export interface FrameReader {
	frameAt(time: number): Promise<FrameSource>;
	dispose(): void;
}

// Timestamps are floating point seconds, so a frame boundary is compared with a
// slack far below the length of a frame.
const TIME_EPSILON = 1e-9;
// How many frames a single read may step through before it settles on the one it
// has, which only a source that answers out of order would ever reach.
const MAX_STEPS_PER_READ = 256;

/**
 * Reads a clip by decoding its frames, which runs as fast as the decoder can go
 * instead of at the speed the source plays. Returns null for a source this
 * reader cannot present exactly, so the caller can play it instead: a browser
 * without a decoder, a track that cannot be decoded, or a file that cannot be
 * read.
 */
export class DecodedVideoSource implements FrameReader {
	#sink: VideoSampleSink;
	#start: number;
	#samples: AsyncGenerator<VideoSample, void, unknown> | null = null;
	#sample: VideoSample | null = null;
	// The frame before the one being read, kept because a time that falls
	// between two frames is answered with the earlier of them.
	#previous: VideoSample | null = null;
	#frame: VideoFrame | null = null;
	#firstTimestamp = 0;
	// The size the frames present at, which the asset was measured with. A
	// rotated, flipped or non square pixel track stores them turned.
	#displayWidth = 0;
	#displayHeight = 0;
	#turned = false;
	#ended = false;
	#disposed = false;

	private constructor(sink: VideoSampleSink, start: number) {
		this.#sink = sink;
		this.#start = start;
	}

	/** Opens a clip's frames, or returns null when it has to be played instead. */
	static async open(asset: Asset, start: number): Promise<DecodedVideoSource | null> {
		if (typeof VideoDecoder === 'undefined') return null;
		try {
			const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(asset.file) });
			const track = await input.getPrimaryVideoTrack();
			if (track === null || !(await track.canDecode())) return null;
			const source = new DecodedVideoSource(new VideoSampleSink(track), start);
			// The first frame is read up front, since it also tells whether the
			// frames present in the size the asset was measured at.
			if (await source.#startReading()) return source;
			source.dispose();
			return null;
		} catch {
			return null;
		}
	}

	async frameAt(time: number): Promise<FrameSource> {
		const sample = await this.#sampleCovering(Math.max(time, this.#firstTimestamp));
		if (sample === null) throw new Error('The source has no frame to read.');
		// The frame outlives the call, so the one handed out before it is
		// released first; the sample it came from stays with the reader.
		this.#releaseFrame();
		this.#frame = this.#turned ? await this.#turnedFrame(sample) : sample.toVideoFrame();
		return this.#frame;
	}

	dispose(): void {
		this.#disposed = true;
		this.#releaseFrame();
		this.#closePrevious();
		this.#closeSample();
		void this.#samples?.return(undefined);
		this.#samples = null;
	}

	async #startReading(): Promise<boolean> {
		if (!(await this.#openRange(this.#start))) return false;
		const first = this.#sample;
		if (first === null) return false;
		this.#firstTimestamp = first.timestamp;
		// A rotated, flipped or non square pixel track presents a frame the
		// decoder hands over stored as it is, so the frames are turned the way a
		// player would turn them and the picture keeps the size the asset reports.
		// A half turn and a flip leave the dimensions unchanged, so the sample's
		// orientation decides as well as its display size.
		this.#displayWidth = first.displayWidth;
		this.#displayHeight = first.displayHeight;
		this.#turned =
			first.rotation !== 0 ||
			first.flip ||
			first.displayWidth !== first.codedWidth ||
			first.displayHeight !== first.codedHeight;
		if (!this.#turned) return true;
		try {
			(await this.#turnedFrame(first)).close();
			return true;
		} catch {
			return false;
		}
	}

	async #turnedFrame(sample: VideoSample): Promise<VideoFrame> {
		const turned = await sample.transform(this.#transformOptions());
		try {
			return turned.toVideoFrame();
		} finally {
			turned.close();
		}
	}

	// The sample's own rotation and flip are applied by the transform, and
	// resizing to the present size normalises a non square pixel aspect.
	#transformOptions(): VideoSampleTransformOptions {
		return { width: this.#displayWidth, height: this.#displayHeight, fit: 'fill' };
	}

	// The frame whose range holds the time, reading the source forward until it
	// is reached. A time that no frame covers, which a source with a gap between
	// its frames has, is answered with the frame before it, the way a player
	// holds that frame until the next one arrives.
	async #sampleCovering(time: number): Promise<VideoSample | null> {
		for (let step = 0; step < MAX_STEPS_PER_READ && !this.#disposed; step += 1) {
			const current = this.#sample;
			if (current !== null && time < current.timestamp - TIME_EPSILON) {
				const previous = this.#previous;
				if (previous !== null && previous.timestamp <= time + TIME_EPSILON) return previous;
				// The time is behind everything the reader holds, so the range is
				// opened again from it and the frame it opens on is used.
				await this.#restart(time);
				return this.#sample;
			}
			if (current !== null && time < current.timestamp + current.duration - TIME_EPSILON) return current;
			if (this.#ended) return current;
			await this.#nextSample();
		}
		// Walking the whole range without covering the time means the source
		// answers with frames the range never reaches; the nearest one is
		// better than holding the export up forever.
		return this.#sample ?? this.#previous;
	}

	async #nextSample(): Promise<VideoSample | null> {
		if (this.#ended) return null;
		this.#samples ??= this.#sink.samples(this.#start);
		const { value, done } = await this.#samples.next();
		if (done === true) {
			this.#ended = true;
			this.#samples = null;
			return null;
		}
		this.#closePrevious();
		this.#previous = this.#sample;
		this.#sample = value;
		return value;
	}

	// Opens a range at the frame covering the time, since the source's samples
	// start at or after the requested time. The range itself starts at the time
	// so the following reads continue after the covering frame.
	async #openRange(time: number): Promise<boolean> {
		await this.#samples?.return(undefined);
		this.#samples = this.#sink.samples(time);
		this.#ended = false;
		this.#closePrevious();
		this.#closeSample();
		const covering = await this.#sink.getSample(time);
		if (covering !== null) {
			this.#sample = covering;
			return true;
		}
		return (await this.#nextSample()) !== null;
	}

	// Opens the range again from the time, since the frame asked for is behind
	// what the reader holds.
	async #restart(time: number): Promise<void> {
		await this.#openRange(time);
	}

	#releaseFrame(): void {
		const frame = this.#frame;
		this.#frame = null;
		frame?.close();
	}

	#closePrevious(): void {
		const previous = this.#previous;
		this.#previous = null;
		previous?.close();
	}

	#closeSample(): void {
		const sample = this.#sample;
		this.#sample = null;
		sample?.close();
	}
}
