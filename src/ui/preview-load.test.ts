// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks, testAsset } from '../test-helpers';
import { PreviewView } from './preview';
import { EditorStore } from './store';

// The preview waits on media events the test environment cannot fire, so the
// waits are collected here and settled by the test.
const pending: { resolve: () => void; reject: (error: Error) => void }[] = [];

vi.mock('../media/media-events', () => ({
	waitForMediaEvent: vi.fn(
		() =>
			new Promise<void>((resolve, reject) => {
				pending.push({ resolve, reject });
			})
	),
	waitForFrame: vi.fn(async () => undefined)
}));

describe('preview clip loading', () => {
	beforeEach(() => {
		pending.length = 0;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe(): void {}
				unobserve(): void {}
				disconnect(): void {}
			}
		);
	});

	afterEach(() => vi.unstubAllGlobals());

	async function flush(): Promise<void> {
		for (let step = 0; step < 8; step += 1) {
			for (const wait of pending.splice(0)) wait.resolve();
			await flushMicrotasks(4);
		}
	}

	it('seeks a loading clip to the playhead it arrives at', async () => {
		const store = new EditorStore();
		store.addAssets([testAsset(), testAsset({ id: 'asset-2', name: 'second.mp4', url: 'blob:test-2' })]);
		store.appendAssetClip('asset-1');
		store.appendAssetClip('asset-2');

		const root = document.createElement('div');
		document.body.append(root);
		new PreviewView(store, root, { onRequestAdd: () => undefined });
		const video = root.querySelector('video');
		if (!video) throw new Error('missing preview video');
		expect(video.preload).toBe('auto');
		Object.defineProperty(video, 'readyState', { value: 0, configurable: true });
		Object.defineProperty(video, 'duration', { value: 10, configurable: true });

		// The playhead crosses into the second clip and keeps moving while its
		// media loads, which is what the frame loop does during playback.
		store.setPlayhead(12);
		store.setPlayhead(15);
		await flush();

		// The clip opens at the playhead the load ended on, not the one it
		// started from, so the picture never steps back against the audio.
		expect(video.currentTime).toBe(5);
	});

	it('abandons a clip load when its media cannot be loaded', async () => {
		const store = new EditorStore();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');

		const root = document.createElement('div');
		document.body.append(root);
		new PreviewView(store, root, { onRequestAdd: () => undefined });
		const video = root.querySelector('video');
		if (!video) throw new Error('missing preview video');
		Object.defineProperty(video, 'readyState', { value: 0, configurable: true });
		Object.defineProperty(video, 'duration', { value: 10, configurable: true });

		// The metadata wait fails, as it does when the browser cannot decode the
		// file at all.
		expect(pending).toHaveLength(1);
		pending.splice(0)[0].reject(new Error('The video could not be loaded.'));
		await flushMicrotasks(6);

		// A second wait cannot produce a frame either, so the load ends here
		// instead of stalling for another timeout.
		expect(pending).toHaveLength(0);
		expect(video.currentTime).toBe(0);
	});

	it('drops a clip load when the playhead moves on to an image', async () => {
		const store = new EditorStore();
		store.addAssets([
			testAsset(),
			testAsset({ id: 'asset-2', name: 'photo.png', kind: 'image', url: 'blob:test-2', duration: 3 })
		]);
		store.appendAssetClip('asset-1');
		store.appendAssetClip('asset-2');

		const root = document.createElement('div');
		document.body.append(root);
		new PreviewView(store, root, { onRequestAdd: () => undefined });
		const video = root.querySelector('video');
		if (!video) throw new Error('missing preview video');
		Object.defineProperty(video, 'readyState', { value: 0, configurable: true });
		Object.defineProperty(video, 'duration', { value: 10, configurable: true });

		// The playhead leaves the loading clip for an image, so the hidden video
		// must not be seeked or marked ready when its media finally arrives.
		store.setPlayhead(5);
		store.setPlayhead(11);
		await flush();

		expect(video.currentTime).toBe(0);
	});
});
