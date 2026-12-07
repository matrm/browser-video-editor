import { GIF_ALPHA_THRESHOLD, GIF_FRAME_TOLERANCE, GIF_MAX_DELAY } from '../constants';
import { buildPalette, LOCAL_PALETTE_IMPROVEMENT, mapFrame, type MapOptions } from './quantize';

export interface EncodedGifFrame {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Null uses the shared palette; otherwise the frame writes its own color table. */
	palette: number[] | null;
	transparentIndex: number;
	indexedPixels: Uint8Array;
	delay: number;
	disposal: number;
}

export interface FrameEncoderOptions {
	width: number;
	height: number;
	colors: number;
	dither: boolean;
	transparentBackground: boolean;
	globalPalette: number[];
}

/**
 * Turns a sequence of rendered frames into GIF frames, merging repeated frames,
 * writing only the pixels that changed and choosing between the shared palette
 * and a per-frame one.
 */
export class FrameEncoder {
	#width: number;
	#height: number;
	#colors: number;
	#dither: boolean;
	#transparentBackground: boolean;
	#globalPalette: number[];
	#mask: Uint8Array;
	// The pixels as last written, so a slow drift keeps redrawing once it adds
	// up instead of staying hidden behind the tolerance.
	#drawn: Uint8ClampedArray | null = null;
	#held: { pixels: Uint8ClampedArray; delay: number } | null = null;

	constructor(options: FrameEncoderOptions) {
		this.#width = options.width;
		this.#height = options.height;
		this.#colors = options.colors;
		this.#dither = options.dither;
		this.#transparentBackground = options.transparentBackground;
		this.#globalPalette = options.globalPalette;
		this.#mask = new Uint8Array(options.width * options.height);
	}

	/** Adds a frame and returns the frame that can now be written, if any. */
	push(pixels: Uint8ClampedArray, delay: number): EncodedGifFrame | null {
		if (this.#held !== null && framesEqual(this.#held.pixels, pixels, this.#transparentBackground)) {
			const merged = this.#held.delay + delay;
			if (merged <= GIF_MAX_DELAY) {
				this.#held.delay = merged;
				return null;
			}
			// The merged hold does not fit the delay field, so the frame is
			// written with the largest delay it can hold and the rest of the
			// hold carries over to the next frame.
			const ready = this.#encode(this.#held.pixels, GIF_MAX_DELAY);
			this.#held = { pixels, delay: merged - GIF_MAX_DELAY };
			return ready;
		}
		const ready = this.#held === null ? null : this.#encode(this.#held.pixels, this.#held.delay);
		this.#held = { pixels, delay };
		return ready;
	}

	/** Returns the last held frame, which ends the sequence. */
	flush(): EncodedGifFrame | null {
		if (this.#held === null) return null;
		const frame = this.#encode(this.#held.pixels, this.#held.delay);
		this.#held = null;
		return frame;
	}

	#encode(pixels: Uint8ClampedArray, delay: number): EncodedGifFrame {
		// A transparent background needs the canvas cleared between frames, so
		// every frame is full and restores the background after it is shown.
		const full = this.#drawn === null || this.#transparentBackground;
		let x = 0;
		let y = 0;
		let width = this.#width;
		let height = this.#height;
		let mask: Uint8Array | null = null;
		if (full) {
			// The frame is copied, since the diff tracks the pixels that were last
			// written in place and a caller is free to reuse its own buffer.
			this.#drawn = pixels.slice();
		} else {
			const bounds = this.#diffBounds(pixels);
			if (bounds !== null) {
				x = bounds.x;
				y = bounds.y;
				width = bounds.width;
				height = bounds.height;
				mask = this.#mask;
			}
		}
		const threshold = this.#transparentBackground ? GIF_ALPHA_THRESHOLD : undefined;
		const localPalette = buildPalette(pixels, { maxColors: this.#colors, transparent: true, mask, alphaThreshold: threshold });
		const mapOptions: MapOptions = {
			dither: this.#dither,
			mask,
			alphaThreshold: threshold,
			transparentIndex: 0
		};
		const sharedMap = mapFrame(pixels, this.#width, this.#globalPalette, mapOptions);
		const localMap = mapFrame(pixels, this.#width, localPalette, mapOptions);
		const useLocal = localMap.error < sharedMap.error * LOCAL_PALETTE_IMPROVEMENT;
		const chosen = useLocal ? localMap : sharedMap;
		return {
			x,
			y,
			width,
			height,
			palette: useLocal ? localPalette : null,
			transparentIndex: 0,
			indexedPixels: mask === null ? chosen.indexedPixels : cropIndices(chosen.indexedPixels, this.#width, x, y, width, height),
			delay,
			disposal: this.#transparentBackground ? 2 : 1
		};
	}

	#diffBounds(current: Uint8ClampedArray): { x: number; y: number; width: number; height: number } | null {
		const base = this.#drawn;
		if (base === null) return null;
		const mask = this.#mask;
		const alphaAware = this.#transparentBackground;
		let minX = this.#width;
		let minY = this.#height;
		let maxX = -1;
		let maxY = -1;
		for (let py = 0; py < this.#height; py += 1) {
			const rowStart = py * this.#width;
			for (let px = 0; px < this.#width; px += 1) {
				const offset = (rowStart + px) * 4;
				const changed = !pixelEqual(base, current, offset, alphaAware);
				mask[rowStart + px] = changed ? 1 : 0;
				if (!changed) continue;
				base[offset] = current[offset];
				base[offset + 1] = current[offset + 1];
				base[offset + 2] = current[offset + 2];
				base[offset + 3] = current[offset + 3];
				if (px < minX) minX = px;
				if (px > maxX) maxX = px;
				if (py < minY) minY = py;
				if (py > maxY) maxY = py;
			}
		}
		if (maxX < 0) return null;
		return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
	}
}

function cropIndices(indices: Uint8Array, stride: number, x: number, y: number, width: number, height: number): Uint8Array {
	const cropped = new Uint8Array(width * height);
	for (let row = 0; row < height; row += 1) {
		const from = (y + row) * stride + x;
		cropped.set(indices.subarray(from, from + width), row * width);
	}
	return cropped;
}

function pixelEqual(a: Uint8ClampedArray, b: Uint8ClampedArray, offset: number, alphaAware: boolean): boolean {
	if (alphaAware) {
		const aTransparent = a[offset + 3] <= GIF_ALPHA_THRESHOLD;
		const bTransparent = b[offset + 3] <= GIF_ALPHA_THRESHOLD;
		if (aTransparent || bTransparent) return aTransparent && bTransparent;
	}
	return (
		Math.abs(a[offset] - b[offset]) <= GIF_FRAME_TOLERANCE &&
		Math.abs(a[offset + 1] - b[offset + 1]) <= GIF_FRAME_TOLERANCE &&
		Math.abs(a[offset + 2] - b[offset + 2]) <= GIF_FRAME_TOLERANCE
	);
}

function framesEqual(a: Uint8ClampedArray, b: Uint8ClampedArray, alphaAware: boolean): boolean {
	if (a.length !== b.length) return false;
	for (let offset = 0; offset < a.length; offset += 4) {
		if (!pixelEqual(a, b, offset, alphaAware)) return false;
	}
	return true;
}
