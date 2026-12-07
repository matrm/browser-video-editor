import { MIN_CROP_SIZE } from '../core/constants';
import { clamp } from '../core/math';
import type { CropRect } from '../core/types';
import { element } from './dom';

type MaskSide = 'top' | 'bottom' | 'left' | 'right';
type HandleName = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type DragKind = HandleName | 'move' | 'create';

interface DragState {
	kind: DragKind;
	origin: CropRect;
	start: { x: number; y: number };
	shiftRatio?: number | null;
	/** Keeps the aspect ratio for the whole drag, not only while Shift is held. */
	lockRatio?: boolean;
}

export interface OverlayTransform {
	offsetX: number;
	offsetY: number;
	scale: number;
}

/** Lines a dragged edge sticks to, in the overlay's coordinate space. */
export interface CropSnap {
	x: number[];
	y: number[];
	threshold: number;
}

export interface CropOverlayView {
	rect: CropRect;
	bounds: { width: number; height: number };
	transform: OverlayTransform;
	/** Area coordinates of the project origin, so drags work in project space. */
	originX: number;
	originY: number;
	interactive: boolean;
	masked: boolean;
	/**
	 * Aspect ratio to preserve while Shift is held during a drag. A number uses
	 * that ratio, `'rect'` keeps the ratio the rectangle had when the drag began.
	 */
	shiftAspectRatio: number | 'rect' | null;
	/** Forces the aspect ratio for the whole drag regardless of Shift. */
	lockAspectRatio?: boolean;
	/** Edges the drag sticks to when it comes close, like the frame border. */
	snap?: CropSnap | null;
	/** Lets the rectangle leave the bounds, for growing the project area. */
	unbounded?: boolean;
	onChange: (rect: CropRect) => void;
	/** Called when a drag begins, so repeated changes collapse into one undo step. */
	onDragStart?: () => void;
	onDragEnd?: () => void;
}

const HANDLES: HandleName[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MASKS: MaskSide[] = ['top', 'bottom', 'left', 'right'];

/** Draws and edits a rectangle over a coordinate space mapped into its container. */
export class CropOverlay {
	#root: HTMLElement;
	#area: HTMLElement;
	#box: HTMLElement;
	#masks = new Map<MaskSide, HTMLElement>();
	#view: CropOverlayView | null = null;
	#drag: DragState | null = null;
	#shiftHeld = false;

	constructor(container: HTMLElement) {
		this.#root = element('div', 'crop-overlay');
		this.#root.hidden = true;
		this.#area = element('div', 'crop-area');
		this.#box = element('div', 'crop-box');
		for (const side of MASKS) {
			const mask = element('div', `crop-mask crop-mask-${side}`);
			mask.dataset.mask = side;
			this.#masks.set(side, mask);
			this.#area.append(mask);
		}
		this.#area.append(this.#box);
		for (const handle of HANDLES) {
			const node = element('div', `crop-handle crop-handle-${handle}`);
			node.dataset.handle = handle;
			this.#box.append(node);
		}
		this.#root.append(this.#area);
		container.append(this.#root);

		this.#root.addEventListener('pointerdown', this.#onPointerDown);
		this.#root.addEventListener('pointermove', this.#onPointerMove);
		this.#root.addEventListener('pointerup', this.#onPointerUp);
		this.#root.addEventListener('pointercancel', this.#onPointerUp);
	}

	show(view: CropOverlayView): void {
		this.#view = view;
		this.#root.hidden = false;
		this.#root.classList.toggle('is-interactive', view.interactive);
		this.#root.classList.toggle('is-masked', view.masked);
		this.#layout();
	}

	hide(): void {
		// The drag is reset before its owner hears about it, so a callback that
		// lays the view out again, which hides the overlay once more while this
		// call is still on the stack, finds no drag left to end and the cycle
		// stops instead of repeating until the stack runs out.
		const endDrag = this.#drag === null ? null : this.#view?.onDragEnd;
		this.#view = null;
		this.#drag = null;
		this.#root.hidden = true;
		endDrag?.();
	}

	/** Re-applies the active drag to a pointer position, e.g. after the view zooms. */
	updateDrag(clientX: number, clientY: number): void {
		const view = this.#view;
		const drag = this.#drag;
		if (!view || !drag) return;
		const point = this.#toCoord(clientX, clientY);
		const ratio = drag.lockRatio || this.#shiftHeld ? drag.shiftRatio : null;
		view.onChange(applyDrag(drag, point, view.bounds, ratio, view.snap ?? null, view.unbounded === true));
	}

	/**
	 * The project coordinates the active drag keeps planted, with the screen
	 * positions to hold while the view zooms. Null axes are free to move.
	 */
	dragAnchor(): { x: number | null; y: number | null; screenX: number; screenY: number } | null {
		const view = this.#view;
		const drag = this.#drag;
		if (!view || !drag) return null;
		if (drag.kind === 'move') return null;
		const { origin, kind } = drag;
		const right = origin.x + origin.width;
		const bottom = origin.y + origin.height;
		let x: number | null = null;
		let y: number | null = null;
		if (kind === 'create') {
			x = origin.x;
			y = origin.y;
		} else if (kind === 'nw') {
			x = right;
			y = bottom;
		} else if (kind === 'ne') {
			x = origin.x;
			y = bottom;
		} else if (kind === 'sw') {
			x = right;
			y = origin.y;
		} else if (kind === 'se') {
			x = origin.x;
			y = origin.y;
		} else if (kind === 'e') {
			x = origin.x;
			y = origin.y + origin.height / 2;
		} else if (kind === 'w') {
			x = right;
			y = origin.y + origin.height / 2;
		} else if (kind === 'n') {
			x = origin.x + origin.width / 2;
			y = bottom;
		} else if (kind === 's') {
			x = origin.x + origin.width / 2;
			y = origin.y;
		}
		const scale = view.transform.scale > 0 ? view.transform.scale : 1;
		const rect = this.#area.getBoundingClientRect();
		return {
			x,
			y,
			screenX: rect.left + ((x ?? 0) + view.originX) * scale,
			screenY: rect.top + ((y ?? 0) + view.originY) * scale
		};
	}

	#layout(): void {
		const view = this.#view;
		if (!view) return;
		const scale = view.transform.scale > 0 ? view.transform.scale : 1;
		const areaWidth = view.bounds.width * scale;
		const areaHeight = view.bounds.height * scale;
		this.#area.style.left = `${view.transform.offsetX}px`;
		this.#area.style.top = `${view.transform.offsetY}px`;
		this.#area.style.width = `${areaWidth}px`;
		this.#area.style.height = `${areaHeight}px`;

		const left = view.rect.x * scale;
		const top = view.rect.y * scale;
		const width = view.rect.width * scale;
		const height = view.rect.height * scale;
		this.#box.style.left = `${left}px`;
		this.#box.style.top = `${top}px`;
		this.#box.style.width = `${width}px`;
		this.#box.style.height = `${height}px`;

		this.#setRect('top', 0, 0, areaWidth, top);
		this.#setRect('bottom', 0, top + height, areaWidth, Math.max(0, areaHeight - top - height));
		this.#setRect('left', 0, top, left, height);
		this.#setRect('right', left + width, top, Math.max(0, areaWidth - left - width), height);
	}

	#setRect(side: MaskSide, x: number, y: number, width: number, height: number): void {
		const mask = this.#masks.get(side);
		if (!mask) return;
		mask.style.left = `${x}px`;
		mask.style.top = `${y}px`;
		mask.style.width = `${Math.max(0, width)}px`;
		mask.style.height = `${Math.max(0, height)}px`;
	}

	#toCoord(clientX: number, clientY: number): { x: number; y: number } {
		const view = this.#view;
		const rect = this.#area.getBoundingClientRect();
		const scale = view && view.transform.scale > 0 ? view.transform.scale : 1;
		const x = (clientX - rect.left) / scale - (view?.originX ?? 0);
		const y = (clientY - rect.top) / scale - (view?.originY ?? 0);
		if (view?.unbounded) return { x, y };
		return {
			x: clamp(x, 0, view?.bounds.width ?? 0),
			y: clamp(y, 0, view?.bounds.height ?? 0)
		};
	}

	#onPointerDown = (event: PointerEvent): void => {
		const view = this.#view;
		if (!view || !view.interactive || event.button !== 0) return;
		this.#shiftHeld = event.shiftKey;
		const target = event.target as HTMLElement;
		const point = this.#toCoord(event.clientX, event.clientY);
		const origin = { x: view.rect.x - view.originX, y: view.rect.y - view.originY, width: view.rect.width, height: view.rect.height };
		const shiftRatio = resolveShiftRatio(view.shiftAspectRatio, view.rect);
		const handle = target.dataset.handle as HandleName | undefined;
		let kind: DragKind = 'create';
		if (handle) {
			kind = handle;
		} else if (target.closest('.crop-box')) {
			kind = 'move';
		}
		if (kind === 'create') {
			origin.x = point.x;
			origin.y = point.y;
			origin.width = 0;
			origin.height = 0;
		}
		this.#drag = { kind, origin, start: point, shiftRatio, lockRatio: view.lockAspectRatio === true };
		try {
			this.#root.setPointerCapture(event.pointerId);
		} catch {
			// Capture is best effort; a pointer can already be gone by now.
		}
		view.onDragStart?.();
		event.preventDefault();
	};

	#onPointerMove = (event: PointerEvent): void => {
		this.#shiftHeld = event.shiftKey;
		this.updateDrag(event.clientX, event.clientY);
	};

	#onPointerUp = (): void => {
		if (!this.#drag) return;
		this.#drag = null;
		this.#view?.onDragEnd?.();
	};
}

/** Resolves the aspect ratio a Shift drag should use. Exported for tests. */
export function resolveShiftRatio(shiftAspectRatio: number | 'rect' | null, rect: CropRect): number | null {
	if (shiftAspectRatio !== 'rect') return shiftAspectRatio;
	if (rect.width <= 0 || rect.height <= 0) return null;
	return rect.width / rect.height;
}

/** Applies a drag gesture to the crop rectangle. Exported for tests. */
export function applyDrag(
	drag: DragState,
	point: { x: number; y: number },
	bounds: { width: number; height: number },
	aspectRatio: number | null = null,
	snap: CropSnap | null = null,
	unbounded = false
): CropRect {
	const { origin, kind, start } = drag;
	const fit = (rect: CropRect): CropRect => (unbounded ? rect : fitRect(rect, bounds));
	if (kind === 'move') {
		const x = unbounded ? origin.x + (point.x - start.x) : clamp(origin.x + (point.x - start.x), 0, Math.max(0, bounds.width - origin.width));
		const y = unbounded ? origin.y + (point.y - start.y) : clamp(origin.y + (point.y - start.y), 0, Math.max(0, bounds.height - origin.height));
		return fit(snapRect({ x, y, width: origin.width, height: origin.height }, 'move', snap));
	}
	if (aspectRatio && aspectRatio > 0) {
		return aspectRect(origin, point, bounds, aspectRatio, kind, unbounded, snap);
	}
	if (kind === 'create') {
		const x = Math.min(origin.x, point.x);
		const y = Math.min(origin.y, point.y);
		const horizontal = point.x >= origin.x ? 'e' : 'w';
		const vertical = point.y >= origin.y ? 's' : 'n';
		// A drawn box meets a snap line just like a resized one does, so it goes
		// through the same snapped-then-minimum order.
		const dragged = `${vertical}${horizontal}` as DragKind;
		const rect = snapRect({ x, y, width: Math.abs(point.x - origin.x), height: Math.abs(point.y - origin.y) }, dragged, snap);
		return fit(enforceMinimum(rect, dragged));
	}

	let left = origin.x;
	let top = origin.y;
	let right = origin.x + origin.width;
	let bottom = origin.y + origin.height;
	if (kind.includes('w')) left = point.x;
	if (kind.includes('e')) right = point.x;
	if (kind.includes('n')) top = point.y;
	if (kind.includes('s')) bottom = point.y;

	const snapped = snapRect({ x: left, y: top, width: right - left, height: bottom - top }, kind, snap);
	return fit(enforceMinimum(snapped, kind));
}

// Grows a rectangle up to the minimum size by moving the dragged edge, so the
// edge the box keeps planted stays where the box was. This runs after the snap
// lines have decided the size, because a line can pull a dragged edge inward
// past the opposite one, which would otherwise leave the rectangle collapsed or
// inverted.
function enforceMinimum(rect: CropRect, kind: DragKind): CropRect {
	let left = rect.x;
	let top = rect.y;
	let right = rect.x + rect.width;
	let bottom = rect.y + rect.height;
	if (right - left < MIN_CROP_SIZE) {
		if (kind.includes('w')) left = right - MIN_CROP_SIZE;
		else right = left + MIN_CROP_SIZE;
	}
	if (bottom - top < MIN_CROP_SIZE) {
		if (kind.includes('n')) top = bottom - MIN_CROP_SIZE;
		else bottom = top + MIN_CROP_SIZE;
	}
	return { x: left, y: top, width: right - left, height: bottom - top };
}

// Shifts a rectangle back inside the bounds, shrinking it first when it is
// larger than the bounds, so the result can never leave them.
function fitRect(rect: CropRect, bounds: { width: number; height: number }): CropRect {
	const width = Math.min(rect.width, bounds.width);
	const height = Math.min(rect.height, bounds.height);
	return {
		x: clamp(rect.x, 0, Math.max(0, bounds.width - width)),
		y: clamp(rect.y, 0, Math.max(0, bounds.height - height)),
		width,
		height
	};
}

// Moves or resizes the rectangle so a dragged edge sticks to the nearest line.
function snapRect(rect: CropRect, kind: DragKind, snap: CropSnap | null): CropRect {
	if (!snap) return rect;
	if (kind === 'move') {
		return {
			...rect,
			x: rect.x + snapOffset(rect.x, rect.width, snap.x, snap.threshold),
			y: rect.y + snapOffset(rect.y, rect.height, snap.y, snap.threshold)
		};
	}
	let { x, y, width, height } = rect;
	if (kind.includes('w')) {
		const line = nearestLine(x, snap.x, snap.threshold);
		if (line !== null) {
			width += x - line;
			x = line;
		}
	} else if (kind.includes('e')) {
		const line = nearestLine(x + width, snap.x, snap.threshold);
		if (line !== null) width = line - x;
	}
	if (kind.includes('n')) {
		const line = nearestLine(y, snap.y, snap.threshold);
		if (line !== null) {
			height += y - line;
			y = line;
		}
	} else if (kind.includes('s')) {
		const line = nearestLine(y + height, snap.y, snap.threshold);
		if (line !== null) height = line - y;
	}
	return { x, y, width, height };
}

// The offset that brings either side of a segment onto the nearest line.
function snapOffset(value: number, size: number, lines: readonly number[], threshold: number): number {
	let best = 0;
	let bestDistance = threshold;
	for (const line of lines) {
		for (const edge of [value, value + size]) {
			const distance = Math.abs(line - edge);
			if (distance <= bestDistance) {
				bestDistance = distance;
				best = line - edge;
			}
		}
	}
	return best;
}

function nearestLine(value: number, lines: readonly number[], threshold: number): number | null {
	let best: number | null = null;
	let bestDistance = threshold;
	for (const line of lines) {
		const distance = Math.abs(line - value);
		if (distance <= bestDistance) {
			bestDistance = distance;
			best = line;
		}
	}
	return best;
}

// The size that puts one of a segment's two edges on the nearest line, or null
// when neither edge is close enough. An edge drag holds the segment's center
// still and derives both of its edges from the size, so one edge landing on a
// line fixes the size and the other edge follows.
function snappedSize(center: number, size: number, lines: readonly number[], threshold: number): number | null {
	let best: number | null = null;
	let bestDistance = threshold;
	for (const line of lines) {
		for (const edge of [center - size / 2, center + size / 2]) {
			const distance = Math.abs(line - edge);
			if (distance <= bestDistance) {
				bestDistance = distance;
				best = Math.abs(2 * (line - center));
			}
		}
	}
	return best;
}

// Resizes with a fixed aspect ratio. Corners keep the opposite corner fixed,
// edge handles keep the opposite edge and the perpendicular center fixed.
function aspectRect(
	origin: CropRect,
	point: { x: number; y: number },
	bounds: { width: number; height: number },
	ratio: number,
	kind: DragKind,
	unbounded = false,
	snap: CropSnap | null = null
): CropRect {
	const corner = kind === 'create' || kind === 'nw' || kind === 'ne' || kind === 'se' || kind === 'sw';
	// A snapped pointer keeps the dragged edge on the line.
	const snapX = snap ? nearestLine(point.x, snap.x, snap.threshold) : null;
	const snapY = snap ? nearestLine(point.y, snap.y, snap.threshold) : null;
	const source = { x: snapX ?? point.x, y: snapY ?? point.y };
	const centerX = origin.x + origin.width / 2;
	const centerY = origin.y + origin.height / 2;
	let fixedX = centerX;
	let fixedY = centerY;
	if (kind === 'create') {
		fixedX = origin.x;
		fixedY = origin.y;
	} else if (corner) {
		fixedX = kind === 'nw' || kind === 'sw' ? origin.x + origin.width : origin.x;
		fixedY = kind === 'nw' || kind === 'ne' ? origin.y + origin.height : origin.y;
	} else if (kind === 'e') {
		fixedX = origin.x;
		fixedY = centerY;
	} else if (kind === 'w') {
		fixedX = origin.x + origin.width;
		fixedY = centerY;
	} else if (kind === 'n') {
		fixedX = centerX;
		fixedY = origin.y + origin.height;
	} else if (kind === 's') {
		fixedX = centerX;
		fixedY = origin.y;
	}

	const horizontal = corner || kind === 'e' || kind === 'w';
	const vertical = corner || kind === 'n' || kind === 's';
	// A resize handle keeps its own side fixed. Once the pointer crosses the
	// opposite edge the size stops at the minimum instead of flipping the box
	// to the other side of the anchor.
	const horizontalSource =
		kind === 'create' ? source.x : kind.includes('w') ? Math.min(source.x, fixedX) : kind.includes('e') ? Math.max(source.x, fixedX) : source.x;
	const verticalSource =
		kind === 'create' ? source.y : kind.includes('n') ? Math.min(source.y, fixedY) : kind.includes('s') ? Math.max(source.y, fixedY) : source.y;
	const rightward = kind === 'create' ? source.x >= fixedX : !kind.includes('w');
	const downward = kind === 'create' ? source.y >= fixedY : !kind.includes('n');
	let width: number;
	let height: number;
	if (corner) {
		const horizontalWidth = Math.abs(horizontalSource - fixedX);
		const verticalWidth = Math.abs(verticalSource - fixedY) * ratio;
		width = Math.max(horizontalWidth, verticalWidth);
		if (snapX !== null) width = horizontalWidth;
		else if (snapY !== null) width = verticalWidth;
		height = width / ratio;
		// A corner follows whichever axis needs the larger size, so the pointer
		// drifts off the corner while the corner itself moves along a line. Snapping
		// the pointer alone then misses the lines the corner is passing, and the
		// corner only sticks when the pointer happens to be near one. So the corner
		// is checked as well, and a line it is on sizes the box. The pointer wins
		// when it snapped, since that is the more deliberate of the two.
		if (snap && snapX === null && snapY === null) {
			const cornerX = rightward ? fixedX + width : fixedX - width;
			const cornerY = downward ? fixedY + height : fixedY - height;
			const lineX = nearestLine(cornerX, snap.x, snap.threshold);
			const lineY = nearestLine(cornerY, snap.y, snap.threshold);
			if (lineX !== null) {
				width = Math.abs(lineX - fixedX);
				height = width / ratio;
			} else if (lineY !== null) {
				height = Math.abs(lineY - fixedY);
				width = height * ratio;
			}
		}
	} else if (horizontal) {
		width = Math.abs(horizontalSource - fixedX);
		height = width / ratio;
		// The dragged edge is the one under the pointer, so its axis decides the
		// size whenever it is on a line. The two edges across it are derived from
		// that size, so when the dragged edge is not on a line, one of them can be:
		// that sizes the box from the line instead, which is what lets the top and
		// bottom edges line up while a side edge is dragged.
		if (snap && snapX === null) {
			const snapped = snappedSize(fixedY, height, snap.y, snap.threshold);
			if (snapped !== null) {
				height = snapped;
				width = height * ratio;
			}
		}
	} else if (vertical) {
		height = Math.abs(verticalSource - fixedY);
		width = height * ratio;
		if (snap && snapY === null) {
			const snapped = snappedSize(fixedX, width, snap.x, snap.threshold);
			if (snapped !== null) {
				width = snapped;
				height = width / ratio;
			}
		}
	} else {
		width = origin.width;
		height = origin.height;
	}
	const minimum = Math.max(MIN_CROP_SIZE, MIN_CROP_SIZE * ratio);
	if (width < minimum) {
		width = minimum;
		height = width / ratio;
	}

	let rect: CropRect;
	if (corner) {
		rect = {
			x: rightward ? fixedX : fixedX - width,
			y: downward ? fixedY : fixedY - height,
			width,
			height
		};
	} else if (horizontal) {
		rect = { x: rightward ? fixedX : fixedX - width, y: fixedY - height / 2, width, height };
	} else {
		rect = { x: fixedX - width / 2, y: downward ? fixedY : fixedY - height, width, height };
	}

	const fit = unbounded ? 1 : Math.min(1, bounds.width / rect.width, bounds.height / rect.height);
	if (fit < 1) {
		rect = {
			x: fixedX + (rect.x - fixedX) * fit,
			y: fixedY + (rect.y - fixedY) * fit,
			width: rect.width * fit,
			height: rect.height * fit
		};
	}
	if (!unbounded) {
		rect.x = clamp(rect.x, 0, Math.max(0, bounds.width - rect.width));
		rect.y = clamp(rect.y, 0, Math.max(0, bounds.height - rect.height));
	}
	return rect;
}
