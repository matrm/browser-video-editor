import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testAsset } from '../test-helpers';
import { DecodedVideoSource } from './decoded-frame-source';

// A scripted stand in for the demuxer and decoder, so the reader can be driven
// over frames that a real file would take a while to produce.
const state = vi.hoisted(() => ({
	frames: [] as { timestamp: number; duration: number }[],
	ranges: 0,
	rotation: 0,
	flip: false,
	transforms: 0
}));

vi.mock('mediabunny', () => {
	class FakeSample {
		readonly rotation = state.rotation;
		readonly flip = state.flip;
		readonly codedWidth = 1920;
		readonly codedHeight = 1080;
		readonly displayWidth = 1920;
		readonly displayHeight = 1080;
		readonly timestamp: number;
		readonly duration: number;

		constructor(timestamp: number, duration: number) {
			this.timestamp = timestamp;
			this.duration = duration;
		}

		close(): void {}

		async transform(): Promise<FakeSample> {
			state.transforms += 1;
			return new FakeSample(this.timestamp, this.duration);
		}

		toVideoFrame(): VideoFrame {
			return { timestamp: Math.round(this.timestamp * 1e6), close: () => undefined } as unknown as VideoFrame;
		}
	}

	class FakeSink {
		// Like the real sink: samples start at or after the requested time.
		samples(start = 0) {
			state.ranges += 1;
			return (async function* () {
				for (const frame of state.frames) {
					if (frame.timestamp < start - 1e-9) continue;
					yield new FakeSample(frame.timestamp, frame.duration);
				}
			})();
		}

		// Like the real sink's getSample: the last frame starting at or before
		// the requested time, or null before the first frame.
		async getSample(timestamp: number) {
			let found: FakeSample | null = null;
			for (const frame of state.frames) {
				if (frame.timestamp <= timestamp + 1e-9) found = new FakeSample(frame.timestamp, frame.duration);
			}
			return found;
		}
	}

	return {
		ALL_FORMATS: [],
		BlobSource: class {},
		Input: class {
			async getPrimaryVideoTrack() {
				return { canDecode: async () => true };
			}
		},
		VideoSampleSink: FakeSink
	};
});

function frameTimestamp(source: unknown): number {
	return (source as { timestamp: number }).timestamp / 1e6;
}

describe('decoded video source', () => {
	beforeEach(() => {
		vi.stubGlobal('VideoDecoder', class {});
		state.ranges = 0;
		state.rotation = 0;
		state.flip = false;
		state.transforms = 0;
	});

	it('turns a source whose orientation keeps its coded size', async () => {
		// A half turn and a horizontal flip keep the coded dimensions, so the
		// display size alone cannot tell that the decoder's frames are stored
		// unturned. Both orientations still have to be applied.
		for (const [rotation, flip] of [
			[180, false],
			[0, true]
		] as const) {
			state.rotation = rotation;
			state.flip = flip;
			state.transforms = 0;
			state.frames = [
				{ timestamp: 0, duration: 1 },
				{ timestamp: 1, duration: 1 }
			];
			const source = await DecodedVideoSource.open(testAsset({ name: 'clip.mp4' }), 0);
			expect(source).not.toBeNull();
			expect(state.transforms).toBeGreaterThan(0);

			const before = state.transforms;
			await source?.frameAt(0);
			expect(state.transforms).toBeGreaterThan(before);
			source?.dispose();
		}
	});

	it('shows the frame before a gap for a time no frame covers', async () => {
		// The frame at one second ends after a twentieth of a second and the next
		// one only starts at two, so nothing covers the time in between.
		state.frames = [
			{ timestamp: 0, duration: 1 },
			{ timestamp: 1, duration: 0.05 },
			{ timestamp: 2, duration: 1 }
		];
		const source = await DecodedVideoSource.open(testAsset({ name: 'clip.webm' }), 0);
		expect(source).not.toBeNull();

		const frame = await source?.frameAt(1.5);

		// The frame before the gap is held, as a player holds it, and the reader
		// does not reopen the range over and over to look for a frame that is not
		// there.
		expect(frameTimestamp(frame)).toBe(1);
		expect(state.ranges).toBe(1);
		source?.dispose();
	});

	it('reads the range again when the time moves behind the frames it holds', async () => {
		state.frames = [
			{ timestamp: 0, duration: 1 },
			{ timestamp: 1, duration: 1 },
			{ timestamp: 2, duration: 1 }
		];
		const source = await DecodedVideoSource.open(testAsset({ name: 'clip.webm' }), 0);
		expect(source).not.toBeNull();

		expect(frameTimestamp(await source?.frameAt(2.5))).toBe(2);
		// Two clips of one source share a reader, so the second one can ask for an
		// earlier time than the first. The read must reopen on the frame that
		// covers the time, not on the next frame after it.
		expect(frameTimestamp(await source?.frameAt(0.5))).toBe(0);
		expect(state.ranges).toBe(2);
		source?.dispose();
	});

	it('opens on the frame that covers a mid-frame source start', async () => {
		state.frames = Array.from({ length: 30 }, (_, index) => ({ timestamp: index / 30, duration: 1 / 30 }));
		const source = await DecodedVideoSource.open(testAsset({ name: 'clip.mp4' }), 0.05);
		expect(source).not.toBeNull();

		// The frame covering 0.05 starts at 1/30, not at 2/30.
		expect(frameTimestamp(await source?.frameAt(0.05))).toBeCloseTo(1 / 30, 6);
		source?.dispose();
	});

	it('keeps reading forward without reopening the range', async () => {
		state.frames = [
			{ timestamp: 0, duration: 0.5 },
			{ timestamp: 0.5, duration: 0.5 },
			{ timestamp: 1, duration: 0.5 }
		];
		const source = await DecodedVideoSource.open(testAsset({ name: 'clip.webm' }), 0);
		expect(source).not.toBeNull();

		expect(frameTimestamp(await source?.frameAt(0.25))).toBe(0);
		expect(frameTimestamp(await source?.frameAt(0.75))).toBe(0.5);
		expect(frameTimestamp(await source?.frameAt(1.25))).toBe(1);
		expect(state.ranges).toBe(1);
		source?.dispose();
	});
});
