import { describe, expect, it } from 'vitest';
import type { Asset } from '../core/types';
import { testAsset } from '../test-helpers';
import { drawEffectLayer, drawLayerFrame, fillBlack } from './canvas-render';
import type { ExportPlan, VideoLayer } from './export-plan';

const FRAME = { width: 1920, height: 1080 };

function layer(overrides: Partial<VideoLayer> = {}): VideoLayer {
	return {
		assetId: 'asset-1',
		assetWidth: FRAME.width,
		assetHeight: FRAME.height,
		sourceStart: 0,
		sourceEnd: 1,
		crop: null,
		scale: 1,
		offsetX: 0,
		offsetY: 0,
		...overrides
	};
}

function plan(overrides: Partial<ExportPlan> = {}): ExportPlan {
	return {
		video: [],
		audio: [],
		duration: 1,
		frameWidth: FRAME.width,
		frameHeight: FRAME.height,
		crop: null,
		outputWidth: FRAME.width,
		outputHeight: FRAME.height,
		...overrides
	};
}

// The source region and the canvas rect the draw asks for, in the order
// drawImage takes them.
function drawn(asset: Asset, target: Partial<VideoLayer>, frame: Partial<ExportPlan> = {}, size = FRAME): number[] {
	const calls: number[][] = [];
	const context = {
		drawImage: (...args: unknown[]) => calls.push(args.slice(1) as number[])
	} as unknown as CanvasRenderingContext2D;
	drawLayerFrame(context, {} as CanvasImageSource, asset, layer(target), plan(frame), size);
	expect(calls).toHaveLength(1);
	return calls[0];
}

describe('layer drawing', () => {
	it('draws a source that fits the frame across the whole canvas', () => {
		expect(drawn(testAsset(), {})).toEqual([0, 0, 1920, 1080, 0, 0, 1920, 1080]);
	});

	it('fits a smaller source without stretching it', () => {
		// A 960x540 source fits the frame at twice its size, so the whole picture
		// lands in the middle with the same shape.
		const asset = testAsset({ width: 960, height: 540 });
		expect(drawn(asset, { assetWidth: 960, assetHeight: 540 })).toEqual([0, 0, 960, 540, 0, 0, 1920, 1080]);
	});

	it('grows a scaled layer around the middle of the frame', () => {
		// Twice the size puts the layer half a frame past each edge, and the
		// offset moves it from there.
		expect(drawn(testAsset(), { scale: 2, offsetX: 100, offsetY: 50 })).toEqual([0, 0, 1920, 1080, -860, -490, 3840, 2160]);
	});

	it('keeps a crop where it sits on the layer', () => {
		// The kept region is taken from the source and drawn where it was, so a
		// crop never moves or resizes the picture.
		expect(drawn(testAsset(), { crop: { x: 480, y: 270, width: 960, height: 540 } })).toEqual([
			480, 270, 960, 540, 480, 270, 960, 540
		]);
	});

	it('scales a cropped layer by drawing its kept region where it sits', () => {
		expect(drawn(testAsset(), { crop: { x: 480, y: 0, width: 480, height: 540 }, scale: 2 })).toEqual([
			// Twice the size puts the layer half a frame past the left edge, so the
			// kept region lands at the canvas edge.
			480, 0, 480, 540, 0, -540, 960, 1080
		]);
	});

	it('maps a cropped project to the output size', () => {
		// The project keeps a 960x540 window of the frame, and the output is
		// half that again, so every drawn coordinate is scaled from the crop.
		const frame: Partial<ExportPlan> = {
			crop: { x: 480, y: 270, width: 960, height: 540 },
			outputWidth: 480,
			outputHeight: 270
		};
		const output = { width: 480, height: 270 };
		expect(drawn(testAsset(), {}, frame, output)).toEqual([0, 0, 1920, 1080, -240, -135, 960, 540]);
	});
});

describe('generated effect layers', () => {
	it('fills the effect display and clips a crop to its kept region', () => {
		const fills: number[][] = [];
		const clipRects: number[][] = [];
		const context = {
			save: () => undefined,
			restore: () => undefined,
			beginPath: () => undefined,
			clip: () => undefined,
			rect: (...args: number[]) => clipRects.push(args),
			fillStyle: '',
			fillRect: (...args: number[]) => fills.push(args)
		} as unknown as CanvasRenderingContext2D;
		const asset = testAsset({ id: 'effect-solid', name: 'Solid color', kind: 'image', effect: 'solid', effectColor: '#2a6fdb', width: 0, height: 0 });
		const target = { ...FRAME };

		drawEffectLayer(context, asset, layer({ assetId: 'effect-solid', crop: { x: 480, y: 270, width: 960, height: 540 } }), plan(), target, {
			time: 0,
			clips: [],
			sources: new Map(),
			windowSeconds: 0.1
		});

		expect(clipRects).toEqual([[480, 270, 960, 540]]);
		expect(fills).toEqual([[0, 0, 1920, 1080]]);
		expect(context.fillStyle).toBe('#2a6fdb');
	});
});

describe('filling the background', () => {
	it('fills the whole canvas with black', () => {
		const fills: number[][] = [];
		const context = {
			fillStyle: '',
			fillRect: (...args: number[]) => fills.push(args)
		} as unknown as CanvasRenderingContext2D;
		fillBlack(context, FRAME);
		expect(fills).toEqual([[0, 0, FRAME.width, FRAME.height]]);
		expect(context.fillStyle).toBe('#000000');
	});
});
