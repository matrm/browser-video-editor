import { describe, expect, it } from 'vitest';
import { assertDialogActions } from './confirm-dialog';

describe('dialog actions', () => {
	it('rejects a dialog without a way to decline or cancel', () => {
		expect(() => assertDialogActions([{ value: 'confirm', label: 'Delete' }])).toThrow(/not the confirm button/);
	});

	it('rejects actions without a label', () => {
		expect(() =>
			assertDialogActions([
				{ value: 'cancel', label: '  ' },
				{ value: 'confirm', label: 'Delete' }
			])
		).toThrow(/needs a label/);
	});

	it('accepts dialogs with a cancel or decline action', () => {
		expect(() =>
			assertDialogActions([
				{ value: 'cancel', label: 'Cancel' },
				{ value: 'confirm', label: 'Delete' }
			])
		).not.toThrow();
		expect(() =>
			assertDialogActions([
				{ value: 'cancel', label: 'Cancel' },
				{ value: 'decline', label: 'Keep resolution' },
				{ value: 'confirm', label: 'Raise resolution' }
			])
		).not.toThrow();
	});
});
