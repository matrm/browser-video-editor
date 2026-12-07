import { describe, expect, it } from 'vitest';
import { buildAudioExportArgs } from './audio-args';
import { AUDIO_FORMAT_SPECS, type AudioFormat } from './constants';
import type { AudioSegment, ExportPlan } from './export-plan';

function audioSegment(assetId: string, start: number, sourceStart: number, sourceEnd: number, volume = 1): AudioSegment {
	return { assetId, start, sourceStart, sourceEnd, volume };
}

function plan(overrides: Partial<ExportPlan> = {}): ExportPlan {
	return {
		video: [],
		audio: [],
		duration: 0,
		frameWidth: 1280,
		frameHeight: 720,
		crop: null,
		outputWidth: 1280,
		outputHeight: 720,
		...overrides
	};
}

describe('ffmpeg audio arguments', () => {
	it('mixes the audio segments at their timeline positions', () => {
		const args = buildAudioExportArgs({
			plan: plan({
				audio: [audioSegment('asset-1', 0, 0, 2), audioSegment('asset-2', 2.5, 1, 3, 0.5)],
				duration: 4
			}),
			assetNames: new Map([
				['asset-1', 'input-0.mp3'],
				['asset-2', 'input-1.wav']
			]),
			audioByAsset: new Map([
				['asset-1', true],
				['asset-2', true]
			]),
			outputName: 'output.mp3'
		});
		expect(args.slice(0, 4)).toEqual(['-i', 'input-0.mp3', '-i', 'input-1.wav']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain(
			'[0:a]atrim=start=0.000000:end=2.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=1.000,adelay=0:all=1[a0]'
		);
		expect(filter).toContain(
			'[1:a]atrim=start=1.000000:end=3.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=0.500,adelay=2500:all=1[a1]'
		);
		expect(filter).toContain('[a0][a1]amix=inputs=2:duration=longest:normalize=0,apad,atrim=duration=4.000000,asetpts=PTS-STARTPTS[aout]');
		expect(args[args.indexOf('-map') + 1]).toBe('[aout]');
		expect(args[args.indexOf('-c:a') + 1]).toBe('libmp3lame');
		expect(args[args.indexOf('-b:a') + 1]).toBe('128k');
		expect(args[args.length - 1]).toBe('output.mp3');
	});

	it('pads the mix with silence to the timeline duration', () => {
		const args = buildAudioExportArgs({
			plan: plan({ audio: [audioSegment('asset-1', 0, 0, 2)], duration: 5 }),
			assetNames: new Map([['asset-1', 'input-0.mp3']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.mp3'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		// The segment ends well before the timeline does, so the mix has to be
		// padded or the file stops where its audio content stops.
		expect(filter).toContain(
			'amix=inputs=1:duration=longest:normalize=0,apad,atrim=duration=5.000000,asetpts=PTS-STARTPTS[aout]'
		);
	});

	it('reuses one input for an asset used by several segments', () => {
		const args = buildAudioExportArgs({
			plan: plan({
				audio: [audioSegment('asset-1', 0, 0, 2), audioSegment('asset-1', 3, 2, 4)],
				duration: 5
			}),
			assetNames: new Map([['asset-1', 'input-0.mp3']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.mp3'
		});
		expect(args.filter((value) => value === '-i')).toHaveLength(1);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:a]atrim=start=0.000000:end=2.000000');
		expect(filter).toContain('[0:a]atrim=start=2.000000:end=4.000000');
	});

	it('drops segments whose asset has no audio stream', () => {
		const args = buildAudioExportArgs({
			plan: plan({
				audio: [audioSegment('asset-1', 0, 0, 2), audioSegment('asset-2', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([
				['asset-1', 'input-0.mp4'],
				['asset-2', 'input-1.mp3']
			]),
			audioByAsset: new Map([
				['asset-1', false],
				['asset-2', true]
			]),
			outputName: 'output.mp3'
		});
		expect(args.slice(0, 2)).toEqual(['-i', 'input-1.mp3']);
		expect(args.filter((value) => value === '-i')).toHaveLength(1);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('volume=1.000');
		expect(filter).toContain('amix=inputs=1');
	});

	it('rejects a plan without an exportable audio stream', () => {
		expect(() =>
			buildAudioExportArgs({
				plan: plan({ audio: [audioSegment('asset-1', 0, 0, 2)], duration: 2 }),
				assetNames: new Map([['asset-1', 'input-0.mp4']]),
				audioByAsset: new Map([['asset-1', false]]),
				outputName: 'output.mp3'
			})
		).toThrow('The project has no audio to export.');
	});

	it('uses the requested bitrate for lossy formats', () => {
		const args = buildAudioExportArgs({
			plan: plan({ audio: [audioSegment('asset-1', 0, 0, 2)], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp3']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.ogg',
			format: 'ogg',
			audioBitrateKbps: 192
		});
		expect(args[args.indexOf('-c:a') + 1]).toBe('libvorbis');
		expect(args[args.indexOf('-b:a') + 1]).toBe('192k');
	});

	it('omits the bitrate for lossless formats', () => {
		for (const format of ['wav', 'flac'] as AudioFormat[]) {
			const args = buildAudioExportArgs({
				plan: plan({ audio: [audioSegment('asset-1', 0, 0, 2)], duration: 2 }),
				assetNames: new Map([['asset-1', 'input-0.mp3']]),
				audioByAsset: new Map([['asset-1', true]]),
				outputName: `output.${AUDIO_FORMAT_SPECS[format].extension}`,
				format
			});
			expect(args).not.toContain('-b:a');
			expect(args[args.indexOf('-c:a') + 1]).toBe(AUDIO_FORMAT_SPECS[format].codec);
		}
	});

	it('uses the codec, container and extension of the selected format', () => {
		const request = (format: AudioFormat) => ({
			plan: plan({ audio: [audioSegment('asset-1', 0, 0, 2)], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp3']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: `output.${AUDIO_FORMAT_SPECS[format].extension}`,
			format
		});

		const m4a = buildAudioExportArgs(request('m4a'));
		expect(m4a[m4a.indexOf('-c:a') + 1]).toBe('aac');
		expect(m4a[m4a.indexOf('-movflags') + 1]).toBe('+faststart');
		expect(m4a[m4a.length - 1]).toBe('output.m4a');

		const wav = buildAudioExportArgs(request('wav'));
		expect(wav[wav.indexOf('-c:a') + 1]).toBe('pcm_s16le');
		expect(wav[wav.length - 1]).toBe('output.wav');

		expect(AUDIO_FORMAT_SPECS.flac.extension).toBe('flac');
		expect(AUDIO_FORMAT_SPECS.ogg.extension).toBe('ogg');
	});
});
