// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showToast } from './toast';

const frames: FrameRequestCallback[] = [];

beforeEach(() => {
	vi.useFakeTimers();
	frames.length = 0;
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		frames.push(callback);
		return frames.length;
	});
});

afterEach(() => {
	document.querySelectorAll('.toast').forEach((node) => node.remove());
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function toasts(): HTMLElement[] {
	return [...document.querySelectorAll<HTMLElement>('.toast')];
}

describe('toasts', () => {
	it('shows a message and fades it out after its time', () => {
		showToast('Saved');
		const toast = toasts().at(-1);
		expect(toast?.textContent).toBe('Saved');
		expect(toast?.classList.contains('toast-info')).toBe(true);

		frames.shift()?.(0);
		expect(toast?.classList.contains('is-visible')).toBe(true);

		vi.advanceTimersByTime(5000);
		expect(toast?.classList.contains('is-visible')).toBe(false);
		vi.advanceTimersByTime(300);
		expect(toasts().includes(toast!)).toBe(false);
	});

	it('marks errors and stacks messages in one container', () => {
		showToast('One');
		showToast('Two', 'error');
		const [first, second] = toasts();
		expect(first.textContent).toBe('One');
		expect(second.textContent).toBe('Two');
		expect(second.classList.contains('toast-error')).toBe(true);
		expect(first.parentElement).toBe(second.parentElement);
	});
});
