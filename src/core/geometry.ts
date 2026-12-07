import { toEven } from './math';
import type { CropRect } from './types';

export interface Size {
	width: number;
	height: number;
}

export interface Rect extends Size {
	x: number;
	y: number;
}

/** Returns the factor that fits a source size into a target size. */
export function fitScale(source: Size, target: Size): number {
	if (source.width <= 0 || source.height <= 0 || target.width <= 0 || target.height <= 0) return 1;
	return Math.min(target.width / source.width, target.height / source.height);
}

/** Returns the largest centered rectangle with the source aspect ratio that fits in the target. */
export function containRect(source: Size, target: Size): Rect {
	if (source.width <= 0 || source.height <= 0) {
		return { x: 0, y: 0, width: target.width, height: target.height };
	}
	const scale = Math.min(target.width / source.width, target.height / source.height);
	const width = source.width * scale;
	const height = source.height * scale;
	return { x: (target.width - width) / 2, y: (target.height - height) / 2, width, height };
}

/**
 * Returns the clip scale that draws a source at its actual size in a frame: one
 * source pixel for one frame pixel. A clip's scale multiplies the source fitted to
 * the frame, and that fit blows a small source up and shrinks a large one, so the
 * multiplier that lands on actual size is the source over the size it was fitted
 * at. A crop does not change the answer, since a crop keeps its share of the
 * source either way.
 */
export function actualSizeScale(source: Size, frame: Size): number {
	if (source.width <= 0 || source.height <= 0) return 1;
	const fitted = containRect(source, frame);
	if (fitted.width <= 0) return 1;
	return source.width / fitted.width;
}

/**
 * Fits a source into the target and scales it around the center, from zero up
 * past the fitted size, so clips can be shrunk or enlarged. This is also the
 * rect a clip draws at: fitting the clip's whole source here lets a transform
 * change the clip's size while its center stays put.
 */
export function fitScaledRect(source: Size, target: Size, scale: number): Rect {
	const fit = containRect(source, target);
	const factor = Math.max(0, scale);
	const width = fit.width * factor;
	const height = fit.height * factor;
	return { x: fit.x + (fit.width - width) / 2, y: fit.y + (fit.height - height) / 2, width, height };
}

/**
 * Returns the rect a clip's whole source draws at, in frame coordinates: the
 * source fitted into the frame, scaled by the clip around the center of that
 * fit, then moved by the clip offset. A crop does not change it, so cropping a
 * clip never resizes or moves it.
 */
export function clipDisplayRect(source: Size, frame: Size, scale: number, offsetX: number, offsetY: number): Rect {
	const fit = fitScaledRect(source, frame, scale);
	return { x: fit.x + offsetX, y: fit.y + offsetY, width: fit.width, height: fit.height };
}

/**
 * Returns a crop region in the size a source is drawn at, which is what a
 * scaler crops in: the region keeps its place inside the drawn source, so
 * cropping never resizes or moves the clip, and enlarging it is done with the
 * clip transform. A null crop covers the whole drawn source.
 */
export function cropScaledRegion(source: Size, crop: CropRect | null, drawn: Size): Rect {
	if (!crop || source.width <= 0 || source.height <= 0) {
		return { x: 0, y: 0, width: drawn.width, height: drawn.height };
	}
	return {
		x: (crop.x / source.width) * drawn.width,
		y: (crop.y / source.height) * drawn.height,
		width: (crop.width / source.width) * drawn.width,
		height: (crop.height / source.height) * drawn.height
	};
}

/**
 * Returns the part of a clip's display rect that a crop region shows, in the
 * same coordinates. The region keeps its place inside the display, so the kept
 * content never moves and a full source crop covers the whole display.
 */
export function cropDisplayRect(display: Rect, source: Size, crop: CropRect | null): Rect {
	const region = cropScaledRegion(source, crop, display);
	return { x: display.x + region.x, y: display.y + region.y, width: region.width, height: region.height };
}

/** Scales a size by a factor, keeping even dimensions. */
export function scaleSize(size: Size, scale: number): Size {
	return { width: toEven(size.width * scale), height: toEven(size.height * scale) };
}
