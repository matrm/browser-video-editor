import { describe, expect, it } from 'vitest';
import { formatClock, formatSeconds, formatTime } from './time';

describe('time formatting', () => {
	it('formats seconds with centiseconds', () => {
		expect(formatTime(75.5)).toBe('01:15.50');
		expect(formatTime(59.999)).toBe('00:59.99');
		expect(formatTime(3661.25)).toBe('1:01:01.25');
	});

	it('keeps the centisecond of decimal times that binary floats round down', () => {
		expect(formatTime(0.29)).toBe('00:00.29');
		expect(formatTime(0.58)).toBe('00:00.58');
		expect(formatTime(10.29)).toBe('00:10.29');
		expect(formatTime(0.999999999)).toBe('00:00.99');
	});

	it('clamps invalid or negative times to zero', () => {
		expect(formatTime(-3)).toBe('00:00.00');
		expect(formatTime(Number.NaN)).toBe('00:00.00');
		expect(formatClock(-1)).toBe('00:00');
	});

	it('formats clocks with hours only when needed', () => {
		expect(formatClock(59.9)).toBe('00:59');
		expect(formatClock(3600)).toBe('1:00:00');
	});

	it('formats ffmpeg seconds with fixed precision', () => {
		expect(formatSeconds(2)).toBe('2.000000');
		expect(formatSeconds(1.23456789)).toBe('1.234568');
	});
});
