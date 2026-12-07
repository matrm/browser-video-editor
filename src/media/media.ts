import { DEFAULT_IMAGE_DURATION } from '../core/constants';
import { createId } from '../core/ids';
import type { Asset, AssetKind } from '../core/types';
import { probeAnimation } from './animated-image';
import { waitForFrame, waitForMediaEvent } from './media-events';
import { drawThumbnail, THUMBNAIL_TIME } from './thumbnail';

const DURATION_PROBE_TIME = 1e7;
const IMAGE_LOAD_TIMEOUT_MS = 60_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_CHUNK_HEADER_LENGTH = 8;
const PNG_CHUNK_CRC_LENGTH = 4;
const WEBP_HEADER_LENGTH = 12;
const WEBP_CHUNK_HEADER_LENGTH = 8;
const AUDIO_EXTENSIONS = /\.(mp3|wav|m4a|aac|flac|ogg|oga|opus)$/i;
const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|mkv|avi|ogv)$/i;
const IMAGE_EXTENSIONS = /\.(png|apng|jpe?g|webp|gif|bmp|avif)$/i;

/** Returns the asset kind a file should be loaded as, or null when unsupported. */
export function assetKindForFile(file: File): AssetKind | null {
	if (file.type.startsWith('audio/')) return 'audio';
	// A known audio extension wins over a video container MIME, since players
	// report some audio-only files as video/mp4.
	if (AUDIO_EXTENSIONS.test(file.name)) return 'audio';
	if (file.type.startsWith('video/')) return 'video';
	if (IMAGE_EXTENSIONS.test(file.name)) return 'image';
	if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') return 'image';
	if (VIDEO_EXTENSIONS.test(file.name)) return 'video';
	return null;
}

class NoVideoTrackError extends Error {}

/**
 * True for gif files. An animated gif is drawn in the browser and read by
 * FFmpeg as a frame list, while a gif the browser cannot decode keeps the
 * demuxer's own looping.
 */
export function isGifFile(file: File): boolean {
	return file.type === 'image/gif' || /\.gif$/i.test(file.name);
}

/** True for png files, which may hold an animation like gif files. */
export function isPngFile(file: File): boolean {
	return file.type === 'image/png' || file.type === 'image/apng' || /\.(png|apng)$/i.test(file.name);
}

/** True for avif files, which come with or without a registered type. */
export function isAvifFile(file: File): boolean {
	return file.type === 'image/avif' || /\.avif$/i.test(file.name);
}

/** True for webp files, which may hold an animation like gif files. */
export function isWebpFile(file: File): boolean {
	return file.type === 'image/webp' || /\.webp$/i.test(file.name);
}

/**
 * True for png files that declare animation data, whether they hold one frame
 * or many. The browser's frame count does not tell them apart on its own,
 * since a single-frame animation still opens as a still image. An animation
 * the browser decoded is drawn in the browser, while a single-frame one is
 * left to FFmpeg's apng demuxer.
 */
export async function isApngFile(file: File): Promise<boolean> {
	const data = new Uint8Array(await file.arrayBuffer());
	if (data.length < PNG_SIGNATURE.length || !PNG_SIGNATURE.every((byte, index) => data[index] === byte)) return false;
	// Animation data is declared before the image data, and a chunk is framed
	// by its length and its type, with a crc after its data.
	let offset = PNG_SIGNATURE.length;
	while (offset + PNG_CHUNK_HEADER_LENGTH <= data.length) {
		const type = asciiAt(data, offset + 4, 4);
		if (type === 'acTL') return true;
		if (type === 'IDAT' || type === 'IEND') return false;
		offset += PNG_CHUNK_HEADER_LENGTH + readUint32(data, offset) + PNG_CHUNK_CRC_LENGTH;
	}
	return false;
}

/**
 * True for webp files that declare animation data, whether they hold one frame
 * or many. FFmpeg cannot decode the animation itself, so the export draws the
 * frames in the browser, as it does for avif images.
 */
export async function hasWebpAnimation(file: File): Promise<boolean> {
	const data = new Uint8Array(await file.arrayBuffer());
	if (data.length < WEBP_HEADER_LENGTH || asciiAt(data, 0, 4) !== 'RIFF' || asciiAt(data, 8, 4) !== 'WEBP') return false;
	// Chunks run from the end of the header: a type, a length, the data, and a
	// padding byte after data of an odd length.
	let offset = WEBP_HEADER_LENGTH;
	while (offset + WEBP_CHUNK_HEADER_LENGTH <= data.length) {
		const type = asciiAt(data, offset, 4);
		const size = readUint32Little(data, offset + 4);
		if (type === 'ANIM') return true;
		offset += WEBP_CHUNK_HEADER_LENGTH + size + (size % 2);
	}
	return false;
}

function asciiAt(data: Uint8Array, offset: number, length: number): string {
	let text = '';
	for (let index = 0; index < length; index += 1) text += String.fromCharCode(data[offset + index]);
	return text;
}

// The number fields of a png chunk store their value with the most
// significant byte first, unlike webp's.
function readUint32(data: Uint8Array, offset: number): number {
	return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}

function readUint32Little(data: Uint8Array, offset: number): number {
	return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16) | (data[offset + 3] << 24)) >>> 0;
}

/** Creates an asset from a local media file, probing its duration and size. */
export async function createAsset(file: File): Promise<Asset> {
	let kind = assetKindForFile(file);
	if (!kind) throw new Error('Unsupported file type.');
	const url = URL.createObjectURL(file);
	try {
		let metadata: MediaMetadata;
		if (kind === 'audio') {
			metadata = await probeMedia(url, 'audio');
		} else if (kind === 'image') {
			metadata = await probeImage(file, url);
		} else {
			try {
				metadata = await probeMedia(url, 'video');
			} catch (error) {
				// An audio-only mp4 or webm has a video container type but no
				// video track, so it is still a playable audio asset.
				if (!(error instanceof NoVideoTrackError)) throw error;
				kind = 'audio';
				metadata = await probeMedia(url, 'audio');
			}
		}
		return { id: createId('asset'), name: file.name, file, url, kind, ...metadata };
	} catch (error) {
		URL.revokeObjectURL(url);
		throw error;
	}
}

interface MediaMetadata {
	duration: number;
	width: number;
	height: number;
	thumbnail: string | null;
	animated?: boolean;
	frameStarts?: number[];
}

// Drops a probe element's resource once nothing more is read from it, the way
// the video source pool drops the elements it no longer needs.
function releaseProbe(element: HTMLMediaElement): void {
	element.pause();
	element.removeAttribute('src');
	element.load();
}

async function probeMedia(url: string, kind: AssetKind): Promise<MediaMetadata> {
	const element = kind === 'audio' ? document.createElement('audio') : document.createElement('video');
	try {
		element.preload = 'metadata';
		element.muted = true;
		element.src = url;
		await waitForMediaEvent(element, 'loadedmetadata');
		let duration = element.duration;
		if (!Number.isFinite(duration) || duration <= 0) {
			duration = await probeDurationBySeeking(element);
		}
		if (!Number.isFinite(duration) || duration <= 0) {
			throw new Error('The media duration could not be read.');
		}
		if (kind === 'audio') {
			return { duration, width: 0, height: 0, thumbnail: null };
		}
		const video = element as HTMLVideoElement;
		if (!video.videoWidth || !video.videoHeight) {
			throw new NoVideoTrackError('The file does not contain a video track.');
		}
		return { duration, width: video.videoWidth, height: video.videoHeight, thumbnail: await captureThumbnail(video, duration) };
	} finally {
		releaseProbe(element);
	}
}

// Images have no intrinsic duration, so they report the default clip length,
// except animated images, which report the length of one animation cycle.
async function probeImage(file: File, url: string): Promise<MediaMetadata> {
	const image = new Image();
	try {
		// The source is set before the wait starts, so the image is loading
		// while the wait listens for the event that says so. An image without
		// a source is complete, so a wait that began earlier would answer for
		// an image that had not been asked for anything yet.
		image.src = url;
		await waitForImage(image);
		if (!image.naturalWidth || !image.naturalHeight) throw new Error('The image size could not be read.');
		const animation = await probeAnimation(file);
		return {
			duration: animation?.duration ?? DEFAULT_IMAGE_DURATION,
			width: image.naturalWidth,
			height: image.naturalHeight,
			thumbnail: animation?.thumbnail ?? drawThumbnail(image, image.naturalWidth, image.naturalHeight),
			animated: animation !== null,
			frameStarts: animation?.frameStarts
		};
	} finally {
		image.removeAttribute('src');
	}
}

/** Waits for an image to load, rejecting if it errors or the wait times out. */
export function waitForImage(image: HTMLImageElement, timeoutMs = IMAGE_LOAD_TIMEOUT_MS): Promise<void> {
	return new Promise((resolve, reject) => {
		// An image that already loaded or already failed fires neither event
		// again, so the wait has to answer for it instead of running into the
		// timeout.
		if (image.complete) {
			if (image.naturalWidth > 0) resolve();
			else reject(new Error('The image could not be loaded.'));
			return;
		}
		const cleanup = () => {
			clearTimeout(timer);
			image.removeEventListener('load', onLoad);
			image.removeEventListener('error', onError);
		};
		const onLoad = () => {
			cleanup();
			resolve();
		};
		const onError = () => {
			cleanup();
			reject(new Error('The image could not be loaded.'));
		};
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error('Timed out waiting for the image to load.'));
		}, timeoutMs);
		image.addEventListener('load', onLoad, { once: true });
		image.addEventListener('error', onError, { once: true });
	});
}

// Grabs a small frame from the middle of the opening second for the media list.
async function captureThumbnail(video: HTMLVideoElement, duration: number): Promise<string | null> {
	try {
		video.currentTime = Math.min(THUMBNAIL_TIME, duration / 2);
		await waitForMediaEvent(video, 'seeked');
		await waitForFrame(video);
		return drawThumbnail(video, video.videoWidth, video.videoHeight);
	} catch {
		return null;
	}
}

// Some containers report an infinite duration until the element has seeked once.
async function probeDurationBySeeking(element: HTMLMediaElement): Promise<number> {
	element.currentTime = DURATION_PROBE_TIME;
	await waitForMediaEvent(element, 'durationchange');
	return element.duration;
}
