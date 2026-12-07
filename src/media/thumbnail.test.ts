// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawThumbnail } from './thumbnail';

interface StubCanvas {
	width: number;
	height: number;
	drawn: { width: number; height: number };
}

// A canvas stub that records the size drawThumbnail gives it and reports the
// data URL the backing would.
function stubCanvas(data: string): StubCanvas {
	const canvas: StubCanvas & { getContext: () => unknown; toDataURL: () => string } = {
		width: 0,
		height: 0,
		drawn: { width: 0, height: 0 },
		getContext: () => ({
			drawImage: (_source: unknown, _x: number, _y: number, width: number, height: number) => {
				canvas.drawn = { width, height };
			}
		}),
		toDataURL: () => data
	};
	vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
		if (tag === 'canvas') return canvas;
		return document.createElementNS('http://www.w3.org/1999/xhtml', tag);
	}) as typeof document.createElement);
	return canvas;
}

afterEach(() => vi.restoreAllMocks());

describe('thumbnail drawing', () => {
	it('scales a wide source down to the thumbnail width', () => {
		const canvas = stubCanvas('data:image/jpeg;base64,ok');
		expect(drawThumbnail({} as CanvasImageSource, 1000, 500)).toBe('data:image/jpeg;base64,ok');
		expect(canvas.width).toBe(160);
		expect(canvas.height).toBe(80);
		expect(canvas.drawn).toEqual({ width: 160, height: 80 });
	});

	it('caps the height of a very tall source', () => {
		const canvas = stubCanvas('data:image/jpeg;base64,ok');
		drawThumbnail({} as CanvasImageSource, 200, 150_000);
		// A canvas past the browser's limit cannot be backed, so the draw size
		// has to stay inside it.
		expect(canvas.height).toBeLessThanOrEqual(4096);
		expect(canvas.drawn).toEqual({ width: canvas.width, height: canvas.height });
	});

	it('caps the height of a source too narrow for the width bound', () => {
		const canvas = stubCanvas('data:image/jpeg;base64,ok');
		const sources = [
			[9, 8192],
			[1, 100_000],
			[16, 10_000],
			[4097, 4097]
		];
		for (const [width, height] of sources) {
			drawThumbnail({} as CanvasImageSource, width, height);
			// A canvas past the browser's limit cannot be backed, whether the
			// width or the height is the dimension that binds the scale.
			expect(canvas.width).toBeGreaterThanOrEqual(1);
			expect(canvas.width).toBeLessThanOrEqual(160);
			expect(canvas.height).toBeGreaterThanOrEqual(1);
			expect(canvas.height).toBeLessThanOrEqual(4096);
			expect(canvas.drawn).toEqual({ width: canvas.width, height: canvas.height });
		}
	});

	it('reports a canvas the browser could not back as no thumbnail', () => {
		stubCanvas('data:,');
		expect(drawThumbnail({} as CanvasImageSource, 100, 100)).toBeNull();
	});

	it('has no thumbnail for a source without pixels', () => {
		stubCanvas('data:image/jpeg;base64,ok');
		expect(drawThumbnail({} as CanvasImageSource, 0, 100)).toBeNull();
		expect(drawThumbnail({} as CanvasImageSource, 100, 0)).toBeNull();
	});
});
