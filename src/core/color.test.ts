import { describe, expect, it } from 'vitest';
import { DEFAULT_SOLID_COLOR, normalizeHexColor, parseHexColor } from './color';

describe('hex colors', () => {
	it('normalizes a valid color to lowercase', () => {
		expect(normalizeHexColor('#A1B2C3')).toBe('#a1b2c3');
	});

	it('accepts a value without the leading hash', () => {
		expect(parseHexColor('A1B2C3')).toBe('#a1b2c3');
	});

	it('rejects values that are not six digit hex colors', () => {
		expect(parseHexColor('red')).toBeNull();
		expect(parseHexColor('#12345')).toBeNull();
		expect(parseHexColor('#1234567')).toBeNull();
	});

	it('falls back for missing or invalid colors', () => {
		expect(normalizeHexColor(undefined)).toBe(DEFAULT_SOLID_COLOR);
		expect(normalizeHexColor('red')).toBe(DEFAULT_SOLID_COLOR);
		expect(normalizeHexColor('#12345')).toBe(DEFAULT_SOLID_COLOR);
	});
});
