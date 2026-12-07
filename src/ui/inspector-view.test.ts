// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { testAsset } from '../test-helpers';
import { InspectorView } from './inspector';
import { EditorStore } from './store';

const roots: HTMLElement[] = [];

function setup() {
	const store = new EditorStore();
	const root = document.createElement('div');
	document.body.append(root);
	roots.push(root);
	new InspectorView(store, root);
	return { store, root };
}

afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
});

function details(root: HTMLElement): Record<string, string | undefined> {
	const rows = [...root.querySelectorAll('.selection-body .detail-row')];
	return Object.fromEntries(
		rows.map((row) => [row.querySelector('.detail-label')?.textContent ?? '', row.querySelector('.detail-value')?.textContent ?? ''])
	);
}

function heading(root: HTMLElement): string | undefined {
	return root.querySelector('.selection-heading')?.textContent ?? undefined;
}

describe('inspector selection details', () => {
	it('asks for a selection while nothing is selected', () => {
		const { root } = setup();
		expect(root.querySelector('.selection-body .hint')?.textContent).toContain('Select a clip');
	});

	it('shows a video clip with its trims, crop, and transform', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');

		expect(heading(root)).toBe('Selected video');
		const shown = details(root);
		expect(shown.Start).toBe('00:00.00');
		expect(shown.End).toBe('00:10.00');
		expect(shown['Clip length']).toBe('00:10.00');
		expect(shown['Start trim']).toBe('00:00.00');
		expect(shown['End trim']).toBe('00:00.00');
		expect(shown['Source region']).toBe('Full source');
		expect(shown.Scale).toBe('100%');
		expect(shown.Position).toBe('0, 0');
	});

	it('shows an audio clip with a volume control and no video tools', () => {
		const { store, root } = setup();
		store.addAssets([testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0 })]);
		store.appendAssetClip('asset-2');

		expect(heading(root)).toBe('Selected audio');
		expect(root.querySelector('.selection-body input[type="range"]')).not.toBeNull();
		expect(details(root)['Source region']).toBeUndefined();
		expect(details(root).Scale).toBeUndefined();
	});

	it('leaves the trim rows off a still image', () => {
		const { store, root } = setup();
		store.addAssets([testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600 })]);
		store.appendAssetClip('asset-image');

		expect(heading(root)).toBe('Selected image');
		const shown = details(root);
		expect(shown['Start trim']).toBeUndefined();
		expect(shown['End trim']).toBeUndefined();
	});

	it('notes a locked track and disables its volume slider', () => {
		const { store, root } = setup();
		store.addAssets([testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0 })]);
		store.appendAssetClip('asset-2');
		const trackId = store.project.tracks[1].id;
		store.setTrackLocked(trackId, true);

		expect([...root.querySelectorAll('.selection-body .hint')].map((node) => node.textContent)).toContain(
			'The track is locked. Unlock it to make edits.'
		);
		expect(root.querySelector<HTMLInputElement>('.selection-body input[type="range"]')?.disabled).toBe(true);
	});

	it('shows the project resolution once a frame is set', () => {
		const { store, root } = setup();
		const value = () => root.querySelector('.project-body .detail-value')?.textContent;
		expect(value()).toBe('Not set');
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		expect(value()).toBe('1920x1080');
	});
});

describe('inspector history', () => {
	it('lists the states and jumps to an older one', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');

		const items = [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		expect(items.map((item) => item.textContent)).toEqual(['New project', 'Add video clip']);
		expect(items[1].disabled).toBe(true);
		expect(items[0].disabled).toBe(false);

		items[0].click();
		expect(store.totalDuration).toBe(0);
		expect(root.querySelector('.selection-body .hint')?.textContent).toContain('Select a clip');
	});

	it('marks the undone states after a jump', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const items = () => [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		items()[0].click();

		expect(items()[0].classList.contains('is-current')).toBe(true);
		expect(items()[1].classList.contains('is-undone')).toBe(true);
	});

	it('shows the pending state while an edit session is open', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');

		const items = [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		expect(items.map((item) => item.textContent)).toEqual(store.historyStates.map((state) => state.label));
		expect(items.map((item) => item.textContent)).toContain('Current edit');
	});

	it('follows the states a closed edit session leaves behind', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		// A second entry inside the same session, so the session leaves two
		// states behind that it merges into one when it closes.
		const audioTrackId = store.project.tracks.find((track) => track.kind === 'audio')?.id;
		if (!audioTrackId) throw new Error('missing audio track');
		store.removeTrack(audioTrackId);

		store.setEditMode('none');

		const items = [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		expect(items.map((item) => item.textContent)).toEqual(store.historyStates.map((state) => state.label));
	});

	it('follows the states a cancelled edit session leaves behind', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		// The undo inside the session leaves the state on the redo stack, and
		// the cancel drops it.
		store.undo();

		store.cancelEditSession();

		const items = [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		expect(items.map((item) => item.textContent)).toEqual(store.historyStates.map((state) => state.label));
	});

	it('drops the pending state when an applied session leaves no entry behind', () => {
		const { store, root } = setup();
		store.addAssets([testAsset()]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		// The session has nothing left to merge when its only edit is undone.
		store.undo();

		store.setEditMode('none');

		const items = [...root.querySelectorAll<HTMLButtonElement>('.history-item')];
		expect(items.map((item) => item.textContent)).toEqual(store.historyStates.map((state) => state.label));
		expect(items.map((item) => item.textContent)).not.toContain('Current edit');
	});
});
