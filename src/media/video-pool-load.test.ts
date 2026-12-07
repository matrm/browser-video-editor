// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { VideoSourcePool } from './video-pool';

// A media element whose resource fails: the browser dispatches 'error' once,
// and an element that has errored never fires it again for the same load.
function failingVideo(): HTMLVideoElement {
	let errorFired = false;
	return {
		readyState: 0,
		pause: () => undefined,
		load: () => undefined,
		removeAttribute: () => undefined,
		addEventListener: (event: string, handler: (event: Event) => void) => {
			if (event === 'error' && !errorFired) {
				errorFired = true;
				handler(new Event('error'));
			}
		},
		removeEventListener: () => undefined
	} as unknown as HTMLVideoElement;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
		if (tag === 'video') return failingVideo();
		return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
	}) as typeof document.createElement);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('video source pool load failures', () => {
	it('drops a failed element so a retry fails again instead of stalling', async () => {
		const pool = new VideoSourcePool();
		const asset = testAsset();
		await expect(pool.acquire(asset)).rejects.toThrow('The video could not be loaded.');

		// The retry has to fail the same way right away. A kept element would
		// never fire its events again and wait out the media event timeout.
		const failures: Error[] = [];
		void pool.acquire(asset).catch((error: Error) => {
			failures.push(error);
		});
		await vi.advanceTimersByTimeAsync(10);
		expect(failures.map((error) => error.message)).toEqual(['The video could not be loaded.']);
	});

	it('drops an element whose seek times out so a retry starts fresh', async () => {
		const created: HTMLVideoElement[] = [];
		vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
			if (tag !== 'video') return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
			const listeners = new Map<string, Set<() => void>>();
			const notify = (event: string) => {
				for (const handler of [...(listeners.get(event) ?? [])]) handler();
			};
			const index = created.length;
			let current = 0;
			let seeking = false;
			const video = {
				duration: 10,
				readyState: 4,
				error: null as unknown,
				get seeking() {
					return seeking;
				},
				get currentTime() {
					return current;
				},
				set currentTime(value: number) {
					current = value;
					// The first element never confirms its seek, so the wait on
					// it runs out the media event timeout.
					if (index === 0) {
						seeking = true;
						return;
					}
					queueMicrotask(() => {
						seeking = false;
						notify('seeked');
					});
				},
				pause: () => undefined,
				load: () => undefined,
				removeAttribute: () => undefined,
				addEventListener: (event: string, handler: () => void) => {
					const set = listeners.get(event) ?? new Set();
					set.add(handler);
					listeners.set(event, set);
				},
				removeEventListener: (event: string, handler: () => void) => {
					listeners.get(event)?.delete(handler);
				},
				requestVideoFrameCallback: (callback: () => void) => {
					void Promise.resolve().then(callback);
					return 1;
				}
			};
			created.push(video as unknown as HTMLVideoElement);
			return created[created.length - 1];
		}) as typeof document.createElement);

		const pool = new VideoSourcePool();
		const asset = testAsset();
		const rejected = expect(pool.frameAt(asset, 5)).rejects.toThrow('Timed out waiting for "seeked".');
		await vi.advanceTimersByTimeAsync(60_000);
		await rejected;

		// The wedged element cannot serve a retry, so the pool builds a new one
		// instead of handing out an element stuck mid-seek.
		const retry = await pool.frameAt(asset, 5);
		expect(created).toHaveLength(2);
		expect(retry).toBe(created[1]);
	});

	it('drops an element that failed while it sat idle in the pool', async () => {
		// An element that holds a frame keeps decoding between calls, so it can
		// fail while the pool is idle and holds no listener. The error is never
		// seen by a wait, so nothing evicts the element, and a failed resource
		// never fires its events again: every later seek on it waits out the
		// full media event timeout.
		const created: HTMLVideoElement[] = [];
		vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
			if (tag !== 'video') return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
			const listeners = new Map<string, Set<() => void>>();
			const notify = (event: string) => {
				for (const handler of [...(listeners.get(event) ?? [])]) handler();
			};
			// Holds a frame, like an element that has decoded part of its file,
			// and completes a seek with the frame the target asks for.
			const video = {
				duration: 10,
				readyState: 4,
				error: null as unknown,
				pause: () => undefined,
				load: () => undefined,
				removeAttribute: () => undefined,
				addEventListener: (event: string, handler: () => void) => {
					const set = listeners.get(event) ?? new Set();
					set.add(handler);
					listeners.set(event, set);
				},
				removeEventListener: (event: string, handler: () => void) => {
					listeners.get(event)?.delete(handler);
				},
				requestVideoFrameCallback: (callback: () => void) => {
					void Promise.resolve().then(callback);
					return 1;
				}
			};
			Object.defineProperty(video, 'currentTime', {
				get: () => 0,
				set: (value: number) => {
					void Promise.resolve().then(() => notify('seeked'));
				}
			});
			const fail = () => {
				video.error = { code: 3 };
				notify('error');
			};
			created.push(Object.assign(video, { fail }) as unknown as HTMLVideoElement);
			return created[created.length - 1];
		}) as typeof document.createElement);

		const pool = new VideoSourcePool();
		const asset = testAsset();
		// A frame is served at the time the element already sits at.
		expect(await pool.frameAt(asset, 0)).toBe(created[0]);

		// The resource fails while the pool is idle, so no wait sees the error.
		(created[0] as unknown as { fail: () => void }).fail();

		// The next frame has to move to a fresh element instead of waiting on
		// the broken one until the media event timeout.
		const later = await Promise.race([
			pool.frameAt(asset, 5),
			vi.advanceTimersByTimeAsync(60_000).then(() => 'stalled')
		]);
		expect(later).not.toBe('stalled');
		expect(created).toHaveLength(2);
		expect(later).toBe(created[1]);
	});
});
