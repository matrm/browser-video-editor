import { describe, expect, it } from 'vitest';
import { testAsset } from '../test-helpers';
import { addClipToTrack, addTrack, createClip, createProject, createTrack, setTrackEnabled } from './project';
import {
	clipDisplayScale,
	clipDuration,
	findPlacement,
	hasClips,
	projectTimeToSource,
	sourceTimeToProject,
	timelineStart,
	videoPlacementAt,
	videoPlacementsAt
} from './selectors';

function buildProject() {
	let project = createProject();
	const videoTrackId = project.tracks[0].id;
	project = addClipToTrack(project, videoTrackId, createClip('asset-1', 2, 0, 4));
	project = addTrack(project, createTrack('audio'));
	const audioTrackId = project.tracks[1].id;
	project = addClipToTrack(project, audioTrackId, createClip('asset-2', 3, 1, 5));
	return { project, videoTrackId, audioTrackId };
}

describe('timeline selectors', () => {
	it('computes clip duration', () => {
		const clip = createClip('asset-1', 2, 1, 4);
		expect(clipDuration(clip)).toBe(3);
	});

	it('finds the topmost video clip at a time', () => {
		const { project, videoTrackId } = buildProject();
		expect(videoPlacementAt(project, 1)).toBeNull();
		expect(videoPlacementAt(project, 2)?.clip.assetId).toBe('asset-1');
		expect(videoPlacementAt(project, 5.9)?.clip.assetId).toBe('asset-1');
		expect(videoPlacementAt(project, 6)).toBeNull();

		const upper = addTrack(project, createTrack('video'));
		const upperTrackId = upper.tracks[0].id;
		const stacked = addClipToTrack(upper, upperTrackId, createClip('asset-3', 4, 0, 4));
		expect(stacked.tracks[0].id).not.toBe(videoTrackId);
		expect(videoPlacementAt(stacked, 5)?.clip.assetId).toBe('asset-3');
		expect(videoPlacementAt(stacked, 3)?.clip.assetId).toBe('asset-1');
	});

	it('returns video placements from the bottom track to the top', () => {
		let project = createProject();
		project = addClipToTrack(project, project.tracks[0].id, createClip('asset-1', 0, 0, 4));
		const topTrack = createTrack('video');
		project = addTrack(project, topTrack);
		project = addClipToTrack(project, topTrack.id, createClip('asset-2', 2, 0, 4));

		expect(videoPlacementsAt(project, 1).map((placement) => placement.clip.assetId)).toEqual(['asset-1']);
		expect(videoPlacementsAt(project, 3).map((placement) => placement.clip.assetId)).toEqual(['asset-1', 'asset-2']);
		expect(videoPlacementsAt(project, 5).map((placement) => placement.clip.assetId)).toEqual(['asset-2']);
		expect(videoPlacementsAt(project, 7)).toHaveLength(0);

		const hiddenTop = setTrackEnabled(project, topTrack.id, false);
		expect(videoPlacementsAt(hiddenTop, 3).map((placement) => placement.clip.assetId)).toEqual(['asset-1']);
	});

	it('skips hidden video tracks', () => {
		const { project, videoTrackId } = buildProject();
		const hiddenVideo = setTrackEnabled(project, videoTrackId, false);
		expect(videoPlacementAt(hiddenVideo, 3)).toBeNull();
	});

	it('finds a clip placement by identifier anywhere in the project', () => {
		const { project, videoTrackId, audioTrackId } = buildProject();
		const videoClipId = project.tracks[0].clips[0].id;
		const audioClipId = project.tracks[1].clips[0].id;
		expect(findPlacement(project, videoClipId)?.trackId).toBe(videoTrackId);
		expect(findPlacement(project, audioClipId)?.trackId).toBe(audioTrackId);
		expect(findPlacement(project, 'missing')).toBeNull();
	});

	it('finds the earliest clip start time', () => {
		const { project } = buildProject();
		expect(timelineStart(project)).toBe(2);
		expect(timelineStart(createProject())).toBe(0);
	});

	it('reports whether the project has any clips', () => {
		const { project } = buildProject();
		expect(hasClips(project)).toBe(true);
		expect(hasClips(createProject())).toBe(false);
	});

	it('reports how much of its source a clip displays', () => {
		const image = testAsset({ id: 'asset-image', kind: 'image', width: 4000, height: 3000, duration: 3 });
		const clip = createClip('asset-image', 0, 0, 3);
		const frame = { width: 1920, height: 1080 };

		expect(clipDisplayScale(clip, image, frame)).toBeCloseTo(0.36);
		expect(clipDisplayScale({ ...clip, scale: 0.5 }, image, frame)).toBeCloseTo(0.18);
		// Cropping does not change the displayed scale.
		expect(clipDisplayScale({ ...clip, crop: { x: 0, y: 0, width: 2000, height: 1500 } }, image, frame)).toBeCloseTo(0.36);
	});

	it('converts between project time and source time', () => {
		const { project } = buildProject();
		const placement = findPlacement(project, project.tracks[0].clips[0].id);
		expect(placement).not.toBeNull();
		if (!placement) return;
		expect(projectTimeToSource(placement, 3)).toBe(1);
		expect(sourceTimeToProject(placement, 3)).toBe(5);
		expect(projectTimeToSource(placement, 0)).toBe(placement.clip.sourceStart);
		expect(projectTimeToSource(placement, 100)).toBe(placement.clip.sourceEnd);
	});
});
