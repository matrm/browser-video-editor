import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import type { ExportPlan } from './export-plan';
import { detectSourceFps, estimateFrameRate } from './source-fps';

// The frames of a source at a rate, with their timestamps on a grid of the
// given step, the way a container stores them. A millisecond grid is what a
// webm uses, and no grid at all is what an mp4 with a large timescale uses.
function frameTimes(rate: number, count: number, step = 0.001): number[] {
	const times: number[] = [];
	for (let index = 0; index < count; index += 1) {
		const time = index / rate;
		times.push(step > 0 ? Math.round(time / step) * step : time);
	}
	return times;
}

describe('source frame rate', () => {
	it('measures a source whose timestamps sit on a millisecond grid', () => {
		// The grid rounds the frame interval down, so the smallest gap between
		// two frames is shorter than the real one and the rate it gives is too
		// high.
		expect(estimateFrameRate(frameTimes(30, 12))).toBe(30);
		expect(estimateFrameRate(frameTimes(60, 12))).toBe(60);
		expect(estimateFrameRate(frameTimes(24, 12))).toBe(24);
		expect(estimateFrameRate(frameTimes(25, 12))).toBe(25);
	});

	it('measures a source whose timestamps sit on a fine grid', () => {
		expect(estimateFrameRate(frameTimes(30, 12, 0))).toBe(30);
		expect(estimateFrameRate(frameTimes(60, 12, 0))).toBe(60);
	});

	it('measures a source that presented a frame twice', () => {
		// A display that runs faster than the source presents the same frame
		// again, which shows up as two frames at the same time.
		const times: number[] = [];
		for (const time of frameTimes(30, 6)) times.push(time, time);
		expect(estimateFrameRate(times)).toBe(30);
	});

	it('measures a source whose frames were dropped', () => {
		// A frame the browser dropped stretches the gap it leaves behind, and
		// the rate is measured from the frames that were presented.
		const times = frameTimes(30, 12, 0).filter((_, index) => index !== 5);
		expect(estimateFrameRate(times)).toBe(30);
	});

	it('keeps the rate of a source that runs at a rate below a whole one', () => {
		// A broadcast source runs at a rate like 29.97, and its timestamps sit
		// on an exact grid, so the rate is measured exactly. Rounding it away
		// would run the picture a tenth of a percent fast against the sound.
		expect(estimateFrameRate(frameTimes(30000 / 1001, 12, 0))).toBeCloseTo(30000 / 1001, 6);
		expect(estimateFrameRate(frameTimes(24000 / 1001, 12, 0))).toBeCloseTo(24000 / 1001, 6);
	});

	it('gives no rate without enough frames', () => {
		expect(estimateFrameRate([])).toBeNull();
		expect(estimateFrameRate([0])).toBeNull();
		expect(estimateFrameRate([0, 0.5])).toBeNull();
	});
});

// A media element that presents frames on play, like a muted hidden video
// would. Its loadeddata event waits for a listener, which is the first event
// the measuring code listens for.
class ProbeVideo {
	src = '';
	muted = false;
	playsInline = false;
	preload = '';
	#callbacks: ((now: number, metadata: { mediaTime: number }) => void)[] = [];

	addEventListener(type: string, listener: () => void): void {
		if (type === 'loadeddata') queueMicrotask(listener);
	}

	removeEventListener(): void {}

	requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void): number {
		this.#callbacks.push(callback);
		return this.#callbacks.length;
	}

	play(): Promise<void> {
		for (let frame = 0; frame < 12; frame += 1) {
			const callbacks = this.#callbacks;
			this.#callbacks = [];
			for (const callback of callbacks) callback(0, { mediaTime: frame / 30 });
		}
		return Promise.resolve();
	}

	pause(): void {}

	removeAttribute(): void {}

	load(): void {}
}

describe('source frame rate probe', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('asks the hidden source to load the frames it measures', async () => {
		const video = new ProbeVideo();
		vi.stubGlobal('document', { createElement: () => video });
		const asset = testAsset({ id: 'asset-1', name: 'clip.mp4' });
		const plan: ExportPlan = {
			video: [
				{
					duration: 1,
					layers: [
						{
							assetId: asset.id,
							assetWidth: asset.width,
							assetHeight: asset.height,
							sourceStart: 0,
							sourceEnd: 1,
							crop: null,
							scale: 1,
							offsetX: 0,
							offsetY: 0
						}
					]
				}
			],
			audio: [],
			duration: 1,
			frameWidth: asset.width,
			frameHeight: asset.height,
			crop: null,
			outputWidth: asset.width,
			outputHeight: asset.height
		};

		expect(await detectSourceFps(plan, new Map([[asset.id, asset]]))).toBe(30);
		// loadeddata is the first frame, and a browser may choose not to fetch
		// it under the default preload setting. The probe needs the frame, so
		// it has to ask for the data instead of waiting for an event that may
		// never arrive.
		expect(video.preload).toBe('auto');
	});
});
