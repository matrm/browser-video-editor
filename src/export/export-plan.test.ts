import { describe, expect, it } from 'vitest';
import {
	addClipToTrack,
	addTrack,
	createClip,
	createProject,
	createTrack,
	setClipVolume,
	setProjectCrop,
	setProjectFrame,
	setTrackEnabled,
	setTrackVolume
} from '../core/project';
import type { CropRect, Project } from '../core/types';
import { assetMap, testAsset } from '../test-helpers';
import { buildExportPlan } from './export-plan';

function addVideoClip(project: Project, assetId: string, start: number, sourceStart: number, sourceEnd: number, crop: CropRect | null = null) {
	const trackId = project.tracks[0].id;
	return addClipToTrack(project, trackId, createClip(assetId, start, sourceStart, sourceEnd, crop));
}

function addAudioClip(project: Project, assetId: string, start: number, sourceStart: number, sourceEnd: number) {
	let next = project;
	let track = next.tracks.find((item) => item.kind === 'audio');
	if (!track) {
		next = addTrack(next, createTrack('audio'));
		track = next.tracks[next.tracks.length - 1];
	}
	return addClipToTrack(next, track.id, createClip(assetId, start, sourceStart, sourceEnd));
}

describe('export plan', () => {
	it('flattens a single video clip and defaults the output size to the asset', () => {
		const project = addVideoClip(createProject(), 'asset-1', 0, 0, 4);
		const plan = buildExportPlan(project, assetMap(testAsset()));
		expect(plan.video).toEqual([
			{ duration: 4, layers: [{ assetId: 'asset-1', assetWidth: 1920, assetHeight: 1080, sourceStart: 0, sourceEnd: 4, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] }
		]);
		expect(plan.audio).toHaveLength(0);
		expect(plan.duration).toBe(4);
		expect(plan.frameWidth).toBe(1920);
		expect(plan.outputWidth).toBe(1920);
		expect(plan.outputHeight).toBe(1080);
	});

	it('draws a generated effect at the project frame', () => {
		let project = addVideoClip(createProject(), 'effect-wave', 0, 0, 4);
		project = setProjectFrame(project, 1280, 720);
		const effect = testAsset({ id: 'effect-wave', name: 'Audio waveform', kind: 'image', effect: 'waveform', width: 0, height: 0, duration: 4 });
		const plan = buildExportPlan(project, assetMap(effect));

		expect(plan.video).toHaveLength(1);
		expect(plan.video[0].layers[0]).toMatchObject({ assetId: 'effect-wave', assetWidth: 1280, assetHeight: 720 });
		expect(plan.frameWidth).toBe(1280);
		expect(plan.frameHeight).toBe(720);
	});

	it('carries a solid effect color into its layer', () => {
		let project = addVideoClip(createProject(), 'effect-solid', 0, 0, 4);
		project = setProjectFrame(project, 1280, 720);
		const effect = testAsset({
			id: 'effect-solid',
			name: 'Solid color',
			kind: 'image',
			effect: 'solid',
			effectColor: '#2a6fdb',
			width: 0,
			height: 0
		});
		const plan = buildExportPlan(project, assetMap(effect));

		expect(plan.video[0].layers[0]).toMatchObject({ effectColor: '#2a6fdb', assetWidth: 1280, assetHeight: 720 });
	});

	it('uses the stored project frame and crop for the output', () => {
		let project = addVideoClip(createProject(), 'asset-1', 0, 0, 4);
		project = setProjectFrame(project, 1280, 720);
		project = setProjectCrop(project, { x: 101, y: 51, width: 801, height: 601 });
		const plan = buildExportPlan(project, assetMap(testAsset()));
		expect(plan.frameWidth).toBe(1280);
		expect(plan.crop).toEqual({ x: 100, y: 50, width: 800, height: 600 });
		expect(plan.outputWidth).toBe(800);
		expect(plan.outputHeight).toBe(600);
	});

	it('scales the cropped output by a multiplier', () => {
		let project = addVideoClip(createProject(), 'asset-1', 0, 0, 4);
		project = setProjectCrop(project, { x: 100, y: 0, width: 1000, height: 1000 });
		const plan = buildExportPlan(project, assetMap(testAsset()), { outputScale: 0.5 });
		expect(plan.outputWidth).toBe(500);
		expect(plan.outputHeight).toBe(500);
	});

	it('turns empty stretches into black gaps', () => {
		const project = addVideoClip(createProject(), 'asset-1', 1, 0, 2);
		const plan = buildExportPlan(project, assetMap(testAsset()));
		expect(plan.video).toEqual([
			{ duration: 1, layers: [] },
			{ duration: 2, layers: [{ assetId: 'asset-1', assetWidth: 1920, assetHeight: 1080, sourceStart: 0, sourceEnd: 2, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] }
		]);
		expect(plan.duration).toBe(3);
	});

	it('keeps upper video tracks as layers above lower ones', () => {
		let project = createProject();
		project = addClipToTrack(project, project.tracks[0].id, createClip('asset-1', 0, 0, 4));
		const topTrack = createTrack('video');
		project = addTrack(project, topTrack);
		project = addClipToTrack(project, topTrack.id, createClip('asset-2', 2, 0, 4));

		const plan = buildExportPlan(project, assetMap(testAsset(), testAsset({ id: 'asset-2' })));
		expect(plan.duration).toBe(6);
		expect(plan.video).toEqual([
			{ duration: 2, layers: [{ assetId: 'asset-1', assetWidth: 1920, assetHeight: 1080, sourceStart: 0, sourceEnd: 2, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] },
			{
				duration: 2,
				layers: [
					{ assetId: 'asset-1', assetWidth: 1920, assetHeight: 1080, sourceStart: 2, sourceEnd: 4, crop: null, scale: 1, offsetX: 0, offsetY: 0 },
					{ assetId: 'asset-2', assetWidth: 1920, assetHeight: 1080, sourceStart: 0, sourceEnd: 2, crop: null, scale: 1, offsetX: 0, offsetY: 0 }
				]
			},
			{ duration: 2, layers: [{ assetId: 'asset-2', assetWidth: 1920, assetHeight: 1080, sourceStart: 2, sourceEnd: 4, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] }
		]);
	});

	it('keeps audio segments with their timeline positions', () => {
		let project = addVideoClip(createProject(), 'asset-1', 0, 0, 2);
		project = addAudioClip(project, 'asset-2', 3, 1, 4);
		const plan = buildExportPlan(project, assetMap(testAsset(), testAsset({ id: 'asset-2' })));
		expect(plan.audio).toEqual([{ assetId: 'asset-2', start: 3, sourceStart: 1, sourceEnd: 4, volume: 1 }]);
		expect(plan.duration).toBe(6);
	});

	it('multiplies clip volume with the track volume', () => {
		let project = addVideoClip(createProject(), 'asset-1', 0, 0, 2);
		project = addAudioClip(project, 'asset-2', 0, 0, 2);
		const audioTrack = project.tracks.find((track) => track.kind === 'audio');
		const clipId = audioTrack?.clips[0].id ?? '';
		project = setClipVolume(project, clipId, 0.5);
		project = setTrackVolume(project, audioTrack?.id ?? '', 0.5);

		const plan = buildExportPlan(project, assetMap(testAsset(), testAsset({ id: 'asset-2' })));
		expect(plan.audio[0].volume).toBeCloseTo(0.25);
	});

	it('skips disabled tracks', () => {
		let project = addVideoClip(createProject(), 'asset-1', 0, 0, 2);
		project = addAudioClip(project, 'asset-2', 0, 0, 2);
		const assets = assetMap(testAsset(), testAsset({ id: 'asset-2' }));

		const hiddenVideo = setTrackEnabled(project, project.tracks[0].id, false);
		expect(buildExportPlan(hiddenVideo, assets).video).toEqual([{ duration: 2, layers: [] }]);

		const mutedAudio = setTrackEnabled(hiddenVideo, hiddenVideo.tracks[1].id, false);
		expect(buildExportPlan(mutedAudio, assets).audio).toHaveLength(0);
	});

	it('treats image clips as video layers', () => {
		const image = testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const project = addVideoClip(createProject(), 'asset-image', 0, 0, 3);
		const plan = buildExportPlan(project, assetMap(image));
		expect(plan.video).toEqual([
			{ duration: 3, layers: [{ assetId: 'asset-image', assetWidth: 800, assetHeight: 600, sourceStart: 0, sourceEnd: 3, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] }
		]);
		expect(plan.frameWidth).toBe(800);
		expect(plan.frameHeight).toBe(600);
	});

	it('keeps the full duration of image clips extended past their default', () => {
		const image = testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const project = addVideoClip(createProject(), 'asset-image', 0, -2, 3);
		const plan = buildExportPlan(project, assetMap(image));
		expect(plan.duration).toBe(5);
		expect(plan.video).toEqual([
			{ duration: 5, layers: [{ assetId: 'asset-image', assetWidth: 800, assetHeight: 600, sourceStart: -2, sourceEnd: 3, crop: null, scale: 1, offsetX: 0, offsetY: 0 }] }
		]);
	});

	it('skips clips with missing assets or empty ranges', () => {
		let project = addVideoClip(createProject(), 'missing', 0, 0, 4);
		project = addVideoClip(project, 'asset-1', 5, 3, 3);
		project = addVideoClip(project, 'asset-1', 6, 4, 2);
		const plan = buildExportPlan(project, assetMap(testAsset()));
		expect(plan.video).toEqual([{ duration: 6, layers: [] }]);
		expect(plan.audio).toHaveLength(0);
	});

	it('even-izes clip crop regions', () => {
		const project = addVideoClip(createProject(), 'asset-1', 0, 0, 4, { x: 101, y: 51, width: 801, height: 601 });
		const plan = buildExportPlan(project, assetMap(testAsset()));
		expect(plan.video[0].layers[0]).toMatchObject({ crop: { x: 100, y: 50, width: 800, height: 600 } });
	});
});
