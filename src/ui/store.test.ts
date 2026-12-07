import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_DURATION, MIN_CLIP_DURATION } from '../core/constants';
import { clipEnd } from '../core/project';
import type { Asset } from '../core/types';
import { buildExportPlan } from '../export/export-plan';
import { assetMap, testAsset } from '../test-helpers';
import { EDGE_PREVIEW_EPSILON, HISTORY_LIMIT, MAX_ZOOM, MIN_ZOOM, PLAYHEAD_EDGE_MARGIN } from './constants';
import { EditorStore } from './store';

const video = testAsset();
const audio = testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 });
const image = testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600, duration: 3 });

// Imports only fill the library; clips reach the timeline through this action.
function addToTimeline(store: EditorStore, asset: Asset): void {
	store.addAssets([asset]);
	store.appendAssetClip(asset.id);
}

describe('editor store tracks and history', () => {
	it('pairs a video import with an audio clip at the same position', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const tracks = store.project.tracks;
		expect(tracks.map((track) => track.kind)).toEqual(['video', 'audio']);
		const videoClip = tracks[0].clips[0];
		const audioClip = tracks[1].clips[0];
		expect(videoClip.start).toBe(0);
		expect(audioClip.start).toBe(0);
		expect(audioClip.assetId).toBe(videoClip.assetId);
		expect(store.totalDuration).toBe(10);
		expect(store.selectedClipId).toBe(videoClip.id);
	});

	it('appends the next clip after the existing ones', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		addToTimeline(store, testAsset({ id: 'asset-3', duration: 4 }));
		expect(store.project.tracks[0].clips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(store.project.tracks[1].clips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(store.totalDuration).toBe(14);
	});

	it('reports when a video frame is available', () => {
		const store = new EditorStore();
		expect(store.hasFrame).toBe(false);
		store.addAssets([audio, video]);
		expect(store.hasFrame).toBe(false);
		addToTimeline(store, video);
		expect(store.hasFrame).toBe(true);
	});

	it('adds an effect directly with the frame chosen for it', () => {
		const store = new EditorStore();

		store.addEffectClip('solid', { width: 1281, height: 721 });

		const clip = store.project.tracks[0].clips[0];
		expect(store.project.width).toBe(1280);
		expect(store.project.height).toBe(720);
		expect(clip.sourceStart).toBe(0);
		expect(clip.sourceEnd).toBe(DEFAULT_IMAGE_DURATION);
		expect(store.selectedClipId).toBe(clip.id);
		expect(store.selectedAssetId).toBeNull();
		expect(store.assets.find((asset) => asset.effect === 'solid')).toBeDefined();
	});

	it('stores the chosen generated effect color', () => {
		const store = new EditorStore();
		store.addEffectClip('solid', { width: 1280, height: 720 }, '#2A6FDB');
		store.addEffectClip('waveform', undefined, '#FF0000');

		expect(store.assets.find((asset) => asset.effect === 'solid')?.effectColor).toBe('#2a6fdb');
		expect(store.assets.find((asset) => asset.effect === 'waveform')?.effectColor).toBe('#ff0000');
	});

	it('scales an effect crop with the project resolution', () => {
		const store = new EditorStore();
		store.addEffectClip('solid', { width: 1000, height: 500 });
		const clip = store.selectedClip();
		if (!clip) throw new Error('missing effect clip');
		store.setClipCrop(clip.id, { x: 100, y: 50, width: 400, height: 200 });

		store.setProjectFrame(2000, 1000);

		expect(store.selectedClip()?.crop).toEqual({ x: 200, y: 100, width: 800, height: 400 });
	});

	it('adds an effect at the existing project frame', () => {
		const store = new EditorStore();
		addToTimeline(store, video);

		store.addEffectClip('waveform');

		const clips = store.project.tracks[0].clips;
		expect(clips).toHaveLength(2);
		expect(clips[1].start).toBe(10);
		expect(store.project.width).toBe(1920);
		expect(store.project.height).toBe(1080);
	});

	it('undoes an effect and the frame chosen for it in one step', () => {
		const store = new EditorStore();
		store.addEffectClip('solid', { width: 1280, height: 720 });
		expect(store.project.tracks[0].clips).toHaveLength(1);

		store.undo();

		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.project.width).toBe(0);
		expect(store.project.height).toBe(0);
	});

	it('refuses an effect when there is no frame to draw it in', () => {
		const store = new EditorStore();

		// The caller has to know that nothing was added, so the refusal cannot
		// pass unnoticed.
		expect(store.addEffectClip('solid')).toBe(false);
		expect(store.hasProjectResolution).toBe(false);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.assets).toHaveLength(0);

		expect(store.addEffectClip('solid', { width: 1280, height: 720 })).toBe(true);
		expect(store.hasProjectResolution).toBe(true);
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('adds audio files only to audio tracks', () => {
		const store = new EditorStore();
		addToTimeline(store, audio);
		expect(store.project.tracks).toHaveLength(2);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.project.tracks[1].clips).toHaveLength(1);
	});

	it('keeps new media off a hidden track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const hiddenTrackId = store.project.tracks[0].id;
		store.setTrackEnabled(hiddenTrackId, false);

		// A hidden track is skipped by the preview and the export, so a clip
		// on it would be neither previewed nor exported.
		const second = testAsset({ id: 'asset-3' });
		store.addAssets([second]);
		store.appendAssetClip(second.id);
		const hidden = store.project.tracks.find((track) => track.id === hiddenTrackId);
		expect(hidden?.clips).toHaveLength(1);
		const shown = store.project.tracks.find((track) => track.kind === 'video' && track.enabled);
		expect(shown?.clips).toHaveLength(1);
		expect(shown?.id).not.toBe(hiddenTrackId);
	});

	it('keeps a dragged clip off a hidden track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.addTrack('video');
		const [hiddenTrack, shownTrack] = store.project.tracks;
		store.setTrackEnabled(hiddenTrack.id, false);
		const clipId = shownTrack.clips[0].id;

		store.moveClip(clipId, hiddenTrack.id, 0);

		// A hidden track is skipped by the preview and by the export, so a clip
		// on one would be in the project without ever being seen.
		const hidden = store.project.tracks.find((track) => track.id === hiddenTrack.id);
		const shown = store.project.tracks.find((track) => track.id === shownTrack.id);
		expect(hidden?.clips).toHaveLength(0);
		expect(shown?.clips).toHaveLength(1);
	});

	it('moves a clip along its own hidden track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const track = store.project.tracks[0];
		const clip = track.clips[0];
		store.setTrackEnabled(track.id, false);

		store.moveClip(clip.id, track.id, 3);

		// A clip already on a hidden track is still part of that track, so
		// moving it there does not put it anywhere new or unseen.
		const moved = store.project.tracks[0].clips[0];
		expect(moved.start).toBe(3);
		expect(store.project.tracks[1].clips[0].start).toBe(3);
	});

	it('keeps a clip session open when the selection moves to a clip it cannot edit', () => {
		const store = new EditorStore();
		const first = testAsset({ id: 'asset-first', name: 'a.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const second = testAsset({ id: 'asset-second', name: 'b.png', kind: 'image', width: 800, height: 600, duration: 3 });
		store.addAssets([first, second]);
		store.appendAssetClip(first.id);
		store.addTrack('video');
		store.appendAssetClip(second.id);
		const [upperTrack, lowerTrack] = store.project.tracks;
		const lockedClipId = upperTrack.clips[0].id;
		const shownClipId = lowerTrack.clips[0].id;
		store.setTrackLocked(upperTrack.id, true);
		store.selectClip(shownClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// The editor draws its box over the preview of the clip it edits, so a
		// clip on a locked track has no box to drag. The session stays open so
		// the button that finishes it stays usable.
		store.selectClip(lockedClipId);

		expect(store.editMode).toBe('crop');
	});

	it('follows the selection with an open clip session and shows the clip it edits', () => {
		const store = new EditorStore();
		const first = testAsset({ id: 'asset-first', name: 'a.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const second = testAsset({ id: 'asset-second', name: 'b.png', kind: 'image', width: 800, height: 600, duration: 3 });
		store.addAssets([first, second]);
		store.appendAssetClip(first.id);
		store.addTrack('video');
		store.appendAssetClip(second.id);
		const secondTrackId = store.project.tracks[0].id;
		const secondClip = store.project.tracks[0].clips[0];
		store.moveClip(secondClip.id, secondTrackId, 5);
		store.selectClip(store.project.tracks[1].clips[0].id);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		store.selectClip(secondClip.id);

		// The editor works on the selected clip, so the playhead steps inside
		// it for the box to be drawn on.
		expect(store.editMode).toBe('crop');
		expect(store.playhead).toBeGreaterThan(5);
		expect(store.playhead).toBeLessThan(clipEnd(store.project.tracks[0].clips[0]));
	});

	it('stops playback when an import takes over the preview', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlaying(true);
		expect(store.playing).toBe(true);

		store.addAssets([image]);
		expect(store.selectedAssetId).toBe('asset-image');
		expect(store.playing).toBe(false);
	});

	it('undoes and redoes project changes', () => {
		const store = new EditorStore();
		store.addAssets([video]);
		expect(store.canUndo).toBe(false);
		store.appendAssetClip('asset-1');
		expect(store.canUndo).toBe(true);
		expect(store.canRedo).toBe(false);

		store.undo();
		expect(store.totalDuration).toBe(0);
		expect(store.canRedo).toBe(true);

		store.redo();
		expect(store.totalDuration).toBe(10);
	});

	it('collapses grouped changes into a single undo step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.beginHistoryGroup();
		store.setProjectCrop({ x: 0, y: 0, width: 10, height: 10 });
		store.setProjectCrop({ x: 0, y: 0, width: 20, height: 20 });
		store.endHistoryGroup();
		store.undo();
		expect(store.project.crop).toBeNull();
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('keeps the resize session when an unrelated track is deleted', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.removeClip(store.project.tracks[0].clips[0].id);
		store.addTrack('video');
		store.setEditMode('resize');
		const emptyTrackId = store.selectedTrackId ?? '';

		// The session edits the project rather than a clip, so a track that holds
		// nothing has no say in it staying open.
		store.removeTrack(emptyTrackId);
		expect(store.editMode).toBe('resize');

		store.setProjectCrop({ x: 0, y: 0, width: 640, height: 360 });
		store.setProjectCrop({ x: 0, y: 0, width: 320, height: 180 });
		store.setEditMode('none');
		store.undo();
		expect(store.project.crop).toBeNull();
	});

	it('removes tracks with their clips and restores them on undo', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		store.removeTrack(audioTrackId);
		expect(store.project.tracks).toHaveLength(1);
		store.undo();
		expect(store.project.tracks).toHaveLength(2);
		expect(store.project.tracks[1].clips).toHaveLength(1);
	});

	it('can add empty tracks and target them with imports', () => {
		const store = new EditorStore();
		store.addTrack('video');
		expect(store.project.tracks.filter((track) => track.kind === 'video')).toHaveLength(2);
		const selected = store.selectedTrackId;
		addToTimeline(store, video);
		const target = store.project.tracks.find((track) => track.id === selected);
		expect(target?.clips).toHaveLength(1);
		expect(target?.clips[0].start).toBe(0);
	});

	it('toggles track visibility and clip volume with undo support', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		store.setTrackEnabled(audioTrackId, false);
		expect(store.project.tracks[1].enabled).toBe(false);
		store.setClipVolume(audioClipId, 0.4);
		expect(store.project.tracks[1].clips[0].volume).toBeCloseTo(0.4);

		store.undo();
		expect(store.project.tracks[1].clips[0].volume).toBe(1);
		store.undo();
		expect(store.project.tracks[1].enabled).toBe(true);
	});

	it('syncs trims between attached clips while they are attached', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioClipId = store.project.tracks[1].clips[0].id;
		expect(store.project.tracks[0].clips[0].pairId).not.toBeNull();
		expect(store.project.tracks[0].clips[0].pairId).toBe(store.project.tracks[1].clips[0].pairId);

		store.trim(videoClipId, 'end', 6);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(6);

		store.trim(audioClipId, 'start', 1);
		expect(store.project.tracks[0].clips[0].sourceStart).toBe(1);
		expect(store.project.tracks[0].clips[0].start).toBe(1);
	});

	it('detaches a pair when a synced trim is blocked by a neighbour', () => {
		const store = new EditorStore();
		const long = testAsset({ id: 'asset-long', name: 'long.mp4', duration: 20 });
		const music = testAsset({ id: 'asset-music', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 5 });
		store.addAssets([long, music]);
		store.appendAssetClip('asset-long');
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		store.trim(videoClipId, 'end', 12);

		// The audio counterpart only has room to 14 before the next clip.
		store.appendAssetClip('asset-music');
		const musicClipId = store.project.tracks[1].clips[1].id;
		store.moveClip(musicClipId, audioTrackId, 14);
		store.trim(videoClipId, 'end', 16);

		const videoClip = store.project.tracks[0].clips[0];
		const audioClip = store.project.tracks[1].clips[0];
		expect(videoClip.sourceEnd).toBe(16);
		expect(audioClip.sourceEnd).toBe(14);
		expect(videoClip.detached).toBe(true);
		expect(audioClip.detached).toBe(true);
	});

	it('duplicates the selected clip and its attached counterpart', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const originalVideoId = store.project.tracks[0].clips[0].id;

		expect(store.duplicateSelected()).toBe(true);
		const videoClips = store.project.tracks[0].clips;
		expect(videoClips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(store.project.tracks[1].clips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(videoClips[1].id).not.toBe(originalVideoId);
		expect(videoClips[1].pairId).toBe(store.project.tracks[1].clips[1].pairId);
		expect(videoClips[1].pairId).not.toBe(videoClips[0].pairId);
		expect(store.selectedClipId).toBe(videoClips[1].id);
		expect(store.playhead).toBe(10);

		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('duplicates an attached pair at one start when a neighbour blocks one track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		addToTimeline(store, image);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);

		expect(store.duplicateSelected()).toBe(true);
		const videoTrack = store.project.tracks[0];
		const audioTrack = store.project.tracks[1];
		expect(videoTrack.clips.map((clip) => clip.start)).toEqual([0, 10, 13]);
		expect(audioTrack.clips.map((clip) => clip.start)).toEqual([0, 13]);

		const videoCopy = videoTrack.clips[2];
		const audioCopy = audioTrack.clips[1];
		expect(videoCopy.pairId).toBe(audioCopy.pairId);
		expect(videoCopy.detached).toBe(false);
		expect(videoCopy.start).toBe(audioCopy.start);
		expect(clipEnd(videoCopy)).toBe(clipEnd(audioCopy));
	});

	it('duplicates a detached clip as a standalone clip', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const videoClipId = store.project.tracks[0].clips[0].id;

		// Detach the pair by moving the video while the audio track is locked.
		store.setTrackLocked(audioTrackId, true);
		store.moveClip(videoClipId, videoTrackId, 2);
		store.setTrackLocked(audioTrackId, false);
		const detached = store.project.tracks[0].clips[0];
		expect(detached.detached).toBe(true);

		store.selectClip(detached.id);
		expect(store.duplicateSelected()).toBe(true);
		expect(store.project.tracks[0].clips[1].pairId).toBeNull();
	});

	it('duplicates a clip without a pair when its counterpart is locked', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		const videoClipId = store.project.tracks[0].clips[0].id;

		store.setTrackLocked(audioTrackId, true);
		store.selectClip(videoClipId);
		expect(store.duplicateSelected()).toBe(true);
		expect(store.project.tracks[0].clips[1].pairId).toBeNull();
	});

	it('duplicates an attached pair into the first gap both tracks leave free', () => {
		const store = new EditorStore();
		const videoTrackId = store.project.tracks[0].id;
		addToTimeline(store, video);
		// A short clip at 15 blocks the space right after the source, and a
		// second clip at 30 blocks the track end.
		addToTimeline(store, testAsset({ id: 'asset-image', name: 'photo.png', kind: 'image', width: 800, height: 600, duration: 1 }));
		const imageClipId = store.project.tracks[0].clips[1].id;
		store.moveClip(imageClipId, videoTrackId, 15);
		addToTimeline(store, testAsset({ id: 'asset-image-2', name: 'photo-2.png', kind: 'image', width: 800, height: 600, duration: 1 }));
		const lateClipId = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-image-2')?.id ?? '';
		store.moveClip(lateClipId, videoTrackId, 30);

		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		expect(store.duplicateSelected()).toBe(true);

		// The video track is free from 16 to 30 and the audio track from 10 on,
		// so the copy lands at 16 instead of jumping to the end of the track.
		expect(store.project.tracks[0].clips.map((clip) => clip.start).sort((a, b) => a - b)).toEqual([0, 15, 16, 30]);
		expect(store.project.tracks[1].clips.map((clip) => clip.start).sort((a, b) => a - b)).toEqual([0, 16]);
	});

	it('duplicates a clip into a gap that fits within rounding', () => {
		const store = new EditorStore();
		const first = testAsset({ id: 'asset-first', name: 'first.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const second = testAsset({ id: 'asset-second', name: 'second.png', kind: 'image', width: 800, height: 600, duration: 3 });
		const longAudio = testAsset({ id: 'asset-long', name: 'long.mp3', kind: 'audio', width: 0, height: 0, duration: 10 });
		store.addAssets([first, second, longAudio]);
		store.appendAssetClip(first.id);
		const firstClipId = store.selectedClipId ?? '';
		store.appendAssetClip(longAudio.id);
		store.trim(firstClipId, 'start', 0.1, 0);
		store.trim(firstClipId, 'end', 0.2, 0);
		store.setPlayhead(0.3);
		store.appendAssetClip(second.id);
		store.selectClip(firstClipId);

		store.duplicateSelected();

		const copy = store.project.tracks[0].clips.find((clip) => clip.id === store.selectedClipId);
		expect(copy?.start).toBeCloseTo(0.2, 9);
	});

	it('deletes the selected clip before and after the playhead', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlayhead(4);
		expect(store.canDeleteLeft()).toBe(true);
		expect(store.canDeleteRight()).toBe(true);

		store.deleteSelectedLeft();
		expect(store.project.tracks[0].clips[0]).toMatchObject({ start: 4, sourceStart: 4 });
		expect(store.project.tracks[1].clips[0].sourceStart).toBe(4);

		store.setPlayhead(7);
		store.deleteSelectedRight();
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(7);
	});

	it('offers no cut that would leave a clip shorter than the minimum', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.selectClip(store.project.tracks[0].clips[0].id);

		// The rest of the clip would be shorter than a clip may be, so the cut
		// cannot be made where the playhead is and the action is not offered.
		store.setPlayhead(MIN_CLIP_DURATION / 2);
		expect(store.canDeleteRight()).toBe(false);
		expect(store.canDeleteLeft()).toBe(true);

		store.setPlayhead(10 - MIN_CLIP_DURATION / 2);
		expect(store.canDeleteLeft()).toBe(false);
		expect(store.canDeleteRight()).toBe(true);
	});

	it('keeps the animated image frame under the playhead when deleting', () => {
		const store = new EditorStore();
		const gif = testAsset({
			id: 'asset-gif',
			name: 'loop.gif',
			kind: 'image',
			width: 64,
			height: 48,
			duration: 2,
			animated: true,
			frameStarts: [0, 0.5, 1, 1.5]
		});
		addToTimeline(store, gif);

		// The playhead sits inside an animation frame rather than on its edge.
		store.setPlayhead(1.25);
		store.deleteSelectedRight();
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(1.5);
		store.undo();

		store.setPlayhead(1.25);
		store.deleteSelectedLeft();
		expect(store.project.tracks[0].clips[0]).toMatchObject({ start: 1, sourceStart: 1, sourceEnd: 2 });
		store.undo();

		// On a frame boundary the frame about to play is still kept whole.
		store.setPlayhead(1);
		store.deleteSelectedRight();
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(1.5);
	});

	it('offers no delete side when the animation frame snap leaves no cut', () => {
		const store = new EditorStore();
		const gif = testAsset({
			id: 'asset-gif',
			name: 'loop.gif',
			kind: 'image',
			width: 64,
			height: 48,
			duration: 2,
			animated: true,
			frameStarts: [0, 0.5, 1, 1.5]
		});
		addToTimeline(store, gif);

		// The first frame starts at the clip start, so deleting to its near
		// edge would remove nothing.
		store.setPlayhead(0.25);
		expect(store.canDeleteLeft()).toBe(false);
		expect(store.deleteSelectedLeft()).toBe(false);

		// The last frame ends at the clip end, so deleting to its far edge
		// would remove nothing.
		store.setPlayhead(1.75);
		expect(store.canDeleteRight()).toBe(false);
		expect(store.deleteSelectedRight()).toBe(false);
	});

	it('cuts still images exactly at the playhead', () => {
		const store = new EditorStore();
		addToTimeline(store, image);

		store.setPlayhead(1.25);
		store.deleteSelectedRight();
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(1.25);
		store.undo();

		store.setPlayhead(1.25);
		store.deleteSelectedLeft();
		expect(store.project.tracks[0].clips[0]).toMatchObject({ start: 1.25, sourceStart: 1.25 });
	});

	it('disables delete left and right outside the selected clip', () => {
		const store = new EditorStore();
		addToTimeline(store, video);

		store.setPlayhead(0);
		expect(store.canDeleteLeft()).toBe(false);
		expect(store.canDeleteRight()).toBe(false);

		store.setPlayhead(5);
		expect(store.canDeleteLeft()).toBe(true);
		expect(store.canDeleteRight()).toBe(true);

		store.setPlayhead(10);
		expect(store.canDeleteLeft()).toBe(false);
		expect(store.canDeleteRight()).toBe(false);
	});

	it('sets and undoes an audio track volume', () => {
		const store = new EditorStore();
		addToTimeline(store, audio);
		const trackId = store.project.tracks[1].id;
		store.setTrackVolume(trackId, 0.3);
		expect(store.project.tracks[1].volume).toBeCloseTo(0.3);
		store.setTrackVolume(trackId, 0);
		expect(store.project.tracks[1].volume).toBe(0);
		store.undo();
		expect(store.project.tracks[1].volume).toBeCloseTo(0.3);
	});

	it('detaches a pair when a synced edit is blocked by a lock and re-attaches on snap', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		store.setTrackLocked(audioTrackId, true);
		store.trim(videoClipId, 'end', 6);
		expect(store.project.tracks[0].clips[0].sourceEnd).toBe(6);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(10);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		// The pair stays detached even after unlocking.
		store.setTrackLocked(audioTrackId, false);
		store.trim(videoClipId, 'end', 4);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(10);

		// Releasing away from the attached edge keeps the pair detached.
		store.trim(audioClipId, 'end', 6);
		store.endTrim(audioClipId);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		// Dragging near the video end snaps while dragging, but the pair stays
		// detached until the drag is released.
		store.trim(audioClipId, 'end', 4.05, 0.1);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(4);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		store.endTrim(audioClipId);
		expect(store.project.tracks[0].clips[0].detached).toBe(false);
		expect(store.project.tracks[1].clips[0].detached).toBe(false);

		// Synced edits apply again.
		store.trim(videoClipId, 'end', 3);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(3);
	});

	it('does not edit clips on locked tracks', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;
		store.setTrackLocked(audioTrackId, true);

		store.trim(audioClipId, 'end', 5);
		store.setClipVolume(audioClipId, 0.4);
		store.removeClip(audioClipId);
		store.removeTrack(audioTrackId);
		expect(store.isClipLocked(audioClipId)).toBe(true);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(10);
		expect(store.project.tracks[1].clips[0].volume).toBe(1);
		expect(store.project.tracks).toHaveLength(2);
	});

	it('splits the selected clip at the playhead and undo restores it', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlayhead(4);
		expect(store.canSplitAtPlayhead()).toBe(true);
		store.splitAtPlayhead();
		expect(store.project.tracks[0].clips).toHaveLength(2);
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('splits attached pairs on both tracks and pairs the new pieces', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlayhead(4);
		store.splitAtPlayhead();

		const [firstVideo, secondVideo] = store.project.tracks[0].clips;
		const [firstAudio, secondAudio] = store.project.tracks[1].clips;
		expect(firstVideo.sourceEnd).toBe(4);
		expect(secondVideo.sourceStart).toBe(4);
		expect(firstAudio.sourceEnd).toBe(4);
		expect(secondAudio.sourceStart).toBe(4);
		expect(firstVideo.pairId).toBe(firstAudio.pairId);
		expect(secondVideo.pairId).toBe(secondAudio.pairId);
		expect(secondVideo.pairId).not.toBe(firstVideo.pairId);

		// Trimming one piece only follows its own counterpart.
		store.trim(firstVideo.id, 'end', 3);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(3);
		expect(store.project.tracks[1].clips[1].sourceEnd).toBe(10);
	});

	it('splits each pair member at its own source time', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.selectedClipId ?? '';
		const audioTrack = store.project.tracks.find((track) => track.kind === 'audio');
		const audioClipId = audioTrack?.clips[0]?.id ?? '';

		// Shift the video's source window while the audio stays put, then move
		// the audio back onto the same timeline edges and reattach the pair.
		store.trim(videoClipId, 'end', 8, 0);
		store.setTrackLocked(audioTrack?.id ?? '', true);
		store.trim(videoClipId, 'start', 2, 0);
		store.trim(videoClipId, 'end', 10, 0);
		store.setTrackLocked(audioTrack?.id ?? '', false);
		store.moveClip(audioClipId, audioTrack?.id ?? '', 2);
		store.endTrim(audioClipId);

		store.selectClip(videoClipId);
		store.setPlayhead(5);
		store.splitAtPlayhead();

		const audioAfter = store.project.tracks.find((track) => track.kind === 'audio');
		const audioSecond = audioAfter?.clips.find((clip) => clip.start === 5 && clip.id !== audioClipId);
		expect(audioSecond?.sourceStart).toBe(3);
		expect(audioSecond?.start).toBe(5);
	});

	it('keeps the second half out of a detached pair when splitting it', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		// Detach the pair by moving the video while the audio track is locked.
		store.setTrackLocked(audioTrackId, true);
		store.moveClip(videoClipId, videoTrackId, 2);
		store.setTrackLocked(audioTrackId, false);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);

		store.selectClip(store.project.tracks[0].clips[0].id);
		store.setPlayhead(5);
		expect(store.splitAtPlayhead()).toBe(true);
		const [first, second] = store.project.tracks[0].clips;
		expect(first.pairId).toBe(store.project.tracks[1].clips[0].pairId);
		expect(second.pairId).toBeNull();

		// Matching the audio to the first half reattaches only that half.
		store.trim(audioClipId, 'start', 2, 0);
		store.trim(audioClipId, 'end', 5, 0);
		store.endTrim(first.id);
		expect(store.project.tracks[0].clips[0].detached).toBe(false);
		expect(store.project.tracks[1].clips[0].detached).toBe(false);
		expect(store.project.tracks[0].clips[1].pairId).toBeNull();
	});

	it('splits only the selected pair member when the counterpart track is locked', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		store.setTrackLocked(audioTrackId, true);
		store.setPlayhead(4);
		store.splitAtPlayhead();
		expect(store.project.tracks[0].clips).toHaveLength(2);
		expect(store.project.tracks[1].clips).toHaveLength(1);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
		// The second half has no counterpart to pair with.
		expect(store.project.tracks[0].clips[1].pairId).toBeNull();
	});

	it('blocks splitting when the playhead is outside the clip or the track is locked', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlayhead(0);
		expect(store.canSplitAtPlayhead()).toBe(false);
		store.setPlayhead(4);
		expect(store.canSplitAtPlayhead()).toBe(true);

		store.setTrackLocked(store.project.tracks[0].id, true);
		expect(store.canSplitAtPlayhead()).toBe(false);
		expect(store.splitAtPlayhead()).toBe(false);
	});

	it('keeps the snap re-attach in the same undo step as the trim', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;
		store.setTrackLocked(audioTrackId, true);
		store.trim(videoClipId, 'end', 6);
		store.setTrackLocked(audioTrackId, false);

		store.beginHistoryGroup();
		store.trim(audioClipId, 'end', 6.05, 0.1);
		store.endTrim(audioClipId);
		store.endHistoryGroup();
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(6);
		expect(store.project.tracks[1].clips[0].detached).toBe(false);

		store.undo();
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(10);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);
	});

	it('does not re-attach a snapped pair whose other edge does not match', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;
		store.setTrackLocked(audioTrackId, true);
		store.trim(videoClipId, 'end', 6);
		store.setTrackLocked(audioTrackId, false);

		// The audio start moves away from the video start.
		store.trim(audioClipId, 'start', 1);
		store.trim(audioClipId, 'end', 6.05, 0.1);
		expect(store.project.tracks[1].clips[0].sourceEnd).toBe(6);
		store.endTrim(audioClipId);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
	});

	it('ignores endTrim for attached or locked clips', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;
		let commits = 0;
		store.subscribe((changes) => {
			if (changes.has('history')) commits += 1;
		});

		store.endTrim(audioClipId);
		expect(commits).toBe(0);

		store.setTrackLocked(audioTrackId, true);
		store.trim(videoClipId, 'end', 6);
		store.setTrackLocked(audioTrackId, false);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
		store.setTrackLocked(audioTrackId, true);
		commits = 0;
		store.endTrim(audioClipId);
		expect(commits).toBe(0);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
	});

	it('does not reattach a pair through a clip on a locked track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		store.setTrackLocked(audioTrackId, true);
		store.trim(videoClipId, 'end', 8);
		store.setTrackLocked(audioTrackId, false);
		store.trim(audioClipId, 'end', 8);
		store.setTrackLocked(audioTrackId, true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		store.endTrim(videoClipId);

		expect(store.project.tracks[0].clips[0].detached).toBe(true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
	});

	it('skips locked tracks when choosing where to add clips', () => {
		const store = new EditorStore();
		const first = audio;
		const second = testAsset({ id: 'asset-3', name: 'music-2.mp3', kind: 'audio', width: 0, height: 0, duration: 5 });
		const third = testAsset({ id: 'asset-4', duration: 2 });
		store.addAssets([first, second, third]);
		const trackOf = (trackId: string) => store.project.tracks.find((track) => track.id === trackId);

		addToTimeline(store, first);
		const lockedTrackId = store.selectedTrackId ?? '';
		store.setTrackLocked(lockedTrackId, true);
		addToTimeline(store, second);
		const secondAudioTrackId = store.selectedTrackId ?? '';
		expect(store.project.tracks).toHaveLength(3);
		expect(trackOf(lockedTrackId)?.clips).toHaveLength(1);
		expect(trackOf(secondAudioTrackId)?.clips).toHaveLength(1);

		addToTimeline(store, third);
		expect(store.project.tracks.find((track) => track.kind === 'video')?.clips).toHaveLength(1);
		expect(trackOf(secondAudioTrackId)?.clips).toHaveLength(2);
	});

	it('appends another clip for an asset already in the project', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.appendAssetClip('asset-1');
		expect(store.project.tracks[0].clips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(store.project.tracks[1].clips.map((clip) => clip.start)).toEqual([0, 10]);
		expect(store.selectedClipId).toBe(store.project.tracks[0].clips[1].id);
		expect(store.playhead).toBe(10);

		store.appendAssetClip('missing');
		expect(store.project.tracks[0].clips).toHaveLength(2);
	});

	it('deletes the selected clip and its attached counterparts unless its track is locked', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		expect(store.canDeleteSelected()).toBe(true);
		expect(store.deleteSelected()).toBe(true);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.project.tracks[1].clips).toHaveLength(0);
		expect(store.selectedClipId).toBeNull();

		// Both clips come back in one undo step.
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.project.tracks[1].clips).toHaveLength(1);

		store.selectClip(videoClipId);
		store.setTrackLocked(videoTrackId, true);
		expect(store.canDeleteSelected()).toBe(false);
		store.deleteSelected();
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('keeps an attached counterpart when its track is locked', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		store.setTrackLocked(audioTrackId, true);

		store.removeClip(videoClipId);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.project.tracks[1].clips).toHaveLength(1);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		// The kept clip is on its own, so it deletes once its track is unlocked.
		store.setTrackLocked(audioTrackId, false);
		store.removeClip(store.project.tracks[1].clips[0].id);
		expect(store.project.tracks[1].clips).toHaveLength(0);
	});

	it('clears the selection when a counterpart is deleted through its pair', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		// Deleting one half removes the other, even when that other half is the
		// selected clip.
		store.selectClip(audioClipId);
		store.removeClip(videoClipId);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.project.tracks[1].clips).toHaveLength(0);
		expect(store.selectedClipId).toBeNull();
		expect(store.canDeleteSelected()).toBe(false);
	});

	it('crops a clip of another aspect ratio without moving it', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		addToTimeline(store, testAsset({ id: 'asset-3', name: 'portrait.mp4', width: 1080, height: 1920 }));
		const videoTrackId = store.project.tracks[0].id;
		const portraitClipId = store.project.tracks[0].clips[1].id;
		store.setClipTransform(portraitClipId, { scale: 0.75, offsetX: 40, offsetY: -20 });

		// The crop masks the source in place, so the transform is left alone.
		store.setClipCrop(portraitClipId, { x: 0, y: 100, width: 1080, height: 800 });
		expect(store.project.tracks[0].clips[1]).toMatchObject({ scale: 0.75, offsetX: 40, offsetY: -20 });
		expect(store.project.tracks[0].clips[1].crop).toEqual({ x: 0, y: 100, width: 1080, height: 800 });

		// A full source is no crop at all.
		store.setClipCrop(portraitClipId, null);
		expect(store.project.tracks[0].clips[1].crop).toBeNull();

		// Locked tracks keep their crop.
		store.setClipCrop(portraitClipId, { x: 0, y: 100, width: 1080, height: 800 });
		store.setTrackLocked(videoTrackId, true);
		store.setClipCrop(portraitClipId, null);
		expect(store.project.tracks[0].clips[1].crop).toEqual({ x: 0, y: 100, width: 1080, height: 800 });
	});

	it('sets the project frame with crop scaling and undo support', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		expect(store.frameSize).toEqual({ width: 1920, height: 1080 });
		store.setProjectCrop({ x: 100, y: 50, width: 960, height: 540 });

		store.setProjectFrame(3840, 2160);
		expect(store.project.width).toBe(3840);
		expect(store.project.height).toBe(2160);
		expect(store.project.crop).toEqual({ x: 200, y: 100, width: 1920, height: 1080 });

		store.undo();
		expect(store.project.width).toBe(1920);
		expect(store.project.height).toBe(1080);
		expect(store.project.crop).toEqual({ x: 100, y: 50, width: 960, height: 540 });
	});

	it('scales a clip with a transform scale and blocks it on locked tracks', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const clipId = store.project.tracks[0].clips[0].id;

		store.setClipTransform(clipId, { scale: 0.5, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(0.5);
		store.setClipTransform(clipId, { scale: 5, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(5);
		store.setClipTransform(clipId, { scale: 0.05, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(0.05);

		store.undo();
		expect(store.project.tracks[0].clips[0].scale).toBe(5);
		store.setTrackLocked(videoTrackId, true);
		store.setClipTransform(clipId, { scale: 0.5, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(5);
	});

	it('moves a clip past the frame edges', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		// Offsets are kept as given, so the clip can leave the frame.
		store.setClipTransform(clipId, { scale: 1, offsetX: 100, offsetY: 50 });
		expect(store.project.tracks[0].clips[0]).toMatchObject({ scale: 1, offsetX: 100, offsetY: 50 });

		store.setClipTransform(clipId, { scale: 0.5, offsetX: 1000, offsetY: -1000 });
		expect(store.project.tracks[0].clips[0]).toMatchObject({ scale: 0.5, offsetX: 1000, offsetY: -1000 });

		// The scale is kept as given, so any source can reach its own size.
		store.setClipTransform(clipId, { scale: 5, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(5);
		store.setClipTransform(clipId, { scale: 20, offsetX: 0, offsetY: 0 });
		expect(store.project.tracks[0].clips[0].scale).toBe(20);

		store.undo();
		expect(store.project.tracks[0].clips[0]).toMatchObject({ scale: 5, offsetX: 0, offsetY: 0 });
		store.undo();
		expect(store.project.tracks[0].clips[0]).toMatchObject({ scale: 0.5, offsetX: 1000, offsetY: -1000 });
	});

	it('grows the output resolution when the crop reaches outside the frame', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		expect(store.outputSize).toEqual({ width: 800, height: 600 });

		store.setProjectCrop({ x: -100, y: -50, width: 1000, height: 700 });
		expect(store.project.crop).toEqual({ x: -100, y: -50, width: 1000, height: 700 });
		expect(store.outputSize).toEqual({ width: 1000, height: 700 });

		// Resizing the frame scales the crop without pulling it back inside.
		store.setProjectFrame(400, 300);
		expect(store.project.crop).toEqual({ x: -50, y: -25, width: 500, height: 350 });
	});

	it('reports the even output size the export produces for an odd crop', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		store.setProjectCrop({ x: 5, y: 3, width: 1001, height: 601 });
		expect(store.project.crop).toEqual({ x: 5, y: 3, width: 1001, height: 601 });
		expect(store.outputSize).toEqual({ width: 1000, height: 600 });

		// The reported size is what the export actually renders, so the
		// inspector and the preview never promise a pixel the file does not carry.
		const plan = buildExportPlan(store.project, assetMap(image));
		expect(plan.outputWidth).toBe(store.outputSize.width);
		expect(plan.outputHeight).toBe(store.outputSize.height);
	});

	it('cancels an edit session and restores the previous state', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('transform');
		store.setClipTransform(clipId, { scale: 0.5, offsetX: 0, offsetY: 0 });
		store.cancelEditSession();
		expect(store.editMode).toBe('none');
		expect(store.project.tracks[0].clips[0].scale).toBe(1);

		// Cancelling with no changes leaves the history untouched.
		store.setEditMode('crop');
		store.cancelEditSession();
		expect(store.editMode).toBe('none');
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(0);
	});

	it('collapses a whole transform session into one undo step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('transform');
		expect(store.editMode).toBe('transform');
		store.beginHistoryGroup();
		store.setClipTransform(clipId, { scale: 0.8, offsetX: 0, offsetY: 0 });
		store.endHistoryGroup();
		store.beginHistoryGroup();
		store.setClipTransform(clipId, { scale: 0.5, offsetX: 0, offsetY: 0 });
		store.endHistoryGroup();
		store.setEditMode('none');
		expect(store.project.tracks[0].clips[0].scale).toBe(0.5);

		store.undo();
		expect(store.project.tracks[0].clips[0].scale).toBe(1);
	});

	it('leaves transform mode when the clip is deselected', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('transform');
		store.setClipTransform(clipId, { scale: 0.5, offsetX: 0, offsetY: 0 });
		store.selectClip(null);
		expect(store.editMode).toBe('none');

		// The edit after leaving is its own undo step.
		store.setClipTransform(clipId, { scale: 0.8, offsetX: 0, offsetY: 0 });
		store.undo();
		expect(store.project.tracks[0].clips[0].scale).toBe(0.5);
	});

	it('collapses a crop drag into a single undo step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.beginHistoryGroup();
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });
		store.setClipCrop(clipId, { x: 2, y: 3, width: 20, height: 30 });
		store.setClipCrop(clipId, { x: 4, y: 5, width: 40, height: 50 });
		store.endHistoryGroup();
		expect(store.project.tracks[0].clips[0].crop).toEqual({ x: 4, y: 5, width: 40, height: 50 });

		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('collapses a whole crop editing session into one undo step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('crop');
		// Every drag opens and closes a nested group inside the session.
		store.beginHistoryGroup();
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });
		store.endHistoryGroup();
		store.beginHistoryGroup();
		store.setClipCrop(clipId, { x: 2, y: 2, width: 20, height: 20 });
		store.endHistoryGroup();
		store.beginHistoryGroup();
		store.setClipCrop(clipId, { x: 3, y: 3, width: 30, height: 30 });
		store.endHistoryGroup();
		store.setEditMode('none');

		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
		expect(store.editMode).toBe('none');
	});

	it('ends the crop session when the edited clip is removed', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('crop');
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });
		store.removeClip(clipId);
		expect(store.project.tracks[0].clips).toHaveLength(0);

		// First undo restores the removal, then the crop session.
		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toEqual({ x: 1, y: 1, width: 10, height: 10 });
		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('ends the edit session when an undo removes the edited clip', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('crop');
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });
		// Undoing the clip addition takes away the clip the session edits, so the
		// session cannot stay open with nothing left to edit.
		store.undo();
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.selectedClipId).toBeNull();
		expect(store.editMode).toBe('none');

		// The session's history group closed with it, so two later edits are two
		// undo steps rather than one.
		addToTimeline(store, video);
		addToTimeline(store, testAsset({ id: 'asset-second', name: 'clip-2.mp4', duration: 4 }));
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});

	it('scales clip offsets when the project frame changes', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.setClipTransform(clipId, { scale: 0.5, offsetX: 100, offsetY: -50 });

		store.setProjectFrame(3840, 2160);
		expect(store.project.tracks[0].clips[0]).toMatchObject({ offsetX: 200, offsetY: -100 });
	});

	it('sets a clip crop and blocks crop edits on locked tracks', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		const crop = { x: 100, y: 50, width: 800, height: 600 };
		store.setClipCrop(videoClipId, crop);
		expect(store.project.tracks[0].clips[0].crop).toEqual(crop);

		store.setTrackLocked(videoTrackId, true);
		store.setClipCrop(videoClipId, null);
		expect(store.project.tracks[0].clips[0].crop).toEqual(crop);
		store.setEditMode('crop');
		expect(store.editMode).toBe('none');
	});

	it('moves clips between same-kind tracks and syncs attached pairs', () => {
		const store = new EditorStore();
		const track = (trackId: string) => store.project.tracks.find((item) => item.id === trackId);
		addToTimeline(store, video);
		const sourceTrackId = store.selectedTrackId ?? '';
		const videoClipId = track(sourceTrackId)?.clips[0].id ?? '';
		const audioTrackId = store.project.tracks.find((item) => item.kind === 'audio')?.id ?? '';
		const audioClipId = track(audioTrackId)?.clips[0].id ?? '';
		store.addTrack('video');
		const newVideoTrackId = store.selectedTrackId ?? '';

		store.moveClip(videoClipId, newVideoTrackId, 3);
		expect(track(sourceTrackId)?.clips).toHaveLength(0);
		expect(track(newVideoTrackId)?.clips[0]).toMatchObject({ id: videoClipId, start: 3 });
		expect(track(audioTrackId)?.clips[0]).toMatchObject({ id: audioClipId, start: 3 });

		store.undo();
		expect(track(sourceTrackId)?.clips[0].id).toBe(videoClipId);
		expect(track(audioTrackId)?.clips[0].start).toBe(0);
	});

	it('ignores moves onto locked or different-kind tracks', () => {
		const store = new EditorStore();
		const track = (trackId: string) => store.project.tracks.find((item) => item.id === trackId);
		addToTimeline(store, video);
		const sourceTrackId = store.selectedTrackId ?? '';
		const videoClipId = track(sourceTrackId)?.clips[0].id ?? '';
		store.addTrack('video');
		const targetTrackId = store.selectedTrackId ?? '';
		const audioTrackId = store.project.tracks.find((item) => item.kind === 'audio')?.id ?? '';
		const before = store.project;

		store.moveClip(videoClipId, audioTrackId, 2);
		expect(store.project).toBe(before);

		store.setTrackLocked(targetTrackId, true);
		store.moveClip(videoClipId, targetTrackId, 2);
		expect(track(sourceTrackId)?.clips[0].start).toBe(0);
		expect(track(targetTrackId)?.clips).toHaveLength(0);

		store.setTrackLocked(sourceTrackId, true);
		store.moveClip(videoClipId, sourceTrackId, 2);
		expect(track(sourceTrackId)?.clips[0].start).toBe(0);
	});

	it('detaches a pair when a synced move is blocked by a lock and re-attaches on snap', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		const audioClipId = store.project.tracks[1].clips[0].id;

		store.setTrackLocked(audioTrackId, true);
		store.moveClip(videoClipId, videoTrackId, 2);
		expect(store.project.tracks[0].clips[0].start).toBe(2);
		expect(store.project.tracks[1].clips[0].start).toBe(0);
		expect(store.project.tracks[0].clips[0].detached).toBe(true);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);

		store.setTrackLocked(audioTrackId, false);
		store.beginHistoryGroup();
		store.moveClip(audioClipId, audioTrackId, 2.05, 0.1);
		store.endTrim(audioClipId);
		store.endHistoryGroup();
		expect(store.project.tracks[1].clips[0].start).toBe(2);
		expect(store.project.tracks[1].clips[0].detached).toBe(false);

		store.undo();
		expect(store.project.tracks[1].clips[0].start).toBe(0);
		expect(store.project.tracks[1].clips[0].detached).toBe(true);
	});

	it('detaches a pair when its counterpart cannot move between clips', () => {
		const store = new EditorStore();
		const track = (trackId: string) => store.project.tracks.find((item) => item.id === trackId);
		addToTimeline(store, video);
		const firstVideoTrackId = store.selectedTrackId ?? '';
		const videoClipId = track(firstVideoTrackId)?.clips[0].id ?? '';
		addToTimeline(store, testAsset({ id: 'asset-3', duration: 10 }));
		store.addTrack('video');
		const newVideoTrackId = store.selectedTrackId ?? '';
		const firstAudioTrackId = store.project.tracks.find((item) => item.kind === 'audio')?.id ?? '';

		// The second audio clip blocks the first one from moving right.
		store.moveClip(videoClipId, newVideoTrackId, 0);
		store.moveClip(videoClipId, newVideoTrackId, 2.5);
		expect(track(newVideoTrackId)?.clips[0].start).toBe(2.5);
		expect(track(firstAudioTrackId)?.clips[0].start).toBe(0);
		expect(track(newVideoTrackId)?.clips[0].detached).toBe(true);
		expect(track(firstAudioTrackId)?.clips[0].detached).toBe(true);
	});

	it('keeps a pair attached when the counterpart fits within rounding', () => {
		const store = new EditorStore();
		const shortVideo = testAsset({ id: 'asset-short', duration: 0.3 });
		const audioY = testAsset({ id: 'asset-y', kind: 'audio', width: 0, height: 0, duration: 0.6 });
		const audioZ = testAsset({ id: 'asset-z', kind: 'audio', width: 0, height: 0, duration: 0.3 });
		const audioW = testAsset({ id: 'asset-w', kind: 'audio', width: 0, height: 0, duration: 0.3 });
		const shortImage = testAsset({ id: 'asset-short-image', kind: 'image', width: 800, height: 600, duration: 0.3 });
		store.addAssets([shortVideo, audioY, audioZ, audioW, shortImage]);
		store.appendAssetClip('asset-y');
		store.appendAssetClip('asset-z');
		store.appendAssetClip('asset-w');
		const placed = store.project.tracks.flatMap((item) => item.clips);
		store.removeClip(placed.find((clip) => clip.assetId === 'asset-y')?.id ?? '');
		store.removeClip(placed.find((clip) => clip.assetId === 'asset-z')?.id ?? '');
		store.setPlayhead(0);
		store.appendAssetClip('asset-short');
		const videoClipId = store.selectedClipId ?? '';
		store.appendAssetClip('asset-short-image');
		const videoTrackId = store.project.tracks.find((item) => item.kind === 'video')?.id ?? '';

		// The gap the audio counterpart lands in measures the clip's length only
		// within rounding, so the pair has to stay together there.
		store.moveClip(videoClipId, videoTrackId, 0.6, 0.05);

		const moved = store.project.tracks.flatMap((item) => item.clips);
		const videoClip = moved.find((clip) => clip.id === videoClipId);
		const audioClip = moved.find((clip) => clip.id !== videoClipId && clip.pairId === videoClip?.pairId);
		expect(videoClip?.start).toBe(0.6);
		expect(audioClip?.start).toBe(0.6);
		expect(audioClip?.detached).toBe(false);
	});

	it('selects a media asset for preview and toggles it off', () => {
		const store = new EditorStore();
		store.addAssets([video]);
		expect(store.selectedAssetId).toBe('asset-1');
		expect(store.selectedAsset()?.name).toBe(video.name);

		// Selecting the same asset again clears it.
		store.selectAsset('asset-1');
		expect(store.selectedAssetId).toBeNull();
		expect(store.selectedAsset()).toBeNull();

		// Selecting a clip leaves source preview.
		addToTimeline(store, video);
		store.selectAsset('asset-1');
		store.selectClip(store.project.tracks[0].clips[0].id);
		expect(store.selectedAssetId).toBeNull();

		store.selectAsset('missing');
		expect(store.selectedAssetId).toBeNull();
	});

	it('allows source playback even when the timeline is empty', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.removeClip(store.project.tracks[0].clips[0].id);
		expect(store.totalDuration).toBe(0);

		store.setPlaying(true);
		expect(store.playing).toBe(false);
		store.selectAsset('asset-1');
		store.setPlaying(true);
		expect(store.playing).toBe(true);

		// Selecting the asset again stops playback and returns to the timeline.
		store.selectAsset('asset-1');
		expect(store.playing).toBe(false);
		expect(store.selectedAssetId).toBeNull();
	});

	it('restarts playback from the start when the playhead is at the end', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setPlayhead(10);
		store.togglePlay();
		expect(store.playhead).toBe(0);
		expect(store.playing).toBe(true);

		const empty = new EditorStore();
		empty.setPlaying(true);
		expect(empty.playing).toBe(false);
	});

	it('reports the wrapped-around playhead with the play request in one change', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		addToTimeline(store, testAsset({ id: 'asset-other', name: 'other.mp4', duration: 4 }));
		store.setPlayhead(store.totalDuration);
		const observed: { playhead: number; playing: boolean }[] = [];
		store.subscribe((changes) => {
			if (changes.has('playhead')) observed.push({ playhead: store.playhead, playing: store.playing });
		});

		store.togglePlay();
		expect(store.playhead).toBe(0);
		expect(store.playing).toBe(true);
		// No listener may see the wrapped-around playhead while playback is still
		// off: the preview loads the clip the playhead lands on as part of
		// starting playback, and that load has to know playback is starting.
		expect(observed).toEqual([{ playhead: 0, playing: true }]);
	});
});

describe('image clips', () => {
	it('adds an image as a single video clip and sets the project frame', () => {
		const store = new EditorStore();
		store.addAssets([image]);
		expect(store.hasFrame).toBe(false);
		addToTimeline(store, image);

		expect(store.hasFrame).toBe(true);
		expect(store.project.width).toBe(800);
		expect(store.project.height).toBe(600);
		expect(store.project.tracks.map((track) => track.kind)).toEqual(['video']);
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.project.tracks[0].clips[0].pairId).toBeNull();
		expect(store.totalDuration).toBe(3);
	});

	it('resizes image clips on both edges without source limits', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		const trackId = store.project.tracks[0].id;
		const clipId = store.project.tracks[0].clips[0].id;

		// Extend the right edge past the default image length.
		store.trim(clipId, 'end', 5);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(5);

		// Move the clip right, then extend its left edge into the gap.
		store.moveClip(clipId, trackId, 6);
		store.trim(clipId, 'start', -2);
		expect(store.project.tracks[0].clips[0].start).toBe(4);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(11);

		// Shrink from the right keeps the left edge in place.
		store.trim(clipId, 'end', 3);
		expect(store.project.tracks[0].clips[0].start).toBe(4);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(9);
	});

	it('keeps animated image edges inside their animation length', () => {
		const store = new EditorStore();
		const gif = testAsset({ id: 'asset-gif', name: 'loop.gif', kind: 'image', width: 64, height: 48, duration: 2, animated: true });
		addToTimeline(store, gif);
		const clipId = store.project.tracks[0].clips[0].id;
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(2);

		// Neither edge can grow past the animation.
		store.trim(clipId, 'end', 5);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(2);
		store.trim(clipId, 'start', -1);
		expect(store.project.tracks[0].clips[0].start).toBe(0);
		expect(store.project.tracks[0].clips[0].sourceStart).toBe(0);

		// Trimming inside the animation still works both ways.
		store.trim(clipId, 'end', 1.5);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(1.5);
		store.trim(clipId, 'end', 2);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(2);
		store.trim(clipId, 'start', 0.5);
		expect(store.project.tracks[0].clips[0].start).toBe(0.5);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(2);
	});

	it('stops image trims at the neighbouring clips', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		const firstId = store.project.tracks[0].clips[0].id;
		addToTimeline(store, testAsset({ id: 'asset-second', name: 'photo-2.png', kind: 'image', width: 800, height: 600, duration: 3 }));
		const secondId = store.project.tracks[0].clips[1].id;

		store.trim(firstId, 'end', 10);
		expect(clipEnd(store.project.tracks[0].clips[0])).toBe(3);
		store.trim(secondId, 'start', -10);
		expect(store.project.tracks[0].clips[1].start).toBe(3);
	});

	it('splits image clips at the playhead into two stills', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		const clipId = store.project.tracks[0].clips[0].id;
		store.selectClip(clipId);
		store.setPlayhead(1);

		expect(store.splitAtPlayhead()).toBe(true);
		const clips = store.project.tracks[0].clips;
		expect(clips.map((clip) => clip.start)).toEqual([0, 1]);
		expect(clips[0].sourceEnd - clips[0].sourceStart).toBeCloseTo(1);
		expect(clips[1].sourceEnd - clips[1].sourceStart).toBeCloseTo(2);

		// The second half still grows without a source limit.
		store.trim(clips[1].id, 'end', 6);
		expect(clipEnd(store.project.tracks[0].clips[1])).toBe(6);
	});

	it('duplicates and side-deletes image clips', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		store.selectClip(store.project.tracks[0].clips[0].id);

		expect(store.duplicateSelected()).toBe(true);
		expect(store.project.tracks[0].clips.map((clip) => clip.start)).toEqual([0, 3]);

		const copyId = store.selectedClipId ?? '';
		expect(copyId).toBe(store.project.tracks[0].clips[1].id);
		store.setPlayhead(4);
		expect(store.deleteSelectedLeft()).toBe(true);
		store.setPlayhead(5);
		expect(store.deleteSelectedRight()).toBe(true);
		expect(store.project.tracks[0].clips[1].start).toBe(4);
		expect(clipEnd(store.project.tracks[0].clips[1])).toBe(5);
	});

	it('does not start playback for a still image source', () => {
		const store = new EditorStore();
		store.addAssets([image]);
		expect(store.selectedAssetId).toBe('asset-image');
		store.setPlaying(true);
		expect(store.playing).toBe(false);
	});

	it('does not start playback for a still image source over a full timeline', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.addAssets([image]);
		// Importing the image takes over the preview, so the source is an image
		// even though the timeline itself has clips to play.
		expect(store.selectedAssetId).toBe(image.id);
		store.setPlayhead(store.totalDuration);
		store.togglePlay();
		expect(store.playing).toBe(false);
		// The wrap still moves the playhead, since it happened before the refused
		// play request.
		expect(store.playhead).toBe(0);
	});
});

describe('timeline snapping', () => {
	// Adds the test video with its audio pair, plus a shorter clip on a new
	// video track that starts empty.
	function withSecondTrack() {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.addTrack('video');
		addToTimeline(store, testAsset({ id: 'asset-3', duration: 4 }));
		const secondTrackId = store.selectedTrackId ?? '';
		const secondClipId = store.project.tracks.find((track) => track.id === secondTrackId)?.clips[0].id ?? '';
		return { store, videoTrackId, videoClipId, secondTrackId, secondClipId };
	}

	it('snaps a moved clip to the edges of clips on other tracks', () => {
		const { store, secondTrackId, secondClipId } = withSecondTrack();
		const clipOf = () => store.project.tracks.find((track) => track.id === secondTrackId)?.clips[0];

		// Dragging the end near the first clip's end snaps it there.
		store.moveClip(secondClipId, secondTrackId, 5.95, 0.1);
		const moved = clipOf();
		expect(moved?.start).toBeCloseTo(6);
		expect(moved ? clipEnd(moved) : 0).toBeCloseTo(10);

		// Dragging the start near the first clip's end snaps it there too.
		store.moveClip(secondClipId, secondTrackId, 9.95, 0.1);
		expect(clipOf()?.start).toBeCloseTo(10);
	});

	it('does not snap an attached pair back to its own edges', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;

		store.moveClip(videoClipId, videoTrackId, 0.05, 0.1);
		expect(store.project.tracks[0].clips[0].start).toBeCloseTo(0.05);
		expect(store.project.tracks[1].clips[0].start).toBeCloseTo(0.05);
	});

	it('snaps a trimmed end edge to the clips on other tracks', () => {
		const { store, videoClipId, secondTrackId, secondClipId } = withSecondTrack();
		store.moveClip(secondClipId, secondTrackId, 5, 0);

		store.trim(videoClipId, 'end', 4.95, 0.1);
		const clip = store.project.tracks.flatMap((track) => track.clips).find((item) => item.id === videoClipId);
		expect(clip?.sourceEnd).toBeCloseTo(5);
	});

	it('snaps a trimmed start edge to the clips on other tracks', () => {
		const { store, videoClipId, secondTrackId, secondClipId } = withSecondTrack();
		store.moveClip(secondClipId, secondTrackId, 5, 0);

		store.trim(videoClipId, 'start', 8.95, 0.1);
		const clip = store.project.tracks.flatMap((track) => track.clips).find((item) => item.id === videoClipId);
		expect(clip?.start).toBeCloseTo(9);
		expect(clip?.sourceStart).toBeCloseTo(9);
	});
});

describe('history reverting and frame reset', () => {
	it('reverts the last commit without leaving a history trace', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.removeClip(clipId);
		store.revertLastAction();
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.canRedo).toBe(false);

		// Undo now targets the import, not the reverted removal.
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(0);
	});

	it('reverts an undo as if it never happened', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.canRedo).toBe(true);

		store.revertLastAction();
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.canUndo).toBe(true);
		expect(store.canRedo).toBe(false);
	});

	it('reverts a redo back to the undone state', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.undo();
		store.redo();
		expect(store.project.tracks[0].clips).toHaveLength(1);

		store.revertLastAction();
		expect(store.project.tracks[0].clips).toHaveLength(0);
		expect(store.canUndo).toBe(false);
		expect(store.canRedo).toBe(true);
	});

	it('reverts a history jump instead of the step before it', () => {
		const store = new EditorStore();
		const small = testAsset({ id: 'asset-small', name: 'small.mp4', width: 640, height: 360, duration: 5 });
		const big = testAsset({ id: 'asset-big', name: 'big.mp4', width: 1920, height: 1080, duration: 5 });
		store.addAssets([small, big]);
		store.appendAssetClip('asset-small');
		store.setProjectFrame(1920, 1080);
		store.appendAssetClip('asset-big');
		const depth = store.historyIndex;

		// A prompt opened by the jump is cancelled, so the jump has to leave no
		// trace at all rather than rolling back one more step of its own.
		store.jumpToHistory(depth - 1);
		expect(store.canRedo).toBe(true);
		store.revertLastAction();
		expect(store.historyIndex).toBe(depth);
		expect(store.canRedo).toBe(false);
		expect(store.project.width).toBe(1920);
		expect(store.project.height).toBe(1080);
		expect(store.project.tracks[1].clips.map((clip) => clip.assetId)).toEqual(['asset-small', 'asset-big']);
	});

	it('clears the project frame with the removal and restores it on undo', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		expect(store.hasFrame).toBe(true);
		const clipId = store.project.tracks[0].clips[0].id;

		store.removeClip(clipId);
		store.resetProjectFrame();
		expect(store.project.width).toBe(0);
		expect(store.project.height).toBe(0);
		expect(store.project.crop).toBeNull();
		expect(store.hasFrame).toBe(false);

		// The reset rides along with the removal, so one undo restores both.
		store.undo();
		expect(store.hasFrame).toBe(true);
		expect(store.project.tracks[0].clips).toHaveLength(1);
	});
});

describe('history during an edit session', () => {
	it('hides session entries and jumps to the clicked pre-session state', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.selectClip(clipId);
		store.setEditMode('crop');
		const crops = [
			{ x: 1, y: 1, width: 10, height: 10 },
			{ x: 2, y: 2, width: 20, height: 20 },
			{ x: 3, y: 3, width: 30, height: 30 },
			{ x: 4, y: 4, width: 40, height: 40 }
		];
		for (const crop of crops.slice(0, 3)) {
			store.setClipCrop(clipId, crop);
			store.undo();
			store.redo();
		}
		store.setClipCrop(clipId, crops[3]);
		store.undo();

		// The session is one pending state, so its internal entries are not
		// offered as separate jump targets.
		expect(store.historyStates.map((state) => state.label)).toEqual(['New project', 'Add video clip', 'Current edit']);
		expect(store.historyIndex).toBe(2);

		// Jumping to the state before the session applies the session and then
		// lands on the clicked state, not on an undone session edit.
		store.jumpToHistory(1);
		expect(store.editMode).toBe('none');
		expect(store.selectedClip()?.crop).toBeNull();
	});

	it('ends an edit session before adding media to the timeline', () => {
		const store = new EditorStore();
		const second = testAsset({ id: 'asset-second', name: 'second.mp4', url: 'blob:second', duration: 5 });
		store.addAssets([video, second]);
		store.appendAssetClip(video.id);
		const clipId = store.selectedClipId ?? '';
		store.setEditMode('crop');
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });

		store.appendAssetClip(second.id);
		const addedClipId = store.selectedClipId ?? '';

		expect(store.editMode).toBe('none');
		store.undo();
		expect(store.project.tracks.flatMap((track) => track.clips).some((clip) => clip.id === addedClipId)).toBe(false);
		expect(store.project.tracks[0].clips.find((clip) => clip.id === clipId)?.crop).toEqual({ x: 1, y: 1, width: 10, height: 10 });
		store.undo();
		expect(store.project.tracks[0].clips.find((clip) => clip.id === clipId)?.crop).toBeNull();
	});

	it('records an edit made after undoing inside the session and drops the stale redo', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;

		store.setEditMode('crop');
		store.setClipCrop(clipId, { x: 1, y: 1, width: 10, height: 10 });
		store.undo();
		expect(store.canRedo).toBe(true);

		// The new edit is its own state, so the undone one cannot be redone over it.
		store.setClipCrop(clipId, { x: 2, y: 2, width: 20, height: 20 });
		expect(store.canRedo).toBe(false);
		expect(store.project.tracks[0].clips[0].crop).toEqual({ x: 2, y: 2, width: 20, height: 20 });

		store.setEditMode('none');
		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('ends a clip session when undo hides its track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const trackId = store.project.tracks[0].id;
		const clipId = store.project.tracks[0].clips[0].id;

		// Show the track over its hidden state, then open a clip session.
		store.setTrackEnabled(trackId, false);
		store.setTrackEnabled(trackId, true);
		store.selectClip(clipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// Undoing the show action brings back the state where the edited clip is
		// hidden, which the direct hide action also closes the session for.
		store.undo();
		expect(store.editMode).toBe('none');
	});

	it('ends a clip session when undo locks its track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const trackId = store.project.tracks[0].id;
		const clipId = store.project.tracks[0].clips[0].id;

		// Unlock the track over its locked state, then open a clip session.
		store.setTrackLocked(trackId, true);
		store.setTrackLocked(trackId, false);
		store.selectClip(clipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// Undoing the unlock action restores the locked track, which takes the
		// edited clip out of reach just like the direct lock action does.
		store.undo();
		expect(store.editMode).toBe('none');
	});

	it('reverts only a removal when a prompt cancels one made in the session', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		const audioTrackId = store.project.tracks[1].id;

		store.removeTrack(audioTrackId);
		expect(store.project.tracks).toHaveLength(1);

		// The resolution prompt reverts the removal it was opened for without
		// dropping the edits the session had already made.
		store.revertLastAction();
		expect(store.project.tracks).toHaveLength(2);
		expect(store.project.tracks[0].clips[0].crop).toEqual({ x: 1, y: 1, width: 10, height: 10 });
	});

	it('records the edits made after a prompt reverts the first change of the session', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		const audioTrackId = store.project.tracks[1].id;

		// The removal is the session's first change, so its prompt leaves the
		// session with no history entry once it reverts the removal.
		store.removeTrack(audioTrackId);
		store.revertLastAction();
		expect(store.project.tracks).toHaveLength(2);

		// A later edit is still the session's to take back when it cancels.
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		store.cancelEditSession();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('records edits made after a removal that stays in the session', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		const audioTrackId = store.project.tracks[1].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');

		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		store.removeTrack(audioTrackId);
		store.setClipCrop(videoClipId, { x: 2, y: 2, width: 20, height: 20 });

		// The later crop is the newest step, so undo takes it back first.
		store.undo();
		expect(store.project.tracks).toHaveLength(1);
		expect(store.selectedClip()?.crop).toEqual({ x: 1, y: 1, width: 10, height: 10 });

		// The removal is then its own step, leaving the earlier crop alone.
		store.undo();
		expect(store.project.tracks).toHaveLength(2);
		expect(store.selectedClip()?.crop).toEqual({ x: 1, y: 1, width: 10, height: 10 });
	});

	it('restores the state on entry when a removal inside the session is cancelled', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		const audioTrackId = store.project.tracks[1].id;

		// A removal made inside the session is its own history entry so a
		// cancelled prompt can revert just it, but cancelling the session has
		// to take every one of the session's edits with it.
		store.removeTrack(audioTrackId);
		store.cancelEditSession();
		expect(store.project.tracks).toHaveLength(2);
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('collapses a session with a removal inside it into one undo step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });
		const audioTrackId = store.project.tracks[1].id;

		// The entries the session recorded while it was open merge when it
		// closes, so applying it still leaves one undo step for the session.
		store.removeTrack(audioTrackId);
		store.setEditMode('none');
		store.undo();
		expect(store.project.tracks).toHaveLength(2);
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('leaves nothing to redo once a session is cancelled', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });

		store.cancelEditSession();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
		// Undoing the session's entries leaves them in the redo stack, so a redo
		// would otherwise bring the crop the user just threw away back.
		expect(store.canRedo).toBe(false);
		expect(store.historyStates.map((state) => state.label)).toEqual(['New project', 'Add video clip']);
	});

	it('drops an undone session edit once the session is cancelled', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 1, y: 1, width: 10, height: 10 });

		// The user undoes the crop inside the session, so cancelling has nothing
		// left to undo; the undone crop is still the session's state to discard.
		store.undo();
		store.cancelEditSession();
		expect(store.canRedo).toBe(false);
		store.redo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});
});

describe('edit session and a track lock', () => {
	it('ends a clip session when the edited clip track locks', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// Nothing can edit a locked clip, so the session that edits it has to go.
		store.setTrackLocked(videoTrackId, true);
		expect(store.editMode).toBe('none');
	});

	it('reports the edit session a track lock closes', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		const changes = new Set<string>();
		const stop = store.subscribe((reported) => {
			for (const change of reported) changes.add(change);
		});
		store.setTrackLocked(videoTrackId, true);
		stop();
		expect(store.editMode).toBe('none');
		expect(changes.has('editMode')).toBe(true);
	});

	it('keeps a track lock made inside a session as its own undo step', () => {		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 10, y: 10, width: 100, height: 100 });
		store.setTrackLocked(videoTrackId, true);
		store.setEditMode('none');
		expect(store.project.tracks[0].locked).toBe(true);
		expect(store.project.tracks[0].clips[0].crop).not.toBeNull();

		// The lock is the step the session did not absorb, so one undo takes it
		// back on its own and a second one takes the crop with it.
		store.undo();
		expect(store.project.tracks[0].locked).toBe(false);
		expect(store.project.tracks[0].clips[0].crop).not.toBeNull();
		store.undo();
		expect(store.project.tracks[0].clips[0].crop).toBeNull();
	});

	it('keeps a resize session open when the selected clip is deleted', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.selectedClipId ?? '';
		store.setEditMode('resize');
		store.setProjectCrop({ x: 0, y: 0, width: 100, height: 100 });

		store.removeClip(clipId);

		expect(store.editMode).toBe('resize');
	});

	it('keeps a resize session open when undo removes the selected clip', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		store.setEditMode('resize');

		store.undo();

		expect(store.editMode).toBe('resize');
	});

	it('keeps a resize session open when the selected clip track is deleted', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const trackId = store.selectedTrackId ?? '';
		store.setEditMode('resize');
		store.setProjectCrop({ x: 0, y: 0, width: 100, height: 100 });

		store.removeTrack(trackId);

		expect(store.editMode).toBe('resize');
	});

	it('keeps a resize session open when an unrelated track locks', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		store.setEditMode('resize');
		expect(store.editMode).toBe('resize');

		// The session edits the project frame rather than a clip, so locking
		// another track has no say in it staying open.
		store.setTrackLocked(audioTrackId, true);
		expect(store.editMode).toBe('resize');
	});
});

describe('edit session and a hidden track', () => {
	it('does not open a clip session for a clip on a hidden track', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setTrackEnabled(videoTrackId, false);

		// A hidden clip is not shown in the preview, so the editor has no box
		// to draw for it and there is nothing to edit.
		store.setEditMode('crop');
		expect(store.editMode).toBe('none');
		store.setEditMode('transform');
		expect(store.editMode).toBe('none');
	});

	it('ends a clip session when the edited clip track is hidden', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// Nothing can edit a hidden clip, so the session that edits it has to go.
		store.setTrackEnabled(videoTrackId, false);
		expect(store.editMode).toBe('none');
	});

	it('keeps a resize session open when an unrelated track is hidden', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const audioTrackId = store.project.tracks[1].id;
		store.setEditMode('resize');
		expect(store.editMode).toBe('resize');

		// The session edits the project frame rather than a clip, so hiding
		// another track has no say in it staying open.
		store.setTrackEnabled(audioTrackId, false);
		expect(store.editMode).toBe('resize');
	});
});

describe('edit session and a source preview', () => {
	it('ends an open edit session when a media asset takes over the preview', () => {
		const store = new EditorStore();
		store.addAssets([video, testAsset({ id: 'asset-b', name: 'b.mp4', duration: 4 })]);
		store.appendAssetClip('asset-1');
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// The source preview shows an asset rather than the timeline, so the
		// session that edits the timeline cannot stay open behind it.
		store.selectAsset('asset-b');
		expect(store.selectedAssetId).toBe('asset-b');
		expect(store.editMode).toBe('none');
	});

	it('ends an open edit session when an import takes over the preview', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		expect(store.editMode).toBe('crop');

		// The imported asset takes over the preview just like a selected one
		// does, so the session that edits the timeline cannot stay open.
		store.addAssets([testAsset({ id: 'asset-b', name: 'b.mp4', duration: 4 })]);
		expect(store.selectedAssetId).toBe('asset-b');
		expect(store.editMode).toBe('none');
	});

	it('keeps an edit made after an import out of the closed session step', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoClipId = store.project.tracks[0].clips[0].id;
		store.selectClip(videoClipId);
		store.setEditMode('crop');
		store.setClipCrop(videoClipId, { x: 10, y: 10, width: 100, height: 100 });

		// The import closes the session, so the crop is committed on its own
		// and the clip appended afterwards becomes the next undo step.
		store.addAssets([testAsset({ id: 'asset-b', name: 'b.mp4', duration: 4 })]);
		store.appendAssetClip('asset-b');
		expect(store.project.tracks[0].clips).toHaveLength(2);

		store.undo();
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.project.tracks[0].clips[0].crop).not.toBeNull();
	});

	it('returns the preview to the timeline when an edit session opens', () => {
		const store = new EditorStore();
		store.addAssets([video, testAsset({ id: 'asset-b', name: 'b.mp4', duration: 4 })]);
		store.appendAssetClip('asset-1');
		store.selectAsset('asset-b');
		expect(store.selectedAssetId).toBe('asset-b');

		// A session can only be edited and applied on the timeline, so opening
		// one takes the preview back to it rather than hiding it behind the
		// source asset it was showing.
		store.setEditMode('transform');
		expect(store.editMode).toBe('transform');
		expect(store.selectedAssetId).toBeNull();
	});
});

describe('edit mode playhead', () => {
	it('brings the playhead to the clip edge nearest to it', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const trackId = store.project.tracks[0].id;
		const clipId = store.project.tracks[0].clips[0].id;
		store.selectClip(clipId);

		store.setPlayhead(10);
		store.setEditMode('crop');
		expect(store.playhead).toBeCloseTo(10 - EDGE_PREVIEW_EPSILON, 9);

		store.setEditMode('none');
		store.moveClip(clipId, trackId, 5);
		store.selectClip(clipId);
		store.setPlayhead(0);
		store.setEditMode('crop');
		expect(store.playhead).toBeCloseTo(5 + EDGE_PREVIEW_EPSILON, 9);
	});
});

describe('playhead insertion', () => {
	const starts = (store: EditorStore, trackIndex: number) =>
		store.project.tracks[trackIndex].clips.map((clip) => clip.start).sort((a, b) => a - b);

	it('inserts a video at the playhead when both tracks have room', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		store.moveClip(store.project.tracks[0].clips[0].id, videoTrackId, 4);
		store.setPlayhead(1);

		addToTimeline(store, testAsset({ id: 'asset-3', duration: 2 }));
		expect(starts(store, 0)).toEqual([1, 4]);
		expect(starts(store, 1)).toEqual([1, 4]);
	});

	it('appends a video after both tracks when the playhead does not fit them', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const videoTrackId = store.project.tracks[0].id;
		const audioTrackId = store.project.tracks[1].id;
		store.setTrackLocked(audioTrackId, true);
		store.moveClip(store.project.tracks[0].clips[0].id, videoTrackId, 4);
		store.setTrackLocked(audioTrackId, false);
		store.setPlayhead(1);

		addToTimeline(store, testAsset({ id: 'asset-3', duration: 2 }));
		expect(starts(store, 0)).toEqual([4, 14]);
		expect(starts(store, 1)).toEqual([0, 14]);
	});

	it('inserts audio at the playhead when the audio track has room', () => {
		const store = new EditorStore();
		addToTimeline(store, audio);
		const audioTrackId = store.project.tracks[1].id;
		store.moveClip(store.project.tracks[1].clips[0].id, audioTrackId, 4);
		store.setPlayhead(1);

		addToTimeline(store, testAsset({ id: 'asset-3', name: 'two.mp3', kind: 'audio', width: 0, height: 0, duration: 2 }));
		expect(starts(store, 1)).toEqual([1, 4]);

		// A longer clip does not fit the gap and appends after the track.
		store.setPlayhead(2);
		addToTimeline(store, testAsset({ id: 'asset-4', name: 'three.mp3', kind: 'audio', width: 0, height: 0, duration: 10 }));
		expect(starts(store, 1)).toEqual([1, 4, 34]);
	});

	it('inserts audio in a playhead gap that measures its length within rounding', () => {
		const store = new EditorStore();
		const long = testAsset({ id: 'asset-long', name: 'long.mp3', kind: 'audio', width: 0, height: 0, duration: 0.6 });
		const short = testAsset({ id: 'asset-short', name: 'short.mp3', kind: 'audio', width: 0, height: 0, duration: 0.3 });
		store.addAssets([long, short]);
		store.appendAssetClip('asset-long');
		store.appendAssetClip('asset-short');
		store.appendAssetClip('asset-short');
		store.removeClip(store.project.tracks[1].clips[1].id);
		store.setPlayhead(0.6);

		// The heads of the neighbouring clips sum to a gap a hair short of the
		// clip's length, and the clip still belongs in that gap.
		store.appendAssetClip('asset-short');
		const readded = store.project.tracks[1].clips.find((clip) => clip.id === store.selectedClipId);
		expect(readded?.start).toBe(0.6);
	});

	it('inserts a video pair in a playhead gap that measures their length within rounding', () => {
		const store = new EditorStore();
		const long = testAsset({ id: 'asset-long', name: 'long.mp3', kind: 'audio', width: 0, height: 0, duration: 0.6 });
		const short = testAsset({ id: 'asset-short', name: 'short.mp3', kind: 'audio', width: 0, height: 0, duration: 0.3 });
		store.addAssets([long, short]);
		store.appendAssetClip('asset-long');
		store.appendAssetClip('asset-short');
		store.appendAssetClip('asset-short');
		store.removeClip(store.project.tracks[1].clips[1].id);
		store.setPlayhead(0.6);

		addToTimeline(store, testAsset({ id: 'asset-pair', duration: 0.3 }));
		const videoClip = store.project.tracks[0].clips[0];
		const counterpart = store.project.tracks[1].clips.find((clip) => clip.pairId === videoClip.pairId);
		expect(videoClip.start).toBe(0.6);
		expect(counterpart?.start).toBe(0.6);
	});

	it('shortens an image to the gap at the playhead', () => {
		const store = new EditorStore();
		addToTimeline(store, image);
		addToTimeline(store, testAsset({ id: 'asset-2nd', name: 'two.png', kind: 'image', width: 800, height: 600, duration: 3 }));
		const trackId = store.project.tracks[0].id;
		const secondId = store.project.tracks[0].clips[1].id;
		store.moveClip(secondId, trackId, 8);

		// A gap shorter than the minimum clip length cannot hold the image.
		store.setPlayhead(7.95);
		addToTimeline(store, testAsset({ id: 'asset-3rd', name: 'three.png', kind: 'image', width: 800, height: 600, duration: 3 }));
		const appended = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-3rd');
		expect(appended?.start).toBe(11);

		// A wider gap shortens the image to fill it exactly.
		store.setPlayhead(6);
		addToTimeline(store, testAsset({ id: 'asset-4th', name: 'four.png', kind: 'image', width: 800, height: 600, duration: 3 }));
		const shortened = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-4th');
		expect(shortened?.start).toBe(6);
		expect(shortened?.sourceEnd).toBeCloseTo(2);
	});
});

describe('named history states', () => {
	function threeSteps(): EditorStore {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.setPlayhead(2);
		store.splitAtPlayhead();
		store.setClipVolume(clipId, 0.5);
		return store;
	}

	it('names each state after the action that produced it', () => {
		const store = threeSteps();
		expect(store.historyStates).toEqual([
			{ label: 'New project', undone: false },
			{ label: 'Add video clip', undone: false },
			{ label: 'Split clip', undone: false },
			{ label: 'Adjust volume', undone: false }
		]);
		expect(store.historyIndex).toBe(3);
	});

	it('marks the states after a jump as undone and keeps their names', () => {
		const store = threeSteps();
		store.jumpToHistory(1);
		expect(store.historyIndex).toBe(1);
		expect(store.project.tracks[0].clips).toHaveLength(1);
		expect(store.historyStates).toEqual([
			{ label: 'New project', undone: false },
			{ label: 'Add video clip', undone: false },
			{ label: 'Split clip', undone: true },
			{ label: 'Adjust volume', undone: true }
		]);
	});

	it('redoes forward to a later state', () => {
		const store = threeSteps();
		store.jumpToHistory(1);
		store.jumpToHistory(3);
		expect(store.historyIndex).toBe(3);
		expect(store.project.tracks[0].clips).toHaveLength(2);
		expect(store.project.tracks[0].clips[0].volume).toBe(0.5);
		expect(store.historyStates.every((state) => !state.undone)).toBe(true);
	});

	it('clamps jumps to the ends of the history', () => {
		const store = threeSteps();
		store.jumpToHistory(-5);
		expect(store.historyIndex).toBe(0);
		expect(store.project.tracks[0].clips).toHaveLength(0);
		store.jumpToHistory(99);
		expect(store.historyIndex).toBe(3);
		expect(store.project.tracks[0].clips).toHaveLength(2);
	});

	it('collapses a grouped edit into one named state', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.beginHistoryGroup();
		store.setClipVolume(clipId, 0.4);
		store.setClipVolume(clipId, 0.2);
		store.endHistoryGroup();
		expect(store.historyStates).toEqual([
			{ label: 'New project', undone: false },
			{ label: 'Add video clip', undone: false },
			{ label: 'Adjust volume', undone: false }
		]);
	});

	it('names trims and moves', () => {
		const store = new EditorStore();
		addToTimeline(store, video);
		const clipId = store.project.tracks[0].clips[0].id;
		store.trim(clipId, 'end', 6);
		store.moveClip(clipId, store.project.tracks[0].id, 2);
		expect(store.historyStates.map((state) => state.label)).toEqual([
			'New project',
			'Add video clip',
			'Trim end',
			'Move clip'
		]);
	});

	it('names the oldest state kept after the history limit', () => {
		const store = new EditorStore();
		// The oldest entry is dropped once the stack passes the limit, so the
		// first state is no longer the empty project.
		for (let index = 0; index < HISTORY_LIMIT + 1; index += 1) store.addTrack('video');
		expect(store.historyStates[0]).toEqual({ label: 'Oldest kept edit', undone: false });
	});

	it('jumps and undoes to the same oldest kept state', () => {
		const jumped = new EditorStore();
		for (let index = 0; index < HISTORY_LIMIT + 1; index += 1) jumped.addTrack('video');
		jumped.jumpToHistory(0);
		expect(jumped.historyIndex).toBe(0);
		expect(jumped.project.tracks).toHaveLength(2);

		const undone = new EditorStore();
		for (let index = 0; index < HISTORY_LIMIT + 1; index += 1) undone.addTrack('video');
		for (let index = 0; index < HISTORY_LIMIT; index += 1) undone.undo();
		expect(undone.historyIndex).toBe(0);
		expect(undone.project.tracks).toHaveLength(2);
	});
});

describe('timeline zoom', () => {
	it('keeps a zoom that fits a long project on screen', () => {
		const store = new EditorStore();
		// An 11-minute project in a wide timeline.
		const visibleWidth = 1680;
		const duration = 660;
		const fit = (visibleWidth - PLAYHEAD_EDGE_MARGIN) / duration;
		store.setZoom(fit);
		expect(store.zoom).toBeCloseTo(fit, 9);
	});

	it('clamps zoom to the range the ruler can render', () => {
		const store = new EditorStore();
		store.setZoom(MIN_ZOOM / 2);
		expect(store.zoom).toBe(MIN_ZOOM);
		store.setZoom(MAX_ZOOM * 2);
		expect(store.zoom).toBe(MAX_ZOOM);
	});
});
