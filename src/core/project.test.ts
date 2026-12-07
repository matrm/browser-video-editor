import { describe, expect, it } from 'vitest';
import { MIN_CLIP_DURATION } from './constants';
import {
	addClipToTrack,
	addTrack,
	availableTrackTime,
	clipEnd,
	clipGain,
	createClip,
	createProject,
	createTrack,
	moveClip,
	projectDuration,
	projectFrameSize,
	removeClip,
	removeTrack,
	scaleClipOffsets,
	setClipCrop,
	setClipPair,
	setClipTransform,
	setClipVolume,
	setPairDetached,
	setProjectCrop,
	setProjectFrame,
	setTrackEnabled,
	setTrackLocked,
	setTrackVolume,
	splitClip,
	trackDuration,
	trimClip
} from './project';
import { assetMap, testAsset } from '../test-helpers';

function withClip(clip = createClip('asset-1', 0, 0, 5)) {
	const project = createProject();
	return { project: addClipToTrack(project, project.tracks[0].id, clip), clip };
}

describe('project operations', () => {
	it('starts with a single video track', () => {
		const project = createProject();
		expect(project.tracks).toHaveLength(1);
		expect(project.tracks[0].kind).toBe('video');
		expect(project.tracks[0].clips).toHaveLength(0);
	});

	it('keeps track clips sorted by start time', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		const late = createClip('asset-1', 5, 0, 1);
		const early = createClip('asset-1', 1, 0, 1);
		let next = addClipToTrack(project, trackId, late);
		next = addClipToTrack(next, trackId, early);
		expect(next.tracks[0].clips.map((clip) => clip.start)).toEqual([1, 5]);
	});

	it('splits a clip, keeping the first identifier and timeline alignment', () => {
		const clip = createClip('asset-1', 2, 1, 6, { x: 0, y: 0, width: 10, height: 10 });
		const { project } = withClip(clip);
		const split = splitClip(project, clip.id, 4);
		const clips = split.tracks[0].clips;
		expect(clips).toHaveLength(2);
		expect(clips[0]).toMatchObject({ id: clip.id, start: 2, sourceStart: 1, sourceEnd: 4 });
		expect(clips[1]).toMatchObject({ start: 5, sourceStart: 4, sourceEnd: 6 });
		expect(clips[1].crop).toEqual(clip.crop);
	});

	it('does not split near the clip edges', () => {
		const { project, clip } = withClip();
		expect(splitClip(project, clip.id, MIN_CLIP_DURATION / 2)).toBe(project);
		expect(splitClip(project, clip.id, 5 - MIN_CLIP_DURATION / 2)).toBe(project);
		expect(splitClip(project, clip.id, 2)).not.toBe(project);
	});

	it('moves the clip position when trimming the start edge', () => {
		const { project, clip } = withClip(createClip('asset-1', 2, 1, 6));
		const trimmed = trimClip(project, clip.id, 'start', 3, 10);
		expect(trimmed.tracks[0].clips[0]).toMatchObject({ start: 4, sourceStart: 3, sourceEnd: 6 });
	});

	it('stops the start edge at the previous clip and the end edge at the next clip', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		let next = addClipToTrack(project, trackId, createClip('asset-1', 0, 0, 2));
		next = addClipToTrack(next, trackId, createClip('asset-1', 2, 0, 2));
		const [first, second] = next.tracks[0].clips;

		const trimmedFirst = trimClip(next, first.id, 'end', 10, 10);
		expect(clipEnd(trimmedFirst.tracks[0].clips[0])).toBe(2);

		const trimmedSecond = trimClip(next, second.id, 'start', 0, 10);
		expect(trimmedSecond.tracks[0].clips[1].start).toBe(2);
	});

	it('keeps a trim from crossing the next clip by a rounding step', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		// The end edge stops at the neighbour, but the position the stop works
		// in and the clip end computed from the stored source times round
		// apart, which lands the clip a hair past the neighbour.
		let next = addClipToTrack(project, trackId, createClip('asset-1', 0, 0.1, 0.13));
		next = addClipToTrack(next, trackId, createClip('asset-1', 0.05, 0, 0.02));
		const [first] = next.tracks[0].clips;

		const trimmed = trimClip(next, first.id, 'end', 1, 10);
		const result = trimmed.tracks[0].clips.find((clip) => clip.id === first.id);
		expect(clipEnd(result!)).toBeLessThanOrEqual(0.05);
	});

	it('keeps a start trim from crossing the previous clip by a rounding step', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		// The start edge stops at the neighbour, but the position computed from
		// the stored source times can round a hair before it, which lands the
		// clip overlapping the neighbour.
		let next = addClipToTrack(project, trackId, createClip('asset-1', 0, 0, 0.3));
		next = addClipToTrack(next, trackId, createClip('asset-1', 0.4, 1, 11));
		const [, second] = next.tracks[0].clips;

		const trimmed = trimClip(next, second.id, 'start', -1e9, Number.POSITIVE_INFINITY, true);
		const result = trimmed.tracks[0].clips[1];
		expect(result.start).toBeGreaterThanOrEqual(clipEnd(trimmed.tracks[0].clips[0]));
	});

	it('moves a clip into the nearest gap that fits on the track', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		let next = addClipToTrack(project, trackId, createClip('asset-1', 0, 0, 2));
		next = addClipToTrack(next, trackId, createClip('asset-1', 5, 0, 2));
		const [first, second] = next.tracks[0].clips;

		const movedFirst = moveClip(next, first.id, trackId, 3);
		expect(movedFirst.tracks[0].clips.map((clip) => clip.start)).toEqual([3, 5]);

		// The clip cannot overlap its neighbour and stops right after it.
		const movedSecond = moveClip(next, second.id, trackId, 1);
		expect(movedSecond.tracks[0].clips.map((clip) => clip.start)).toEqual([0, 2]);
	});

	it('fits a clip into a gap of exactly its own length', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		// A clip of 0.1 length fills a gap that is 0.1 wide. The length spells
		// as the difference of its source times, which rounds a hair over the
		// gap's position, so the two only agree within a tolerance.
		let next = addClipToTrack(project, trackId, createClip('asset-1', 0.1, 0.5, 3.5));
		const dragged = createClip('asset-1', 10, 3.5, 3.6);
		next = addClipToTrack(next, trackId, dragged);

		const moved = moveClip(next, dragged.id, trackId, 0);
		const placed = moved.tracks[0].clips.find((clip) => clip.id === dragged.id);
		// The gap is the nearest place that fits, so the clip lands at its start
		// instead of jumping past the neighbour.
		expect(placed?.start).toBe(0);
	});

	it('moves clips between tracks of the same kind only', () => {
		let project = createProject();
		const firstVideo = project.tracks[0].id;
		const secondVideo = createTrack('video');
		project = addTrack(project, secondVideo);
		project = addClipToTrack(project, firstVideo, createClip('asset-1', 0, 0, 5));
		const clip = project.tracks[1].clips[0];

		const moved = moveClip(project, clip.id, secondVideo.id, 2);
		expect(moved.tracks[0].id).toBe(secondVideo.id);
		expect(moved.tracks[0].clips[0]).toMatchObject({ id: clip.id, start: 2 });
		expect(moved.tracks[1].clips).toHaveLength(0);

		const withAudio = addTrack(moved, createTrack('audio'));
		const audioTrackId = withAudio.tracks[2].id;
		expect(moveClip(withAudio, clip.id, audioTrackId, 0)).toBe(withAudio);
		expect(moveClip(withAudio, clip.id, 'missing', 0)).toBe(withAudio);
	});

	it('clamps trimming to the source asset bounds', () => {
		const { project, clip } = withClip(createClip('asset-1', 2, 1, 6));
		expect(trimClip(project, clip.id, 'start', -5, 10).tracks[0].clips[0].sourceStart).toBe(0);
		expect(trimClip(project, clip.id, 'end', 20, 10).tracks[0].clips[0].sourceEnd).toBe(10);
	});

	it('removes clips and tracks', () => {
		const { project, clip } = withClip();
		expect(removeClip(project, 'missing')).toBe(project);
		expect(removeClip(project, clip.id).tracks[0].clips).toHaveLength(0);
		expect(removeTrack(project, project.tracks[0].id).tracks).toHaveLength(0);
	});

	it('keeps video tracks above audio tracks', () => {
		let project = createProject();
		project = addTrack(project, createTrack('audio'));
		project = addTrack(project, createTrack('video'));
		expect(project.tracks.map((track) => track.kind)).toEqual(['video', 'video', 'audio']);
	});

	it('stacks a new track above the existing ones of its kind', () => {
		let project = createProject();
		const secondAudio = createTrack('audio');
		project = addTrack(project, createTrack('audio'));
		project = addTrack(project, secondAudio);
		expect(project.tracks.indexOf(secondAudio)).toBe(1);

		const secondVideo = createTrack('video');
		project = addTrack(project, secondVideo);
		expect(project.tracks.indexOf(secondVideo)).toBe(0);
		expect(project.tracks.map((track) => track.kind)).toEqual(['video', 'video', 'audio', 'audio']);
	});

	it('updates and clears clip crop regions', () => {
		const { project, clip } = withClip();
		const cropped = setClipCrop(project, clip.id, { x: 1, y: 2, width: 3, height: 4 });
		expect(cropped.tracks[0].clips[0].crop).toEqual({ x: 1, y: 2, width: 3, height: 4 });
		const cleared = setClipCrop(cropped, clip.id, null);
		expect(cleared.tracks[0].clips[0].crop).toBeNull();
		expect(setClipCrop(cleared, clip.id, null)).toBe(cleared);
	});

	it('starts with enabled, unlocked tracks and attached clips', () => {
		const { project } = withClip();
		expect(project.tracks[0].enabled).toBe(true);
		expect(project.tracks[0].locked).toBe(false);
		expect(project.tracks[0].clips[0].volume).toBe(1);
		expect(project.tracks[0].clips[0].pairId).toBeNull();
		expect(project.tracks[0].clips[0].detached).toBe(false);
	});

	it('marks every clip of a pair as detached or attached', () => {
		const first = createClip('asset-1', 0, 0, 5, null, 'pair-1');
		const second = createClip('asset-1', 0, 0, 5, null, 'pair-1');
		let project = createProject();
		project = addClipToTrack(project, project.tracks[0].id, first);
		project = addTrack(project, createTrack('audio'));
		project = addClipToTrack(project, project.tracks[1].id, second);

		const detached = setPairDetached(project, 'pair-1', true);
		expect(detached.tracks[0].clips[0].detached).toBe(true);
		expect(detached.tracks[1].clips[0].detached).toBe(true);
		const attached = setPairDetached(detached, 'pair-1', false);
		expect(attached.tracks[0].clips[0].detached).toBe(false);
		expect(attached.tracks[1].clips[0].detached).toBe(false);
	});

	it('sets the pair identifier of one clip', () => {
		const { project, clip } = withClip();
		const paired = setClipPair(project, clip.id, 'pair-9');
		expect(paired.tracks[0].clips[0].pairId).toBe('pair-9');
		expect(setClipPair(paired, clip.id, 'pair-9')).toBe(paired);
		expect(setClipPair(paired, clip.id, null).tracks[0].clips[0].pairId).toBeNull();
	});

	it('sets an audio track volume', () => {
		const project = createProject();
		const track = createTrack('audio');
		expect(track.volume).toBe(1);
		const added = addTrack(project, track);
		expect(setTrackVolume(added, track.id, 0.4).tracks[1].volume).toBeCloseTo(0.4);
		expect(setTrackVolume(added, track.id, 5).tracks[1].volume).toBe(1);
		expect(setTrackVolume(added, track.id, -1).tracks[1].volume).toBe(0);
		expect(setTrackVolume(added, track.id, 1)).toBe(added);
	});

	it('locks and unlocks tracks', () => {
		const { project } = withClip();
		const locked = setTrackLocked(project, project.tracks[0].id, true);
		expect(locked.tracks[0].locked).toBe(true);
		expect(setTrackLocked(locked, locked.tracks[0].id, false).tracks[0].locked).toBe(false);
	});

	it('scales and offsets a clip with a transform', () => {
		const { project, clip } = withClip();
		expect(clip.scale).toBe(1);
		expect(clip.offsetX).toBe(0);
		expect(clip.offsetY).toBe(0);
		expect(setClipTransform(project, clip.id, { scale: 0.5, offsetX: 0, offsetY: 0 }).tracks[0].clips[0].scale).toBe(0.5);
		expect(setClipTransform(project, clip.id, { scale: 2, offsetX: 10, offsetY: -5 }).tracks[0].clips[0]).toMatchObject({
			scale: 2,
			offsetX: 10,
			offsetY: -5
		});
		// The scale is kept as given, since a fitted clip needs any value to reach
		// the size of its source.
		expect(setClipTransform(project, clip.id, { scale: 20, offsetX: 0, offsetY: 0 }).tracks[0].clips[0].scale).toBe(20);
		expect(setClipTransform(project, clip.id, { scale: 0.05, offsetX: 10, offsetY: -5 }).tracks[0].clips[0].scale).toBe(0.05);
		expect(setClipTransform(project, clip.id, { scale: 1, offsetX: 0, offsetY: 0 })).toBe(project);
	});

	it('toggles tracks and clamps clip volume', () => {
		const { project, clip } = withClip();
		const disabled = setTrackEnabled(project, project.tracks[0].id, false);
		expect(disabled.tracks[0].enabled).toBe(false);
		expect(setTrackEnabled(disabled, disabled.tracks[0].id, true).tracks[0].enabled).toBe(true);

		expect(setClipVolume(project, clip.id, 0.25).tracks[0].clips[0].volume).toBe(0.25);
		expect(setClipVolume(project, clip.id, 5).tracks[0].clips[0].volume).toBe(1);
		expect(setClipVolume(project, clip.id, -2).tracks[0].clips[0].volume).toBe(0);
	});

	it('scales clip offsets with the frame', () => {
		const clip = createClip('asset-1', 0, 0, 5);
		const { project } = withClip({ ...clip, offsetX: 100, offsetY: -50 });
		const scaled = scaleClipOffsets(project, 2, 0.5);
		expect(scaled.tracks[0].clips[0]).toMatchObject({ offsetX: 200, offsetY: -25 });
		expect(scaleClipOffsets(project, 1, 1)).toBe(project);
	});

	it('multiplies a clip volume by its track volume', () => {
		expect(clipGain(1, 1)).toBe(1);
		expect(clipGain(0.5, 0.5)).toBeCloseTo(0.25);
		expect(clipGain(0, 1)).toBe(0);
		expect(clipGain(1, 0)).toBe(0);
		// A value outside the range is clamped before it reaches the gain.
		expect(clipGain(2, 1)).toBe(1);
		expect(clipGain(1, 2)).toBe(1);
		expect(clipGain(-1, 0.5)).toBe(0);
		expect(clipGain(0.5, -2)).toBe(0);
	});

	it('sets the project frame and output crop', () => {
		const project = createProject();
		const framed = setProjectFrame(project, 1280, 720);
		expect(framed.width).toBe(1280);
		expect(setProjectFrame(framed, 1280, 720)).toBe(framed);
		const cropped = setProjectCrop(framed, { x: 10, y: 20, width: 300, height: 200 });
		expect(cropped.crop).toEqual({ x: 10, y: 20, width: 300, height: 200 });
		expect(setProjectCrop(cropped, null).crop).toBeNull();
	});

	it('measures track and project duration as the latest clip end', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		let next = addClipToTrack(project, trackId, createClip('asset-1', 1, 0, 2));
		next = addClipToTrack(next, trackId, createClip('asset-1', 5, 0, 2));
		expect(trackDuration(next.tracks[0])).toBe(7);
		expect(projectDuration(next)).toBe(7);
	});

	it('measures the free time after a point on a track', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		let next = addClipToTrack(project, trackId, createClip('asset-1', 2, 0, 2));
		next = addClipToTrack(next, trackId, createClip('asset-1', 8, 0, 2));
		const track = next.tracks[0];

		expect(availableTrackTime(track, 0)).toBe(2);
		expect(availableTrackTime(track, 2)).toBe(0);
		expect(availableTrackTime(track, 3)).toBe(0);
		expect(availableTrackTime(track, 5)).toBe(3);
		expect(availableTrackTime(track, 10)).toBe(Number.POSITIVE_INFINITY);
	});

	it('resolves the project frame from the first visual media asset when unset', () => {
		const { project } = withClip();
		expect(projectFrameSize(project, assetMap(testAsset()))).toEqual({ width: 1920, height: 1080 });
		expect(projectFrameSize(project, assetMap(testAsset({ kind: 'image', width: 800, height: 600 })))).toEqual({ width: 800, height: 600 });
		expect(projectFrameSize(project, assetMap(testAsset({ kind: 'audio', width: 0, height: 0 })))).toEqual({ width: 2, height: 2 });
	});

	it('allows still image edges to move past their original source range', () => {
		const { project, clip } = withClip(createClip('asset-1', 4, 0, 3));
		const extended = trimClip(project, clip.id, 'start', -2, Number.POSITIVE_INFINITY, true);
		expect(extended.tracks[0].clips[0]).toMatchObject({ start: 2, sourceStart: -2, sourceEnd: 3 });
		expect(clipEnd(extended.tracks[0].clips[0])).toBe(7);

		const grown = trimClip(project, clip.id, 'end', 10, Number.POSITIVE_INFINITY, true);
		expect(grown.tracks[0].clips[0]).toMatchObject({ start: 4, sourceStart: 0, sourceEnd: 10 });
		expect(clipEnd(grown.tracks[0].clips[0])).toBe(14);
	});

	it('keeps the zero source floor for timed media', () => {
		const { project, clip } = withClip(createClip('asset-1', 4, 2, 5));
		const trimmed = trimClip(project, clip.id, 'start', -5, 10);
		expect(trimmed.tracks[0].clips[0].sourceStart).toBe(0);
		expect(trimmed.tracks[0].clips[0].start).toBe(2);
	});

	it('keeps a clip shorter than the minimum duration from moving backwards', () => {
		const { project, clip } = withClip(createClip('asset-1', 0, 0, MIN_CLIP_DURATION / 2));
		const trimmed = trimClip(project, clip.id, 'start', 10, MIN_CLIP_DURATION / 2);
		expect(trimmed.tracks[0].clips[0]).toMatchObject({ start: 0, sourceStart: 0, sourceEnd: MIN_CLIP_DURATION / 2 });
	});

	it('keeps a clip shorter than the minimum duration from growing', () => {
		const { project, clip } = withClip(createClip('asset-1', 0, 0, MIN_CLIP_DURATION / 2));
		// The asset is longer than the clip, so the minimum duration is what
		// stops the end edge, not the asset.
		const trimmed = trimClip(project, clip.id, 'end', MIN_CLIP_DURATION / 4, 10);
		expect(trimmed.tracks[0].clips[0]).toMatchObject({ start: 0, sourceStart: 0, sourceEnd: MIN_CLIP_DURATION / 2 });
	});
});
