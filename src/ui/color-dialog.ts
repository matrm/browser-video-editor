import { DEFAULT_SOLID_COLOR, DEFAULT_WAVEFORM_COLOR, normalizeHexColor } from '../core/color';
import type { VisualEffectKind } from '../core/types';
import { requireElement } from './dom';

/**
 * Asks for the color of a generated clip. Resolves null when the dialog is
 * cancelled, so the clip is not added.
 */
export function requestEffectColor(kind: VisualEffectKind): Promise<string | null> {
	const solid = kind === 'solid';
	const defaultColor = solid ? DEFAULT_SOLID_COLOR : DEFAULT_WAVEFORM_COLOR;
	const title = solid ? 'Solid color' : 'Audio waveform color';
	const hint = solid
		? 'Choose the color for the generated clip. It draws at the project resolution.'
		: 'Choose the waveform line color. The waveform follows the audio on the enabled tracks.';
	const dialog = document.createElement('dialog');
	dialog.className = 'color-dialog';
	dialog.innerHTML = `
		<form class="export-form" method="dialog">
			<header class="export-header">
				<h2>${title}</h2>
				<button type="button" class="icon" data-action="close" title="Close">x</button>
			</header>
			<p class="hint panel-hint">${hint}</p>
			<label class="field color-field">
				<span>Color</span>
				<input class="effect-color" type="color" value="${defaultColor}" aria-label="Generated clip color">
			</label>
			<footer class="export-actions">
				<button type="button" class="secondary" data-action="cancel">Cancel</button>
				<button type="button" class="primary" data-action="confirm">Add to timeline</button>
			</footer>
		</form>`;
	document.body.append(dialog);
	const color = requireElement<HTMLInputElement>(dialog, '.effect-color');

	return new Promise((resolve) => {
		let settled = false;
		const finish = (value: string | null) => {
			if (settled) return;
			settled = true;
			dialog.close();
			dialog.remove();
			resolve(value);
		};
		color.value = defaultColor;
		dialog.querySelector('[data-action="close"]')?.addEventListener('click', () => finish(null));
		dialog.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(null));
		dialog.querySelector('[data-action="confirm"]')?.addEventListener('click', () =>
			finish(normalizeHexColor(color.value, defaultColor))
		);
		// The enter key in the colour field submits the form, which would close
		// the dialog and cancel it, so the submit confirms the colour instead.
		dialog.querySelector('form')?.addEventListener('submit', (event) => {
			event.preventDefault();
			finish(normalizeHexColor(color.value, defaultColor));
		});
		dialog.addEventListener('close', () => {
			if (settled) return;
			settled = true;
			dialog.remove();
			resolve(null);
		});
		dialog.showModal();
		color.focus();
	});
}
