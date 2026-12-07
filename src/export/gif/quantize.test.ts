import { describe, expect, it } from 'vitest';
import {
	accumulatePalette,
	buildPalette,
	createPaletteAccumulator,
	mapFrame,
	paletteFromAccumulator,
	type AccumulateOptions,
	type PaletteOptions
} from './quantize';

type QuantizeOptions = PaletteOptions & AccumulateOptions & { dither?: boolean };

function quantize(pixels: Uint8ClampedArray, width: number, options: QuantizeOptions = {}) {
	const transparentIndex = options.transparent === true ? 0 : null;
	const palette = buildPalette(pixels, options);
	const { indexedPixels } = mapFrame(pixels, width, palette, {
		dither: options.dither,
		mask: options.mask,
		alphaThreshold: options.alphaThreshold,
		transparentIndex
	});
	return { palette, indexedPixels };
}

function frameFromColors(colors: number[][], repeat = 1): Uint8ClampedArray {
	const pixels = new Uint8ClampedArray(colors.length * repeat * 4);
	let offset = 0;
	for (let index = 0; index < repeat; index += 1) {
		for (const [r, g, b] of colors) {
			pixels[offset] = r;
			pixels[offset + 1] = g;
			pixels[offset + 2] = b;
			pixels[offset + 3] = 255;
			offset += 4;
		}
	}
	return pixels;
}

function containsColor(palette: number[], r: number, g: number, b: number): boolean {
	return palette.some((color) => ((color >> 16) & 0xff) === r && ((color >> 8) & 0xff) === g && (color & 0xff) === b);
}

function isPowerOfTwo(value: number): boolean {
	return value >= 2 && (value & (value - 1)) === 0;
}

describe('gif quantization', () => {
	it('produces a power-of-two palette with at most 256 colors', () => {
		const pixels = frameFromColors([
			[0, 0, 0],
			[255, 255, 255],
			[255, 0, 0]
		]);
		const palette = buildPalette(pixels, { maxColors: 256 });
		expect(isPowerOfTwo(palette.length)).toBe(true);
		expect(palette.length).toBeLessThanOrEqual(256);
	});

	it('keeps exact colors for frames with few distinct colors', () => {
		const colors = [
			[10, 200, 30],
			[240, 20, 90]
		];
		const pixels = frameFromColors(colors, 10);
		const { palette, indexedPixels } = quantize(pixels, colors.length, { maxColors: 256 });
		for (let index = 0; index < indexedPixels.length; index += 1) {
			const color = palette[indexedPixels[index]];
			const source = colors[index % colors.length];
			expect(color).toBe((source[0] << 16) | (source[1] << 8) | source[2]);
		}
	});

	it('limits the palette to the requested color count', () => {
		const colors: number[][] = [];
		for (let value = 0; value < 64; value += 1) {
			colors.push([value * 4, 255 - value * 4, (value * 8) % 256]);
		}
		const pixels = frameFromColors(colors, 4);
		const palette = buildPalette(pixels, { maxColors: 16 });
		expect(palette.length).toBe(16);
		const { indexedPixels } = quantize(pixels, colors.length, { maxColors: 16 });
		for (const index of indexedPixels) {
			expect(index).toBeLessThan(palette.length);
		}
	});

	it('maps every pixel of a solid frame to its color', () => {
		const pixels = frameFromColors([[12, 34, 56]], 100);
		const { palette, indexedPixels } = quantize(pixels, 1, { maxColors: 256 });
		const index = indexedPixels[0];
		for (const pixelIndex of indexedPixels) {
			expect(pixelIndex).toBe(index);
		}
		const color = palette[index];
		expect(((color >> 16) & 0xff)).toBeCloseTo(12, 0);
		expect(((color >> 8) & 0xff)).toBeCloseTo(34, 0);
		expect((color & 0xff)).toBeCloseTo(56, 0);
	});

	it('keeps distinct colors on separate palette entries', () => {
		const colors = [
			[250, 0, 0],
			[0, 250, 0],
			[0, 0, 250]
		];
		const { indexedPixels } = quantize(frameFromColors(colors, 5), colors.length, { maxColors: 256 });
		expect(new Set(indexedPixels).size).toBe(3);
	});

	it('dithers deterministically and stays inside the palette', () => {
		const colors: number[][] = [];
		for (let value = 0; value < 256; value += 1) {
			colors.push([value, value, value]);
		}
		const pixels = frameFromColors(colors, 1);
		const dithered = quantize(pixels, colors.length, { maxColors: 4, dither: true });
		const repeated = quantize(pixels, colors.length, { maxColors: 4, dither: true });
		expect(Array.from(dithered.indexedPixels)).toEqual(Array.from(repeated.indexedPixels));
		for (const index of dithered.indexedPixels) {
			expect(index).toBeLessThan(dithered.palette.length);
		}
		const plain = quantize(pixels, colors.length, { maxColors: 4 });
		expect(Array.from(dithered.indexedPixels)).not.toEqual(Array.from(plain.indexedPixels));
	});

	it('maps dithered pixels in a shared color bucket to their own nearest entries', () => {
		const pixels = new Uint8ClampedArray(4 * 4 * 4).fill(255);
		pixels[1 * 4] = 64;
		pixels[1 * 4 + 1] = 0;
		pixels[1 * 4 + 2] = 0;
		pixels[13 * 4] = 72;
		pixels[13 * 4 + 1] = 0;
		pixels[13 * 4 + 2] = 0;
		const palette = buildPalette(pixels);
		expect(palette[0]).toBe(0x400000);
		expect(palette[1]).toBe(0x480000);
		// Dithering nudges the two red values to 65 and 71, which a coarse
		// color bucket would merge even though their palette entries differ.
		const { indexedPixels } = mapFrame(pixels, 4, palette, { dither: true });
		expect(indexedPixels[1]).toBe(0);
		expect(indexedPixels[13]).toBe(1);
	});

	it('reserves index 0 for transparency and keeps the real colors', () => {
		const pixels = frameFromColors([
			[10, 200, 30],
			[240, 20, 90]
		], 10);
		const palette = buildPalette(pixels, { maxColors: 16, transparent: true });
		expect(palette[0]).toBe(0);
		expect(containsColor(palette.slice(1), 10, 200, 30)).toBe(true);
		expect(containsColor(palette.slice(1), 240, 20, 90)).toBe(true);
		expect(isPowerOfTwo(palette.length)).toBe(true);
	});

	it('maps masked pixels to the transparent index', () => {
		const pixels = frameFromColors([
			[10, 20, 30],
			[200, 100, 50]
		]);
		const mask = new Uint8Array([1, 0]);
		const palette = buildPalette(pixels, { maxColors: 16, transparent: true, mask });
		const { indexedPixels } = mapFrame(pixels, 2, palette, { mask, transparentIndex: 0 });
		expect(indexedPixels[0]).not.toBe(0);
		expect(indexedPixels[1]).toBe(0);
	});

	it('skips transparent pixels when building a palette', () => {
		const pixels = frameFromColors([
			[255, 0, 0],
			[0, 0, 255]
		]);
		pixels[3] = 0;
		const palette = buildPalette(pixels, { maxColors: 16, transparent: true, alphaThreshold: 128 });
		expect(containsColor(palette, 0, 0, 255)).toBe(true);
		expect(containsColor(palette.slice(1), 255, 0, 0)).toBe(false);
	});

	it('builds one palette from several accumulated frames', () => {
		const accumulator = createPaletteAccumulator();
		accumulatePalette(accumulator, frameFromColors([[255, 0, 0]], 10));
		accumulatePalette(accumulator, frameFromColors([[0, 0, 255]], 10));
		const palette = paletteFromAccumulator(accumulator, { maxColors: 16 });
		expect(containsColor(palette, 255, 0, 0)).toBe(true);
		expect(containsColor(palette, 0, 0, 255)).toBe(true);
	});

	it('reports the mapping error for palette comparison', () => {
		const pixels = frameFromColors([[255, 0, 0]], 4);
		const palette = buildPalette(pixels, { maxColors: 16 });
		const exact = mapFrame(pixels, 1, palette);
		expect(exact.error).toBe(0);
		const wrong = mapFrame(pixels, 1, [0x0000ff, 0x0000ff]);
		expect(wrong.error).toBeGreaterThan(0);
	});

	it('weighs the channels by the sensitivity of the eye', () => {
		// Two palette entries differ from the pixel by the same amount, one only
		// in red and the other only in blue. The nearer one is the entry whose
		// channel the eye is less sensitive to, which is blue.
		const pixels = frameFromColors([[100, 100, 100]], 1);
		const packed = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b;
		const { indexedPixels } = mapFrame(pixels, 1, [packed(200, 100, 100), packed(100, 100, 200)]);
		expect(indexedPixels[0]).toBe(1);
	});
});
