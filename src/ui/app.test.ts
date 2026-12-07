// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushMicrotasks } from '../test-helpers';
import { startApp } from './app';

const roots: HTMLElement[] = [];

function boot(): HTMLElement {
	const root = document.createElement('div');
	document.body.append(root);
	roots.push(root);
	startApp(root);
	return root;
}

function lastToast(): HTMLElement | undefined {
	return [...document.querySelectorAll<HTMLElement>('.toast')].at(-1);
}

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
	document.querySelectorAll('.toast').forEach((node) => node.remove());
	document.querySelectorAll('dialog').forEach((node) => node.remove());
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('app boot', () => {
	it('wires the header, media panel, preview, timeline and inspector', () => {
		const root = boot();
		expect(root.querySelector('.app-header .menu[data-menu="file"]')).not.toBeNull();
		expect(root.querySelector('.media-panel .media-list')).not.toBeNull();
		expect(root.querySelector('.preview-panel .preview-stage')).not.toBeNull();
		expect(root.querySelector('.timeline .timeline-toolbar')).not.toBeNull();
		expect(root.querySelectorAll('.inspector .inspector-section')).toHaveLength(3);
		expect(root.querySelector<HTMLInputElement>('.file-input')?.multiple).toBe(true);
	});

	it('shows the drag state while files are dragged over the app', () => {
		const root = boot();
		root.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
		expect(root.classList.contains('is-dragging')).toBe(true);
		root.dispatchEvent(new Event('dragleave'));
		expect(root.classList.contains('is-dragging')).toBe(false);
	});

	it('reports an unsupported dropped file instead of importing it', () => {
		const root = boot();
		const drop = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([], 'notes.txt')] } });
		root.dispatchEvent(drop);
		expect(lastToast()?.textContent).toContain('notes.txt is not a supported video, audio, or image file.');
		expect(root.querySelectorAll('.media-row')).toHaveLength(0);
	});

	it('handles a dropped file on a dialog instead of letting the browser navigate', () => {
		boot();
		const dialog = document.createElement('dialog');
		document.body.append(dialog);
		const drop = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([], 'notes.txt')] } });

		dialog.dispatchEvent(drop);

		expect(drop.defaultPrevented).toBe(true);
		expect(lastToast()?.textContent).toContain('notes.txt is not a supported video, audio, or image file.');
	});

	it('opens the file picker from the empty preview', () => {
		const root = boot();
		const fileInput = root.querySelector<HTMLInputElement>('.file-input');
		if (!fileInput) throw new Error('missing file input');
		const click = vi.spyOn(fileInput, 'click');
		root.querySelector<HTMLElement>('.preview-empty [data-action="add"]')?.click();
		expect(click).toHaveBeenCalledOnce();
	});

	it('adds a track through the file menu and offers to undo it', () => {
		const root = boot();
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(1);
		root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="add-video-track"]')?.click();
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(2);
		expect(root.querySelector<HTMLButtonElement>('[data-action="undo"]')?.disabled).toBe(false);
	});

	it('asks for a project resolution after choosing a waveform color without a frame', async () => {
		const root = boot();
		root.querySelector<HTMLElement>('.menu[data-menu="add"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="add-waveform-effect"]')?.click();
		const color = document.querySelector<HTMLInputElement>('dialog.color-dialog .effect-color');
		expect(color?.value).toBe('#ffffff');
		document.querySelector<HTMLElement>('dialog.color-dialog [data-action="confirm"]')?.click();
		await flushMicrotasks(4);

		expect(document.querySelector('dialog.resolution-dialog')).not.toBeNull();
		expect(root.querySelectorAll('.timeline-clip')).toHaveLength(0);
	});

	it('opens the solid color picker at black', () => {
		const root = boot();
		root.querySelector<HTMLElement>('.menu[data-menu="add"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="add-solid-effect"]')?.click();

		const color = document.querySelector<HTMLInputElement>('dialog.color-dialog .effect-color');
		expect(color?.value).toBe('#000000');
		expect(root.querySelectorAll('.timeline-clip')).toHaveLength(0);
	});

	it('undoes and redoes through the keyboard, but not from a text field', () => {
		const root = boot();
		root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="add-video-track"]')?.click();
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(2);

		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(1);

		document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(2);

		const field = document.createElement('input');
		document.body.append(field);
		field.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
		expect(root.querySelectorAll('.timeline-track')).toHaveLength(2);
		field.remove();
	});

	it('refuses to open the export dialog for an empty project', () => {
		const root = boot();
		root.querySelector<HTMLElement>('.menu[data-menu="file"] .menu-button')?.click();
		root.querySelector<HTMLElement>('[data-action="export"]')?.click();
		expect(lastToast()?.textContent).toContain('Add media and clips before exporting.');
		expect(document.querySelector('dialog.export-dialog')).not.toBeNull();
	});
});
