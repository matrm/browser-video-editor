// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { choiceDialog, confirmDialog } from './confirm-dialog';

beforeEach(() => {
	// jsdom has the element but not the modal methods, so the browser's
	// show and close are filled in here, including the close event the dialogs
	// resolve on.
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
});

function currentDialog(): HTMLDialogElement {
	const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog');
	if (!dialog) throw new Error('missing dialog');
	return dialog;
}

function buttonLabels(dialog: HTMLDialogElement): (string | null)[] {
	return [...dialog.querySelectorAll('button')].map((node) => node.textContent);
}

describe('confirm dialog', () => {
	it('shows the message and resolves true on confirm', async () => {
		const pending = confirmDialog('Delete this clip?');
		const dialog = currentDialog();
		expect(dialog.open).toBe(true);
		expect(dialog.querySelector('.confirm-message')?.textContent).toBe('Delete this clip?');
		expect(buttonLabels(dialog)).toEqual(['Cancel', 'Delete']);
		expect([...dialog.querySelectorAll('button')].map((node) => node.value)).toEqual(['cancel', 'confirm']);

		dialog.returnValue = 'confirm';
		dialog.close();
		await expect(pending).resolves.toBe(true);
		expect(document.querySelector('dialog.confirm-dialog')).toBeNull();
	});

	it('resolves false on cancel or an unknown value', async () => {
		const cancelled = confirmDialog('Delete this?');
		currentDialog().returnValue = 'cancel';
		currentDialog().close();
		await expect(cancelled).resolves.toBe(false);

		const unknown = confirmDialog('Delete this?');
		currentDialog().returnValue = 'something-else';
		currentDialog().close();
		await expect(unknown).resolves.toBe(false);
	});

	it('uses custom labels and the primary tone', () => {
		void confirmDialog('Overwrite the file?', { confirmLabel: 'Overwrite', cancelLabel: 'Keep', tone: 'primary' });
		const dialog = currentDialog();
		expect(buttonLabels(dialog)).toEqual(['Keep', 'Overwrite']);
		const confirm = dialog.querySelector<HTMLButtonElement>('button[value="confirm"]');
		expect(confirm?.classList.contains('primary')).toBe(true);
	});

	it('resolves a choice dialog with its three actions', async () => {
		const pending = choiceDialog('Lower the resolution?', { confirmLabel: 'Lower', declineLabel: 'Keep' });
		const dialog = currentDialog();
		expect(buttonLabels(dialog)).toEqual(['Cancel', 'Keep', 'Lower']);

		dialog.returnValue = 'decline';
		dialog.close();
		await expect(pending).resolves.toBe('decline');
	});
});
