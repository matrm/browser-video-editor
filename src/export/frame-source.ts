import type { Size } from '../core/geometry';
import type { Asset } from '../core/types';
import { loadAudioSamples, type DecodedAudio, type TimelineAudioClip } from '../media/audio-waveform';
import { waitForMediaEvent } from '../media/media-events';
import { seekMedia, VideoSourcePool } from '../media/video-pool';
import { drawEffectLayer, drawLayerFrame, fillBlack } from './canvas-render';
import { DecodedVideoSource, type FrameReader, type FrameSource } from './decoded-frame-source';
import type { ExportPlan, VideoLayer, VideoSegment } from './export-plan';
import { frameSegments, segmentStartTimes } from './frame-timing';

const SAME_START_EPSILON = 1e-9;
const MICROSECONDS_PER_SECOND = 1_000_000;
const STALL_TIMEOUT_MS = 2000;

// Playing a clip decodes it once in order, which is far cheaper than seeking
// the video for every frame of an export.
class SequentialVideoSource implements FrameReader {
	#asset: Asset;
	#video: HTMLVideoElement | null = null;
	#time = 0;
	// The start of the displayed frame, kept apart from #time because a seek
	// leaves #time on the requested time while the frame starts at or before it.
	#frameStart = Number.NaN;
	// The time a seek was last made for; its frame is known to contain it.
	#seekedTo: number | null = null;
	// The frame the reader stepped past when the step landed after a request,
	// kept with the range it fills because it is the frame that covers that
	// time. It is owned here and stays valid until the next one replaces it.
	#held: FrameSource | null = null;
	#heldStart = 0;
	#heldEnd = 0;
	#waiters: ((moved: boolean) => void)[] = [];
	#disposed = false;
	// A browser without frame callbacks cannot say when the element presented
	// a frame, so the reader seeks to each requested time instead of following
	// playback.
	#frameCallbacks = false;
	#onFrame = (_now: number, metadata: VideoFrameCallbackMetadata): void => {
		this.#frameStart = metadata.mediaTime;
		this.#time = metadata.mediaTime;
		this.#wake(true);
		if (!this.#disposed && this.#video !== null) this.#video.requestVideoFrameCallback(this.#onFrame);
	};

	constructor(asset: Asset) {
		this.#asset = asset;
	}

	async frameAt(time: number): Promise<FrameSource> {
		// A frame kept from an earlier read still covers the time, which is the
		// case when two output frames fall inside one frame of the source.
		if (this.#held !== null && time >= this.#heldStart && time < this.#heldEnd - SAME_START_EPSILON) {
			return this.#held;
		}
		const video = await this.#acquire(time);
		if (!this.#frameCallbacks) {
			if (this.#seekedTo !== time) await this.#seek(time);
			video.pause();
			return video;
		}
		if (time < this.#time - SAME_START_EPSILON && !this.#covers(time)) {
			await this.#seek(time);
		} else if (time !== this.#seekedTo && time > this.#time + SAME_START_EPSILON && !this.#covers(time)) {
			const held = await this.#advance(time);
			// The step can land after the time, and the frame it left is then
			// the one covering it, so it is returned instead of decoding back
			// to it from the previous key frame.
			if (held !== null) {
				video.pause();
				return held;
			}
			if (!this.#covers(time)) await this.#seek(time);
		}
		// Pausing between frames keeps the video from running ahead of the
		// export, which would otherwise sample later frames than requested.
		video.pause();
		return video;
	}

	dispose(): void {
		this.#disposed = true;
		this.#releaseHeld();
		const video = this.#video;
		this.#video = null;
		if (video !== null) {
			video.pause();
			video.removeAttribute('src');
			video.load();
		}
		this.#wake(false);
	}

	async #acquire(time: number): Promise<HTMLVideoElement> {
		if (this.#video !== null) return this.#video;
		const video = document.createElement('video');
		video.preload = 'auto';
		video.src = this.#asset.url;
		video.muted = true;
		video.playsInline = true;
		this.#video = video;
		this.#frameCallbacks = typeof video.requestVideoFrameCallback === 'function';
		await waitForMediaEvent(video, 'loadeddata');
		if (this.#frameCallbacks) video.requestVideoFrameCallback(this.#onFrame);
		await seekMedia(video, time);
		this.#seekedTo = time;
		this.#time = video.currentTime;
		if (this.#frameCallbacks) void video.play().catch(() => undefined);
		return video;
	}

	async #seek(time: number): Promise<void> {
		const video = this.#video;
		if (video === null) return;
		this.#releaseHeld();
		await seekMedia(video, time);
		this.#seekedTo = time;
		this.#time = video.currentTime;
		if (this.#frameCallbacks) void video.play().catch(() => undefined);
	}

	async #advance(time: number): Promise<FrameSource | null> {
		const video = this.#video;
		if (video === null) return null;
		if (video.paused) await video.play().catch(() => undefined);
		while (!this.#disposed && this.#video === video && this.#time < time - SAME_START_EPSILON) {
			if (video.ended) return null;
			// The displayed frame already covers the time, so advancing would
			// pass it.
			if (this.#covers(time)) return null;
			// The frame on screen covers the time if the step lands after it,
			// so a copy is kept for that case. The copy stays valid when the
			// element moves on, which a seek back would otherwise be needed for.
			const keptStart = this.#frameStart;
			const kept = this.#copyFrame(video);
			const moved = await Promise.race([this.#nextFrame(), stall()]);
			if (!moved && !this.#disposed) {
				closeFrame(kept);
				// Playback stalled, so jump straight to the frame we need.
				await this.#seek(time);
				return null;
			}
			if (this.#frameStart > time + SAME_START_EPSILON) return this.#hold(kept, keptStart, this.#frameStart);
			closeFrame(kept);
		}
		return null;
	}

	// A copy of the frame on screen, which outlives the element presenting it.
	// The decoded frame API is the cheapest copy; a browser without it can draw
	// the frame to a canvas, which also stays valid after the element moves on.
	#copyFrame(video: HTMLVideoElement): FrameSource | null {
		if (!Number.isFinite(this.#frameStart)) return null;
		if (typeof VideoFrame !== 'undefined') {
			try {
				return new VideoFrame(video, { timestamp: Math.round(this.#frameStart * MICROSECONDS_PER_SECOND) });
			} catch {
				// The browser could not copy the played frame; try drawing it.
			}
		}
		if (!video.videoWidth || !video.videoHeight) return null;
		try {
			const canvas = document.createElement('canvas');
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			const context = canvas.getContext('2d');
			if (!context) return null;
			context.drawImage(video, 0, 0);
			return canvas;
		} catch {
			return null;
		}
	}

	// Keeps the frame the step landed after, since it fills the range that ends
	// where the frame on screen starts.
	#hold(frame: FrameSource | null, start: number, end: number): FrameSource | null {
		if (frame === null) return null;
		this.#releaseHeld();
		this.#held = frame;
		this.#heldStart = start;
		this.#heldEnd = end;
		return frame;
	}

	#releaseHeld(): void {
		const held = this.#held;
		this.#held = null;
		closeFrame(held);
	}

	// True while the displayed frame is known to reach the time. Only its start
	// is known before the next frame arrives, so a later time is not assumed to
	// belong to it: a source can shorten a frame at any point, and the reader
	// has to step to the next one to find where this frame ended.
	#covers(time: number): boolean {
		if (!Number.isFinite(this.#frameStart)) return false;
		const distance = time - this.#frameStart;
		return distance >= -SAME_START_EPSILON && distance <= SAME_START_EPSILON;
	}

	#nextFrame(): Promise<boolean> {
		return new Promise((resolve) => this.#waiters.push(resolve));
	}

	#wake(moved: boolean): void {
		const waiters = this.#waiters;
		this.#waiters = [];
		for (const resolve of waiters) resolve(moved);
	}
}

function stall(): Promise<boolean> {
	return new Promise((resolve) => setTimeout(() => resolve(false), STALL_TIMEOUT_MS));
}

// Releases the resources of a frame the reader owns. Only a decoded frame
// holds a resource that has to be closed.
function closeFrame(frame: FrameSource | null): void {
	if (frame !== null && 'close' in frame) frame.close();
}

/** How a caller of the renderer wants its frames presented. */
export interface TimelineRendererOptions {
	/** Keeps the background transparent instead of filling it with black. */
	transparentBackground?: boolean;
	/** Called once for a clip that has to be played instead of decoded, which slows the export. */
	onPlayedSource?: (asset: Asset) => void;
	/** Always draws the frame on the canvas, for a caller that reads the pixels back. */
	composeToCanvas?: boolean;
}

/** Renders timeline frames, reading each video clip by decoding or playing it once. */
export class TimelineRenderer {
	#plan: ExportPlan;
	#assets: Map<string, Asset>;
	#size: Size;
	#fps: number;
	#transparentBackground: boolean;
	#segments: number[];
	#segmentStarts: number[];
	#pool = new VideoSourcePool();
	#readers = new Map<string, Promise<FrameReader>>();
	#opened = new Map<string, FrameReader>();
	#onPlayedSource: ((asset: Asset) => void) | null;
	#composeToCanvas: boolean;
	#audioClips: TimelineAudioClip[];
	#audioSources = new Map<string, DecodedAudio>();
	#audioLoad: Promise<void> | null = null;

	constructor(plan: ExportPlan, assets: Map<string, Asset>, size: Size, fps: number, options: TimelineRendererOptions = {}) {
		this.#plan = plan;
		this.#assets = assets;
		this.#size = size;
		this.#fps = fps;
		this.#transparentBackground = options.transparentBackground === true;
		this.#onPlayedSource = options.onPlayedSource ?? null;
		this.#composeToCanvas = options.composeToCanvas === true;
		const durations = plan.video.map((segment) => segment.duration);
		this.#segments = frameSegments(durations, fps, plan.duration);
		this.#segmentStarts = segmentStartTimes(durations);
		// The waveform reads the same audio segments the mix encodes, so it
		// follows edits and volumes without a second mix being built.
		this.#audioClips = plan.audio.map((segment) => ({
			assetId: segment.assetId,
			start: segment.start,
			end: segment.start + Math.max(0, segment.sourceEnd - segment.sourceStart),
			sourceStart: segment.sourceStart,
			gain: segment.volume
		}));
	}

	// The layer that draws the whole frame on its own, when the timeline frame
	// is just that clip's picture: one untransformed video layer at the export
	// size, with no project or clip crop. Its frame source then needs no
	// canvas, so the export skips composing it a second time.
	#wholeFrameLayer(segment: VideoSegment): VideoLayer | null {
		if (this.#composeToCanvas || this.#transparentBackground || this.#plan.crop !== null) return null;
		if (this.#plan.frameWidth !== this.#size.width || this.#plan.frameHeight !== this.#size.height) return null;
		if (segment.layers.length !== 1) return null;
		const layer = segment.layers[0];
		if (layer.crop !== null || layer.scale !== 1 || layer.offsetX !== 0 || layer.offsetY !== 0) return null;
		const asset = this.#assets.get(layer.assetId);
		if (asset === undefined || asset.kind !== 'video' || asset.effect) return null;
		return asset.width === this.#size.width && asset.height === this.#size.height ? layer : null;
	}

	/**
	 * Draws one timeline frame on the canvas and returns the frame source that
	 * holds the whole picture, or null when the canvas holds it. The returned
	 * source is the picture the encoder wants as it is, so a caller may encode
	 * it without reading the canvas; the canvas is left untouched in that case.
	 */
	async render(context: CanvasRenderingContext2D, index: number): Promise<FrameSource | null> {
		const time = index / this.#fps;
		const segment = this.#plan.video[this.#segments[index]];
		const offset = time - this.#segmentStarts[this.#segments[index]];
		if (segment.layers.some((layer) => this.#assets.get(layer.assetId)?.effect === 'waveform')) {
			await this.#ensureAudioSources();
		}
		const whole = this.#wholeFrameLayer(segment);
		if (whole !== null) {
			const asset = this.#assets.get(whole.assetId);
			if (asset !== undefined) {
				const source = await this.#videoAt(asset, whole.sourceStart, whole.sourceStart + offset);
				// The encoder is configured for the export size, so the picture
				// has to be exactly that size for its frame to be usable.
				const size = sourceSize(source);
				if (size.width === this.#size.width && size.height === this.#size.height) return source;
			}
		}
		if (this.#transparentBackground) context.clearRect(0, 0, this.#size.width, this.#size.height);
		else fillBlack(context, this.#size);
		for (const layer of segment.layers) {
			const asset = this.#assets.get(layer.assetId);
			if (!asset) continue;
			if (asset.effect) {
				drawEffectLayer(context, asset, layer, this.#plan, this.#size, {
					time,
					clips: this.#audioClips,
					sources: this.#audioSources,
					windowSeconds: 1 / this.#fps
				});
				continue;
			}
			const layerTime = layer.sourceStart + offset;
			const source = asset.kind === 'image' ? await this.#pool.imageAt(asset, layerTime) : await this.#videoAt(asset, layer.sourceStart, layerTime);
			drawLayerFrame(context, source, asset, layer, this.#plan, this.#size);
		}
		return null;
	}

	#ensureAudioSources(): Promise<void> {
		if (this.#audioLoad !== null) return this.#audioLoad;
		this.#audioLoad = (async () => {
			for (const segment of this.#plan.audio) {
				if (this.#audioSources.has(segment.assetId)) continue;
				const asset = this.#assets.get(segment.assetId);
				if (!asset) continue;
				const samples = await loadAudioSamples(asset);
				if (samples) this.#audioSources.set(segment.assetId, samples);
			}
		})();
		return this.#audioLoad;
	}

	dispose(): void {
		for (const [key, pending] of this.#readers) {
			// A reader that is still opening is closed as soon as it exists, so
			// nothing is left holding frames after the export lets go.
			const opened = this.#opened.get(key);
			if (opened !== undefined) opened.dispose();
			else void pending.then((reader) => reader.dispose());
		}
		this.#readers.clear();
		this.#opened.clear();
		this.#pool.disposeAll();
	}

	// A clip is read by decoding its frames, which runs faster than the source
	// plays. A source that cannot be decoded exactly is played instead.
	#readerFor(asset: Asset, sourceStart: number): Promise<FrameReader> {
		const key = `${asset.id}|${sourceStart.toFixed(3)}`;
		let reader = this.#readers.get(key);
		if (reader === undefined) {
			// The reader is kept where it can be reached once it exists, since
			// closing one must not have to wait for the open to finish.
			reader = DecodedVideoSource.open(asset, sourceStart)
				.then((decoded) => {
					if (decoded !== null) return decoded;
					// Playing a source is slower than decoding it, so the caller
					// is told which clip holds the export back.
					this.#onPlayedSource?.(asset);
					return new SequentialVideoSource(asset);
				})
				.then((opened) => {
					this.#opened.set(key, opened);
					return opened;
				});
			this.#readers.set(key, reader);
		}
		return reader;
	}

	#videoAt(asset: Asset, sourceStart: number, time: number): Promise<FrameSource> {
		return this.#readerFor(asset, sourceStart).then((reader) => reader.frameAt(time));
	}
}

// The size a source presents, which is what the encoder is configured for. A
// decoded frame carries its own coded size, an element reports the decoded one,
// and a canvas copy holds the size it was drawn at.
function sourceSize(source: FrameSource): Size {
	if ('videoWidth' in source) return { width: source.videoWidth, height: source.videoHeight };
	if ('codedWidth' in source) return { width: source.codedWidth, height: source.codedHeight };
	return { width: source.width, height: source.height };
}
