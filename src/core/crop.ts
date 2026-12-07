import { clamp, toEven } from './math';
import type { CropRect } from './types';

/** Clamps a crop rectangle to the source frame using integer pixel bounds. */
export function clampCrop(crop: CropRect, sourceWidth: number, sourceHeight: number): CropRect {
	const x = clamp(Math.round(crop.x), 0, Math.max(0, sourceWidth - 1));
	const y = clamp(Math.round(crop.y), 0, Math.max(0, sourceHeight - 1));
	// Both edges are clamped, so an origin outside the source shortens the
	// rectangle instead of growing it past the part of the selection that lies
	// inside the source.
	const right = clamp(Math.round(crop.x + crop.width), x + 1, sourceWidth);
	const bottom = clamp(Math.round(crop.y + crop.height), y + 1, sourceHeight);
	return { x, y, width: right - x, height: bottom - y };
}

// No even size fits a source smaller than the smallest even size, so such a
// source caps the crop at its own size.
function evenCap(source: number): number {
	return source < 2 ? source : toEven(source);
}

/** Clamps a crop rectangle and rounds its size down to even pixels for video encoders. */
export function toEvenCrop(crop: CropRect, sourceWidth: number, sourceHeight: number): CropRect {
	const clamped = clampCrop(crop, sourceWidth, sourceHeight);
	const width = Math.min(toEven(clamped.width), evenCap(sourceWidth));
	const height = Math.min(toEven(clamped.height), evenCap(sourceHeight));
	// An odd source can leave an odd number of pixels after the even size, so
	// the offset bound is rounded down as well to stay on an even pixel.
	const maxX = Math.floor(Math.max(0, sourceWidth - width) / 2) * 2;
	const maxY = Math.floor(Math.max(0, sourceHeight - height) / 2) * 2;
	const x = clamp(Math.floor(clamped.x / 2) * 2, 0, maxX);
	const y = clamp(Math.floor(clamped.y / 2) * 2, 0, maxY);
	return { x, y, width, height };
}

export function isFullFrame(crop: CropRect, sourceWidth: number, sourceHeight: number): boolean {
	return crop.x <= 0 && crop.y <= 0 && crop.x + crop.width >= sourceWidth && crop.y + crop.height >= sourceHeight;
}

/** Rounds a crop rectangle to whole pixels, keeping a positive size. */
export function roundCrop(crop: CropRect): CropRect {
	return {
		x: Math.round(crop.x),
		y: Math.round(crop.y),
		width: Math.max(1, Math.round(crop.width)),
		height: Math.max(1, Math.round(crop.height))
	};
}

/** Rounds an output crop to even pixels. Unlike toEvenCrop it is not clamped
    to a source, because the crop may reach outside the project frame. */
export function toEvenOutput(crop: CropRect): CropRect {
	const rounded = roundCrop(crop);
	return {
		x: Math.floor(rounded.x / 2) * 2,
		y: Math.floor(rounded.y / 2) * 2,
		width: Math.max(2, Math.floor(rounded.width / 2) * 2),
		height: Math.max(2, Math.floor(rounded.height / 2) * 2)
	};
}
