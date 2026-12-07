import { afterEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { AnimatedImage, animatedFrameIndex, animatedImageFor } from './animated-image';

describe('animated image frames', () => {
	const starts = [0, 0.5];

	it('picks the frame covering a time', () => {
		expect(animatedFrameIndex(starts, 1, 0)).toBe(0);
		expect(animatedFrameIndex(starts, 1, 0.25)).toBe(0);
		expect(animatedFrameIndex(starts, 1, 0.5)).toBe(1);
		expect(animatedFrameIndex(starts, 1, 0.75)).toBe(1);
	});

	it('picks a frame whose start time is not exactly representable', () => {
		const fractional = [0, 0.1, 0.2];
		const duration = 0.30000000000000004;
		expect(animatedFrameIndex(fractional, duration, 0.1)).toBe(1);
		expect(animatedFrameIndex(fractional, duration, 0.2)).toBe(2);
	});

	it('wraps a time that is an exact multiple of a fractional cycle', () => {
		const fractional = [0, 0.05];
		expect(animatedFrameIndex(fractional, 0.1, 0.3)).toBe(0);
		expect(animatedFrameIndex(fractional, 0.1, 0.6)).toBe(0);
		expect(animatedFrameIndex(fractional, 0.1, 0.9)).toBe(0);
		expect(animatedFrameIndex([0, 0.05, 0.1], 0.15000000000000002, 0.3)).toBe(0);
	});

	it('wraps times past the end of the animation', () => {
		expect(animatedFrameIndex(starts, 1, 1)).toBe(0);
		expect(animatedFrameIndex(starts, 1, 1.25)).toBe(0);
		expect(animatedFrameIndex(starts, 1, 2.5)).toBe(1);
	});

	it('wraps times before the start of the animation', () => {
		expect(animatedFrameIndex(starts, 1, -0.25)).toBe(1);
		expect(animatedFrameIndex(starts, 1, -1)).toBe(0);
		expect(animatedFrameIndex(starts, 1, -1.25)).toBe(1);
	});

	it('handles uneven frame timings', () => {
		const uneven = [0, 0.2, 0.9];
		expect(animatedFrameIndex(uneven, 1.5, 0.95)).toBe(2);
		expect(animatedFrameIndex(uneven, 1.5, 1.4)).toBe(2);
		expect(animatedFrameIndex(uneven, 1.5, 1.5)).toBe(0);
	});

	it('falls back to the first frame without usable timings', () => {
		expect(animatedFrameIndex([], 1, 0.5)).toBe(0);
		expect(animatedFrameIndex(starts, 0, 0.5)).toBe(0);
	});
});

describe('animated image decoding', () => {
	afterEach(() => vi.unstubAllGlobals());

	function stubDecoder(types: string[]): void {
		class FakeImageDecoder {
			tracks = {
				ready: Promise.resolve(),
				selectedTrack: { animated: true, frameCount: 2 }
			};

			constructor(options: { type: string }) {
				types.push(options.type);
			}

			async decode({ frameIndex }: { frameIndex: number }) {
				return {
					image: {
						timestamp: frameIndex * 1000,
						duration: 1000,
						close: () => undefined
					}
				};
			}

			close(): void {}
		}
		vi.stubGlobal('ImageDecoder', FakeImageDecoder);
		vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1 })));
	}

	function stubTimings(timings: { timestamp: number; duration: number }[]): void {
		class FakeImageDecoder {
			tracks = {
				ready: Promise.resolve(),
				selectedTrack: { animated: true, frameCount: timings.length }
			};

			async decode({ frameIndex }: { frameIndex: number }) {
				return {
					image: {
						timestamp: timings[frameIndex].timestamp,
						duration: timings[frameIndex].duration,
						close: () => undefined
					}
				};
			}

			close(): void {}
		}
		vi.stubGlobal('ImageDecoder', FakeImageDecoder);
		vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1 })));
	}

	it('decodes an apng file as a png animation', async () => {
		const types: string[] = [];
		stubDecoder(types);
		const typed = await AnimatedImage.decode(new File([], 'loop.apng', { type: 'image/apng' }));
		const untyped = await AnimatedImage.decode(new File([], 'loop.apng'));
		expect(typed).not.toBeNull();
		expect(untyped).not.toBeNull();
		// APNG data decodes under the png type, which the decoder requires.
		expect(types).toEqual(['image/png', 'image/png']);
	});

	it('holds a zero-delay last frame on screen like a browser does', async () => {
		// Delays [0.5s, 0]: browsers show a frame with a delay below twenty
		// milliseconds for a tenth of a second instead of never showing it.
		stubTimings([
			{ timestamp: 0, duration: 500_000 },
			{ timestamp: 500_000, duration: 0 }
		]);
		const animation = await AnimatedImage.decode(new File([], 'loop.gif', { type: 'image/gif' }));
		expect(animation).not.toBeNull();
		expect(animation?.duration).toBeCloseTo(0.6);
		expect(animation?.frameStarts).toEqual([0, 0.5]);
		expect(animatedFrameIndex(animation!.frameStarts, animation!.duration, 0.55)).toBe(1);
	});

	it('gives a zero-delay middle frame its own window', async () => {
		// A frame that stores no delay and starts where the next one does would
		// otherwise occupy no time at all.
		stubTimings([
			{ timestamp: 0, duration: 1_000_000 },
			{ timestamp: 1_000_000, duration: 0 },
			{ timestamp: 1_000_000, duration: 1_000_000 }
		]);
		const animation = await AnimatedImage.decode(new File([], 'loop.gif', { type: 'image/gif' }));
		expect(animation?.frameStarts).toEqual([0, 1, 1.1]);
		expect(animatedFrameIndex(animation!.frameStarts, animation!.duration, 1.05)).toBe(1);
		expect(animatedFrameIndex(animation!.frameStarts, animation!.duration, 1.5)).toBe(2);
	});

	it('closes a decoded frame when its bitmap cannot be created', async () => {
		const closed: number[] = [];
		class FakeImageDecoder {
			tracks = {
				ready: Promise.resolve(),
				selectedTrack: { animated: true, frameCount: 2 }
			};

			async decode({ frameIndex }: { frameIndex: number }) {
				return {
					image: {
						timestamp: frameIndex * 1000,
						duration: 1000,
						close: () => closed.push(frameIndex)
					}
				};
			}

			close(): void {}
		}
		vi.stubGlobal('ImageDecoder', FakeImageDecoder);
		vi.stubGlobal('createImageBitmap', vi.fn(async () => {
			throw new Error('The frame could not be decoded.');
		}));

		const file = new File([], 'loop.gif', { type: 'image/gif' });
		expect(await AnimatedImage.decode(file)).toBeNull();
		// The decoder hands out a frame that the caller owns, so a failed
		// bitmap has to release it rather than leak it.
		expect(closed).toEqual([0]);
	});

	it('retries a decode that failed instead of keeping the failure', async () => {
		let attempts = 0;
		class FlakyImageDecoder {
			tracks = {
				ready: Promise.resolve(),
				selectedTrack: { animated: true, frameCount: 2 }
			};

			constructor() {
				attempts += 1;
				if (attempts === 1) throw new Error('The decoder is unavailable.');
			}

			async decode({ frameIndex }: { frameIndex: number }) {
				return {
					image: {
						timestamp: frameIndex * 1000,
						duration: 1000,
						close: () => undefined
					}
				};
			}

			close(): void {}
		}
		vi.stubGlobal('ImageDecoder', FlakyImageDecoder);
		vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1, height: 1 })));
		const asset = testAsset({ kind: 'image', file: new File([], 'loop.gif', { type: 'image/gif' }) });

		// The failed decode answers nothing, so the next call decodes again
		// rather than treating the failure as the file's answer.
		expect(await animatedImageFor(asset)).toBeNull();
		expect(await animatedImageFor(asset)).not.toBeNull();
		expect(attempts).toBe(2);
	});
});
