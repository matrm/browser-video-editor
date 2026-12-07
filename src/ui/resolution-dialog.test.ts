// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '../core/constants';
import { requestProjectResolution } from './resolution-dialog';
import { flushMicrotasks } from '../test-helpers';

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
	document.querySelectorAll('dialog').forEach((node) => node.remove());
	vi.restoreAllMocks();
});

function dialog(): HTMLDialogElement {
	const found = document.querySelector<HTMLDialogElement>('dialog.resolution-dialog');
	if (!found) throw new Error('missing resolution dialog');
	return found;
}

describe('project resolution dialog', () => {
	it('starts at the default size and returns an even resolution', async () => {
		const pending = requestProjectResolution();
		const root = dialog();
		const width = root.querySelector<HTMLInputElement>('.resolution-width');
		const height = root.querySelector<HTMLInputElement>('.resolution-height');
		expect(width?.value).toBe(String(DEFAULT_PROJECT_WIDTH));
		expect(height?.value).toBe(String(DEFAULT_PROJECT_HEIGHT));

		if (!width || !height) throw new Error('missing resolution fields');
		width.value = '1919';
		height.value = '1079';
		root.querySelector<HTMLElement>('[data-action="confirm"]')?.click();

		await expect(pending).resolves.toEqual({ width: 1918, height: 1078 });
		expect(document.querySelector('dialog.resolution-dialog')).toBeNull();
	});

	it('returns null when cancelled', async () => {
		const pending = requestProjectResolution();
		dialog().querySelector<HTMLElement>('[data-action="cancel"]')?.click();

		await expect(pending).resolves.toBeNull();
		expect(document.querySelector('dialog.resolution-dialog')).toBeNull();
	});

	it('rejects a size that is not positive', async () => {
		const pending = requestProjectResolution();
		const root = dialog();
		const width = root.querySelector<HTMLInputElement>('.resolution-width');
		if (!width) throw new Error('missing width');
		width.value = '0';
		root.querySelector<HTMLElement>('[data-action="confirm"]')?.click();

		expect(root.querySelector('.resolution-error')?.hasAttribute('hidden')).toBe(false);
		expect(document.querySelector('dialog.resolution-dialog')).not.toBeNull();

		root.querySelector<HTMLElement>('[data-action="cancel"]')?.click();
		await expect(pending).resolves.toBeNull();
	});

	it('confirms the resolution when enter is pressed in a size field', async () => {
		const pending = requestProjectResolution();
		const width = dialog().querySelector<HTMLInputElement>('.resolution-width');
		const height = dialog().querySelector<HTMLInputElement>('.resolution-height');
		if (!width || !height) throw new Error('missing resolution fields');
		width.value = '1280';
		height.value = '720';

		// A keyboard user types the size and presses enter to confirm, the same
		// way the generated clip color dialog confirms with the enter key.
		width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		await flushMicrotasks();

		expect(document.querySelector('dialog.resolution-dialog')).toBeNull();
		await expect(pending).resolves.toEqual({ width: 1280, height: 720 });
	});
});
