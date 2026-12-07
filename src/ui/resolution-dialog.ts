import { DEFAULT_PROJECT_HEIGHT, DEFAULT_PROJECT_WIDTH } from '../core/constants';
import type { Size } from '../core/geometry';
import { toEven } from '../core/math';
import { requireElement } from './dom';

/**
 * Asks for the project frame resolution when an effect needs one. Resolves
 * null when the dialog is cancelled, so the effect is not added.
 */
export function requestProjectResolution(): Promise<Size | null> {
	const dialog = document.createElement('dialog');
	dialog.className = 'resolution-dialog';
	dialog.innerHTML = `
		<form class="export-form" method="dialog">
			<header class="export-header">
				<h2>Project resolution</h2>
				<button type="button" class="icon" data-action="close" title="Close">x</button>
			</header>
			<p class="hint panel-hint">This project has no resolution yet. Effects follow the project resolution, so set one before adding the effect.</p>
			<div class="resolution-size">
				<label class="field">
					<span>Width</span>
					<input class="resolution-width" type="number" min="2" step="2" aria-label="Project width">
				</label>
				<label class="field">
					<span>Height</span>
					<input class="resolution-height" type="number" min="2" step="2" aria-label="Project height">
				</label>
			</div>
			<p class="resolution-error hint" hidden></p>
			<footer class="export-actions">
				<button type="button" class="secondary" data-action="cancel">Cancel</button>
				<button type="button" class="primary" data-action="confirm">Set resolution</button>
			</footer>
		</form>`;
	document.body.append(dialog);
	const width = requireElement<HTMLInputElement>(dialog, '.resolution-width');
	const height = requireElement<HTMLInputElement>(dialog, '.resolution-height');
	const error = requireElement<HTMLElement>(dialog, '.resolution-error');
	width.value = String(DEFAULT_PROJECT_WIDTH);
	height.value = String(DEFAULT_PROJECT_HEIGHT);

	return new Promise((resolve) => {
		let settled = false;
		const finish = (size: Size | null) => {
			if (settled) return;
			settled = true;
			dialog.close();
			dialog.remove();
			resolve(size);
		};
		const confirm = () => {
			const nextWidth = Number(width.value);
			const nextHeight = Number(height.value);
			if (!isPositive(nextWidth) || !isPositive(nextHeight)) {
				error.textContent = 'Enter a width and height greater than zero.';
				error.hidden = false;
				width.classList.add('is-invalid');
				height.classList.add('is-invalid');
				return;
			}
			finish({ width: toEven(nextWidth), height: toEven(nextHeight) });
		};
		dialog.querySelector('[data-action="close"]')?.addEventListener('click', () => finish(null));
		dialog.querySelector('[data-action="cancel"]')?.addEventListener('click', () => finish(null));
		dialog.querySelector('[data-action="confirm"]')?.addEventListener('click', confirm);
		// A form with two number fields does not submit on enter, so the size
		// fields confirm directly the way the generated clip color dialog does.
		const onEnter = (event: KeyboardEvent) => {
			if (event.key !== 'Enter') return;
			event.preventDefault();
			confirm();
		};
		width.addEventListener('keydown', onEnter);
		height.addEventListener('keydown', onEnter);
		dialog.addEventListener('close', () => {
			if (settled) return;
			settled = true;
			dialog.remove();
			resolve(null);
		});
		dialog.showModal();
	});
}

function isPositive(value: number): boolean {
	return Number.isFinite(value) && value > 0;
}
