// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { frameSequenceScript, needsRasterizedInput, rasterizeImageInput } from './image-inputs';

function avifAsset(overrides = {}) {
	return testAsset({
		kind: 'image',
		name: 'photo.avif',
		file: new File([], 'photo.avif', { type: 'image/avif' }),
		width: 10,
		height: 10,
		...overrides
	});
}

// Builds a png from chunk types and payload lengths.
function pngBytes(...chunks: [string, number][]): Uint8Array<ArrayBuffer> {
	const bytes: number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	for (const [type, length] of chunks) {
		bytes.push((length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
		for (const char of type) bytes.push(char.charCodeAt(0));
		bytes.push(...new Array<number>(length).fill(0), 0, 0, 0, 0);
	}
	return Uint8Array.from(bytes);
}

// Builds a webp of zero-length chunks for the given chunk types.
function webpBytes(types: string[]): Uint8Array<ArrayBuffer> {
	const body: number[] = [];
	for (const type of types) body.push(...[...type].map((char) => char.charCodeAt(0)), 0, 0, 0, 0);
	const size = body.length + 4;
	const bytes = [...'RIFF'].map((char) => char.charCodeAt(0));
	bytes.push(size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, (size >>> 24) & 0xff);
	bytes.push(...[...'WEBP'].map((char) => char.charCodeAt(0)));
	return Uint8Array.from([...bytes, ...body]);
}

// Stubs the canvas so drawing records what it was given and encoding returns
// the same bytes for every frame.
function stubCanvas(drawImage: (source: unknown) => void): void {
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
		() => ({ drawImage: (source: unknown) => drawImage(source) }) as unknown as CanvasRenderingContext2D
	);
	vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback) => {
		callback(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
	});
}

// Answers animation decodes the way the browser does for a two-frame file.
function stubAnimationDecoding(): void {
	class FakeImageDecoder {
		tracks = {
			ready: Promise.resolve(),
			selectedTrack: { animated: true, frameCount: 2 }
		};

		async decode({ frameIndex }: { frameIndex: number }) {
			return {
				image: {
					timestamp: frameIndex * 500_000,
					duration: 500_000,
					close: () => undefined
				}
			};
		}

		close(): void {}
	}
	vi.stubGlobal('ImageDecoder', FakeImageDecoder);
	vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 10, height: 10, close: () => undefined })));
}

describe('rasterized export inputs', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('marks avif images and animated webp files for rasterization', async () => {
		expect(await needsRasterizedInput(avifAsset())).toBe(true);
		const animatedWebp = new File([webpBytes(['VP8X', 'ANIM'])], 'loop.webp', { type: 'image/webp' });
		expect(await needsRasterizedInput(testAsset({ kind: 'image', name: 'loop.webp', file: animatedWebp }))).toBe(true);
		const stillWebp = new File([webpBytes(['VP8 '])], 'photo.webp', { type: 'image/webp' });
		expect(await needsRasterizedInput(testAsset({ kind: 'image', name: 'photo.webp', file: stillWebp }))).toBe(false);
		expect(await needsRasterizedInput(testAsset({ kind: 'image', name: 'photo.png', file: new File([], 'photo.png', { type: 'image/png' }) }))).toBe(false);
		expect(await needsRasterizedInput(testAsset({ name: 'clip.avif', file: new File([], 'clip.avif') }))).toBe(false);
	});

	it('marks animated gif and apng files for rasterization', async () => {
		const gif = testAsset({ kind: 'image', name: 'loop.gif', file: new File([], 'loop.gif', { type: 'image/gif' }), animated: true });
		expect(await needsRasterizedInput(gif)).toBe(true);

		const apngFile = new File([pngBytes(['IHDR', 13], ['acTL', 8], ['IDAT', 4], ['IEND', 0])], 'loop.png', { type: 'image/png' });
		const apng = testAsset({ kind: 'image', name: 'loop.png', file: apngFile, animated: true });
		expect(await needsRasterizedInput(apng)).toBe(true);

		// A file the browser could not decode as an animation keeps the
		// demuxer path, which can still animate it.
		expect(await needsRasterizedInput(testAsset({ kind: 'image', name: 'still.gif', file: new File([], 'still.gif', { type: 'image/gif' }) }))).toBe(false);
		expect(await needsRasterizedInput(testAsset({ kind: 'image', name: 'still.png', file: apngFile }))).toBe(false);
	});

	it('builds a frame list that shows each frame for its own time', () => {
		// The last frame is listed again so the demuxer counts its duration.
		expect(frameSequenceScript(['f0.png', 'f1.png'], [0, 0.5], 1.2)).toBe(
			['ffconcat version 1.0', 'file f0.png', 'duration 0.500000', 'file f1.png', 'duration 0.700000', 'file f1.png'].join('\n')
		);
	});

	it('rasterizes a still into a png FFmpeg can read', async () => {
		const bitmap = { width: 10, height: 10, close: vi.fn() };
		vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
		const drawn: unknown[] = [];
		stubCanvas((source) => drawn.push(source));

		const result = await rasterizeImageInput(avifAsset(), 'input-0');
		expect(result.sequence).toBe(false);
		expect(result.entry).toBe('input-0.png');
		expect(result.files.map((file) => file.name)).toEqual(['input-0.png']);
		expect([...result.files[0].data]).toEqual([1, 2, 3]);
		expect(drawn).toEqual([bitmap]);
		// The decoded image is dropped once it is drawn.
		expect(bitmap.close).toHaveBeenCalled();
	});

	it('writes an animation as a frame list with its frame timings', async () => {
		stubAnimationDecoding();
		const drawn: unknown[] = [];
		stubCanvas((source) => drawn.push(source));

		const result = await rasterizeImageInput(avifAsset({ animated: true, duration: 1 }), 'input-1');
		expect(result.sequence).toBe(true);
		expect(result.entry).toBe('input-1.txt');
		expect(result.files.map((file) => file.name)).toEqual(['input-1-0.png', 'input-1-1.png', 'input-1.txt']);
		expect(drawn).toHaveLength(2);
		const script = new TextDecoder().decode(result.files[2].data);
		expect(script).toBe(
			['ffconcat version 1.0', 'file input-1-0.png', 'duration 0.500000', 'file input-1-1.png', 'duration 0.500000', 'file input-1-1.png'].join('\n')
		);
	});

	it('draws a single frame when the browser cannot decode the animation', async () => {
		// Without animation decoding the image showed as a still in the
		// preview, and the export follows with the same single frame instead
		// of handing FFmpeg a file it cannot read.
		const bitmap = { width: 10, height: 10, close: vi.fn() };
		vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
		stubCanvas(() => undefined);
		const webp = testAsset({
			kind: 'image',
			name: 'loop.webp',
			file: new File([webpBytes(['VP8X', 'ANIM'])], 'loop.webp', { type: 'image/webp' }),
			width: 10,
			height: 10
		});
		const result = await rasterizeImageInput(webp, 'input-0');
		expect(result.sequence).toBe(false);
		expect(result.entry).toBe('input-0.png');
	});

	it('reports a clear error when the image cannot be decoded', async () => {
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => {
				throw new Error('no decoder');
			})
		);
		await expect(rasterizeImageInput(avifAsset(), 'input-0')).rejects.toThrow(/prepared for export/i);
	});
});
