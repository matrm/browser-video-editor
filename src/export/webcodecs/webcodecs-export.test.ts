// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addClipToTrack, createClip, createProject } from '../../core/project';
import type { Asset } from '../../core/types';
import { testAsset } from '../../test-helpers';
import { VIDEO_FORMAT_SPECS, type VideoFormat, type WebcodecsFormatSpec } from '../constants';
import {
	audioBufferWindow,
	audioChunkPlan,
	exportWebcodecsVideo,
	mapColor,
	waitForEncoderQueue
} from './webcodecs-export';

function webcodecsSpec(format: VideoFormat): WebcodecsFormatSpec {
	const spec = VIDEO_FORMAT_SPECS[format];
	if (spec.engine !== 'webcodecs') throw new Error('The format is not encoded by the browser.');
	return spec;
}

describe('webcodecs export', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('leaves no encoder open when the canvas has no context', async () => {
		const encoders: FakeVideoEncoder[] = [];
		class FakeVideoEncoder {
			static async isConfigSupported() {
				return { supported: true };
			}
			state = 'configured';
			constructor() {
				encoders.push(this);
			}
			configure(): void {}
			close(): void {
				this.state = 'closed';
			}
		}
		vi.stubGlobal('VideoEncoder', FakeVideoEncoder);
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

		const base = createProject();
		const project = addClipToTrack(base, base.tracks[0].id, createClip('asset-1', 0, 0, 1));
		const assets = new Map<string, Asset>([['asset-1', testAsset()]]);
		await expect(exportWebcodecsVideo(project, assets, { fps: 30 }, webcodecsSpec('mp4-h264'))).rejects.toThrow(/canvas/i);
		// No encoder is left open, even though the export never got as far as
		// using one.
		expect(encoders.every((encoder) => encoder.state === 'closed')).toBe(true);
	});
});

describe('matroska colour mapping', () => {
	it('maps a decoder colour space to the Matroska Colour element values', () => {
		expect(mapColor({ primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false })).toEqual({
			primaries: 1,
			transfer: 1,
			matrix: 1,
			range: 1
		});
		// The range is an enum, not a boolean.
		expect(mapColor({ fullRange: true }).range).toBe(2);
		expect(mapColor({}).range).toBe(0);
		// A decoder that does not report the range leaves it unknown, which the
		// enum records as unspecified rather than as broadcast range.
		expect(mapColor({ fullRange: null }).range).toBe(0);
	});
});

describe('audio segment windows', () => {
	it('clamps a segment to what the decoded buffer holds', () => {
		// A container can describe more audio than the decoder produces, and a
		// start past the decoded end makes the source throw instead of play.
		expect(audioBufferWindow(4, 1, 3)).toEqual({ offset: 1, length: 2 });
		expect(audioBufferWindow(4, 3.5, 5)).toEqual({ offset: 3.5, length: 0.5 });
		expect(audioBufferWindow(4, 0, 4)).toEqual({ offset: 0, length: 4 });
		expect(audioBufferWindow(4, 4.5, 6)).toBeNull();
		expect(audioBufferWindow(4, 2, 2)).toBeNull();
	});
});

// The encoder reports the room it has by firing a dequeue event, so a wait for
// it ends on that event or on a timer when the browser never fires one.
describe('video encoder queue', () => {
	it('does not wait forever when a dequeue event never arrives', async () => {
		vi.useFakeTimers();
		try {
			const encoder = new EventTarget() as unknown as VideoEncoder;
			const waiting = waitForEncoderQueue(encoder, undefined, () => null);
			await vi.advanceTimersByTimeAsync(1000);
			await expect(waiting).resolves.toBeUndefined();
		} finally {
			vi.useRealTimers();
		}
	});

	it('stops waiting when the export is cancelled', async () => {
		const encoder = new EventTarget() as unknown as VideoEncoder;
		const controller = new AbortController();
		const waiting = waitForEncoderQueue(encoder, controller.signal, () => null);
		controller.abort();
		await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
	});
});

// Every audio codec has a frame of its own size, and the chunks the encoder is
// given have to sit on that grid. An AAC-LC frame always holds 1024 samples,
// while an Opus frame is twenty milliseconds, which is 960 samples at the
// export's sample rate.
describe('audio frame size', () => {
	it('encodes AAC in frames of 1024 samples', () => {
		const chunks = audioChunkPlan(48000, 'aac');
		// A second of audio is 47 AAC frames, the last one short.
		expect(chunks).toHaveLength(47);
		expect(chunks[0].frames).toBe(1024);
		expect(chunks[46].frames).toBe(48000 - 46 * 1024);
		// The chunks cover the audio without a gap or an overlap.
		expect(chunks.reduce((sum, chunk) => sum + chunk.frames, 0)).toBe(48000);
		// The timestamps sit on the frame grid of the codec, so the container
		// times the audio by the frames it holds.
		expect(chunks[1].timestamp).toBe(Math.round((1024 / 48000) * 1_000_000));
	});

	it('encodes Opus in frames of twenty milliseconds', () => {
		const chunks = audioChunkPlan(48000, 'opus');
		expect(chunks).toHaveLength(50);
		expect(chunks[0].frames).toBe(960);
		expect(chunks.reduce((sum, chunk) => sum + chunk.frames, 0)).toBe(48000);
		expect(chunks[1].timestamp).toBe(20000);
	});

	it('pads a short AAC input to the two frames its encoder can flush', () => {
		// About thirty milliseconds is 1440 samples, fewer than the two AAC
		// frames the encoder needs before its flush succeeds.
		const chunks = audioChunkPlan(1440, 'aac');
		expect(chunks).toHaveLength(2);
		expect(chunks.reduce((sum, chunk) => sum + chunk.frames, 0)).toBe(2048);
		// Opus encodes a partial frame, so the audio is not padded.
		expect(audioChunkPlan(1440, 'opus').reduce((sum, chunk) => sum + chunk.frames, 0)).toBe(1440);
	});
});
