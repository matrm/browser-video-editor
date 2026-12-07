import { describe, expect, it } from 'vitest';
import { FrameEncoder, type FrameEncoderOptions } from './encoder';
import { buildPalette } from './quantize';

const WIDTH = 4;
const HEIGHT = 4;

function frame(fill: [number, number, number], patches: Array<[number, number, number, number, number]> = []): Uint8ClampedArray {
	const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
	for (let index = 0; index < WIDTH * HEIGHT; index += 1) {
		pixels[index * 4] = fill[0];
		pixels[index * 4 + 1] = fill[1];
		pixels[index * 4 + 2] = fill[2];
		pixels[index * 4 + 3] = 255;
	}
	for (const [x, y, r, g, b] of patches) {
		const offset = (y * WIDTH + x) * 4;
		pixels[offset] = r;
		pixels[offset + 1] = g;
		pixels[offset + 2] = b;
	}
	return pixels;
}

function createEncoder(options: Partial<FrameEncoderOptions> = {}): FrameEncoder {
	const globalPalette = buildPalette(frame([0, 0, 0]), { maxColors: 8, transparent: true });
	return new FrameEncoder({
		width: WIDTH,
		height: HEIGHT,
		colors: 8,
		dither: false,
		transparentBackground: false,
		globalPalette,
		...options
	});
}

describe('gif frame encoder', () => {
	it('merges repeated frames and adds their delays', () => {
		const encoder = createEncoder();
		expect(encoder.push(frame([255, 0, 0]), 8)).toBeNull();
		expect(encoder.push(frame([255, 0, 0]), 9)).toBeNull();
		const red = encoder.push(frame([0, 255, 0]), 8);
		expect(red?.delay).toBe(17);
		expect(encoder.flush()?.delay).toBe(8);
	});

	it('splits a merged hold that overflows the GIF delay field', () => {
		const encoder = createEncoder();
		expect(encoder.push(frame([255, 0, 0]), 40_000)).toBeNull();
		const first = encoder.push(frame([255, 0, 0]), 40_000);
		expect(first?.delay).toBe(0xffff);
		const rest = encoder.flush();
		expect(rest?.delay).toBe(80_000 - 0xffff);
	});

	it('writes the first frame full and later frames as the changed region', () => {
		const encoder = createEncoder();
		expect(encoder.push(frame([0, 0, 0]), 8)).toBeNull();
		const first = encoder.push(frame([0, 0, 0], [[2, 3, 255, 255, 255]]), 8);
		expect(first).not.toBeNull();
		expect(first?.x).toBe(0);
		expect(first?.width).toBe(WIDTH);
		const delta = encoder.flush();
		expect(delta?.x).toBe(2);
		expect(delta?.y).toBe(3);
		expect(delta?.width).toBe(1);
		expect(delta?.height).toBe(1);
		expect(delta?.indexedPixels).toHaveLength(1);
		expect(delta?.transparentIndex).toBe(0);
		expect(delta?.disposal).toBe(1);
	});

	it('ignores differences within the frame tolerance', () => {
		const encoder = createEncoder();
		encoder.push(frame([100, 100, 100]), 8);
		expect(encoder.push(frame([104, 100, 100]), 9)).toBeNull();
		const changed = encoder.push(frame([150, 100, 100]), 8);
		expect(changed?.delay).toBe(17);
	});

	it('keeps redrawing when small changes add up', () => {
		const encoder = createEncoder();
		encoder.push(frame([0, 0, 0]), 8);
		expect(encoder.push(frame([6, 6, 6]), 8)).toBeNull();
		const drifted = encoder.push(frame([12, 12, 12]), 8);
		expect(drifted).not.toBeNull();
		const last = encoder.flush();
		expect(last?.indexedPixels.length).toBeGreaterThan(0);
	});

	it('leaves the frames it was given untouched', () => {
		// The encoder owns its diff buffer, so a frame the caller still holds has
		// to come back exactly as it was handed over.
		const encoder = createEncoder();
		const first = frame([0, 0, 0]);
		const second = frame([255, 255, 255]);
		const firstCopy = first.slice();

		expect(encoder.push(first, 8)).toBeNull();
		encoder.push(second, 8);
		encoder.flush();

		expect([...first]).toEqual([...firstCopy]);
	});

	it('uses full frames that restore the background when it is transparent', () => {
		const encoder = createEncoder({ transparentBackground: true });
		encoder.push(frame([255, 0, 0]), 8);
		const second = encoder.push(frame([0, 255, 0]), 8);
		expect(second?.disposal).toBe(2);
		expect(second?.x).toBe(0);
		expect(second?.width).toBe(WIDTH);
		expect(second?.height).toBe(HEIGHT);
		expect(encoder.flush()?.disposal).toBe(2);
	});
});
