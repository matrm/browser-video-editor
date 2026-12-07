import { clamp } from '../core/math';
import type { Asset } from '../core/types';
import { animatedImageFor } from './animated-image';
import { waitForFrame, waitForMediaEvent } from './media-events';

const SAME_TIME_EPSILON = 0.0001;
const END_SAFETY_MARGIN = 0.001;

/** Manages the hidden video and image elements used to decode frames outside of the preview. */
export class VideoSourcePool {
	#sources = new Map<string, HTMLVideoElement>();
	#images = new Map<string, HTMLImageElement>();
	#seeks = new Map<string, Promise<HTMLVideoElement>>();

	async acquire(asset: Asset): Promise<HTMLVideoElement> {
		let source = this.#sources.get(asset.id);
		// An element that has errored never fires its events again, so no later
		// wait on it can ever settle: it has to leave the pool. The failure can
		// happen while the pool is idle, where no wait is around to notice it.
		if (source?.error) {
			this.dispose(asset.id);
			source = undefined;
		}
		if (!source) {
			source = document.createElement('video');
			source.preload = 'auto';
			source.muted = true;
			source.playsInline = true;
			source.src = asset.url;
			this.#sources.set(asset.id, source);
		}
		if (source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
			try {
				await waitForMediaEvent(source, 'loadeddata');
			} catch (error) {
				// An element whose load failed never fires its events again, so
				// it cannot serve a retry: every later wait on it would stall
				// until the media event timeout. It has to leave the pool.
				if (this.#sources.get(asset.id) === source) this.dispose(asset.id);
				throw error;
			}
		}
		return source;
	}

	/** Returns the video element seeked to a source time with a drawable frame. */
	frameAt(asset: Asset, time: number): Promise<HTMLVideoElement> {
		// One element serves an asset, so its seeks run one at a time: two
		// waits at once share a single seek event, and one caller would get
		// the frame the other one asked for.
		const previous = this.#seeks.get(asset.id) ?? Promise.resolve();
		let source: HTMLVideoElement | null = null;
		const next = previous
			.catch(() => undefined)
			.then(async () => {
				source = await this.acquire(asset);
				await seekMedia(source, time);
				return source;
			})
			.catch((error: unknown) => {
				// A seek that fails leaves an element the pool cannot trust: it
				// can be stuck mid-seek with its time already moved and no event
				// left to confirm the frame, and a broken element stalls every
				// later frame, so it leaves on any failure.
				if (source !== null && this.#sources.get(asset.id) === source) this.dispose(asset.id);
				throw error;
			});
		this.#seeks.set(asset.id, next);
		void next
			.catch(() => undefined)
			.finally(() => {
				if (this.#seeks.get(asset.id) === next) this.#seeks.delete(asset.id);
			});
		return next;
	}

	/** Returns a decoded image element or animation frame for a still or animated asset. */
	async imageAt(asset: Asset, time = 0): Promise<CanvasImageSource> {
		if (asset.animated) {
			const animation = await animatedImageFor(asset);
			const frame = animation ? animation.frameAt(time) : null;
			if (frame) return frame;
		}
		let image = this.#images.get(asset.id);
		if (!image) {
			image = new Image();
			image.src = asset.url;
			this.#images.set(asset.id, image);
		}
		try {
			if (!image.complete) await image.decode();
			// complete is also true for an image that failed to load, so the
			// decoded size is the only sign it holds a drawable frame.
			if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image could not be loaded.');
		} catch (error) {
			// A broken image stays broken, so it leaves the pool instead of
			// being handed out to every later draw.
			if (this.#images.get(asset.id) === image) this.#images.delete(asset.id);
			throw error;
		}
		return image;
	}

	dispose(assetId: string): void {
		const source = this.#sources.get(assetId);
		if (source) {
			source.pause();
			source.removeAttribute('src');
			source.load();
			this.#sources.delete(assetId);
		}
		this.#images.delete(assetId);
	}

	disposeAll(): void {
		for (const assetId of [...this.#sources.keys()]) {
			this.dispose(assetId);
		}
		this.#images.clear();
	}
}

/** Seeks a video element and waits until the target frame is ready to draw. */
export async function seekMedia(video: HTMLVideoElement, time: number): Promise<void> {
	// A stream whose duration is still unknown, like the webm a MediaRecorder
	// writes, has no end to stay clear of, so the requested time is used as is
	// and the element itself clamps it to the media it holds.
	const target = Number.isFinite(video.duration) ? clamp(time, 0, Math.max(0, video.duration - END_SAFETY_MARGIN)) : Math.max(0, time);
	// A seek still in flight reports the target time without having presented
	// the frame for it, so it has to settle before the element counts as there.
	const atTarget =
		!video.seeking && Math.abs(video.currentTime - target) < SAME_TIME_EPSILON && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
	if (!atTarget) {
		const seeked = waitForMediaEvent(video, 'seeked');
		video.currentTime = target;
		await seeked;
		// Only a seek presents a new frame; an element already at the time
		// presents nothing more, so waiting there would just time out.
		await waitForFrame(video);
	}
}
