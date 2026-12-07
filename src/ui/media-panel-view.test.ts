// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEffectAsset } from '../media/effects';
import { flushMicrotasks, testAsset, waitFor } from '../test-helpers';
import { MediaPanelView, describeAsset } from './media-panel';
import { EditorStore } from './store';

const roots: HTMLElement[] = [];

function setup(assets = [testAsset()]) {
	const store = new EditorStore();
	if (assets.length > 0) store.addAssets(assets);
	const root = document.createElement('div');
	document.body.append(root);
	roots.push(root);
	const onRequestAdd = vi.fn();
	new MediaPanelView(store, root, { onRequestAdd });
	return { store, root, onRequestAdd };
}

beforeEach(() => {
	HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, returnValue?: string) {
		if (returnValue !== undefined) this.returnValue = returnValue;
		this.open = false;
		this.dispatchEvent(new Event('close'));
	};
});

afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
	document.querySelectorAll('dialog').forEach((node) => node.remove());
	vi.restoreAllMocks();
});

function rows(root: HTMLElement): HTMLElement[] {
	return [...root.querySelectorAll<HTMLElement>('.media-row')];
}

describe('media panel', () => {
	it('shows a hint while the library is empty', () => {
		const { root } = setup([]);
		expect(root.querySelector('.media-list .hint')?.textContent).toContain('No media yet');
	});

	it('lists an asset with its name and details', () => {
		const { root } = setup([testAsset()]);
		const row = rows(root)[0];
		expect(row.querySelector('.media-name')?.textContent).toBe('clip.mp4');
		const parts = [...row.querySelectorAll('.media-meta-part')].map((node) => node.textContent);
		expect(parts).toEqual(['1920x1080', '00:10.00']);
	});

	it('marks the selected asset and follows a row click', () => {
		const { store, root } = setup([testAsset(), testAsset({ id: 'asset-2', name: 'second.mp4' })]);
		expect(rows(root)[0].classList.contains('is-selected')).toBe(true);

		rows(root)[1].click();
		expect(store.selectedAssetId).toBe('asset-2');
		expect(rows(root)[1].classList.contains('is-selected')).toBe(true);
		expect(rows(root)[0].classList.contains('is-selected')).toBe(false);
	});

	it('adds an asset to the timeline from its add button', async () => {
		const { store, root } = setup([testAsset()]);
		root.querySelector<HTMLElement>('[data-action="add-asset"]')?.click();
		await waitFor(() => expect(store.project.tracks[0].clips).toHaveLength(1));
		expect(store.totalDuration).toBe(10);
	});

	it('keeps the add button focused after adding media', async () => {
		const { store, root } = setup([testAsset()]);
		const add = root.querySelector<HTMLButtonElement>('[data-action="add-asset"]')!;
		add.focus();
		add.click();
		await waitFor(() => expect(store.project.tracks[0].clips).toHaveLength(1));
		expect(root.contains(add)).toBe(true);
		expect(document.activeElement).toBe(add);
	});

	it('leaves generated effects out of the media library', () => {
		const { root } = setup([testAsset(), createEffectAsset('solid')]);

		expect(rows(root)).toHaveLength(1);
		expect(root.textContent).not.toContain('Solid color');
	});

	it('describes a generated effect by its length instead of a size', () => {
		// An effect draws at the project resolution, so it has no size of its
		// own to show next to its name.
		expect(describeAsset(createEffectAsset('solid'))).toEqual(['00:03.00']);
		expect(describeAsset(createEffectAsset('waveform'))).toEqual(['00:03.00']);
	});

	it('asks for the file picker from the add media button', () => {
		const { root, onRequestAdd } = setup([]);
		root.querySelector<HTMLElement>('[data-action="add-media"]')?.click();
		expect(onRequestAdd).toHaveBeenCalledOnce();
	});

	it('renders an audio asset with a music mark and its duration only', () => {
		const { root } = setup([testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 })]);
		const row = rows(root)[0];
		expect(row.querySelector('.media-thumb.is-audio')).not.toBeNull();
		expect(row.querySelector('.media-thumb circle')).not.toBeNull();
		const parts = [...row.querySelectorAll('.media-meta-part')].map((node) => node.textContent);
		expect(parts).toEqual(['00:30.00']);
	});

	it('marks a video whose still could not be captured as a video', () => {
		const { root } = setup([testAsset({ id: 'asset-video', name: 'clip.mp4', thumbnail: null })]);
		const thumb = rows(root)[0].querySelector('.media-thumb');
		expect(thumb?.classList.contains('is-audio')).toBe(false);
		expect(thumb?.querySelector('circle')).toBeNull();
		expect(thumb?.querySelector('rect')).not.toBeNull();
	});

	it('uses the asset url for an image without a captured still', () => {
		const { root } = setup([testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600, url: 'blob:photo' })]);
		const image = rows(root)[0].querySelector('img');
		expect(image?.getAttribute('src')).toBe('blob:photo');
	});

});

describe('media panel resolution prompts', () => {
	function setupSmallProject() {
		const store = new EditorStore();
		store.addAssets([testAsset({ id: 'asset-small', name: 'small.mp4', width: 640, height: 360 })]);
		store.appendAssetClip('asset-small');
		const big = testAsset({ id: 'asset-big', name: 'big.mp4', width: 1920, height: 1080 });
		store.addAssets([big]);
		const root = document.createElement('div');
		document.body.append(root);
		roots.push(root);
		new MediaPanelView(store, root, { onRequestAdd: vi.fn() });
		root.querySelector<HTMLElement>('[data-action="add-asset"][data-asset-id="asset-big"]')?.click();
		return { store };
	}

	it('asks before raising the resolution and raises it on confirm', async () => {
		const { store } = setupSmallProject();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog');
		expect(dialog?.querySelector('.confirm-message')?.textContent).toContain('big.mp4');
		expect(dialog?.querySelector('.confirm-message')?.textContent).toContain('640x360');

		if (!dialog) throw new Error('missing dialog');
		dialog.returnValue = 'confirm';
		dialog.close();
		await waitFor(() => expect(store.project.tracks[0].clips).toHaveLength(2));
		expect(store.frameSize).toEqual({ width: 1920, height: 1080 });
	});

	it('adds nothing when the resolution prompt is cancelled', async () => {
		const { store } = setupSmallProject();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog');
		if (!dialog) throw new Error('missing dialog');
		dialog.returnValue = 'cancel';
		dialog.close();

		await flushMicrotasks(8);
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.frameSize).toEqual({ width: 640, height: 360 });
	});

	it('adds the media and the new resolution in one undo step', async () => {
		const { store } = setupSmallProject();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog');
		if (!dialog) throw new Error('missing dialog');
		dialog.returnValue = 'confirm';
		dialog.close();
		await waitFor(() => expect(store.project.tracks[0].clips).toHaveLength(2));

		// Adding the media and raising the resolution is one action, so one
		// undo takes both of them back.
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.frameSize).toEqual({ width: 640, height: 360 });
	});
});
