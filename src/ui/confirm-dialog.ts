import { element } from './dom';

export type ConfirmDialogResult = 'confirm' | 'decline' | 'cancel';

export type DialogTone = 'secondary' | 'primary' | 'danger';

export interface ConfirmDialogOptions {
	/** Text of the button that confirms the action. */
	confirmLabel?: string;
	/** Text of the cancel button. */
	cancelLabel?: string;
	/** Style of the confirm button. */
	tone?: 'danger' | 'primary';
}

export interface ChoiceDialogOptions extends ConfirmDialogOptions {
	/** Text of the middle button that declines the action without cancelling it. */
	declineLabel: string;
	/** Style of the decline button. */
	declineTone?: DialogTone;
}

interface DialogButton extends DialogAction {
	tone: DialogTone;
}

export interface DialogAction {
	value: ConfirmDialogResult;
	label: string;
}

/** Throws when a dialog would have no label, or no way to decline or cancel. */
export function assertDialogActions(actions: readonly DialogAction[]): void {
	if (!actions.some((action) => action.value !== 'confirm')) {
		throw new Error('A dialog needs an action that is not the confirm button.');
	}
	if (actions.some((action) => action.label.trim().length === 0)) {
		throw new Error('Every dialog action needs a label.');
	}
}

/**
 * Shows a modal confirmation dialog. The cancel button is always present, so
 * the dialog can never trap the user. Resolves true only when confirmed;
 * cancelling or pressing the escape key resolves false.
 */
export function confirmDialog(message: string, options: ConfirmDialogOptions = {}): Promise<boolean> {
	return showDialog(message, [
		{ value: 'cancel', label: options.cancelLabel ?? 'Cancel', tone: 'secondary' },
		{ value: 'confirm', label: options.confirmLabel ?? 'Delete', tone: options.tone ?? 'danger' }
	]).then((result) => result === 'confirm');
}

/**
 * Shows a modal dialog with confirm, decline, and cancel actions. Used when
 * declining (keeping the current state) differs from cancelling the action
 * that opened the dialog. The decline and cancel buttons are always there.
 */
export function choiceDialog(message: string, options: ChoiceDialogOptions): Promise<ConfirmDialogResult> {
	return showDialog(message, [
		{ value: 'cancel', label: options.cancelLabel ?? 'Cancel', tone: 'secondary' },
		{ value: 'decline', label: options.declineLabel, tone: options.declineTone ?? 'secondary' },
		{ value: 'confirm', label: options.confirmLabel ?? 'Delete', tone: options.tone ?? 'danger' }
	]);
}

function showDialog(message: string, buttons: DialogButton[]): Promise<ConfirmDialogResult> {
	assertDialogActions(buttons);

	const dialog = document.createElement('dialog');
	dialog.className = 'confirm-dialog';
	const form = element('form', 'confirm-form');
	form.method = 'dialog';
	const footer = element('footer', 'confirm-actions');
	for (const button of buttons) {
		const node = element('button', button.tone, button.label);
		node.type = 'submit';
		node.value = button.value;
		footer.append(node);
	}
	form.append(element('p', 'confirm-message', message), footer);
	dialog.append(form);
	document.body.append(dialog);
	return new Promise((resolve) => {
		dialog.addEventListener('close', () => {
			const value = dialog.returnValue;
			resolve(isResult(value) ? value : 'cancel');
			dialog.remove();
		});
		dialog.showModal();
	});
}

function isResult(value: string): value is ConfirmDialogResult {
	return value === 'confirm' || value === 'decline' || value === 'cancel';
}
