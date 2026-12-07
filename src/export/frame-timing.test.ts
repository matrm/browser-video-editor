import { describe, expect, it } from 'vitest';
import { frameCount, frameDelay, frameDelays, frameSegments } from './frame-timing';

describe('frame timing', () => {
	it('counts at least one frame per duration', () => {
		expect(frameCount(0.01, 12)).toBe(1);
		expect(frameCount(5, 12)).toBe(60);
	});

	it('distributes frame delays so a second sums to one hundred centiseconds', () => {
		for (const fps of [8, 10, 12, 15, 20]) {
			let total = 0;
			for (let index = 0; index < fps; index += 1) {
				total += frameDelay(index, fps);
			}
			expect(total).toBe(100);
		}
	});

	it('keeps the whole timeline length instead of rounding every part', () => {
		// The delays are laid out over the whole duration, so many short cuts
		// share one sequence instead of each rounding its own frame count and
		// restarting the delay rounding.
		const delays = frameDelays(1, 12);
		expect(delays).toHaveLength(12);
		expect(delays.reduce((sum, delay) => sum + delay, 0)).toBe(100);
	});

	it('stays within half a frame of any duration', () => {
		for (const fps of [8, 10, 12, 15, 20]) {
			for (const duration of [0.4, 2.5, 7.25]) {
				const total = frameDelays(duration, fps).reduce((sum, delay) => sum + delay, 0);
				expect(Math.abs(total - duration * 100)).toBeLessThanOrEqual(Math.ceil(50 / fps));
			}
		}
	});

	it('maps each frame to the segment holding its time', () => {
		expect(frameSegments([0.5, 1, 0.5], 4, 2)).toEqual([0, 0, 1, 1, 1, 1, 2, 2]);
		expect(frameSegments([1], 4, 1)).toEqual([0, 0, 0, 0]);
	});

	it('covers the timeline the render loops walk, not the sum of the segments', () => {
		// Three contiguous clips cut one clip in two. Their lengths sum to a
		// double a hair below the plan duration, which is a frame fewer here.
		const durations = [0.51, 2.0199999999999996, 2.02];
		const total = 4.55;
		const segments = frameSegments(durations, 30, total);
		expect(durations.reduce((sum, duration) => sum + duration, 0)).toBeLessThan(total);
		expect(frameCount(durations.reduce((sum, duration) => sum + duration, 0), 30)).toBe(136);
		expect(segments).toHaveLength(frameCount(total, 30));
		expect(segments).toHaveLength(137);
		// The grid still steps through the cuts instead of holding the last one.
		expect(segments[0]).toBe(0);
		expect(segments[segments.length - 1]).toBe(2);
	});

	it('keeps segments in order when the grid is coarser than the cuts', () => {
		const durations = Array.from({ length: 20 }, () => 0.05);
		const segments = frameSegments(durations, 12, 1);
		expect(segments).toHaveLength(12);
		expect(segments[0]).toBe(0);
		expect(segments[segments.length - 1]).toBe(18);
		for (let index = 1; index < segments.length; index += 1) {
			expect(segments[index]).toBeGreaterThanOrEqual(segments[index - 1]);
		}
	});
});
