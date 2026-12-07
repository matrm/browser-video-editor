import { afterEach, describe, expect, it, vi } from 'vitest';
import { VIDEO_FORMAT_SPECS } from '../constants';
import type { SupportProbe } from './support';
import { toFfmpegSpec } from './support';

// The probe caches its answers per codec configuration, so every case needs a
// module of its own and an encoder to ask.
async function loadSupport() {
	vi.resetModules();
	return await import('./support');
}

const h264 = VIDEO_FORMAT_SPECS['mp4-h264'];
if (h264.engine !== 'webcodecs') throw new Error('expected a WebCodecs format');

const probe = (fps: number, bitrateKbps = 6000): SupportProbe => ({
	width: 1920,
	height: 1080,
	fps,
	bitrateKbps,
	needsAudio: false
});

describe('webcodecs support helpers', () => {
	it('builds the FFmpeg fallback spec for a format that has one', () => {
		const spec = VIDEO_FORMAT_SPECS['mp4-h264'];
		if (spec.engine !== 'webcodecs') throw new Error('expected a WebCodecs format');
		const ffmpeg = toFfmpegSpec(spec);
		expect(ffmpeg.engine).toBe('ffmpeg');
		expect(ffmpeg.videoCodec).toBe('libx264');
		expect(ffmpeg.audioCodec).toBe('aac');
		expect(ffmpeg.containerArgs).toContain('+faststart');
	});

	it('refuses formats without an FFmpeg fallback', () => {
		const spec = VIDEO_FORMAT_SPECS['mp4-av1'];
		if (spec.engine !== 'webcodecs') throw new Error('expected a WebCodecs format');
		expect(() => toFfmpegSpec(spec)).toThrow();
	});
});

describe('video codec support probes', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('probes again for a frame rate the encoder refuses', async () => {
		vi.stubGlobal('VideoEncoder', {
			isConfigSupported: vi.fn(async (config: Record<string, unknown>) => ({ supported: (config.framerate as number) < 50 }))
		});
		const { detectFormatSupport } = await loadSupport();
		expect((await detectFormatSupport(h264, probe(30))).engine).toBe('webcodecs');

		// The encoder now refuses the rate, so the answer has to follow it
		// instead of standing on the earlier probe of the same codec and size.
		expect((await detectFormatSupport(h264, probe(50))).engine).toBe('ffmpeg');
	});

	it('probes again for a bitrate the encoder refuses', async () => {
		vi.stubGlobal('VideoEncoder', {
			isConfigSupported: vi.fn(async (config: Record<string, unknown>) => ({ supported: (config.bitrate as number) < 10_000_000 }))
		});
		const { detectFormatSupport } = await loadSupport();
		expect((await detectFormatSupport(h264, probe(30, 6000))).engine).toBe('webcodecs');
		expect((await detectFormatSupport(h264, probe(30, 20_000))).engine).toBe('ffmpeg');
	});

	it('reports the acceleration each accepted codec string was probed with', async () => {
		vi.stubGlobal('VideoEncoder', {
			isConfigSupported: vi.fn(async (config: Record<string, unknown>) => ({ supported: config.hardwareAcceleration !== 'prefer-hardware' }))
		});
		const { chooseVideoCodec } = await loadSupport();
		const vp9 = VIDEO_FORMAT_SPECS['webm-vp9'];
		if (vp9.engine !== 'webcodecs') throw new Error('expected a WebCodecs format');
		// Hardware refused the configuration, so the software answer has to be
		// carried to the encoder along with the codec string, or the encoder
		// would be configured without it and could pick either.
		expect(await chooseVideoCodec(vp9, probe(30))).toEqual({ codec: 'vp09.00.50.08', acceleration: 'prefer-software' });

		const av1 = VIDEO_FORMAT_SPECS['mp4-av1'];
		if (av1.engine !== 'webcodecs') throw new Error('expected a WebCodecs format');
		// AV1 has no software fallback, so a refused hardware probe has no answer.
		expect(await chooseVideoCodec(av1, probe(30))).toBeNull();
	});

	it('probes the audio bitrate the export will encode with', async () => {
		vi.stubGlobal('VideoEncoder', {
			isConfigSupported: vi.fn(async () => ({ supported: true }))
		});
		const audioConfigs: Record<string, unknown>[] = [];
		vi.stubGlobal('AudioEncoder', {
			isConfigSupported: vi.fn(async (config: Record<string, unknown>) => {
				audioConfigs.push(config);
				return { supported: true };
			})
		});
		const { detectFormatSupport } = await loadSupport();
		const result = await detectFormatSupport(h264, { ...probe(30), needsAudio: true, audioBitrateKbps: 192 });
		expect(result).toEqual({ enabled: true, engine: 'webcodecs' });
		// An audio bitrate the encoder is later configured with has to be the one
		// the probe asked about.
		expect(audioConfigs).toHaveLength(1);
		expect(audioConfigs[0].bitrate).toBe(192_000);
	});
});
