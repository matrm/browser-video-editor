import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_CROP_SIZE } from '../core/constants';
import type { CropRect } from '../core/types';
import { CropOverlay, applyDrag, resolveShiftRatio, type CropOverlayView } from './crop-overlay';

const bounds = { width: 1920, height: 1080 };

describe('crop drag gestures', () => {
	it('creates a rectangle from the drag anchor', () => {
		const rect = applyDrag(
			{ kind: 'create', origin: { x: 100, y: 200, width: 0, height: 0 }, start: { x: 100, y: 200 } },
			{ x: 400, y: 500 },
			bounds
		);
		expect(rect).toEqual({ x: 100, y: 200, width: 300, height: 300 });
	});

	it('creates a rectangle when dragging up and left', () => {
		const rect = applyDrag(
			{ kind: 'create', origin: { x: 400, y: 500, width: 0, height: 0 }, start: { x: 400, y: 500 } },
			{ x: 200, y: 300 },
			bounds
		);
		expect(rect).toEqual({ x: 200, y: 300, width: 200, height: 200 });
	});

	it('moves the rectangle and clamps it to the frame', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const moved = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: 50, y: 20 }, bounds);
		expect(moved).toEqual({ x: 150, y: 120, width: 200, height: 100 });
		const clamped = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: -500, y: -500 }, bounds);
		expect(clamped).toEqual({ x: 0, y: 0, width: 200, height: 100 });
	});

	it('resizes from a corner keeping the opposite corner fixed', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'nw', origin, start: { x: 0, y: 0 } }, { x: 50, y: 60 }, bounds);
		expect(rect).toEqual({ x: 50, y: 60, width: 250, height: 140 });
	});

	it('enforces a minimum size when resizing', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 100, y: 0 }, bounds);
		expect(rect.width).toBe(16);
		expect(rect.x).toBe(100);
	});

	it('keeps resized rectangles inside the frame', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 5000, y: 5000 }, bounds);
		expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.width);
		expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.height);
	});
});

describe('crop drag gestures with a locked aspect ratio', () => {
	it('resizes corners at the locked ratio', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 500, y: 400 }, bounds, 2);
		expect(rect).toEqual({ x: 100, y: 100, width: 600, height: 300 });
		expect(rect.width / rect.height).toBeCloseTo(2);
	});

	it('centers edge resizes perpendicular to the dragged edge', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 700, y: 999 }, bounds, 2);
		expect(rect).toEqual({ x: 100, y: 0, width: 600, height: 300 });
	});

	it('keeps a west edge drag on the west side when it has not crossed the edge', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'w', origin, start: { x: 0, y: 0 } }, { x: 300, y: 150 }, bounds, 2);
		expect(rect).toEqual({ x: 268, y: 142, width: 32, height: 16 });
	});

	it('keeps a north edge drag on the north side when it has not crossed the edge', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'n', origin, start: { x: 0, y: 0 } }, { x: 200, y: 200 }, bounds, 2);
		expect(rect).toEqual({ x: 184, y: 184, width: 32, height: 16 });
	});

	it('keeps a northwest corner drag anchored when it has not crossed the corner', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'nw', origin, start: { x: 0, y: 0 } }, { x: 300, y: 50 }, bounds, 2);
		expect(rect.x + rect.width).toBe(300);
		expect(rect.y + rect.height).toBe(200);
	});

	it('stops an aspect locked edge at its minimum instead of flipping it', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 50, y: 200 }, bounds, 2);
		expect(rect).toEqual({ x: 100, y: 142, width: 32, height: 16 });
	});

	it('creates rectangles at the locked ratio', () => {
		const rect = applyDrag(
			{ kind: 'create', origin: { x: 100, y: 100, width: 0, height: 0 }, start: { x: 100, y: 100 } },
			{ x: 260, y: 120 },
			bounds,
			2
		);
		expect(rect).toEqual({ x: 100, y: 100, width: 160, height: 80 });
	});

	it('creates rectangles up and left of the anchor at the locked ratio', () => {
		const rect = applyDrag(
			{ kind: 'create', origin: { x: 500, y: 500, width: 0, height: 0 }, start: { x: 500, y: 500 } },
			{ x: 300, y: 400 },
			bounds,
			2
		);
		expect(rect.width / rect.height).toBeCloseTo(2);
		expect(rect.x + rect.width).toBe(500);
		expect(rect.y + rect.height).toBe(500);
	});

	it('keeps the ratio while clamping to the frame', () => {
		const origin = { x: 0, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 1000, y: 1000 }, { width: 300, height: 300 }, 1);
		expect(rect).toEqual({ x: 0, y: 0, width: 300, height: 300 });
	});

	it('enforces a minimum size at the locked ratio', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 101, y: 0 }, bounds, 2);
		expect(rect.width).toBe(32);
		expect(rect.height).toBe(16);
	});
});

describe('edge snapping', () => {
	const snap = { x: [0, 1920], y: [0, 1080], threshold: 10 };

	it('pulls a moved rectangle onto a nearby edge', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: -96, y: 0 }, bounds, null, snap);
		expect(rect).toEqual({ x: 0, y: 100, width: 200, height: 100 });
	});

	it('snaps the trailing edge of a moved rectangle', () => {
		const origin = { x: 1600, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: 114, y: 0 }, bounds, null, snap);
		expect(rect.x + rect.width).toBe(1920);
	});

	it('snaps a dragged edge while resizing', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 1915, y: 0 }, bounds, null, snap);
		expect(rect.x).toBe(100);
		expect(rect.x + rect.width).toBe(1920);
	});

	it('keeps a snapped resize inside the bounds when the line is outside', () => {
		// The clip crop editor snaps to output edges that can lie beyond the
		// clip display, and keeping the width then pushes the box out.
		const origin = { x: 10, y: 0, width: 30, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 1915, y: 50 }, bounds, null, {
			x: [1990],
			y: [],
			threshold: 80
		});
		expect(rect.x).toBeGreaterThanOrEqual(0);
		expect(rect.width).toBeLessThanOrEqual(bounds.width);
		expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.width);
	});

	it('keeps the minimum size when a line pulls a dragged edge inward', () => {
		// A dragged edge that crosses the opposite one is stopped by the minimum
		// size, but the snapped edge is what decides the size afterwards, so the
		// line has to be applied before the minimum rather than after it.
		const origin = { x: 1000, y: 100, width: 200, height: 80 };
		const collapsed = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 1010, y: 100 }, bounds, null, {
			x: [1000],
			y: [],
			threshold: 24
		});
		expect(collapsed.width).toBeGreaterThanOrEqual(16);

		const inverted = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 1010, y: 100 }, bounds, null, {
			x: [996],
			y: [],
			threshold: 24
		});
		expect(inverted.width).toBeGreaterThanOrEqual(16);
		expect(inverted.x).toBe(1000);
	});

	it('keeps the minimum size when a line snaps a drawn box inward', () => {
		// A box is drawn by pressing on the dimmed area, so it meets a snap line
		// when it is made rather than when an existing box is resized.
		const origin = { x: 12, y: 12, width: 0, height: 0 };
		const snapped = applyDrag({ kind: 'create', origin, start: { x: 12, y: 12 } }, { x: 19, y: 19 }, bounds, null, {
			x: [0, 1920],
			y: [0, 1080],
			threshold: 19.2
		});
		expect(snapped.width).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
		expect(snapped.height).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
	});

	it('keeps the minimum size for a box drawn with no snap line', () => {
		const origin = { x: 100, y: 100, width: 0, height: 0 };
		const rect = applyDrag({ kind: 'create', origin, start: { x: 100, y: 100 } }, { x: 105, y: 105 }, bounds);
		expect(rect.width).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
		expect(rect.height).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
	});

	it('never draws a box a snap line makes negative', () => {
		// A line close enough to pull a dragged edge past the opposite corner
		// leaves the size negative unless the minimum is applied afterwards.
		const draws: [CropRect, { x: number; y: number }][] = [
			[{ x: 12, y: 12, width: 0, height: 0 }, { x: 19, y: 19 }],
			[{ x: 100, y: 100, width: 0, height: 0 }, { x: 50, y: 50 }]
		];
		for (const unbounded of [true, false]) {
			for (const [origin, point] of draws) {
				const rect = applyDrag({ kind: 'create', origin, start: origin }, point, bounds, null, { x: [80], y: [80], threshold: 40 }, unbounded);
				expect(rect.width).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
				expect(rect.height).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
			}
		}
	});

	it('leaves edges alone when no line is close', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const rect = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: 300, y: 0 }, bounds, null, snap);
		expect(rect.x).toBe(400);
	});

	it('lets unbounded drags leave the bounds', () => {
		const origin = { x: 100, y: 100, width: 200, height: 100 };
		const resized = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 2500, y: 0 }, bounds, null, null, true);
		expect(resized.x + resized.width).toBe(2500);
		const moved = applyDrag({ kind: 'move', origin, start: { x: 0, y: 0 } }, { x: -600, y: -600 }, bounds, null, null, true);
		expect(moved).toEqual({ x: -500, y: -500, width: 200, height: 100 });
	});

	it('snaps aspect locked drags on the horizontal axis', () => {
		const origin = { x: 100, y: 100, width: 100, height: 50 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 295, y: 400 }, bounds, 2, { x: [300], y: [], threshold: 10 });
		expect(rect).toEqual({ x: 100, y: 100, width: 200, height: 100 });
	});

	it('snaps aspect locked drags on the vertical axis', () => {
		const origin = { x: 100, y: 100, width: 100, height: 50 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 700, y: 295 }, bounds, 2, { x: [], y: [300], threshold: 10 });
		expect(rect).toEqual({ x: 100, y: 100, width: 400, height: 200 });
	});

	it('resizes aspect locked corners around the opposite corner', () => {
		const origin = { x: 100, y: 100, width: 100, height: 50 };
		const rect = applyDrag({ kind: 'ne', origin, start: { x: 0, y: 0 } }, { x: 250, y: 100 }, bounds, 2);
		expect(rect).toEqual({ x: 100, y: 75, width: 150, height: 75 });
	});

	it('snaps the derived edges of an aspect locked side drag', () => {
		// A side handle drags one edge and derives the other one, so the top and
		// bottom edges are what can line up with a horizontal line.
		const origin = { x: 0, y: 250, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 500, y: 300 }, bounds, 1, { x: [], y: [45], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 45, width: 510, height: 510 });
	});

	it('snaps the derived sides of an aspect locked top and bottom drag', () => {
		const origin = { x: 250, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 's', origin, start: { x: 0, y: 0 } }, { x: 300, y: 396 }, bounds, 1, { x: [105], y: [], threshold: 10 });
		expect(rect).toEqual({ x: 105, y: 0, width: 390, height: 390 });
	});

	it('lets the dragged edge win over a derived one', () => {
		// The pointer owns the edge it is dragging, so it snaps to the x line
		// while the nearby line for the derived edge does not move the box.
		const origin = { x: 0, y: 250, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 200, y: 300 }, bounds, 1, { x: [200], y: [390], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 200, width: 200, height: 200 });
	});

	it('leaves the derived edges alone when no line is close', () => {
		const origin = { x: 0, y: 250, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'e', origin, start: { x: 0, y: 0 } }, { x: 340, y: 300 }, bounds, 1, { x: [], y: [0, 400], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 130, width: 340, height: 340 });
	});

	it('snaps an aspect locked corner that reaches a line away from the pointer', () => {
		// The corner follows the axis that needs the larger size, so it sits at the
		// far corner of the size the pointer asked for and nowhere near the pointer.
		const origin = { x: 0, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 300, y: 500 }, bounds, 1, { x: [490], y: [], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 0, width: 490, height: 490 });
	});

	it('snaps the other corner axis when its line is the closer one', () => {
		const origin = { x: 0, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 300, y: 500 }, bounds, 1, { x: [], y: [495], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 0, width: 495, height: 495 });
	});

	it('lets a snapped pointer win over the corner for aspect locked corners', () => {
		const origin = { x: 0, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 300, y: 500 }, bounds, 1, { x: [300], y: [290], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 0, width: 300, height: 300 });
	});

	it('leaves an aspect locked corner alone when it is not near a line', () => {
		const origin = { x: 0, y: 0, width: 100, height: 100 };
		const rect = applyDrag({ kind: 'se', origin, start: { x: 0, y: 0 } }, { x: 300, y: 500 }, bounds, 1, { x: [1000], y: [1000], threshold: 10 });
		expect(rect).toEqual({ x: 0, y: 0, width: 500, height: 500 });
	});
});

describe('shift ratio resolution', () => {
	it('uses a fixed ratio as is', () => {
		expect(resolveShiftRatio(2, { x: 0, y: 0, width: 100, height: 50 })).toBe(2);
		expect(resolveShiftRatio(null, { x: 0, y: 0, width: 100, height: 50 })).toBeNull();
	});

	it('keeps the current rectangle ratio when set to rect', () => {
		expect(resolveShiftRatio('rect', { x: 0, y: 0, width: 300, height: 100 })).toBe(3);
	});

	it('falls back to freeform for empty rectangles', () => {
		expect(resolveShiftRatio('rect', { x: 0, y: 0, width: 0, height: 0 })).toBeNull();
	});
});

// Stand-in for the overlay's elements, so the drag lifecycle can run without a
// browser.
class FakeNode {
	hidden = false;
	className = '';
	dataset: Record<string, string> = {};
	style = { setProperty: (): void => undefined };
	children: FakeNode[] = [];
	#listeners = new Map<string, ((event: FakePointerEvent) => void)[]>();

	constructor(readonly tag: string) {}

	get classList(): { toggle: (name: string, on?: boolean) => void } {
		const node = this;
		const classes = new Set(node.className.split(/\s+/).filter(Boolean));
		return {
			toggle: (name, on) => {
				if (on === undefined ? classes.has(name) : !on) classes.delete(name);
				else classes.add(name);
				node.className = [...classes].join(' ');
			}
		};
	}

	append(...nodes: FakeNode[]): void {
		for (const node of nodes) this.children.push(node);
	}

	closest(): FakeNode | null {
		return null;
	}

	setPointerCapture(): void {}

	getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
		return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}

	addEventListener(type: string, listener: (event: FakePointerEvent) => void): void {
		const listeners = this.#listeners.get(type) ?? [];
		listeners.push(listener);
		this.#listeners.set(type, listeners);
	}

	removeEventListener(type: string, listener: (event: FakePointerEvent) => void): void {
		this.#listeners.set(
			type,
			(this.#listeners.get(type) ?? []).filter((item) => item !== listener)
		);
	}

	dispatch(type: string, init: Partial<FakePointerEvent> = {}): void {
		const event: FakePointerEvent = {
			type,
			button: 0,
			shiftKey: false,
			clientX: 10,
			clientY: 10,
			pointerId: 1,
			target: this,
			preventDefault: () => undefined,
			...init
		};
		for (const listener of this.#listeners.get(type) ?? []) listener(event);
	}
}

interface FakePointerEvent {
	type: string;
	button: number;
	shiftKey: boolean;
	clientX: number;
	clientY: number;
	pointerId: number;
	target: FakeNode;
	preventDefault: () => void;
}

function overlayIn(container: FakeNode): { overlay: CropOverlay; root: FakeNode } {
	const overlay = new CropOverlay(container as unknown as HTMLElement);
	return { overlay, root: container.children[container.children.length - 1] };
}

function showView(overlay: CropOverlay, ends: () => void): void {
	const view: CropOverlayView = {
		rect: { x: 0, y: 0, width: 400, height: 300 },
		bounds: { width: 1920, height: 1080 },
		transform: { offsetX: 0, offsetY: 0, scale: 1 },
		originX: 0,
		originY: 0,
		interactive: true,
		masked: true,
		shiftAspectRatio: null,
		onChange: () => undefined,
		onDragEnd: ends
	};
	overlay.show(view);
}

function pressHandle(root: FakeNode, handle: string): void {
	const node = new FakeNode('div');
	node.dataset.handle = handle;
	root.dispatch('pointerdown', { target: node, button: 0, clientX: 400, clientY: 300 });
}

describe('overlay drag lifecycle', () => {
	beforeEach(() => {
		vi.stubGlobal('document', { createElement: (tag: string) => new FakeNode(tag) });
	});

	afterEach(() => vi.unstubAllGlobals());

	it('ends a held drag once when the overlay hides while it is still held', () => {
		const container = new FakeNode('div');
		const { overlay, root } = overlayIn(container);
		let ends = 0;
		showView(overlay, () => {
			ends += 1;
			// Ending a view drag lays the preview out again, which hides the
			// overlay once more while the first hide is still on the stack.
			overlay.hide();
		});
		pressHandle(root, 'se');
		overlay.hide();
		expect(ends).toBe(1);
	});

	it('does not end a drag that is not being held', () => {
		const container = new FakeNode('div');
		const { overlay } = overlayIn(container);
		let ends = 0;
		showView(overlay, () => {
			ends += 1;
		});
		overlay.hide();
		expect(ends).toBe(0);
	});

	it('ends the drag on release so a later hide does not end it again', () => {
		const container = new FakeNode('div');
		const { overlay, root } = overlayIn(container);
		let ends = 0;
		showView(overlay, () => {
			ends += 1;
		});
		pressHandle(root, 'se');
		root.dispatch('pointerup');
		expect(ends).toBe(1);
		overlay.hide();
		expect(ends).toBe(1);
	});
});
