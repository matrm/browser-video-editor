// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestEffectColor } from './color-dialog';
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
	const found = document.querySelector<HTMLDialogElement>('dialog.color-dialog');
	if (!found) throw new Error('missing color dialog');
	return found;
}

describe('generated clip color dialog', () => {
	it('opens a solid color at black and returns the chosen color', async () => {
		const pending = requestEffectColor('solid');
		const color = dialog().querySelector<HTMLInputElement>('.effect-color');
		expect(color?.value).toBe('#000000');
		expect(document.activeElement).toBe(color);

		if (!color) throw new Error('missing color field');
		color.value = '#2A6FDB';
		dialog().querySelector<HTMLElement>('[data-action="confirm"]')?.click();

		await expect(pending).resolves.toBe('#2a6fdb');
		expect(document.querySelector('dialog.color-dialog')).toBeNull();
	});

	it('opens a waveform color at white', async () => {
		const pending = requestEffectColor('waveform');
		const color = dialog().querySelector<HTMLInputElement>('.effect-color');
		expect(color?.value).toBe('#ffffff');
		dialog().querySelector<HTMLElement>('[data-action="confirm"]')?.click();

		await expect(pending).resolves.toBe('#ffffff');
	});

	it('confirms the color when the form is submitted', async () => {
		const pending = requestEffectColor('solid');
		const color = dialog().querySelector<HTMLInputElement>('.effect-color');
		if (!color) throw new Error('missing color field');
		color.value = '#2A6FDB';

		// The enter key in the colour field submits the form, which closes it,
		// so the submit has to confirm the colour rather than cancel it.
		dialog().querySelector<HTMLFormElement>('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await flushMicrotasks();

		expect(document.querySelector('dialog.color-dialog')).toBeNull();
		await expect(pending).resolves.toBe('#2a6fdb');
	});

	it('returns null when cancelled', async () => {
		const pending = requestEffectColor('solid');
		dialog().querySelector<HTMLElement>('[data-action="cancel"]')?.click();

		await expect(pending).resolves.toBeNull();
		expect(document.querySelector('dialog.color-dialog')).toBeNull();
	});
});
