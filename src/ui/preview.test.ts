import { describe, expect, it } from 'vitest';
import { clipDisplayRect, cropDisplayRect, type Rect } from '../core/geometry';
import { createClip, createProject, type ClipTransform } from '../core/project';
import type { Asset, CropRect, Project } from '../core/types';
import { assetMap, testAsset } from '../test-helpers';
import { buildExportPlan } from '../export/export-plan';
import {
	boxFitsView,
	clipDrawOrder,
	clipTransformForCrop,
	drawnClipCrop,
	drawnSourceRegion,
	fitViewZoom,
	indicatorRect,
	maxUserZoom,
	scrubTime,
	viewContainer,
	viewNeedsReset,
	viewWindow,
	wheelDeltaPixels
} from './preview';

const rect = { left: 100, width: 200 };

describe('source scrubber', () => {
	it('maps a pointer position to a media time', () => {
		expect(scrubTime(100, rect, 10)).toBe(0);
		expect(scrubTime(200, rect, 10)).toBe(5);
		expect(scrubTime(300, rect, 10)).toBe(10);
	});

	it('clamps to the media bounds', () => {
		expect(scrubTime(0, rect, 10)).toBe(0);
		expect(scrubTime(500, rect, 10)).toBe(10);
	});

	it('returns zero for an empty bar or media', () => {
		expect(scrubTime(150, { left: 0, width: 0 }, 10)).toBe(0);
		expect(scrubTime(150, rect, 0)).toBe(0);
	});
});

describe('transform of a clip that has a crop', () => {
	const frame = { width: 1280, height: 720 };
	const source = { width: 1920, height: 1080 };
	// Off center, so a shift measured from the region's own center would drift.
	const crop = { x: 120, y: 40, width: 800, height: 450 };
	const boxOf = (scale: number, offsetX: number, offsetY: number, region = crop) =>
		cropDisplayRect(clipDisplayRect(source, frame, scale, offsetX, offsetY), source, region);
	const expectTransform = (actual: ClipTransform, expected: ClipTransform) => {
		expect(actual.scale).toBeCloseTo(expected.scale, 9);
		expect(actual.offsetX).toBeCloseTo(expected.offsetX, 9);
		expect(actual.offsetY).toBeCloseTo(expected.offsetY, 9);
	};
	const expectBox = (actual: Rect, expected: Rect) => {
		expect(actual.x).toBeCloseTo(expected.x, 9);
		expect(actual.y).toBeCloseTo(expected.y, 9);
		expect(actual.width).toBeCloseTo(expected.width, 9);
		expect(actual.height).toBeCloseTo(expected.height, 9);
	};

	it('returns the transform a box came from', () => {
		expectTransform(clipTransformForCrop(source, crop, boxOf(1, 0, 0), frame), { scale: 1, offsetX: 0, offsetY: 0 });
		expectTransform(clipTransformForCrop(source, crop, boxOf(0.75, 120, -60), frame), {
			scale: 0.75,
			offsetX: 120,
			offsetY: -60
		});
		expectTransform(clipTransformForCrop(source, crop, boxOf(2.5, -30, 90), frame), {
			scale: 2.5,
			offsetX: -30,
			offsetY: 90
		});
	});

	it('scales the kept content rather than the source behind it', () => {
		// A region of the source's own shape needs no zoom to fill the frame,
		// and half of it is half the frame again.
		const wide = { x: 0, y: 300, width: 1920, height: 480 };
		expectTransform(clipTransformForCrop(source, wide, boxOf(1, 0, 0, wide), frame), { scale: 1, offsetX: 0, offsetY: 0 });
		const tall = { x: 600, y: 0, width: 720, height: 1080 };
		expectTransform(clipTransformForCrop(source, tall, boxOf(1, 0, 0, tall), frame), { scale: 1, offsetX: 0, offsetY: 0 });
		const half = { x: 0, y: 0, width: 960, height: 540 };
		expectTransform(clipTransformForCrop(source, half, boxOf(0.5, 0, 0, half), frame), { scale: 0.5, offsetX: 0, offsetY: 0 });
	});

	it('puts the kept content exactly where a box is dragged', () => {
		const target = { x: 240, y: 90, width: 480, height: 270 };
		const transform = clipTransformForCrop(source, crop, target, frame);
		expectBox(boxOf(transform.scale, transform.offsetX, transform.offsetY), target);
	});

	it('treats a whole source as no crop', () => {
		const whole = { x: 0, y: 0, width: 1920, height: 1080 };
		expectTransform(clipTransformForCrop(source, null, boxOf(0.5, 20, 10, whole), frame), {
			scale: 0.5,
			offsetX: 20,
			offsetY: 10
		});
	});
});

describe('view that keeps an edit box on the stage', () => {
	const frame = { width: 1280, height: 720 };
	const stage = { width: 800, height: 600 };
	const source = { width: 1920, height: 1080 };
	const output = { x: 0, y: 0, width: 1280, height: 720 };
	// A clip transformed past the output, so part of it reaches out of the area
	// the output alone would show.
	const display = clipDisplayRect(source, frame, 1.5, 400, 0);
	const base = {
		x: Math.min(output.x, display.x),
		y: Math.min(output.y, display.y),
		width: Math.max(output.x + output.width, display.x + display.width) - Math.min(output.x, display.x),
		height: Math.max(output.y + output.height, display.y + display.height) - Math.min(output.y, display.y)
	};
	const fits = (box: CropRect, area: CropRect, userZoom: number, zoom: number, margin = -4) =>
		boxFitsView(box, area, frame, stage, userZoom, 0, 0, zoom, margin);
	const fit = (box: CropRect, area: CropRect, userZoom: number, margin = -4) =>
		fitViewZoom(box, area, frame, stage, userZoom, 0, 0, margin);

	it('keeps a box inside the base without zooming', () => {
		expect(fits(output, output, 1, 0)).toBe(true);
		expect(fit(output, output, 1)).toBe(0);
	});

	it('grows the view for a box that reaches past the shown area', () => {
		// The transform editor shows the output while a clip reaches past it.
		expect(display.x + display.width).toBeGreaterThan(output.x + output.width);
		expect(fits(display, output, 1, 0)).toBe(false);
		const zoom = fit(display, output, 1);
		expect(zoom).toBeGreaterThan(0);
		expect(fits(display, output, 1, zoom)).toBe(true);
	});

	it('counts what the stage shows, not the whole container', () => {
		// A wheel zoom scales the container past the stage, where its contents
		// are cut off even though the container holds them.
		const container = viewContainer(output, stage, 4, 0, 0);
		expect(container.width).toBeGreaterThan(stage.width);
		expect(viewWindow(container, stage)).toEqual({ x: 0, y: 0, width: stage.width, height: stage.height });
		expect(viewWindow({ x: 10, y: 20, width: 100, height: 100 }, stage)).toEqual({ x: 10, y: 20, width: 100, height: 100 });
		// A wheel pan moves the container away from the area the stage shows.
		expect(boxFitsView(output, output, frame, stage, 2, 600, 0, 0, -4)).toBe(false);
	});

	it('clips the shown window to the stage when the wheel pan moves it', () => {
		const container = viewContainer(output, stage, 2, 500, 0);
		expect(viewWindow(container, stage)).toEqual({ x: 100, y: 0, width: 700, height: 600 });
		// The box spans screen x [520, 920], so the stage cuts it off.
		const box = { x: 336, y: 200, width: 320, height: 300 };
		expect(boxFitsView(box, output, frame, stage, 2, 500, 0, 0, -4)).toBe(false);
	});

	it('keeps the whole clip in view while the user has pulled the wheel zoom in', () => {
		// The crop editor fits the clip's whole display rather than the box it
		// edits. Fitting the box alone asks for a tighter view, so cropping a
		// clip smaller would shrink the view and cut the source off the stage.
		const kept = cropDisplayRect(display, source, { x: 800, y: 400, width: 400, height: 200 });
		const boxFit = fit(kept, base, 4);
		const displayFit = fit(display, base, 4);
		expect(displayFit).toBeGreaterThan(boxFit);
		expect(fits(display, base, 4, boxFit)).toBe(false);
		expect(fits(display, base, 4, displayFit)).toBe(true);
	});

	it('stops the wheel before the wheel view would cut the clip off', () => {
		// One pixel of slack, so a box landing exactly on the stage edge counts
		// as shown rather than as cut off.
		const slack = -1;
		const limit = maxUserZoom(display, base, frame, stage, 0, 0, 0, 1, 4, slack);
		expect(limit).toBeGreaterThan(1);
		expect(limit).toBeLessThan(4);
		expect(fits(display, base, limit, 0, slack)).toBe(true);
		expect(fits(display, base, limit + 0.5, 0, slack)).toBe(false);
		// A box with room around it is never stopped, so an ordinary view stays
		// free to zoom in.
		const roomy = { x: 900, y: 300, width: 200, height: 100 };
		expect(maxUserZoom(roomy, base, frame, stage, 0, 0, 0, 1, 4, slack)).toBe(4);
	});

	it('fits the area into the stage and scales it by the wheel zoom', () => {
		const fitted = viewContainer(base, stage, 1, 0, 0);
		// The base is wider than the stage, so the whole width is used.
		expect(fitted.width).toBe(800);
		expect(fitted.x + fitted.width / 2).toBeCloseTo(stage.width / 2, 9);
		expect(fitted.y + fitted.height / 2).toBeCloseTo(stage.height / 2, 9);
		const zoomed = viewContainer(base, stage, 2, 0, 0);
		expect(zoomed.width).toBeCloseTo(fitted.width * 2, 9);
		expect(zoomed.height).toBeCloseTo(fitted.height * 2, 9);
		// A pan moves the container without changing its size.
		const panned = viewContainer(base, stage, 1, 30, -20);
		expect(panned.x).toBeCloseTo(fitted.x + 30, 9);
		expect(panned.y).toBeCloseTo(fitted.y - 20, 9);
		expect(panned.width).toBe(fitted.width);
	});

	it('fits the area into the stage part above an inset', () => {
		const inset = 40;
		const fitted = viewContainer(base, stage, 1, 0, 0, inset);
		const usable = { width: stage.width, height: stage.height - inset };
		expect(fitted.width).toBe(800);
		expect(fitted.y).toBeCloseTo(inset + (usable.height - fitted.height) / 2, 9);
		expect(fitted.y).toBeGreaterThanOrEqual(inset);
		expect(fitted.y + fitted.height).toBeLessThanOrEqual(stage.height);
	});

	it('shrinks the view to fit above an inset the stage alone would cross', () => {
		const inset = 60;
		const short = { width: 800, height: 400 };
		const plain = viewContainer(base, short, 1, 0, 0);
		const fitted = viewContainer(base, short, 1, 0, 0, inset);
		// The base is narrower in aspect than the short stage, so it fits by height.
		expect(plain.height).toBe(400);
		expect(fitted.height).toBeCloseTo(340, 9);
		expect(fitted.y).toBeCloseTo(inset, 9);
	});
});

describe('wheel view zoom', () => {
	const pageHeight = 600;

	it('leaves a pixel delta alone', () => {
		expect(wheelDeltaPixels(-120, 0, pageHeight)).toBe(-120);
	});

	it('converts a line delta to pixels', () => {
		// Firefox reports a mouse wheel in lines, which are far shorter than the
		// pixel deltas the zoom rate expects.
		expect(wheelDeltaPixels(-3, 1, pageHeight)).toBeLessThan(-3);
		expect(wheelDeltaPixels(-3, 1, pageHeight)).toBe(-3 * 16);
	});

	it('converts a page delta to pixels', () => {
		expect(wheelDeltaPixels(-1, 2, pageHeight)).toBe(-pageHeight);
	});
});

describe('view rebuild on an edit mode change', () => {
	it('leaves the view alone while the mode stays the same', () => {
		// Playback and scrubbing render with no tool open, so a wheel zoom has to
		// outlast them.
		expect(viewNeedsReset('none', 'none')).toBe(false);
		expect(viewNeedsReset('crop', 'crop')).toBe(false);
	});

	it('rebuilds the view when an edit session starts or ends', () => {
		expect(viewNeedsReset('none', 'crop')).toBe(true);
		expect(viewNeedsReset('crop', 'none')).toBe(true);
		expect(viewNeedsReset('crop', 'transform')).toBe(true);
		expect(viewNeedsReset('resize', 'transform')).toBe(true);
	});
});

describe('source region the preview draws', () => {
	const asset: Asset = testAsset({ id: 'asset-1', width: 1920, height: 1080 });
	// A crop the editor stores: odd edges, which the export rounds to even
	// pixels because the encoder needs them.
	const crop = { x: 121, y: 41, width: 801, height: 451 };
	const clip = createClip('asset-1', 0, 0, 4, crop);
	const placement = { clip, trackId: 'track-1', start: 0, end: 4 };
	const exported = { x: 120, y: 40, width: 800, height: 450 };

	it('draws a clip with the crop the export uses', () => {
		expect(drawnSourceRegion(placement, asset, false, 'clip-1', true)).toEqual(exported);
		expect(drawnSourceRegion(placement, asset, false, 'clip-1', false)).toEqual(exported);
	});

	it('draws the whole source of the clip the crop editor edits', () => {
		expect(drawnSourceRegion(placement, asset, true, clip.id, true)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
	});

	it('keeps the crop of a covered clip the crop editor cannot edit', () => {
		// The editor draws the clip it works on over the composition, so a
		// clip it does not work on keeps the crop the export uses.
		expect(drawnSourceRegion(placement, asset, true, clip.id, false)).toEqual(exported);
		expect(drawnSourceRegion(placement, asset, true, 'clip-2', false)).toEqual(exported);
		expect(drawnSourceRegion(placement, asset, true, 'clip-2', true)).toEqual(exported);
	});

	it('draws the clip an edit session works on over the composition', () => {
		const lower = { clip: createClip('asset-1', 0, 0, 4), trackId: 'track-1', start: 0, end: 4 };
		const upper = { clip: createClip('asset-2', 0, 0, 4), trackId: 'track-2', start: 0, end: 4 };
		const placements = [lower, upper];
		// Without a session the clips keep the order of the tracks.
		expect(clipDrawOrder(placements, null)).toEqual(placements);
		expect(clipDrawOrder(placements, 'clip-9')).toEqual(placements);
		// The clip the session works on is drawn last, on top of the rest.
		expect(clipDrawOrder(placements, lower.clip.id).map((item) => item.clip.id)).toEqual([upper.clip.id, lower.clip.id]);
		expect(clipDrawOrder(placements, upper.clip.id).map((item) => item.clip.id)).toEqual([lower.clip.id, upper.clip.id]);
	});

	it('keeps an uncropped clip drawing its whole source', () => {
		const plain = createClip('asset-1', 0, 0, 4, null);
		expect(drawnSourceRegion({ ...placement, clip: plain }, asset, false, 'clip-1', true)).toBeNull();
	});

	it('leaves an already even crop as it is', () => {
		const even = { x: 120, y: 40, width: 800, height: 450 };
		expect(drawnClipCrop(even, asset)).toEqual(even);
	});

	it('caps a tiny crop at the smallest even size the source allows', () => {
		expect(drawnClipCrop({ x: 1919, y: 1079, width: 1, height: 1 }, asset)).toEqual({ x: 1918, y: 1078, width: 2, height: 2 });
	});

	it('draws the same region the export plan encodes', () => {
		const plan = buildExportPlan(projectWith(placement), assetMap(asset));
		expect(plan.video[0].layers[0].crop).toEqual(drawnSourceRegion(placement, asset, false, 'clip-1', true));
	});
});

// The project a plan is built from, holding the given clip on its video track.
function projectWith({ clip }: { clip: ReturnType<typeof createClip> }): Project {
	const project = createProject();
	project.width = 1920;
	project.height = 1080;
	project.tracks[0].clips.push(clip);
	return project;
}

describe('output indicator', () => {
	it('lands on whole pixels so its border stays a line', () => {
		// A fit that does not divide evenly would otherwise smear the border over
		// two rows, which reads as a half missing line.
		const scale = 800 / 1280 - 0.0001;
		const indicator = indicatorRect({ x: 0, y: 0, width: 1280, height: 720 }, { x: 0, y: 0, width: 1280, height: 720 }, scale);
		expect(Number.isInteger(indicator.x)).toBe(true);
		expect(Number.isInteger(indicator.y)).toBe(true);
		expect(Number.isInteger(indicator.width)).toBe(true);
		expect(Number.isInteger(indicator.height)).toBe(true);
	});

	it('sits where the output is inside the shown area', () => {
		// Edit modes add room around the output, and the indicator is placed
		// inside that room rather than on the element edge.
		const outline = { x: 0, y: 0, width: 1280, height: 720 };
		const area = { x: -128, y: -72, width: 1536, height: 864 };
		expect(indicatorRect(outline, area, 0.5)).toEqual({ x: 64, y: 36, width: 640, height: 360 });
		// An output reaching past the shown area keeps its negative side.
		expect(indicatorRect({ x: -200, y: 0, width: 1280, height: 720 }, area, 0.5).x).toBe(-36);
	});
});
