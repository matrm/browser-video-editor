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

describe('app keyboard commands', () => {
	it('acts once when a command key auto-repeats', () => {
		const togglePlay = vi.spyOn(EditorStore.prototype, 'togglePlay');
		const split = vi.spyOn(EditorStore.prototype, 'splitAtPlayhead');
		const root = document.createElement('div');
		document.body.append(root);
		roots.push(root);
		startApp(root);

		// Holding a key sends a repeating keydown after the first one. A toggle
		// or a split must act once per press, not once per repeat.
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, repeat: true }));
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, repeat: true }));

		expect(togglePlay).toHaveBeenCalledOnce();
		expect(split).toHaveBeenCalledOnce();
	});

	it('lets a focused button handle Space', () => {
		const togglePlay = vi.spyOn(EditorStore.prototype, 'togglePlay');
		const root = document.createElement('div');
		document.body.append(root);
		roots.push(root);
		startApp(root);
		const addMedia = root.querySelector<HTMLElement>('.media-header [data-action="add-media"]');
		if (!addMedia) throw new Error('missing add media button');
		addMedia.focus();

		const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
		addMedia.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
		expect(togglePlay).not.toHaveBeenCalled();
	});

	it('keeps the other shortcuts while a button has focus', () => {
		const root = document.createElement('div');
		document.body.append(root);
		roots.push(root);
		startApp(root);
		root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="add-video-track"]')?.click();
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(2);

		const fit = root.querySelector<HTMLElement>('[data-action="zoom-fit"]');
		if (!fit) throw new Error('missing fit button');
		fit.focus();

		const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
		fit.dispatchEvent(event);

		expect(root.querySelectorAll('.timeline-track')).toHaveLength(1);
		expect(event.defaultPrevented).toBe(true);
	});
});
