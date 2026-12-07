// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { CropRect } from '../core/types';
import { CropOverlay, type CropOverlayView } from './crop-overlay';

const roots: HTMLElement[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
});

function pointer(type: string, clientX: number, clientY: number, button = 0): MouseEvent {
	return new MouseEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true });
}

function setup(overrides: Partial<CropOverlayView> = {}) {
	const container = document.createElement('div');
	document.body.append(container);
	roots.push(container);
	const overlay = new CropOverlay(container);
	const changes: CropRect[] = [];
	let starts = 0;
	let ends = 0;
	const view: CropOverlayView = {
		rect: { x: 10, y: 10, width: 100, height: 80 },
		bounds: { width: 200, height: 160 },
		transform: { offsetX: 0, offsetY: 0, scale: 1 },
		originX: 0,
		originY: 0,
		interactive: true,
		masked: true,
		shiftAspectRatio: null,
		onChange: (rect) => changes.push(rect),
		onDragStart: () => {
			starts += 1;
		},
		onDragEnd: () => {
			ends += 1;
		},
		...overrides
	};
	overlay.show(view);
	const root = container.querySelector<HTMLElement>('.crop-overlay');
	if (!root) throw new Error('missing overlay');
	return { overlay, view, root, changes, starts: () => starts, ends: () => ends };
}

describe('crop overlay view', () => {
	it('shows and hides its shape', () => {
		const { overlay, root } = setup();
		expect(root.hidden).toBe(false);
		expect(root.classList.contains('is-interactive')).toBe(true);
		expect(root.classList.contains('is-masked')).toBe(true);
		overlay.hide();
		expect(root.hidden).toBe(true);
	});

	it('lays the area and box out with the view transform', () => {
		const { root } = setup({ transform: { offsetX: 30, offsetY: 40, scale: 2 } });
		const area = root.querySelector<HTMLElement>('.crop-area');
		const box = root.querySelector<HTMLElement>('.crop-box');
		expect(area?.style.left).toBe('30px');
		expect(area?.style.top).toBe('40px');
		expect(area?.style.width).toBe('400px');
		expect(area?.style.height).toBe('320px');
		expect(box?.style.left).toBe('20px');
		expect(box?.style.top).toBe('20px');
		expect(box?.style.width).toBe('200px');
		expect(box?.style.height).toBe('160px');
	});

	it('resizes from a corner handle', () => {
		const { root, changes, starts, ends } = setup();
		const handle = root.querySelector<HTMLElement>('.crop-handle-se');
		if (!handle) throw new Error('missing handle');

		handle.dispatchEvent(pointer('pointerdown', 110, 90));
		expect(starts()).toBe(1);
		root.dispatchEvent(pointer('pointermove', 150, 130));
		expect(changes.at(-1)).toEqual({ x: 10, y: 10, width: 140, height: 120 });
		root.dispatchEvent(pointer('pointerup', 150, 130));
		expect(ends()).toBe(1);
	});

	it('moves the box from its body and keeps it inside the bounds', () => {
		const { root, changes } = setup();
		const box = root.querySelector<HTMLElement>('.crop-box');
		if (!box) throw new Error('missing box');

		box.dispatchEvent(pointer('pointerdown', 60, 50));
		root.dispatchEvent(pointer('pointermove', 40, 30));
		expect(changes.at(-1)).toEqual({ x: 0, y: 0, width: 100, height: 80 });

		root.dispatchEvent(pointer('pointermove', 500, 500));
		expect(changes.at(-1)).toEqual({ x: 100, y: 80, width: 100, height: 80 });
	});

	it('draws a new box when the drag starts on empty area', () => {
		const { root, changes } = setup();
		const area = root.querySelector<HTMLElement>('.crop-area');
		if (!area) throw new Error('missing area');

		area.dispatchEvent(pointer('pointerdown', 150, 120));
		root.dispatchEvent(pointer('pointermove', 180, 140));
		expect(changes.at(-1)).toEqual({ x: 150, y: 120, width: 30, height: 20 });
	});

	it('ignores a right button and a non interactive view', () => {
		const { root, changes, starts } = setup();
		const box = root.querySelector<HTMLElement>('.crop-box');
		if (!box) throw new Error('missing box');
		box.dispatchEvent(pointer('pointerdown', 60, 50, 2));
		expect(starts()).toBe(0);

		const second = setup({ interactive: false });
		second.root.querySelector<HTMLElement>('.crop-box')?.dispatchEvent(pointer('pointerdown', 60, 50));
		expect(second.starts()).toBe(0);
		expect(changes).toHaveLength(0);
	});

	it('ends a drag that is live when the overlay hides', () => {
		const { overlay, root, ends } = setup();
		root.querySelector<HTMLElement>('.crop-handle-se')?.dispatchEvent(pointer('pointerdown', 110, 90));
		overlay.hide();
		expect(ends()).toBe(1);
	});

	it('re-applies the drag for a pointer position after a view change', () => {
		const { overlay, root, changes } = setup();
		root.querySelector<HTMLElement>('.crop-handle-e')?.dispatchEvent(pointer('pointerdown', 110, 50));
		overlay.updateDrag(160, 50);
		expect(changes.at(-1)).toEqual({ x: 10, y: 10, width: 150, height: 80 });
	});

	it('anchors a corner drag at the opposite corner', () => {
		const { overlay, root } = setup();
		root.querySelector<HTMLElement>('.crop-handle-se')?.dispatchEvent(pointer('pointerdown', 110, 90));
		const anchor = overlay.dragAnchor();
		expect(anchor?.x).toBe(10);
		expect(anchor?.y).toBe(10);
	});

	it('has no anchor for a move drag', () => {
		const { overlay, root } = setup();
		root.querySelector<HTMLElement>('.crop-box')?.dispatchEvent(pointer('pointerdown', 60, 50));
		expect(overlay.dragAnchor()).toBeNull();
	});
});
