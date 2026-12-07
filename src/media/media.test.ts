// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetKindForFile, createAsset, hasWebpAnimation, isApngFile, isAvifFile, isGifFile, isPngFile, waitForImage } from './media';

function file(name: string, type = ''): File {
	return new File([], name, { type });
}

// Builds a png from chunk types and payload lengths: a signature, and chunks
// framed by a length, a type, zero-filled data, and a crc.
function pngBytes(...chunks: [string, number][]): Uint8Array<ArrayBuffer> {
	const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	for (const [type, length] of chunks) {
		bytes.push((length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
		for (const char of type) bytes.push(char.charCodeAt(0));
		bytes.push(...new Array<number>(length).fill(0), 0, 0, 0, 0);
	}
	return Uint8Array.from(bytes);
}

// Builds a webp chunk: a type, a little-endian data length, the data, and a
// padding byte after data of an odd length.
function webpChunk(type: string, data: number[] = []): number[] {
	const bytes = [...type].map((char) => char.charCodeAt(0));
	bytes.push(data.length & 0xff, (data.length >>> 8) & 0xff, (data.length >>> 16) & 0xff, (data.length >>> 24) & 0xff);
	bytes.push(...data);
	if (data.length % 2 === 1) bytes.push(0);
	return bytes;
}

// Builds a webp from chunks: a riff header holding the body size and the
// webp marker, then the chunks.
function webpBytes(...chunks: number[][]): Uint8Array<ArrayBuffer> {
	const body = chunks.flat();
	const size = body.length + 4;
	const bytes = [...'RIFF'].map((char) => char.charCodeAt(0));
	bytes.push(size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff);
	bytes.push(...[...'WEBP'].map((char) => char.charCodeAt(0)));
	return Uint8Array.from([...bytes, ...body]);
}

describe('asset kind detection', () => {
	it('detects videos, audio, and images by mime type', () => {
		expect(assetKindForFile(file('clip.mp4', 'video/mp4'))).toBe('video');
		expect(assetKindForFile(file('music.mp3', 'audio/mpeg'))).toBe('audio');
		expect(assetKindForFile(file('photo.png', 'image/png'))).toBe('image');
		expect(assetKindForFile(file('photo.webp', 'image/webp'))).toBe('image');
	});

	it('falls back to file extensions', () => {
		expect(assetKindForFile(file('clip.webm'))).toBe('video');
		expect(assetKindForFile(file('voice.m4a', 'video/mp4'))).toBe('audio');
		expect(assetKindForFile(file('track.flac'))).toBe('audio');
		expect(assetKindForFile(file('photo.jpg'))).toBe('image');
		expect(assetKindForFile(file('photo.JPEG'))).toBe('image');
		expect(assetKindForFile(file('scan.bmp'))).toBe('image');
		// An avif has no registered MIME type on every OS, so the extension is
		// what identifies it even though the animation decoder supports it.
		expect(assetKindForFile(file('photo.avif'))).toBe('image');
		expect(assetKindForFile(file('loop.avif', 'image/avif'))).toBe('image');
	});

	it('rejects unsupported files including svg', () => {
		expect(assetKindForFile(file('vector.svg', 'image/svg+xml'))).toBeNull();
		expect(assetKindForFile(file('document.pdf', 'application/pdf'))).toBeNull();
		expect(assetKindForFile(file('notes.txt'))).toBeNull();
	});

	it('detects gif files for the ffmpeg demuxer', () => {
		expect(isGifFile(file('anim.gif', 'image/gif'))).toBe(true);
		expect(isGifFile(file('anim.GIF'))).toBe(true);
		expect(isGifFile(file('photo.png', 'image/png'))).toBe(false);
	});

	it('detects png files, including animations', () => {
		expect(isPngFile(file('photo.png', 'image/png'))).toBe(true);
		expect(isPngFile(file('photo.PNG'))).toBe(true);
		expect(isPngFile(file('photo.webp', 'image/webp'))).toBe(false);
		expect(isPngFile(file('anim.gif', 'image/gif'))).toBe(false);
	});

	it('detects avif files, which come with or without a registered type', () => {
		expect(isAvifFile(file('photo.avif', 'image/avif'))).toBe(true);
		expect(isAvifFile(file('photo.avif'))).toBe(true);
		expect(isAvifFile(file('photo.AVIF'))).toBe(true);
		expect(isAvifFile(file('photo.png', 'image/png'))).toBe(false);
	});

	it('detects webp files that declare animation data', async () => {
		const animated = new File([webpBytes(webpChunk('VP8X', new Array<number>(10).fill(0)), webpChunk('ANIM'), webpChunk('ANMF'))], 'loop.webp', {
			type: 'image/webp'
		});
		await expect(hasWebpAnimation(animated)).resolves.toBe(true);

		const still = new File([webpBytes(webpChunk('VP8 ', [1, 2, 3, 4]))], 'photo.webp', { type: 'image/webp' });
		await expect(hasWebpAnimation(still)).resolves.toBe(false);

		// Animation bytes inside a chunk's data are payload, not chunks.
		const decoy = new File([webpBytes(webpChunk('XMP ', [...'ANIM'].map((char) => char.charCodeAt(0))))], 'photo.webp', { type: 'image/webp' });
		await expect(hasWebpAnimation(decoy)).resolves.toBe(false);

		const notWebp = new File([new Uint8Array([1, 2, 3])], 'photo.webp', { type: 'image/webp' });
		await expect(hasWebpAnimation(notWebp)).resolves.toBe(false);
	});

	it('detects png files that declare animation data', async () => {
		// A single-frame APNG still declares animation data, which is what makes
		// FFmpeg read it with the apng demuxer.
		const apng = new File([pngBytes(['IHDR', 13], ['acTL', 8], ['IDAT', 4], ['IEND', 0])], 'loop.png', { type: 'image/png' });
		await expect(isApngFile(apng)).resolves.toBe(true);

		const still = new File([pngBytes(['IHDR', 13], ['IDAT', 4], ['IEND', 0])], 'photo.png', { type: 'image/png' });
		await expect(isApngFile(still)).resolves.toBe(false);

		// An animation chunk after the image data is not part of a valid file
		// and must not count.
		const trailing = new File([pngBytes(['IHDR', 13], ['IDAT', 4], ['acTL', 8], ['IEND', 0])], 'photo.png', { type: 'image/png' });
		await expect(isApngFile(trailing)).resolves.toBe(false);

		const notPng = new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' });
		await expect(isApngFile(notPng)).resolves.toBe(false);
	});
});

describe('image loading waits', () => {
	afterEach(() => vi.useRealTimers());

	it('gives up on an image that never loads', async () => {
		vi.useFakeTimers();
		// A wedged image decoder fires neither load nor error, so the import
		// must not wait on it forever.
		const image = {
			addEventListener: () => undefined,
			removeEventListener: () => undefined
		} as unknown as HTMLImageElement;
		const pending = waitForImage(image, 50);
		const assertion = expect(pending).rejects.toThrow(/image/i);
		await vi.advanceTimersByTimeAsync(50);
		await assertion;
	});

	it('resolves when the image loads', async () => {
		const handlers = new Map<string, () => void>();
		const image = {
			addEventListener: (event: string, handler: () => void) => handlers.set(event, handler),
			removeEventListener: (event: string) => handlers.delete(event)
		} as unknown as HTMLImageElement;
		const pending = waitForImage(image, 1000);
		handlers.get('load')?.();
		await expect(pending).resolves.toBeUndefined();
	});

	it('answers at once for an image that has already loaded', async () => {
		vi.useFakeTimers();
		// An image that loaded fires no load event again, so the wait has to
		// answer for it rather than run into the timeout.
		const image = {
			complete: true,
			naturalWidth: 100,
			addEventListener: () => undefined,
			removeEventListener: () => undefined
		} as unknown as HTMLImageElement;
		const outcome = waitForImage(image, 50).then(
			() => 'resolved',
			(error: Error) => `rejected: ${error.message}`
		);
		await vi.advanceTimersByTimeAsync(50);
		await expect(outcome).resolves.toBe('resolved');
	});

	it('answers at once for an image that has already failed', async () => {
		vi.useFakeTimers();
		const image = {
			complete: true,
			naturalWidth: 0,
			addEventListener: () => undefined,
			removeEventListener: () => undefined
		} as unknown as HTMLImageElement;
		const outcome = waitForImage(image, 50).then(
			() => 'resolved',
			(error: Error) => `rejected: ${error.message}`
		);
		await vi.advanceTimersByTimeAsync(50);
		await expect(outcome).resolves.toBe('rejected: The image could not be loaded.');
	});
});

// An image that follows the rule a browser uses: it is complete until a
// source is set, and it fires a load event once the source has been read.
class FakeImage {
	naturalWidth = 0;
	naturalHeight = 0;
	complete = true;
	#source = '';
	#listeners = new Map<string, Set<() => void>>();

	get src(): string {
		return this.#source;
	}

	set src(value: string) {
		this.#source = value;
		// A source makes the image load, and it is not complete until it has.
		this.complete = false;
		queueMicrotask(() => {
			this.naturalWidth = 100;
			this.naturalHeight = 50;
			this.complete = true;
			for (const handler of this.#listeners.get('load') ?? []) handler();
		});
	}

	addEventListener(event: string, handler: () => void): void {
		const handlers = this.#listeners.get(event) ?? new Set<() => void>();
		handlers.add(handler);
		this.#listeners.set(event, handlers);
	}

	removeEventListener(event: string, handler: () => void): void {
		this.#listeners.get(event)?.delete(handler);
	}

	removeAttribute(): void {}
}

// A probe element that answers its metadata event and hands out a drawable
// frame, recording the release calls made on it.
function fakeProbeVideo() {
	const listeners = new Map<string, Set<() => void>>();
	const notify = (event: string) => {
		for (const handler of [...(listeners.get(event) ?? [])]) handler();
	};
	let current = 0;
	const video = {
		preload: '',
		muted: false,
		duration: 10,
		videoWidth: 1920,
		videoHeight: 1080,
		pause: vi.fn(),
		load: vi.fn(),
		removeAttribute: vi.fn(),
		get currentTime() {
			return current;
		},
		set currentTime(value: number) {
			current = value;
			queueMicrotask(() => notify('seeked'));
		},
		addEventListener: (event: string, handler: () => void) => {
			const set = listeners.get(event) ?? new Set();
			set.add(handler);
			listeners.set(event, set);
			if (event === 'loadedmetadata') queueMicrotask(() => notify('loadedmetadata'));
		},
		removeEventListener: (event: string, handler: () => void) => {
			listeners.get(event)?.delete(handler);
		},
		requestVideoFrameCallback: (callback: () => void) => {
			void Promise.resolve().then(callback);
			return 1;
		}
	};
	return video;
}

describe('media probing', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('releases the probe element once the metadata is read', async () => {
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:probe', revokeObjectURL: () => undefined });
		const video = fakeProbeVideo();
		vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
			if (tag === 'video') return video;
			return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
		}) as typeof document.createElement);

		const asset = await createAsset(new File([], 'clip.mp4', { type: 'video/mp4' }));
		expect(asset).toMatchObject({ kind: 'video', duration: 10, width: 1920, height: 1080 });
		// The probe is done with the file, so the element lets its resource go.
		expect(video.pause).toHaveBeenCalled();
		expect(video.removeAttribute).toHaveBeenCalledWith('src');
		expect(video.load).toHaveBeenCalled();
	});

	it('imports an audio-only video container as audio', async () => {
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:probe', revokeObjectURL: () => undefined });
		const media = fakeProbeVideo();
		media.videoWidth = 0;
		media.videoHeight = 0;
		vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
			if (tag === 'video' || tag === 'audio') return media;
			return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
		}) as typeof document.createElement);

		const asset = await createAsset(new File([], 'voice.mp4', { type: 'video/mp4' }));

		expect(asset).toMatchObject({ kind: 'audio', duration: 10, width: 0, height: 0, thumbnail: null });
	});

	it('releases the probe image once its metadata is read', async () => {
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:probe', revokeObjectURL: () => undefined });
		const image = {
			naturalWidth: 100,
			naturalHeight: 50,
			src: '',
			addEventListener: (event: string, handler: () => void) => {
				if (event === 'load') queueMicrotask(handler);
			},
			removeEventListener: () => undefined,
			removeAttribute: vi.fn()
		};
		vi.stubGlobal('Image', function FakeImage() { return image; });

		const asset = await createAsset(new File([], 'photo.png', { type: 'image/png' }));
		expect(asset).toMatchObject({ kind: 'image', width: 100, height: 50 });
		expect(image.removeAttribute).toHaveBeenCalledWith('src');
	});

	it('reads an image that is still loading when the wait starts', async () => {
		// An image without a source is complete, so the source is set before
		// the wait starts. The image is then loading while the wait listens for
		// the load instead of answering for an image that was never asked for.
		vi.stubGlobal('URL', { createObjectURL: () => 'blob:probe', revokeObjectURL: () => undefined });
		vi.stubGlobal('Image', FakeImage);

		const asset = await createAsset(new File([], 'photo.png', { type: 'image/png' }));
		expect(asset).toMatchObject({ kind: 'image', width: 100, height: 50 });
	});
});
