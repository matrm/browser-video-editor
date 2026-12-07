import type { Asset } from '../core/types';
import { drawThumbnail, THUMBNAIL_TIME } from './thumbnail';

const IMAGE_MIME_TYPES: Record<string, string> = {
	gif: 'image/gif',
	png: 'image/png',
	// Animated pngs decode under the png type, whether named .png or .apng.
	apng: 'image/png',
	webp: 'image/webp',
	avif: 'image/avif'
};

// Only these formats can hold more than a single frame.
const ANIMATED_IMAGE_TYPES = new Set(['image/gif', 'image/png', 'image/webp', 'image/avif']);

// Browsers hold a frame whose stored delay is below twenty milliseconds for a
// tenth of a second, so the quickest frames of a file stay on screen here too
// instead of taking no time at all.
const SHORT_FRAME_DELAY_SECONDS = 0.02;
const CLAMPED_FRAME_DELAY_SECONDS = 0.1;

// Returns the start of every frame and the length of one cycle. A frame's
// stored delay is its display time, and the gap before the next stored
// timestamp holds it at least that long, so a frame never reaches into the
// one after it. The shortest delays are held for the browser's minimum so no
// frame occupies an empty window.
function displayTiming(
	timestamps: readonly number[],
	delays: readonly (number | null)[]
): { starts: number[]; duration: number } {
	const starts: number[] = [];
	let duration = 0;
	for (let index = 0; index < timestamps.length; index += 1) {
		const next = index + 1 < timestamps.length ? timestamps[index + 1] : null;
		const spaced = next === null ? 0 : next - timestamps[index];
		const delay = Math.max(delays[index] ?? spaced, spaced);
		starts.push(duration);
		duration += delay < SHORT_FRAME_DELAY_SECONDS ? CLAMPED_FRAME_DELAY_SECONDS : delay;
	}
	return { starts, duration };
}

/**
 * Returns the index of the frame shown at a time, wrapping around the
 * animation. Times before zero wrap backwards.
 */
export function animatedFrameIndex(starts: readonly number[], duration: number, time: number): number {
	if (starts.length === 0 || duration <= 0) return 0;
	// Only add the cycle length when the remainder is negative. Adding and
	// re-taking the modulo for a positive time can nudge it below a frame's
	// own start, which would select the previous frame at that boundary.
	const remainder = time % duration;
	const wrapped = remainder < 0 ? remainder + duration : remainder;
	// An exact multiple of a cycle length that is not representable in binary
	// can leave a remainder a hair below the cycle instead of zero. Treat that
	// hair as the start of the next cycle so the first frame is shown.
	const rounding = Number.EPSILON * Math.max(Math.abs(time), duration) * 2;
	const phase = duration - wrapped <= rounding ? 0 : wrapped;
	let index = starts.length - 1;
	while (index > 0 && starts[index] > phase) index -= 1;
	return index;
}

/** An animated image decoded into frames, ready to draw at any time. */
export class AnimatedImage {
	#frames: ImageBitmap[];
	#starts: number[];
	#duration: number;

	private constructor(frames: ImageBitmap[], starts: number[], duration: number) {
		this.#frames = frames;
		this.#starts = starts;
		this.#duration = duration;
	}

	/** Decodes an animated image file, or returns null for stills and unsupported formats. */
	static async decode(file: File): Promise<AnimatedImage | null> {
		return withAnimationDecoder(file, async (decoder, track) => {
			const frames: ImageBitmap[] = [];
			const timestamps: number[] = [];
			const delays: (number | null)[] = [];
			try {
				for (let index = 0; index < track.frameCount; index += 1) {
					const { image } = await decoder.decode({ frameIndex: index, completeFramesOnly: true });
					try {
						timestamps.push(image.timestamp / 1e6);
						delays.push(image.duration === null || image.duration === undefined ? null : image.duration / 1e6);
						frames.push(await createImageBitmap(image));
					} finally {
						// The decoded frame is owned here whether or not the
						// bitmap could be made from it.
						image.close();
					}
				}
			} catch (error) {
				for (const frame of frames) frame.close();
				throw error;
			}
			if (frames.length === 0) {
				return null;
			}
			const timing = displayTiming(timestamps, delays);
			if (timing.duration <= 0) {
				for (const frame of frames) frame.close();
				return null;
			}
			return new AnimatedImage(frames, timing.starts, timing.duration);
		});
	}

	get duration(): number {
		return this.#duration;
	}

	/** Start time of each frame, in seconds. */
	get frameStarts(): readonly number[] {
		return this.#starts;
	}

	/** The frame shown at a time in seconds, wrapping around the animation. */
	frameAt(time: number): ImageBitmap | null {
		return this.#frames[animatedFrameIndex(this.#starts, this.#duration, time)] ?? null;
	}
}

/** An animated image's length, frame times, and a representative static frame. */
export interface AnimationProbe {
	/** Length of one animation cycle, in seconds. */
	duration: number;
	/** Start time of each frame, in seconds. */
	frameStarts: number[];
	/** Data URL of a static frame, or null when it could not be captured. */
	thumbnail: string | null;
}

/**
 * Reads an image file's animation length and captures a static frame for
 * thumbnails, or returns null when the file is a still.
 */
export async function probeAnimation(file: File): Promise<AnimationProbe | null> {
	const animation = await animationFor(file);
	if (!animation) return null;
	return {
		duration: animation.duration,
		frameStarts: [...animation.frameStarts],
		thumbnail: captureAnimationThumbnail(animation)
	};
}

// A frame partway into the animation reads better than a blank opening frame.
function captureAnimationThumbnail(animation: AnimatedImage): string | null {
	const frame = animation.frameAt(THUMBNAIL_TIME) ?? animation.frameAt(0);
	return frame ? drawThumbnail(frame, frame.width, frame.height) : null;
}

const cache = new WeakMap<File, Promise<AnimatedImage | null>>();

/** Decodes an asset's animation once and caches it for the session. */
export function animatedImageFor(asset: Asset): Promise<AnimatedImage | null> {
	return animationFor(asset.file);
}

// Keyed by file so the import probe and the preview share one decode. Only a
// decoded animation is kept: a null is either a still, which costs little to
// decode again, or a failure that a later call may not repeat.
function animationFor(file: File): Promise<AnimatedImage | null> {
	let pending = cache.get(file);
	if (!pending) {
		pending = AnimatedImage.decode(file);
		void pending.then((animation) => {
			if (!animation) cache.delete(file);
		});
		cache.set(file, pending);
	}
	return pending;
}

async function withAnimationDecoder<T>(
	file: File,
	run: (decoder: ImageDecoder, track: ImageTrack) => Promise<T | null>
): Promise<T | null> {
	const type = imageMimeType(file);
	if (!type || !ANIMATED_IMAGE_TYPES.has(type) || typeof ImageDecoder === 'undefined') return null;
	try {
		const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type });
		try {
			// The track list is filled in asynchronously, separately from the
			// data being buffered.
			await decoder.tracks.ready;
			const track = decoder.tracks.selectedTrack;
			if (!track || !track.animated || track.frameCount <= 1) return null;
			return await run(decoder, track);
		} finally {
			decoder.close();
		}
	} catch {
		return null;
	}
}

function imageMimeType(file: File): string | null {
	// Browsers report an apng as image/apng, which the decoder does not take.
	if (file.type === 'image/apng') return 'image/png';
	if (file.type.startsWith('image/')) return file.type;
	const match = /\.([a-z0-9]+)$/i.exec(file.name);
	const extension = match ? match[1].toLowerCase() : '';
	return IMAGE_MIME_TYPES[extension] ?? null;
}
