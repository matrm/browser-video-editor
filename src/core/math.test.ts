import { describe, expect, it } from 'vitest';
import { clamp, toEven } from './math';

describe('math helpers', () => {
	it('clamps values to the range', () => {
		expect(clamp(5, 0, 3)).toBe(3);
		expect(clamp(-1, 0, 3)).toBe(0);
		expect(clamp(2, 0, 3)).toBe(2);
	});

	it('rounds down to even values and never below two', () => {
		expect(toEven(10)).toBe(10);
		expect(toEven(4.9)).toBe(4);
		expect(toEven(3)).toBe(2);
		expect(toEven(0)).toBe(2);
	});
});
