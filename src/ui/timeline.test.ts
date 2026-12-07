import { describe, expect, it } from 'vitest';
import { MIN_ZOOM, TICK_MIN_SPACING } from './constants';
import { chooseTickInterval, rulerTickTimes } from './timeline';

describe('timeline ruler', () => {
	it('never draws ticks past the project duration', () => {
		expect(rulerTickTimes(10.6, 1)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		expect(rulerTickTimes(0.3, 0.1)).toEqual([0, 0.1, 0.2, 0.3]);
	});

	it('keeps the tick at the project end when the interval divides the duration', () => {
		// A multiple of the interval can land a hair past the duration, so the
		// end tick and the label that marks the end of the ruler need a tolerance.
		const ticks = rulerTickTimes(3, 0.2);
		expect(ticks).toHaveLength(16);
		expect(ticks[ticks.length - 1]).toBe(3);
		for (const tick of ticks) expect(tick).toBeLessThanOrEqual(3);
	});

	it('picks the smallest readable tick interval', () => {
		expect(chooseTickInterval(80)).toBe(1);
		expect(chooseTickInterval(10)).toBe(10);
		expect(chooseTickInterval(1)).toBe(120);
		expect(chooseTickInterval(0.02)).toBe(3600);
	});

	it('keeps ruler labels apart at the minimum zoom', () => {
		expect(chooseTickInterval(MIN_ZOOM) * MIN_ZOOM).toBeGreaterThanOrEqual(TICK_MIN_SPACING);
	});
});
