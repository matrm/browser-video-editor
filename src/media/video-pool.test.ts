import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { seekMedia, VideoSourcePool } from './video-pool';

// A paused element still presents a frame for a fresh seek, but presents no new
// frame when it is already at the time, so the frame wait has nothing to wait
// for and only its timeout would resolve.
function atTime(currentTime: number, duration = 10): HTMLVideoElement {
	return {
		currentTime,
		duration,
		readyState: 2,
		requestVideoFrameCallback: () => 1,
		addEventListener: () => undefined,
		removeEventListener: () => undefined
	} as unknown as HTMLVideoElement;
}

describe('video source seeking', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('resolves without waiting when the element already sits at the time', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
		let settled = false;
		const pending = seekMedia(atTime(1), 1).then(() => {
			settled = true;
		});

		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		expect(settled).toBe(true);
		await pending;
	});

	it('seeks and waits for the frame when the element is away from the time', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
		const handlers = new Map<string, () => void>();
		const video = atTime(0);
		video.addEventListener = ((event: string, handler: () => void) => {
			handlers.set(event, handler);
			if (event === 'seeked') queueMicrotask(() => handlers.get('seeked')?.());
		}) as HTMLVideoElement['addEventListener'];

		let settled = false;
		const pending = seekMedia(video, 5).then(() => {
			settled = true;
		});
		await Promise.resolve();
		await Promise.resolve();
		expect(video.currentTime).toBe(5);
		// The frame wait still runs after a real seek.
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(100);
		await pending;
		expect(settled).toBe(true);
	});

	it('waits for an in-flight seek instead of trusting the time it sits at', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
		const handlers = new Map<string, () => void>();
		// The element reports the target time already, but the seek that is
		// still running has not presented the frame for it.
		const video = { ...atTime(1), seeking: true } as HTMLVideoElement;
		video.addEventListener = ((event: string, handler: () => void) => {
			handlers.set(event, handler);
			if (event === 'seeked') queueMicrotask(() => handlers.get('seeked')?.());
		}) as HTMLVideoElement['addEventListener'];

		let settled = false;
		const pending = seekMedia(video, 1).then(() => {
			settled = true;
		});
		for (let step = 0; step < 4; step += 1) await Promise.resolve();
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(100);
		await pending;
		expect(settled).toBe(true);
	});

	it('seeks to the requested time when the element duration is unknown', async () => {
		vi.useFakeTimers();
		vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 });
		const handlers = new Map<string, () => void>();
		// A webm written by MediaRecorder has no duration element, so a fresh
		// <video> on it reports an infinite duration until it has seeked once.
		const video = atTime(0, Number.POSITIVE_INFINITY);
		video.addEventListener = ((event: string, handler: () => void) => {
			handlers.set(event, handler);
			if (event === 'seeked') queueMicrotask(() => handlers.get('seeked')?.());
		}) as HTMLVideoElement['addEventListener'];

		const time = 1 / 30;
		const pending = seekMedia(video, time);
		await Promise.resolve();
		await Promise.resolve();
		expect(video.currentTime).toBe(time);
		await vi.advanceTimersByTimeAsync(100);
		await pending;
	});
});

describe('video source pool images', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function stubImage(decode: () => Promise<void>, size: number): () => number {
		let created = 0;
		class FakeImage {
			complete = false;
			naturalWidth = size;
			naturalHeight = size;
			src = '';
			constructor() {
				created += 1;
			}
			decode(): Promise<void> {
				return decode();
			}
		}
		vi.stubGlobal('Image', FakeImage);
		return () => created;
	}

	it('drops a broken image instead of handing it out', async () => {
		const created = stubImage(() => Promise.resolve(), 0);
		const pool = new VideoSourcePool();
		const asset = testAsset({ kind: 'image', animated: false });
		await expect(pool.imageAt(asset)).rejects.toThrow('The image could not be loaded.');
		// The broken element is not kept, so a retry builds a fresh one.
		await expect(pool.imageAt(asset)).rejects.toThrow('The image could not be loaded.');
		expect(created()).toBe(2);
	});

	it('drops an image whose decode fails instead of swallowing the error', async () => {
		const created = stubImage(() => Promise.reject(new Error('decode failed')), 10);
		const pool = new VideoSourcePool();
		const asset = testAsset({ kind: 'image', animated: false });
		await expect(pool.imageAt(asset)).rejects.toThrow('decode failed');
		await expect(pool.imageAt(asset)).rejects.toThrow('decode failed');
		expect(created()).toBe(2);
	});
});
