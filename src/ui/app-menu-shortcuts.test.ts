// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startApp } from './app';
import { EditorStore } from './store';

const roots: HTMLElement[] = [];

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		}
	);
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});

afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
	document.querySelectorAll('dialog').forEach((node) => node.remove());
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function mountApp(): HTMLElement {
	const root = document.createElement('div');
	document.body.append(root);
	roots.push(root);
	startApp(root);
	return root;
}

describe('app shortcuts with an open menu', () => {
	it('keeps editor shortcuts away from the editor', () => {
		const setEditMode = vi.spyOn(EditorStore.prototype, 'setEditMode');
		const split = vi.spyOn(EditorStore.prototype, 'splitAtPlayhead');
		const deleteSelected = vi.spyOn(EditorStore.prototype, 'deleteSelected');
		const root = mountApp();
		const button = root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-button');
		const dropdown = root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-dropdown');
		if (!button || !dropdown) throw new Error('missing menu');
		button.click();
		expect(dropdown.hidden).toBe(false);

		// An open dropdown owns the keyboard: these commands must not act on
		// the timeline, and Escape must only close the dropdown rather than
		// finishing the edit session behind it.
		for (const key of ['s', 'Delete', 'Escape']) {
			document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
		}

		expect(dropdown.hidden).toBe(true);
		expect(split).not.toHaveBeenCalled();
		expect(deleteSelected).not.toHaveBeenCalled();
		expect(setEditMode).not.toHaveBeenCalled();
	});

	it('still finishes an edit session with Escape when no menu is open', () => {
		const setEditMode = vi.spyOn(EditorStore.prototype, 'setEditMode');
		mountApp();

		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

		expect(setEditMode).toHaveBeenCalledWith('none');
	});
});
