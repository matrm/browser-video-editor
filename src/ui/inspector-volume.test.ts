// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { InspectorView } from './inspector';
import { EditorStore } from './store';

function setup() {
	const store = new EditorStore();
	store.addAssets([testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 })]);
	store.appendAssetClip('asset-2');
	const root = document.createElement('div');
	document.body.append(root);
	new InspectorView(store, root);
	const slider = root.querySelector<HTMLInputElement>('.selection-body input[type="range"]');
	if (!slider) throw new Error('missing volume slider');
	return { store, root, slider };
}

describe('inspector volume slider', () => {
	it('keeps the slider element when a keyboard change lands', () => {
		const { root, slider, store } = setup();
		slider.focus();
		slider.value = '40';
		slider.dispatchEvent(new Event('input', { bubbles: true }));

		expect(store.selectedClip()?.volume).toBe(0.4);
		// A range input fires input for a keyboard step without any pointer
		// event, and rebuilding here would drop the focus mid-adjustment.
		expect(root.querySelector('.selection-body input[type="range"]')).toBe(slider);
	});

	it('takes several keyboard changes in a row', () => {
		const { root, slider, store } = setup();
		slider.focus();
		for (const value of ['40', '70', '55']) {
			slider.value = value;
			slider.dispatchEvent(new Event('input', { bubbles: true }));
		}
		expect(store.selectedClip()?.volume).toBe(0.55);
		expect(root.querySelector('.selection-body input[type="range"]')).toBe(slider);
	});

	it('ends a keyboard adjustment before the next edit starts', () => {
		const { store, slider } = setup();
		slider.focus();
		slider.value = '40';
		slider.dispatchEvent(new Event('input', { bubbles: true }));

		document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
		store.setClipVolume(store.selectedClipId ?? '', 0.7);
		store.undo();

		expect(store.selectedClip()?.volume).toBe(0.4);
	});

	it('keeps the slider element when the next press starts another adjustment', () => {
		const { root, slider } = setup();
		slider.focus();
		slider.value = '40';
		slider.dispatchEvent(new Event('input', { bubbles: true }));

		try {
			slider.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
			expect(root.querySelector('.selection-body input[type="range"]')).toBe(slider);
		} finally {
			window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
		}
	});

	it('removes the release listeners when the slider is left behind', () => {
		const { slider } = setup();
		const addSpy = vi.spyOn(window, 'addEventListener');
		const removeSpy = vi.spyOn(window, 'removeEventListener');
		slider.focus();
		slider.value = '40';
		slider.dispatchEvent(new Event('input', { bubbles: true }));
		const added = addSpy.mock.calls.filter(([type]) => type === 'pointerup' || type === 'pointercancel');
		expect(added).toHaveLength(2);

		// Tabbing away ends the interaction, so nothing has to stay watching
		// the window for a release that will never come.
		slider.blur();
		for (const [type, handler] of added) {
			expect(removeSpy).toHaveBeenCalledWith(type, handler);
		}
	});
});
