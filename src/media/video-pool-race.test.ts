// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { VideoSourcePool } from './video-pool';

// A loaded element whose seek completes only when the test fires it, waking
// the 'seeked' listeners registered at that moment.
function seekableVideo(): HTMLVideoElement & { fireSeeked: () => void } {
	let handlers: (() => void)[] = [];
	return {
		currentTime: 0,
		duration: 10,
		readyState: 4,
		pause: () => undefined,
		removeAttribute: () => undefined,
		load: () => undefined,
		requestVideoFrameCallback: (callback: () => void) => {
			queueMicrotask(callback);
			return 1;
		},
		addEventListener: (event: string, handler: () => void) => {
			if (event === 'seeked') handlers.push(handler);
		},
		removeEventListener: (event: string, handler: () => void) => {
			if (event === 'seeked') handlers = handlers.filter((item) => item !== handler);
		},
		fireSeeked: () => {
			const pulse = handlers;
			handlers = [];
			for (const handler of pulse) handler();
		}
	} as unknown as HTMLVideoElement & { fireSeeked: () => void };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.restoreAllMocks());

describe('video source pool seeks', () => {
	it('hands each caller the frame it asked for when seeks overlap', async () => {
		const video = seekableVideo();
		vi.spyOn(document, 'createElement').mockReturnValue(video);
		const pool = new VideoSourcePool();
		const asset = testAsset();

		// Both callers ask for different times before either seek completes.
		const first = pool.frameAt(asset, 1);
		const firstResult = first.then((element) => element.currentTime);
		const second = pool.frameAt(asset, 5);
		const secondResult = second.then((element) => element.currentTime);

		// One seek completion. It must only wake the caller it belongs to.
		await tick();
		await tick();
		video.fireSeeked();
		expect(await firstResult).toBe(1);

		await tick();
		video.fireSeeked();
		expect(await secondResult).toBe(5);
	});
});
