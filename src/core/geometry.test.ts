import { describe, expect, it } from 'vitest';
import {
	actualSizeScale,
	clipDisplayRect,
	containRect,
	cropDisplayRect,
	cropScaledRegion,
	fitScaledRect,
	fitScale,
	scaleSize
} from './geometry';

describe('geometry', () => {
	it('reports the factor that fits a source into a target', () => {
		expect(fitScale({ width: 4000, height: 3000 }, { width: 1920, height: 1080 })).toBeCloseTo(0.36);
		expect(fitScale({ width: 640, height: 480 }, { width: 1920, height: 1080 })).toBeCloseTo(2.25);
		expect(fitScale({ width: 1920, height: 1080 }, { width: 1920, height: 1080 })).toBe(1);
		expect(fitScale({ width: 0, height: 0 }, { width: 1920, height: 1080 })).toBe(1);
	});

	it('reports the clip scale that draws a source at its actual size', () => {
		const frame = { width: 1920, height: 1080 };
		// A source the frame matches is already at actual size.
		expect(actualSizeScale({ width: 1920, height: 1080 }, frame)).toBeCloseTo(1);
		// The fit blows a small source up to fill the frame, so actual size scales
		// it back down to one pixel per pixel and it only covers part of the frame.
		expect(actualSizeScale({ width: 480, height: 270 }, frame)).toBeCloseTo(0.25);
		// A large source is fitted down, so actual size scales it back up and it
		// reaches past the frame.
		expect(actualSizeScale({ width: 3840, height: 2160 }, frame)).toBeCloseTo(2);
		// The fit is decided by the tighter axis, which is the width here.
		expect(actualSizeScale({ width: 1920, height: 540 }, frame)).toBeCloseTo(1);
		expect(actualSizeScale({ width: 0, height: 0 }, frame)).toBe(1);
	});

	it('reaches the actual size of a source far smaller or larger than the frame', () => {
		// The fit blows a small source up by the frame's whole factor before the
		// scale applies, so the answer has to work for any source ratio.
		const frame = { width: 1920, height: 1080 };
		const tiny = { width: 170, height: 96 };
		const huge = { width: 19200, height: 10800 };
		expect(clipDisplayRect(tiny, frame, actualSizeScale(tiny, frame), 0, 0).width).toBeCloseTo(tiny.width);
		expect(clipDisplayRect(huge, frame, actualSizeScale(huge, frame), 0, 0).width).toBeCloseTo(huge.width);
	});

	it('draws a source at actual size through the clip display rect', () => {
		const frame = { width: 1920, height: 1080 };
		const source = { width: 480, height: 270 };
		const drawn = clipDisplayRect(source, frame, actualSizeScale(source, frame), 0, 0);
		expect(drawn.width).toBeCloseTo(source.width);
		expect(drawn.height).toBeCloseTo(source.height);
	});

	it('fits a source rect inside a target with letterboxing', () => {
		expect(containRect({ width: 1920, height: 1080 }, { width: 640, height: 640 })).toEqual({
			x: 0,
			y: 140,
			width: 640,
			height: 360
		});
		expect(containRect({ width: 1080, height: 1920 }, { width: 640, height: 640 })).toEqual({
			x: 140,
			y: 0,
			width: 360,
			height: 640
		});
	});

	it('returns the target rect for empty sources', () => {
		expect(containRect({ width: 0, height: 0 }, { width: 100, height: 50 })).toEqual({ x: 0, y: 0, width: 100, height: 50 });
	});

	it('scales a fitted source around the center', () => {
		expect(fitScaledRect({ width: 1920, height: 1080 }, { width: 1280, height: 720 }, 1)).toEqual({
			x: 0,
			y: 0,
			width: 1280,
			height: 720
		});
		expect(fitScaledRect({ width: 1920, height: 1080 }, { width: 1280, height: 720 }, 0.5)).toEqual({
			x: 320,
			y: 180,
			width: 640,
			height: 360
		});
		expect(fitScaledRect({ width: 1920, height: 1080 }, { width: 640, height: 640 }, 0.5)).toEqual({
			x: 160,
			y: 230,
			width: 320,
			height: 180
		});
		expect(fitScaledRect({ width: 1920, height: 1080 }, { width: 1280, height: 720 }, 2)).toEqual({
			x: -640,
			y: -360,
			width: 2560,
			height: 1440
		});
	});

	it('places a clip by its whole source, transform only', () => {
		const frame = { width: 1280, height: 720 };
		expect(clipDisplayRect({ width: 1920, height: 1080 }, frame, 1, 0, 0)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
		expect(clipDisplayRect({ width: 1920, height: 1080 }, frame, 1, 100, -50)).toEqual({
			x: 100,
			y: -50,
			width: 1280,
			height: 720
		});
		expect(clipDisplayRect({ width: 640, height: 480 }, frame, 2, 0, 0)).toEqual({ x: -320, y: -360, width: 1920, height: 1440 });
	});

	it('keeps a crop region in place inside the drawn source', () => {
		const source = { width: 640, height: 360 };
		const drawn = { width: 1280, height: 720 };
		expect(cropScaledRegion(source, { x: 160, y: 90, width: 320, height: 180 }, drawn)).toEqual({
			x: 320,
			y: 180,
			width: 640,
			height: 360
		});
		expect(cropScaledRegion(source, null, drawn)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
		expect(cropScaledRegion({ width: 0, height: 0 }, { x: 0, y: 0, width: 10, height: 10 }, drawn)).toEqual({
			x: 0,
			y: 0,
			width: 1280,
			height: 720
		});
		expect(cropDisplayRect({ x: 100, y: 200, width: 1280, height: 720 }, source, { x: 160, y: 90, width: 320, height: 180 })).toEqual({
			x: 420,
			y: 380,
			width: 640,
			height: 360
		});
		expect(cropDisplayRect({ x: 100, y: 200, width: 1280, height: 720 }, source, null)).toEqual({
			x: 100,
			y: 200,
			width: 1280,
			height: 720
		});
	});

	it('scales a size by a factor with even dimensions', () => {
		expect(scaleSize({ width: 1920, height: 1080 }, 0.5)).toEqual({ width: 960, height: 540 });
		expect(scaleSize({ width: 1280, height: 720 }, 2)).toEqual({ width: 2560, height: 1440 });
		expect(scaleSize({ width: 1919, height: 1079 }, 0.25)).toEqual({ width: 478, height: 268 });
	});
});
