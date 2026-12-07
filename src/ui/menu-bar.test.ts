// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { MenuBarView } from './menu-bar';
import { EditorStore } from './store';

const roots: HTMLElement[] = [];

function setup() {
	const store = new EditorStore();
	const onAddVideoTrack = vi.fn(() => store.addTrack('video'));
	const onAddAudioTrack = vi.fn(() => store.addTrack('audio'));
	const onAddEffect = vi.fn();
	const onExport = vi.fn();
	const root = document.createElement('div');
	document.body.append(root);
	roots.push(root);
	new MenuBarView(store, root, { onAddVideoTrack, onAddAudioTrack, onAddEffect, onExport });
	return { store, root, onAddVideoTrack, onAddAudioTrack, onAddEffect, onExport };
}

afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
	vi.restoreAllMocks();
});

function menuPart(root: HTMLElement, menu: string, part: string): HTMLElement {
	const found = root.querySelector<HTMLElement>(`.menu[data-menu="${menu}"] ${part}`);
	if (!found) throw new Error(`missing ${part} of ${menu}`);
	return found;
}

function action(root: HTMLElement, name: string): HTMLButtonElement {
	const found = root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`);
	if (!found) throw new Error(`missing action ${name}`);
	return found;
}

describe('menu bar', () => {
	it('opens one menu at a time and closes on an outside press or escape', () => {
		const { root } = setup();
		const fileDropdown = menuPart(root, 'file', '.menu-dropdown');
		const editDropdown = menuPart(root, 'edit', '.menu-dropdown');
		const fileButton = menuPart(root, 'file', '.menu-button');
		const editButton = menuPart(root, 'edit', '.menu-button');

		fileButton.click();
		expect(fileDropdown.hidden).toBe(false);
		expect(fileButton.getAttribute('aria-expanded')).toBe('true');

		editButton.click();
		expect(fileDropdown.hidden).toBe(true);
		expect(editDropdown.hidden).toBe(false);

		document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
		expect(editDropdown.hidden).toBe(true);

		editButton.click();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
		expect(editDropdown.hidden).toBe(true);
	});

	it('runs a menu action and closes the menu', () => {
		const { root, onAddVideoTrack } = setup();
		menuPart(root, 'file', '.menu-button').click();
		action(root, 'add-video-track').click();
		expect(onAddVideoTrack).toHaveBeenCalledOnce();
		expect(menuPart(root, 'file', '.menu-dropdown').hidden).toBe(true);
	});

	it('invokes the audio track and export callbacks', () => {
		const { root, onAddAudioTrack, onExport } = setup();
		menuPart(root, 'file', '.menu-button').click();
		action(root, 'add-audio-track').click();
		expect(onAddAudioTrack).toHaveBeenCalledOnce();
		menuPart(root, 'file', '.menu-button').click();
		action(root, 'export').click();
		expect(onExport).toHaveBeenCalledOnce();
	});

	it('adds both generated visuals through the Add menu', () => {
		const { root, onAddEffect } = setup();
		menuPart(root, 'add', '.menu-button').click();
		action(root, 'add-solid-effect').click();
		expect(onAddEffect).toHaveBeenLastCalledWith('solid');
		menuPart(root, 'add', '.menu-button').click();
		action(root, 'add-waveform-effect').click();
		expect(onAddEffect).toHaveBeenLastCalledWith('waveform');
	});

	it('undoes and redoes through the edit menu', () => {
		const { store, root } = setup();
		const undo = action(root, 'undo');
		const redo = action(root, 'redo');
		expect(undo.disabled).toBe(true);
		expect(redo.disabled).toBe(true);

		menuPart(root, 'file', '.menu-button').click();
		action(root, 'add-audio-track').click();
		expect(store.project.tracks).toHaveLength(2);
		expect(undo.disabled).toBe(false);

		undo.click();
		expect(store.project.tracks).toHaveLength(1);
		expect(redo.disabled).toBe(false);

		redo.click();
		expect(store.project.tracks).toHaveLength(2);
	});

	it('gates the project and clip tools on what can be edited', () => {
		const { store, root } = setup();
		const resize = action(root, 'edit-resize');
		const crop = action(root, 'edit-crop');
		const transform = action(root, 'edit-transform');
		expect(resize.disabled).toBe(true);
		expect(crop.disabled).toBe(true);
		expect(transform.disabled).toBe(true);

		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		expect(resize.disabled).toBe(false);
		expect(crop.disabled).toBe(false);
		expect(transform.disabled).toBe(false);

		resize.click();
		expect(store.editMode).toBe('resize');
		expect(resize.textContent).toBe('Finish resize');
		resize.click();
		expect(store.editMode).toBe('none');
		expect(resize.textContent).toBe('Resize project');

		crop.click();
		expect(store.editMode).toBe('crop');
		expect(crop.textContent).toBe('Finish crop');

		transform.click();
		expect(store.editMode).toBe('transform');
		expect(transform.textContent).toBe('Finish transform');
	});

	it('disables the clip tools while the selected clip is locked', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const trackId = store.project.tracks[0].id;
		store.setTrackLocked(trackId, true);
		expect(action(root, 'edit-crop').disabled).toBe(true);
		expect(action(root, 'edit-transform').disabled).toBe(true);
	});

	it('disables the clip tools while the selected clip is on a hidden track', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const trackId = store.project.tracks[0].id;
		store.setTrackEnabled(trackId, false);
		// A hidden clip is not shown in the preview, so the editor has no box
		// for it and the tool would open a session with nothing to edit.
		expect(action(root, 'edit-crop').disabled).toBe(true);
		expect(action(root, 'edit-transform').disabled).toBe(true);
	});

	it('offers the project resize only when the project has a frame', () => {
		const { store, root } = setup();
		const resize = action(root, 'edit-resize');
		// Audio on its own gives the project a length but no resolution, so the
		// tool has nothing to resize.
		store.addAssets([testAsset({ id: 'asset-audio', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 })]);
		store.appendAssetClip('asset-audio');
		expect(store.totalDuration).toBeGreaterThan(0);
		expect(store.hasFrame).toBe(false);
		expect(resize.disabled).toBe(true);
	});

	it('keeps the finish button usable while its session is open', () => {
		const { store, root } = setup();
		store.addAssets([testAsset(), testAsset({ id: 'asset-audio', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 })]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.selectedClipId;
		store.appendAssetClip('asset-audio');
		const audioClipId = store.selectedClipId;
		store.selectClip(videoClipId);

		const crop = action(root, 'edit-crop');
		crop.click();
		expect(store.editMode).toBe('crop');
		expect(crop.textContent).toBe('Finish crop');

		// Selecting a clip that cannot be cropped leaves the session open, so
		// the button that ends it has to stay usable.
		store.selectClip(audioClipId);
		expect(store.editMode).toBe('crop');
		expect(crop.textContent).toBe('Finish crop');
		expect(crop.disabled).toBe(false);
		crop.click();
		expect(store.editMode).toBe('none');
	});
});
