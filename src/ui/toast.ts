import { element } from './dom';

const VISIBLE_MS = 5000;
const FADE_MS = 300;

let container: HTMLElement | null = null;

export function showToast(message: string, kind: 'info' | 'error' = 'info'): void {
	if (!container) {
		container = element('div', 'toast-container');
		document.body.append(container);
	}
	const toast = element('div', `toast toast-${kind}`, message);
	container.append(toast);
	requestAnimationFrame(() => toast.classList.add('is-visible'));
	setTimeout(() => {
		toast.classList.remove('is-visible');
		setTimeout(() => toast.remove(), FADE_MS);
	}, VISIBLE_MS);
}
