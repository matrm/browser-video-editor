// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks, testAsset } from '../test-helpers';
import { PreviewView } from './preview';
import { EditorStore } from './store';

const pendingLoads: (() => void)[] = [];

vi.mock('../media/media-events', () => ({
	waitForMediaEvent: vi.fn(
		() =>
			new Promise<void>((resolve) => {
				pendingLoads.push(resolve);
			})
	),
	waitForFrame: vi.fn(async () => undefined)
}));

const frames: FrameRequestCallback[] = [];
let clock = 0;

beforeEach(() => {
	pendingLoads.length = 0;
	frames.length = 0;
	clock = 0;
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
	);
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
	vi.stubGlobal('cancelAnimationFrame', () => undefined);
	vi.spyOn(performance, 'now').mockImplementation(() => clock);
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
	// jsdom media methods are not implemented; play has to answer with a promise.
	vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
	vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
	vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

interface Preview {
	store: EditorStore;
	root: HTMLElement;
}

function mount(store: EditorStore): Preview {
	const root = document.createElement('div');
	document.body.append(root);
	new PreviewView(store, root, { onRequestAdd: () => undefined });
	return { store, root };
}

function timelineStore(): EditorStore {
	const store = new EditorStore();
	store.addAssets([testAsset()]);
	store.appendAssetClip('asset-1');
	return store;
}

function sourceStore(asset = testAsset()): EditorStore {
	const store = new EditorStore();
	store.addAssets([asset]);
	return store;
}

function button(root: HTMLElement, action: string): HTMLButtonElement {
	const found = root.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
	if (!found) throw new Error(`missing button ${action}`);
	return found;
}

const tick = () => flushMicrotasks(2);

// Settles the mocked loads a clip waits through: metadata first, then data.
async function finishLoad(): Promise<void> {
	while (pendingLoads.length === 0) await tick();
	pendingLoads.splice(0).forEach((resolve) => resolve());
	await tick();
	while (pendingLoads.length === 0) await tick();
	pendingLoads.splice(0).forEach((resolve) => resolve());
	await tick();
}

describe('preview transport', () => {
	it('toggles playback from the play button', () => {
		const { store, root } = mount(timelineStore());
		const play = button(root, 'play');
		play.click();
		expect(store.playing).toBe(true);
		expect(play.textContent).toBe('Pause');
		play.click();
		expect(store.playing).toBe(false);
		expect(play.textContent).toBe('Play');
	});

	it('jumps to the timeline start and end', () => {
		const { store, root } = mount(timelineStore());
		button(root, 'go-end').click();
		expect(store.playhead).toBe(10);
		button(root, 'go-start').click();
		expect(store.playhead).toBe(0);
	});

	it('jumps to the selected clip edges', () => {
		const store = timelineStore();
		const clip = store.project.tracks[0].clips[0];
		store.moveClip(clip.id, store.project.tracks[0].id, 4);
		const { root } = mount(store);

		button(root, 'go-item-start').click();
		expect(store.playhead).toBe(4);
		button(root, 'go-item-end').click();
		expect(store.playhead).toBe(14);
	});

	it('advances the playhead while a clip loads and stops at a pause', () => {
		const { store } = mount(timelineStore());
		store.setPlaying(true);
		expect(frames).toHaveLength(1);

		// One second of wall time passes while the clip media is still loading,
		// so the free running loop covers a capped step.
		clock = 1000;
		frames.shift()?.(16);
		expect(store.playhead).toBeCloseTo(0.25);
		expect(frames).toHaveLength(1);

		store.setPlaying(false);
		frames.shift()?.(32);
		expect(frames).toHaveLength(0);
	});

	it('shows the playhead time against the project length', () => {
		const { store, root } = mount(timelineStore());
		store.setPlayhead(5);
		expect(root.querySelector('.transport-time')?.textContent).toBe('00:05.00 / 00:10.00');
	});

	it('follows a paused scrub into the frame it lands on', async () => {
		const { store, root } = mount(timelineStore());
		const video = root.querySelector('video');
		if (!video) throw new Error('missing video');
		Object.defineProperty(video, 'duration', { value: 10, configurable: true });
		await finishLoad();

		// A large jump proves the clip is loaded and syncing.
		store.setPlayhead(0.5);
		expect(video.currentTime).toBeCloseTo(0.5, 5);
		store.setPlayhead(0);
		expect(video.currentTime).toBeCloseTo(0, 5);

		// Small steps stay under the drift playback tolerates, so the shown
		// frame has to follow the paused playhead step by step.
		for (const time of [0.04, 0.08, 0.12]) store.setPlayhead(time);
		expect(video.currentTime).toBeCloseTo(0.12, 5);
	});
});

describe('preview source mode', () => {
	it('shows a video source with a scrubber and seeks with the jump buttons', () => {
		const asset = testAsset();
		const { root } = mount(sourceStore(asset));
		const video = root.querySelector('video');
		if (!video) throw new Error('missing video');

		expect(video.hidden).toBe(false);
		expect(root.querySelector<HTMLElement>('.preview-scrubber')?.hidden).toBe(false);

		button(root, 'go-end').click();
		expect(video.currentTime).toBeCloseTo(asset.duration - 0.001);
		button(root, 'go-start').click();
		expect(video.currentTime).toBe(0);
	});

	it('shows an audio source through the source panel', () => {
		const asset = testAsset({ kind: 'audio', width: 0, height: 0 });
		const { root } = mount(sourceStore(asset));
		expect(root.querySelector<HTMLElement>('.preview-source')?.hidden).toBe(false);
		expect(root.querySelector<HTMLElement>('.preview-scrubber')?.hidden).toBe(false);
		expect(root.querySelector<HTMLElement>('.preview-video')?.hidden).toBe(true);
	});

	it('shows an image source without a scrubber and disables playback', () => {
		const asset = testAsset({ kind: 'image', width: 800, height: 600 });
		const { root } = mount(sourceStore(asset));
		expect(root.querySelector<HTMLElement>('.preview-image')?.hidden).toBe(false);
		expect(root.querySelector<HTMLElement>('.preview-scrubber')?.hidden).toBe(true);
		expect(button(root, 'play').disabled).toBe(true);
	});

	it('goes back to the timeline when the source selection is cleared', () => {
		const asset = testAsset();
		const store = sourceStore(asset);
		const { root } = mount(store);
		expect(root.querySelector<HTMLElement>('.preview-source')?.hidden).toBe(true);

		store.selectAsset(null);
		const video = root.querySelector('video');
		expect(root.querySelector<HTMLElement>('.preview-source')?.hidden).toBe(true);
		expect(video?.hidden).toBe(true);
	});
});

describe('preview with a single clip', () => {
	it('shows the empty state until a clip reaches the timeline', () => {
		const store = new EditorStore();
		const { root } = mount(store);
		expect(root.querySelector<HTMLElement>('.preview-empty')?.hidden).toBe(false);

		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		expect(root.querySelector<HTMLElement>('.preview-empty')?.hidden).toBe(true);
		expect(root.querySelector<HTMLElement>('.preview-frame')?.hidden).toBe(false);
	});
});

describe('preview edit session', () => {
	it('offers a crop box for a clip another track covers', () => {
		// The stage needs a size for the view to be laid out at all.
		vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);
		vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
		const store = new EditorStore();
		store.addAssets([testAsset({ id: 'asset-1' }), testAsset({ id: 'asset-2' })]);
		store.appendAssetClip('asset-1');
		store.addTrack('video');
		store.setPlayhead(0);
		store.appendAssetClip('asset-2');
		const videoTracks = store.project.tracks.filter((track) => track.kind === 'video');
		const upper = videoTracks[0];
		const lower = videoTracks[1];
		if (!upper || !lower) throw new Error('missing tracks');
		// The upper clip covers the lower one for the whole of its length.
		store.moveClip(upper.clips[0].id, upper.id, 0);

		const covered = lower.clips[0];
		store.selectClip(covered.id);
		store.setPlayhead(covered.start + 0.5);
		const { root } = mount(store);
		store.setEditMode('crop');

		// The session edits the covered clip, so the editor has to offer a box
		// for it rather than nothing at all.
		const overlays = [...root.querySelectorAll<HTMLElement>('.crop-overlay')];
		expect(overlays.filter((overlay) => !overlay.hidden)).toHaveLength(1);
	});

	it('fits the view to a clip the transform session follows', () => {
		vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);
		vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
		const store = new EditorStore();
		const first = testAsset({ id: 'asset-first', name: 'a.png', kind: 'image', width: 1000, height: 1000, duration: 3 });
		const second = testAsset({ id: 'asset-second', name: 'b.png', kind: 'image', width: 1000, height: 1000, duration: 3 });
		store.addAssets([first, second]);
		store.appendAssetClip(first.id);
		store.addTrack('video');
		store.setPlayhead(0);
		store.appendAssetClip(second.id);
		const secondClip = store.selectedClip();
		if (!secondClip) throw new Error('missing second clip');
		store.setClipTransform(secondClip.id, { scale: 1, offsetX: 2000, offsetY: 0 });
		const firstClip = store.project.tracks[1].clips[0];
		if (!firstClip) throw new Error('missing first clip');
		store.selectClip(firstClip.id);
		store.setEditMode('transform');
		const { root } = mount(store);

		store.selectClip(secondClip.id);

		const overlays = [...root.querySelectorAll<HTMLElement>('.crop-overlay')];
		const visible = overlays.filter((overlay) => !overlay.hidden);
		expect(visible).toHaveLength(1);
		const box = visible[0].querySelector<HTMLElement>('.crop-box');
		if (!box) throw new Error('missing transform box');
		const left = Number.parseFloat(box.style.left);
		const top = Number.parseFloat(box.style.top);
		const width = Number.parseFloat(box.style.width);
		const height = Number.parseFloat(box.style.height);
		// The clip was transformed far outside the output, so the view has to
		// include it when the session moves to it.
		expect(left).toBeGreaterThanOrEqual(0);
		expect(top).toBeGreaterThanOrEqual(0);
		expect(left + width).toBeLessThanOrEqual(800);
		expect(top + height).toBeLessThanOrEqual(600);
	});

	it('draws no crop box for a clip the tools cannot edit', () => {
		vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800);
		vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
		const store = new EditorStore();
		const first = testAsset({ id: 'asset-1', name: 'a.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const second = testAsset({ id: 'asset-2', name: 'b.png', kind: 'image', width: 800, height: 600, duration: 3 });
		store.addAssets([first, second]);
		store.appendAssetClip(first.id);
		store.addTrack('video');
		store.appendAssetClip(second.id);
		const videoTracks = store.project.tracks.filter((track) => track.kind === 'video');
		const upper = videoTracks[0];
		const lower = videoTracks[1];
		if (!upper || !lower) throw new Error('missing tracks');
		// The locked clip covers the other one for the whole of its length.
		store.setTrackLocked(upper.id, true);
		const locked = upper.clips[0];
		const shown = lower.clips[0];
		store.selectClip(shown.id);
		const { root } = mount(store);
		store.setEditMode('crop');

		// The session edits the clip that is shown, so the editor has to offer
		// a box for it.
		const overlays = [...root.querySelectorAll<HTMLElement>('.crop-overlay')];
		expect(overlays.filter((overlay) => !overlay.hidden)).toHaveLength(1);

		// The session follows the selection, but a clip on a locked track
		// cannot be edited. A box that can be dragged but changes nothing is
		// worse than none at all.
		store.selectClip(locked.id);

		const after = [...root.querySelectorAll<HTMLElement>('.crop-overlay')];
		expect(after.filter((overlay) => !overlay.hidden)).toHaveLength(0);
	});

	it('shows the pill that ends a session however the session was opened', () => {		const { store, root } = mount(timelineStore());
		const pill = root.querySelector<HTMLElement>('.preview-pill');
		if (!pill) throw new Error('missing pill');
		expect(pill.hidden).toBe(true);

		// The session is opened while the preview is showing a media asset, the
		// case where the source preview would otherwise take the screen over and
		// leave a session open with nothing to end it through.
		store.selectAsset('asset-1');
		for (const mode of ['resize', 'crop', 'transform'] as const) {
			store.setEditMode(mode);
			expect(pill.hidden).toBe(false);

			// The pill ends it, so the session is one press away from closing.
			button(root, 'edit-apply').click();
			expect(store.editMode).toBe('none');
			expect(pill.hidden).toBe(true);
		}
	});
});
