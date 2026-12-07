import { afterEach, describe, expect, it, vi } from 'vitest';
import { addClipToTrack, addTrack, createClip, createProject, createTrack, setClipVolume, setTrackVolume } from '../core/project';
import { assetMap, testAsset } from '../test-helpers';
import { drawEffectContent, loadAudioSamples, mixedSampleAt, timelineAudioClips, waveformSamples, type DecodedAudio } from './audio-waveform';

const source: DecodedAudio = {
	sampleRate: 4,
	samples: new Float32Array([0.25, -0.5, 0.75, -1])
};

// The media the audio clips play.
function assets() {
	return assetMap(testAsset({ id: 'asset-audio', kind: 'audio', width: 0, height: 0, duration: 10 }));
}

function audioProject() {
	const audioTrack = createTrack('audio');
	let project = addTrack(createProject(), audioTrack);
	project = addClipToTrack(project, audioTrack.id, createClip('asset-audio', 1, 0, 1));
	project = addClipToTrack(project, audioTrack.id, createClip('asset-audio', 3, 0, 1));
	return { project, audioTrack };
}

describe('timeline audio clips', () => {
	it('uses the clips on enabled audio tracks with the mix gain', () => {
		const { project, audioTrack } = audioProject();
		const clipId = project.tracks.find((track) => track.id === audioTrack.id)?.clips[0].id;
		if (!clipId) throw new Error('missing audio clip');
		let changed = setClipVolume(project, clipId, 0.5);
		changed = setTrackVolume(changed, audioTrack.id, 0.5);

		const clips = timelineAudioClips(changed, assets());

		expect(clips).toHaveLength(2);
		expect(clips[0]).toMatchObject({ assetId: 'asset-audio', start: 1, end: 2, sourceStart: 0, gain: 0.25 });
	});

	it('leaves out a muted audio track', () => {
		const { project, audioTrack } = audioProject();
		const track = project.tracks.find((item) => item.id === audioTrack.id);
		if (!track) throw new Error('missing audio track');
		track.enabled = false;

		expect(timelineAudioClips(project, assets())).toHaveLength(0);
	});

	it('clamps a clip to the range its media can provide', () => {
		const audioTrack = createTrack('audio');
		let project = addTrack(createProject(), audioTrack);
		// The clip reaches past the end of the media it plays.
		project = addClipToTrack(project, audioTrack.id, createClip('asset-audio', 0, 8, 12));

		const clips = timelineAudioClips(project, assets());

		// The export carries the same range, so the preview does not promise
		// sound the exported file does not have.
		expect(clips).toHaveLength(1);
		expect(clips[0]).toMatchObject({ start: 0, end: 2, sourceStart: 8 });
	});

	it('leaves out a clip that lies past the end of its media', () => {
		const audioTrack = createTrack('audio');
		let project = addTrack(createProject(), audioTrack);
		project = addClipToTrack(project, audioTrack.id, createClip('asset-audio', 0, 12, 14));

		expect(timelineAudioClips(project, assets())).toHaveLength(0);
	});
});

describe('waveform sampling', () => {
	it('reads the signed samples at the project time', () => {
		const clips = [{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 1 }];
		const sources = new Map([['asset-audio', source]]);

		expect(mixedSampleAt(clips, sources, 0.5)).toBeCloseTo(0.75);
		expect(mixedSampleAt(clips, sources, 0.75)).toBeCloseTo(-1);
		expect(mixedSampleAt(clips, sources, 2)).toBe(0);
	});

	it('applies the clip gain and clamps the mix', () => {
		const clips = [
			{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 0.5 },
			{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 1 }
		];
		const sources = new Map([['asset-audio', source]]);

		expect(mixedSampleAt(clips, sources, 0.5)).toBeCloseTo(1);
	});

	it('returns one strongest sample per column across the window', () => {
		const clips = [{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 1 }];
		const sources = new Map([['asset-audio', source]]);

		expect([...waveformSamples(clips, sources, 0, 4, 1)]).toEqual([-0.40625, 0.59375, -0.78125, -1]);
	});

	it('returns silence when no source has decoded yet', () => {
		const clips = [{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 1 }];
		expect([...waveformSamples(clips, new Map(), 0, 3, 1)]).toEqual([0, 0, 0]);
	});
});

describe('audio decoding', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('retries a decode that failed instead of keeping the failure', async () => {
		let attempts = 0;
		class FlakyAudioContext {
			constructor() {
				attempts += 1;
				if (attempts === 1) throw new Error('The audio context is unavailable.');
			}
			decodeAudioData() {
				return Promise.resolve({
					numberOfChannels: 1,
					length: 4,
					sampleRate: 48000,
					getChannelData: () => new Float32Array([0.25, -0.5, 0.75, -1])
				});
			}
		}
		vi.stubGlobal('OfflineAudioContext', FlakyAudioContext);
		const asset = testAsset({ kind: 'audio', file: new File([new Uint8Array([1])], 'a.mp3', { type: 'audio/mpeg' }) });

		// A failed decode is not the file's answer. The next call has to try
		// again so a transient failure does not leave the waveform flat.
		expect(await loadAudioSamples(asset)).toBeNull();
		expect(await loadAudioSamples(asset)).not.toBeNull();
		expect(attempts).toBe(2);
	});
});

describe('effect drawing', () => {
	it('fills a solid rectangle with the chosen color', () => {
		const fills: number[][] = [];
		const context = {
			fillStyle: '',
			fillRect: (...args: number[]) => fills.push(args)
		} as unknown as CanvasRenderingContext2D;

		drawEffectContent(context, 'solid', { x: 2, y: 3, width: 40, height: 20 }, {
			time: 0,
			clips: [],
			sources: new Map(),
			windowSeconds: 0.1,
			color: '#2a6fdb'
		});

		expect(fills).toEqual([[2, 3, 40, 20]]);
		expect(context.fillStyle).toBe('#2a6fdb');
	});

	it('draws a centered waveform and a baseline', () => {
		const lineTo = vi.fn();
		const moveTo = vi.fn();
		const stroke = vi.fn();
		const context = {
			save: vi.fn(),
			restore: vi.fn(),
			beginPath: vi.fn(),
			moveTo,
			lineTo,
			stroke,
			strokeStyle: '',
			lineCap: '',
			lineWidth: 0,
			globalAlpha: 1
		} as unknown as CanvasRenderingContext2D;
		const clips = [{ assetId: 'asset-audio', start: 0, end: 1, sourceStart: 0, gain: 1 }];

		drawEffectContent(
			context,
			'waveform',
			{ x: 0, y: 0, width: 4, height: 10 },
			{ time: 0, clips, sources: new Map([['asset-audio', source]]), windowSeconds: 1, color: '#ff0000' }
		);

		// Four waveform columns plus the baseline, each with a start and end.
		expect(moveTo).toHaveBeenCalledTimes(5);
		expect(lineTo).toHaveBeenCalledTimes(5);
		expect(stroke).toHaveBeenCalledTimes(2);
		expect(context.strokeStyle).toBe('#ff0000');
	});
});
