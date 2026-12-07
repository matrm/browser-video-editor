import { describe, expect, it } from 'vitest';
import { clampCrop, isFullFrame, roundCrop, toEvenCrop, toEvenOutput } from './crop';

describe('crop clamping', () => {
	it('rounds to integer pixels and clamps to the source frame', () => {
		const crop = clampCrop({ x: -5.4, y: 0.6, width: 999, height: 4.4 }, 100, 50);
		expect(crop).toEqual({ x: 0, y: 1, width: 100, height: 4 });
	});

	it('keeps at least one pixel of width and height', () => {
		const crop = clampCrop({ x: 99, y: 49, width: 0, height: 0 }, 100, 50);
		expect(crop).toEqual({ x: 99, y: 49, width: 1, height: 1 });
	});

	it('shortens a rectangle whose origin lies outside the source', () => {
		// The selection spans [-5, 45) of the source, so only the columns up to
		// 45 were asked for and the clamped size must not extend past them.
		const crop = clampCrop({ x: -5, y: -3, width: 50, height: 8 }, 100, 100);
		expect(crop).toEqual({ x: 0, y: 0, width: 45, height: 5 });
	});

	it('rounds sizes down to even pixels and aligns offsets', () => {
		const crop = toEvenCrop({ x: 11, y: 7, width: 35, height: 21 }, 100, 50);
		expect(crop).toEqual({ x: 10, y: 6, width: 34, height: 20 });
	});

	it('keeps offsets even when the source size is odd', () => {
		const crop = toEvenCrop({ x: 1918, y: 1078, width: 1, height: 1 }, 1919, 1079);
		expect(crop).toEqual({ x: 1916, y: 1076, width: 2, height: 2 });
	});

	it('caps even sizes at the source frame', () => {
		const crop = toEvenCrop({ x: 0, y: 0, width: 500, height: 500 }, 101, 51);
		expect(crop).toEqual({ x: 0, y: 0, width: 100, height: 50 });
	});

	it('keeps a source smaller than the smallest even size at its own size', () => {
		// There is no even size the crop could take on a one pixel source, so
		// it stays one pixel wide instead of growing past the source.
		expect(toEvenCrop({ x: 0, y: 0, width: 1, height: 1 }, 1, 1)).toEqual({ x: 0, y: 0, width: 1, height: 1 });
	});

	it('rounds rectangles without clamping them to a source', () => {
		expect(roundCrop({ x: -10.6, y: 4.4, width: 100.4, height: 0.2 })).toEqual({ x: -11, y: 4, width: 100, height: 1 });
	});

	it('rounds output crops to even pixels reaching outside the frame', () => {
		expect(toEvenOutput({ x: -101, y: -49, width: 1001, height: 601 })).toEqual({ x: -102, y: -50, width: 1000, height: 600 });
	});
});

describe('full frame detection', () => {
	it('accepts rectangles covering the source and rejects partial ones', () => {
		expect(isFullFrame({ x: 0, y: 0, width: 100, height: 50 }, 100, 50)).toBe(true);
		expect(isFullFrame({ x: -1, y: -1, width: 102, height: 52 }, 100, 50)).toBe(true);
		expect(isFullFrame({ x: 0, y: 0, width: 99, height: 50 }, 100, 50)).toBe(false);
		expect(isFullFrame({ x: 1, y: 0, width: 99, height: 50 }, 100, 50)).toBe(false);
	});

	it('measures the far edge from the offset, not from the size alone', () => {
		// The rectangle spans [-10, 90) of the source, so the last columns are
		// not covered even though it is as wide as the source.
		expect(isFullFrame({ x: -10, y: 0, width: 100, height: 50 }, 100, 50)).toBe(false);
		expect(isFullFrame({ x: -10, y: 0, width: 120, height: 50 }, 100, 50)).toBe(true);
		expect(isFullFrame({ x: 0, y: -5, width: 100, height: 50 }, 100, 50)).toBe(false);
	});
});
