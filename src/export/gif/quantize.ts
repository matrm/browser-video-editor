import { MAX_GIF_COLORS } from '../constants';

const CHANNEL_BITS = 5;
const CHANNEL_LEVELS = 1 << CHANNEL_BITS;
const COLOR_TABLE_SIZE = CHANNEL_LEVELS * CHANNEL_LEVELS * CHANNEL_LEVELS;
const CHANNEL_SHIFT = 8 - CHANNEL_BITS;
// The eye is most sensitive to green and least to blue, so distances weight
// the channels instead of comparing plain RGB distance.
const RED_WEIGHT = 3;
const GREEN_WEIGHT = 4;
const BLUE_WEIGHT = 2;
const KMEANS_ITERATIONS = 4;
// A local palette only replaces the shared one when it clearly wins, so a
// small gain does not cost a per-frame color table.
export const LOCAL_PALETTE_IMPROVEMENT = 0.9;
const TRANSPARENT_COLOR = 0x000000;
// Ordered dithering spreads a color's quantization error over neighboring
// pixels, which breaks up bands in gradients without clustering like an error
// diffusion pass would.
const BAYER_4 = [
	[0, 8, 2, 10],
	[12, 4, 14, 6],
	[3, 11, 1, 9],
	[15, 7, 13, 5]
];
const DITHER_STRENGTH = 32;
// sRGB to linear light, so palette averages are gamma correct.
const SRGB_TO_LINEAR = buildSrgbToLinear();

interface ColorBucket {
	r: number;
	g: number;
	b: number;
	count: number;
	linearR: number;
	linearG: number;
	linearB: number;
}

export interface PaletteAccumulator {
	counts: Uint32Array;
	linearR: Float64Array;
	linearG: Float64Array;
	linearB: Float64Array;
}

export interface PaletteOptions {
	maxColors?: number;
	/** Reserves the first palette index for transparency; no color is assigned to it. */
	transparent?: boolean;
}

export interface AccumulateOptions {
	/** Only pixels with a truthy mask byte are counted. */
	mask?: Uint8Array | null;
	/** Pixels at or below this alpha are skipped. */
	alphaThreshold?: number;
}

export interface MapOptions {
	dither?: boolean;
	mask?: Uint8Array | null;
	alphaThreshold?: number;
	/** Index used for masked or transparent pixels; it is skipped by the color search. */
	transparentIndex?: number | null;
}

export interface MappedFrame {
	indexedPixels: Uint8Array;
	/** Total weighted squared error of the mapping, for palette comparison. */
	error: number;
}

/** Creates an accumulator for building a palette from one or more frames. */
export function createPaletteAccumulator(): PaletteAccumulator {
	return {
		counts: new Uint32Array(COLOR_TABLE_SIZE),
		linearR: new Float64Array(COLOR_TABLE_SIZE),
		linearG: new Float64Array(COLOR_TABLE_SIZE),
		linearB: new Float64Array(COLOR_TABLE_SIZE)
	};
}

/** Adds a frame's pixels to a palette accumulator. */
export function accumulatePalette(accumulator: PaletteAccumulator, pixels: Uint8ClampedArray, options: AccumulateOptions = {}): void {
	const mask = options.mask ?? null;
	const threshold = options.alphaThreshold;
	const pixelCount = Math.floor(pixels.length / 4);
	for (let index = 0; index < pixelCount; index += 1) {
		if (mask !== null && mask[index] === 0) continue;
		const offset = index * 4;
		if (threshold !== undefined && pixels[offset + 3] <= threshold) continue;
		const key = colorKey(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
		accumulator.counts[key] += 1;
		accumulator.linearR[key] += SRGB_TO_LINEAR[pixels[offset]];
		accumulator.linearG[key] += SRGB_TO_LINEAR[pixels[offset + 1]];
		accumulator.linearB[key] += SRGB_TO_LINEAR[pixels[offset + 2]];
	}
}

/** Builds a power-of-two palette from an accumulator, as required by the GIF format. */
export function paletteFromAccumulator(accumulator: PaletteAccumulator, options: PaletteOptions = {}): number[] {
	const maxColors = options.maxColors ?? MAX_GIF_COLORS;
	const transparent = options.transparent === true;
	const buckets = accumulatorBuckets(accumulator);
	const realLimit = transparent ? maxColors - 1 : maxColors;
	let colors = buckets.length <= realLimit ? buckets.map(bucketColor) : medianCutColors(buckets, realLimit);
	if (colors.length > realLimit) colors = colors.slice(0, realLimit);
	if (transparent) colors.unshift(TRANSPARENT_COLOR);
	return padPalette(colors, maxColors);
}

/** Builds a palette from a frame, optionally using only masked or opaque pixels. */
export function buildPalette(pixels: Uint8ClampedArray, options: PaletteOptions & AccumulateOptions = {}): number[] {
	const accumulator = createPaletteAccumulator();
	accumulatePalette(accumulator, pixels, options);
	return paletteFromAccumulator(accumulator, options);
}

/** Maps each pixel to the nearest palette color, optionally masking some out. */
export function mapFrame(pixels: Uint8ClampedArray, width: number, palette: number[], options: MapOptions = {}): MappedFrame {
	const dither = options.dither === true;
	const mask = options.mask ?? null;
	const threshold = options.alphaThreshold;
	const transparentIndex = options.transparentIndex ?? null;
	const firstColor = transparentIndex !== null ? Math.max(transparentIndex + 1, 1) : 0;
	// Key the cache on the exact color, not a coarse bucket: the nearest
	// palette entry is decided at full channel precision, so two colors in one
	// bucket can resolve to different entries.
	const cache = new Map<number, number>();
	const indexedPixels = new Uint8Array(Math.floor(pixels.length / 4));
	const columns = width > 0 ? width : 1;
	let error = 0;
	for (let source = 0, target = 0; source < pixels.length; source += 4, target += 1) {
		const skipped = (mask !== null && mask[target] === 0) || (threshold !== undefined && pixels[source + 3] <= threshold);
		if (skipped) {
			indexedPixels[target] = transparentIndex ?? 0;
			continue;
		}
		const amount = dither ? ditherOffset(target % columns, Math.floor(target / columns)) : 0;
		const r = clampChannel(pixels[source] + amount);
		const g = clampChannel(pixels[source + 1] + amount);
		const b = clampChannel(pixels[source + 2] + amount);
		const key = packColor(r, g, b);
		let index = cache.get(key);
		if (index === undefined) {
			index = nearestColorIndex(palette, r, g, b, firstColor);
			cache.set(key, index);
		}
		indexedPixels[target] = index;
		error += weightedDistance(r, g, b, palette[index]);
	}
	return { indexedPixels, error };
}

function medianCutColors(buckets: ColorBucket[], limit: number): number[] {
	let boxes: ColorBucket[][] = [buckets];
	while (boxes.length < limit) {
		let splitIndex = -1;
		let widest = 0;
		for (let index = 0; index < boxes.length; index += 1) {
			const range = boxRange(boxes[index]);
			if (boxes[index].length > 1 && range > widest) {
				widest = range;
				splitIndex = index;
			}
		}
		if (splitIndex === -1) break;
		const split = splitBox(boxes[splitIndex]);
		if (!split) break;
		boxes = [...boxes.slice(0, splitIndex), ...split, ...boxes.slice(splitIndex + 1)];
	}
	return refinePalette(boxes.map(boxAverage), buckets, KMEANS_ITERATIONS);
}

// Lloyd's algorithm over the color buckets, which is cheap because buckets
// carry their own pixel counts instead of the pixels themselves.
function refinePalette(colors: number[], buckets: ColorBucket[], iterations: number): number[] {
	let centroids = [...colors];
	for (let iteration = 0; iteration < iterations; iteration += 1) {
		const linearR = new Float64Array(centroids.length);
		const linearG = new Float64Array(centroids.length);
		const linearB = new Float64Array(centroids.length);
		const counts = new Uint32Array(centroids.length);
		for (const bucket of buckets) {
			let best = 0;
			let bestDistance = Number.POSITIVE_INFINITY;
			for (let index = 0; index < centroids.length; index += 1) {
				const distance = weightedDistance(bucket.r, bucket.g, bucket.b, centroids[index]);
				if (distance < bestDistance) {
					bestDistance = distance;
					best = index;
				}
			}
			linearR[best] += bucket.linearR;
			linearG[best] += bucket.linearG;
			linearB[best] += bucket.linearB;
			counts[best] += bucket.count;
		}
		centroids = centroids.map((color, index) => {
			if (counts[index] === 0) return color;
			return packColor(
				linearToSrgb(linearR[index] / counts[index]),
				linearToSrgb(linearG[index] / counts[index]),
				linearToSrgb(linearB[index] / counts[index])
			);
		});
	}
	return centroids;
}

function accumulatorBuckets(accumulator: PaletteAccumulator): ColorBucket[] {
	const buckets: ColorBucket[] = [];
	for (let key = 0; key < COLOR_TABLE_SIZE; key += 1) {
		const count = accumulator.counts[key];
		if (count === 0) continue;
		const linearR = accumulator.linearR[key];
		const linearG = accumulator.linearG[key];
		const linearB = accumulator.linearB[key];
		buckets.push({
			r: linearToSrgb(linearR / count),
			g: linearToSrgb(linearG / count),
			b: linearToSrgb(linearB / count),
			count,
			linearR,
			linearG,
			linearB
		});
	}
	return buckets;
}

function boxChannels(box: ColorBucket[]): [keyof ColorBucket, number][] {
	let minR = 255;
	let maxR = 0;
	let minG = 255;
	let maxG = 0;
	let minB = 255;
	let maxB = 0;
	for (const bucket of box) {
		minR = Math.min(minR, bucket.r);
		maxR = Math.max(maxR, bucket.r);
		minG = Math.min(minG, bucket.g);
		maxG = Math.max(maxG, bucket.g);
		minB = Math.min(minB, bucket.b);
		maxB = Math.max(maxB, bucket.b);
	}
	return [
		['r', maxR - minR],
		['g', maxG - minG],
		['b', maxB - minB]
	];
}

function boxRange(box: ColorBucket[]): number {
	return Math.max(...boxChannels(box).map(([, range]) => range));
}

function splitBox(box: ColorBucket[]): [ColorBucket[], ColorBucket[]] | null {
	const channel = boxChannels(box).reduce((widest, candidate) => (candidate[1] > widest[1] ? candidate : widest))[0];
	const sorted = [...box].sort((a, b) => (a[channel] as number) - (b[channel] as number));
	const total = sorted.reduce((sum, bucket) => sum + bucket.count, 0);
	let accumulated = 0;
	let splitIndex = 1;
	for (let index = 0; index < sorted.length - 1; index += 1) {
		accumulated += sorted[index].count;
		splitIndex = index + 1;
		if (accumulated * 2 >= total) break;
	}
	return [sorted.slice(0, splitIndex), sorted.slice(splitIndex)];
}

function bucketColor(bucket: ColorBucket): number {
	return packColor(
		linearToSrgb(bucket.linearR / bucket.count),
		linearToSrgb(bucket.linearG / bucket.count),
		linearToSrgb(bucket.linearB / bucket.count)
	);
}

function boxAverage(box: ColorBucket[]): number {
	let count = 0;
	let linearR = 0;
	let linearG = 0;
	let linearB = 0;
	for (const bucket of box) {
		count += bucket.count;
		linearR += bucket.linearR;
		linearG += bucket.linearG;
		linearB += bucket.linearB;
	}
	if (count === 0) return TRANSPARENT_COLOR;
	return packColor(linearToSrgb(linearR / count), linearToSrgb(linearG / count), linearToSrgb(linearB / count));
}

function padPalette(colors: number[], maxColors: number): number[] {
	const limit = Math.max(2, Math.min(maxColors, MAX_GIF_COLORS));
	let length = 2;
	while (length < colors.length && length < limit) length *= 2;
	const padded = colors.slice(0, length);
	while (padded.length < length) padded.push(padded.length > 0 ? padded[padded.length - 1] : TRANSPARENT_COLOR);
	return padded;
}

function nearestColorIndex(palette: number[], r: number, g: number, b: number, start: number): number {
	let best = start;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (let index = start; index < palette.length; index += 1) {
		const distance = weightedDistance(r, g, b, palette[index]);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = index;
		}
	}
	return best;
}

function weightedDistance(r: number, g: number, b: number, color: number): number {
	const dr = r - ((color >> 16) & 0xff);
	const dg = g - ((color >> 8) & 0xff);
	const db = b - (color & 0xff);
	return dr * dr * RED_WEIGHT + dg * dg * GREEN_WEIGHT + db * db * BLUE_WEIGHT;
}

function ditherOffset(x: number, y: number): number {
	return ((BAYER_4[y & 3][x & 3] + 0.5) / 16 - 0.5) * DITHER_STRENGTH;
}

function clampChannel(value: number): number {
	if (value < 0) return 0;
	if (value > 255) return 255;
	return value;
}

function packColor(r: number, g: number, b: number): number {
	return (r << 16) | (g << 8) | b;
}

function colorKey(r: number, g: number, b: number): number {
	return ((r >> CHANNEL_SHIFT) << (CHANNEL_BITS * 2)) | ((g >> CHANNEL_SHIFT) << CHANNEL_BITS) | (b >> CHANNEL_SHIFT);
}

function buildSrgbToLinear(): Float64Array {
	const table = new Float64Array(256);
	for (let value = 0; value < 256; value += 1) {
		const channel = value / 255;
		table[value] = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	}
	return table;
}

function linearToSrgb(value: number): number {
	const channel = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
	return clampChannel(Math.round(channel * 255));
}
