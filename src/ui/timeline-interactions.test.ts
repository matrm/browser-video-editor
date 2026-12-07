// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks, testAsset, waitFor } from '../test-helpers';
import { EditorStore } from './store';
import { TimelineView } from './timeline';

const confirmMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('./confirm-dialog', () => ({ confirmDialog: confirmMock }));

beforeEach(() => {
	confirmMock.mockReset();
	confirmMock.mockResolvedValue(true);
});

afterEach(() => vi.restoreAllMocks());

function rect(left: number, top: number, width: number, height: number): DOMRect {
	return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function pointer(type: string, clientX: number, clientY = 0): MouseEvent {
	return new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true });
}

function setup() {
	const store = new EditorStore();
	store.addAssets([testAsset()]);
	store.appendAssetClip('asset-1');
	const root = document.createElement('div');
	document.body.append(root);
	new TimelineView(store, root);
	const scroll = root.querySelector<HTMLElement>('.timeline-scroll');
	const content = root.querySelector<HTMLElement>('.timeline-content');
	if (!scroll || !content) throw new Error('missing timeline parts');
	// A viewport and a content rect stand in for the layout jsdom does not do.
	Object.defineProperty(scroll, 'clientWidth', { value: 400, configurable: true });
	// The content sits inside the scroll area, so its rect moves with the scroll.
	content.getBoundingClientRect = () => rect(-scroll.scrollLeft, 0, 800, 120);
	Object.defineProperty(document, 'elementFromPoint', { value: () => null, configurable: true });
	return { store, root, scroll, content };
}

function firstClip(store: EditorStore) {
	return store.project.tracks[0].clips[0];
}

describe('timeline scrubbing and clicks', () => {
	it('scrubs the playhead from the ruler and clamps past the end', () => {
		const { store, root } = setup();
		const ruler = root.querySelector<HTMLElement>('.timeline-ruler');
		if (!ruler) throw new Error('missing ruler');

		ruler.dispatchEvent(pointer('pointerdown', 80));
		expect(store.playhead).toBe(1);
		window.dispatchEvent(pointer('pointermove', 160));
		expect(store.playhead).toBe(2);
		window.dispatchEvent(pointer('pointermove', 4000));
		expect(store.playhead).toBe(10);
		window.dispatchEvent(pointer('pointerup', 4000));
	});

	it('stops playback when a scrub starts', () => {
		const { store, root } = setup();
		store.setPlaying(true);
		root.querySelector<HTMLElement>('.timeline-ruler')?.dispatchEvent(pointer('pointerdown', 80));
		expect(store.playing).toBe(false);
		window.dispatchEvent(pointer('pointerup', 80));
	});

	it('keeps the playhead under the pointer when the view scrolls to follow it', () => {
		const { store, root, scroll } = setup();
		const ruler = root.querySelector<HTMLElement>('.timeline-ruler');
		if (!ruler) throw new Error('missing ruler');

		// The pointer sits near the right edge of the viewport, so the playhead
		// lands inside the margin the view scrolls at.
		ruler.dispatchEvent(pointer('pointerdown', 390));
		const first = store.playhead;
		expect(scroll.scrollLeft).toBeGreaterThan(0);

		// The view scrolled, which slid the content under the pointer, but one
		// pixel of pointer movement is still one pixel of time.
		window.dispatchEvent(pointer('pointermove', 391));
		expect(store.playhead).toBeCloseTo(first + 1 / store.zoom, 6);
		window.dispatchEvent(pointer('pointerup', 391));
	});

	it('seeks to the start of a clip on a double click and to its end on a third', () => {
		const { store, root } = setup();
		const clip = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clip) throw new Error('missing clip');
		store.setPlayhead(5);
		clip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		expect(store.playhead).toBe(0);
		clip.dispatchEvent(new MouseEvent('click', { detail: 3, bubbles: true }));
		expect(store.playhead).toBe(10);
	});

	it('selects a track without moving the playhead', () => {
		const { store, root } = setup();
		// A new video track is empty and sits at the top of the timeline.
		store.addTrack('video');
		const rows = [...root.querySelectorAll<HTMLElement>('.timeline-track')];
		const emptyRow = rows[0];
		if (!emptyRow) throw new Error('missing track row');
		store.selectTrack(store.project.tracks[1].id);
		store.setPlayhead(4);

		emptyRow.dispatchEvent(pointer('pointerdown', 400));
		expect(store.selectedTrackId).toBe(emptyRow.dataset.trackId);
		expect(store.playhead).toBe(4);

		// A drag over the empty space is a click as well, so the playhead stays
		// where it was.
		window.dispatchEvent(pointer('pointermove', 600));
		expect(store.playhead).toBe(4);
		window.dispatchEvent(pointer('pointerup', 600));
	});
});

describe('timeline clip drags', () => {
	it('trims the end edge by the pointer delta', () => {
		const { store, root } = setup();
		const handle = root.querySelector<HTMLElement>('.timeline-clip .clip-handle-end');
		if (!handle) throw new Error('missing end handle');

		handle.dispatchEvent(pointer('pointerdown', 800));
		window.dispatchEvent(pointer('pointermove', 560));
		expect(firstClip(store).sourceEnd).toBeCloseTo(7);
		window.dispatchEvent(pointer('pointerup', 560));
	});

	it('moves the clip position with its start edge', () => {
		const { store, root } = setup();
		const handle = root.querySelector<HTMLElement>('.timeline-clip .clip-handle-start');
		if (!handle) throw new Error('missing start handle');

		handle.dispatchEvent(pointer('pointerdown', 0));
		window.dispatchEvent(pointer('pointermove', 160));
		const clip = firstClip(store);
		expect(clip.start).toBe(2);
		expect(clip.sourceStart).toBe(2);
		window.dispatchEvent(pointer('pointerup', 160));
	});

	it('moves a clip by dragging its body and cleans the drag listeners up', () => {
		const { store, root } = setup();
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 480));
		expect(firstClip(store).start).toBe(1);
		expect(clipNode.classList.contains('is-dragging')).toBe(true);

		window.dispatchEvent(pointer('pointerup', 480));
		expect(clipNode.classList.contains('is-dragging')).toBe(false);
		window.dispatchEvent(pointer('pointermove', 560));
		expect(firstClip(store).start).toBe(1);
	});

	it('ignores a pointer move below the drag threshold', () => {
		const { store, root } = setup();
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 402));
		expect(firstClip(store).start).toBe(0);
		window.dispatchEvent(pointer('pointerup', 402));
	});

	it('ignores a pointer move below the drag threshold on a trim handle', () => {
		const { store, root } = setup();
		const clipId = firstClip(store).id;
		store.trim(clipId, 'end', 8);
		const handle = root.querySelector<HTMLElement>('.timeline-clip .clip-handle-end');
		if (!handle) throw new Error('missing end handle');
		const sourceEnd = firstClip(store).sourceEnd;
		const historyLength = store.historyStates.length;

		handle.dispatchEvent(pointer('pointerdown', 800));
		window.dispatchEvent(pointer('pointermove', 801));
		window.dispatchEvent(pointer('pointerup', 801));

		expect(firstClip(store).sourceEnd).toBe(sourceEnd);
		expect(store.historyStates.length).toBe(historyLength);
	});

	it('keeps a dragged clip on its own track when the pointer is over another kind', () => {
		const { store, root } = setup();
		const rows = [...root.querySelectorAll<HTMLElement>('.timeline-track')];
		const audioRow = rows[1];
		if (!audioRow) throw new Error('missing audio row');
		// The pointer is over the audio track, which cannot hold a video clip.
		Object.defineProperty(document, 'elementFromPoint', { value: () => audioRow, configurable: true });
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 480));
		// The clip cannot go to the track under the pointer, but it keeps
		// following the pointer on the track it came from.
		expect(firstClip(store).start).toBe(1);
		window.dispatchEvent(pointer('pointerup', 480));
	});

	it('keeps a dragged clip on its own track when the pointer is over a locked track', () => {
		const { store, root } = setup();
		const clipId = firstClip(store).id;
		store.addTrack('video');
		const rows = [...root.querySelectorAll<HTMLElement>('.timeline-track')];
		const lockedRow = rows[0];
		if (!lockedRow) throw new Error('missing track row');
		store.setTrackLocked(lockedRow.dataset.trackId ?? '', true);
		Object.defineProperty(document, 'elementFromPoint', { value: () => lockedRow, configurable: true });
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 480));
		const clip = store.project.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
		expect(clip?.start).toBe(1);
		window.dispatchEvent(pointer('pointerup', 480));
	});

	it('keeps a dragged clip on its own track when the pointer is over a hidden track', () => {
		const { store, root } = setup();
		const clipId = firstClip(store).id;
		store.addTrack('video');
		const rows = [...root.querySelectorAll<HTMLElement>('.timeline-track')];
		const hiddenRow = rows[0];
		if (!hiddenRow) throw new Error('missing track row');
		store.setTrackEnabled(hiddenRow.dataset.trackId ?? '', false);
		Object.defineProperty(document, 'elementFromPoint', { value: () => hiddenRow, configurable: true });
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 480));
		// A hidden track is skipped by the preview and by the export, so a clip
		// on one would be in the project without ever being seen. The clip keeps
		// following the pointer on the track it came from.
		const clip = store.project.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
		expect(clip?.start).toBe(1);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		window.dispatchEvent(pointer('pointerup', 480));
	});

	it('moves a clip along its own hidden track when the pointer stays on it', () => {
		const { store, root } = setup();
		const clipId = firstClip(store).id;
		const row = root.querySelector<HTMLElement>('.timeline-track');
		if (!row) throw new Error('missing track row');
		store.setTrackEnabled(row.dataset.trackId ?? '', false);
		Object.defineProperty(document, 'elementFromPoint', { value: () => row, configurable: true });
		const clipNode = root.querySelector<HTMLElement>('.timeline-clip');
		if (!clipNode) throw new Error('missing clip');

		clipNode.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 480));
		// The clip already belongs to the hidden track, so moving it there does
		// not make it any less visible than it already is.
		const clip = store.project.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
		expect(clip?.start).toBe(1);
		window.dispatchEvent(pointer('pointerup', 480));
	});

	it('keeps the scroll still while a trim runs away from the playhead', () => {
		const { store, root, scroll } = setup();
		// The playhead sits inside the clip, so the trim does not move it and
		// the view has no reason to scroll back.
		store.setPlayhead(5);
		scroll.scrollLeft = 0;
		const handle = root.querySelector<HTMLElement>('.timeline-clip .clip-handle-end');
		if (!handle) throw new Error('missing end handle');

		handle.dispatchEvent(pointer('pointerdown', 800));
		window.dispatchEvent(pointer('pointermove', 700));
		expect(scroll.scrollLeft).toBe(0);
		expect(firstClip(store).sourceEnd).toBeCloseTo(8.75);
		window.dispatchEvent(pointer('pointerup', 700));
	});
});

describe('timeline toolbar and track controls', () => {
	it('enables the split button when the playhead is inside a clip', () => {
		const { store, root } = setup();
		const split = root.querySelector<HTMLButtonElement>('[data-action="split"]');
		if (!split) throw new Error('missing split button');
		expect(split.disabled).toBe(true);
		store.setPlayhead(5);
		expect(split.disabled).toBe(false);
		split.click();
		expect(store.project.tracks[0].clips).toHaveLength(2);
	});

	it('zooms, scrolls the playhead into view, and fits the project', () => {
		const { store, root, scroll } = setup();
		root.querySelector<HTMLElement>('[data-action="zoom-in"]')?.click();
		expect(store.zoom).toBe(120);
		root.querySelector<HTMLElement>('[data-action="zoom-out"]')?.click();
		expect(store.zoom).toBe(80);

		store.setPlayhead(10);
		expect(scroll.scrollLeft).toBeGreaterThan(0);
		root.querySelector<HTMLElement>('[data-action="zoom-fit"]')?.click();
		expect(store.zoom).toBeCloseTo((400 - 24) / 10);
	});

	it('toggles a track between visible and locked', () => {
		const { store, root } = setup();
		root.querySelector<HTMLElement>('.track-header [data-action="toggle-track"]')?.click();
		expect(store.project.tracks[0].enabled).toBe(false);
		root.querySelector<HTMLElement>('.track-header [data-action="lock-track"]')?.click();
		expect(store.project.tracks[0].locked).toBe(true);
	});

	it('does not offer to delete a locked track', async () => {
		const { store, root } = setup();
		root.querySelector<HTMLElement>('.track-header [data-action="lock-track"]')?.click();
		expect(store.project.tracks[0].locked).toBe(true);

		// The store refuses to delete a locked track, so the header cannot
		// offer a dialog whose confirmation would silently do nothing.
		const remove = root.querySelectorAll<HTMLButtonElement>('[data-action="delete-track"]')[0];
		expect(remove.disabled).toBe(true);
		remove.click();
		await flushMicrotasks(8);
		expect(confirmMock).not.toHaveBeenCalled();
		expect(store.project.tracks).toHaveLength(2);
	});

	it('removes a track once the confirmation is given', async () => {
		const { store, root } = setup();
		root.querySelector<HTMLElement>('[data-action="delete-track"]')?.click();
		await waitFor(() => expect(store.project.tracks).toHaveLength(1));
	});

	it('keeps the track when the confirmation is declined', async () => {
		confirmMock.mockResolvedValue(false);
		const { store, root } = setup();
		root.querySelector<HTMLElement>('[data-action="delete-track"]')?.click();
		await flushMicrotasks(8);
		expect(store.project.tracks).toHaveLength(2);
	});

	it('opens the volume popup on its button and closes it on an outside press', () => {
		const { root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const popup = header.querySelector<HTMLElement>('.track-volume-popup');
		const button = header.querySelector<HTMLElement>('[data-action="track-volume"]');
		if (!popup || !button) throw new Error('missing volume controls');

		expect(popup.hidden).toBe(true);
		button.click();
		expect(popup.hidden).toBe(false);
		document.body.dispatchEvent(pointer('pointerdown', 0));
		expect(popup.hidden).toBe(true);
	});

	it('sets the track volume from the popup slider', () => {
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const input = header.querySelector<HTMLInputElement>('.track-volume-popup input');
		if (!input) throw new Error('missing volume input');

		input.value = '50';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		expect(store.project.tracks[1].volume).toBe(0.5);
	});

	it('keeps a keyboard adjustment of the track volume in one undo step', () => {
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const input = header.querySelector<HTMLInputElement>('.track-volume-popup input');
		if (!input) throw new Error('missing volume input');
		const before = store.historyStates.length;

		// A keyboard step fires the input event without a pointer event, so
		// the whole adjustment has to be one undo step.
		input.value = '50';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.value = '40';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		expect(store.project.tracks[1].volume).toBe(0.4);
		expect(store.historyStates.length).toBe(before + 1);

		store.undo();
		expect(store.project.tracks[1].volume).toBe(1);
	});

	it('ends a keyboard volume adjustment before the next trim starts', () => {
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const input = header.querySelector<HTMLInputElement>('.track-volume-popup input');
		if (!input) throw new Error('missing volume input');

		input.value = '50';
		input.dispatchEvent(new Event('input', { bubbles: true }));

		const clip = root.querySelector<HTMLElement>('.timeline-track .timeline-clip');
		const handle = clip?.querySelector<HTMLElement>('.clip-handle-end');
		if (!handle) throw new Error('missing clip handle');
		handle.dispatchEvent(pointer('pointerdown', 400));
		window.dispatchEvent(pointer('pointermove', 320));
		window.dispatchEvent(pointer('pointerup', 320));

		const videoClip = store.project.tracks[0].clips[0];
		expect(videoClip.sourceEnd).toBeLessThan(10);
		store.undo();

		// Undo takes back the trim, not the volume adjustment that started it.
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(10);
		expect(store.project.tracks[1].volume).toBe(0.5);
	});

	it('shows the volume the store holds while the popup is open', () => {
		// A change made elsewhere, like an undo of the volume edit the popup
		// itself made, has to reach the open popup: it is the model the next
		// drag on the slider starts from.
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const input = header.querySelector<HTMLInputElement>('.track-volume-popup input');
		const popup = header.querySelector<HTMLElement>('.track-volume-popup');
		if (!input || !popup) throw new Error('missing volume controls');

		header.querySelector<HTMLElement>('[data-action="track-volume"]')?.click();
		expect(popup.hidden).toBe(false);
		store.setTrackVolume(store.project.tracks[1].id, 0.4);
		expect(input.value).toBe('40');
		expect(header.querySelector<HTMLElement>('.track-volume-value')?.textContent).toBe('40%');
	});

	it('drops the slider release listeners when the interaction ends', () => {
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[1];
		const input = header.querySelector<HTMLInputElement>('.track-volume-popup input');
		if (!input) throw new Error('missing volume input');

		const added: string[] = [];
		const removed: string[] = [];
		const realAdd = window.addEventListener.bind(window);
		const realRemove = window.removeEventListener.bind(window);
		const addSpy = vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
			added.push(type);
			realAdd(type, listener as EventListener, options);
		});
		const removeSpy = vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
			removed.push(type);
			realRemove(type, listener as EventListener, options);
		});

		// The release is watched on the window, so leaving the slider behind has
		// to drop the watch with it.
		input.dispatchEvent(pointer('pointerdown', 0));
		const addedUp = added.filter((type) => type === 'pointerup').length;
		input.dispatchEvent(new Event('blur'));
		const removedUp = removed.filter((type) => type === 'pointerup').length;
		addSpy.mockRestore();
		removeSpy.mockRestore();

		expect(addedUp).toBe(1);
		expect(removedUp).toBe(1);
		expect(store.project.tracks[1].volume).toBe(1);
	});

	it('keeps the icon node of a button a re-render does not touch', () => {		// Swapping the children of a button that stays in place throws away the
		// icon and anything inside it, so every re-render allocates a new tree
		// per track and restarts whatever the icon animates.
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[0];
		const lock = header.querySelector<HTMLButtonElement>('.track-lock');
		if (!lock) throw new Error('missing lock button');

		const icon = lock.firstElementChild;
		// A project edit re-renders the track headers without touching the lock.
		store.setTrackLocked(store.project.tracks[1].id, false);
		store.setTrackEnabled(store.project.tracks[1].id, false);
		expect(lock.firstElementChild).toBe(icon);
	});

	it('replaces the icon when the lock state does change', () => {
		const { store, root } = setup();
		const header = root.querySelectorAll<HTMLElement>('.track-header')[0];
		const lock = header.querySelector<HTMLButtonElement>('.track-lock');
		if (!lock) throw new Error('missing lock button');

		store.setTrackLocked(store.project.tracks[0].id, true);
		expect(lock.dataset.icon).toBe('lock');
		store.setTrackLocked(store.project.tracks[0].id, false);
		expect(lock.dataset.icon).toBe('unlock');
	});
});
