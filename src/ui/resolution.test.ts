import { describe, expect, it, vi } from 'vitest';
import { addClipToTrack, addTrack, createClip, createProject, createTrack, removeClip } from '../core/project';
import { assetMap, testAsset } from '../test-helpers';
import { choiceDialog } from './confirm-dialog';
import { hasTimelineVisual, largerVisualAsset, largestTimelineVisual, watchResolutionShrink } from './resolution';
import { EditorStore } from './store';

vi.mock('./confirm-dialog', () => ({ choiceDialog: vi.fn() }));

const frame = { width: 1280, height: 720 };

describe('resolution prompts', () => {
	it('picks the largest visual asset above the frame pixels', () => {
		const small = testAsset({ id: 'asset-small', width: 640, height: 480 });
		const large = testAsset({ id: 'asset-large', width: 1920, height: 1080 });
		const larger = testAsset({ id: 'asset-larger', width: 3840, height: 2160 });

		expect(largerVisualAsset([small, large], frame)?.id).toBe('asset-large');
		expect(largerVisualAsset([large, larger], frame)?.id).toBe('asset-larger');
	});

	it('treats images as visual media for the resolution prompt', () => {
		const image = testAsset({ id: 'asset-image', kind: 'image', name: 'photo.png', width: 2000, height: 1500, duration: 3 });
		expect(largerVisualAsset([image], frame)?.id).toBe('asset-image');
	});

	it('ignores assets that fit the frame or have no visuals', () => {
		const matching = testAsset({ id: 'asset-match', width: 1280, height: 720 });
		const audio = testAsset({ id: 'asset-audio', kind: 'audio', width: 0, height: 0 });
		expect(largerVisualAsset([matching, audio], frame)).toBeNull();
		expect(largerVisualAsset([], frame)).toBeNull();
	});

	it('ignores assets whose evenized size does not grow the frame', () => {
		const full = { width: 1920, height: 1080 };
		expect(largerVisualAsset([testAsset({ id: 'one-pixel', width: 1921, height: 1081 })], full)).toBeNull();
		expect(largerVisualAsset([testAsset({ id: 'wide', width: 1999, height: 501 })], { width: 1000, height: 1000 })).toBeNull();
	});

	it('finds the largest visual among the clips on the timeline', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		const large = testAsset({ id: 'asset-large', width: 1920, height: 1080 });
		const small = testAsset({ id: 'asset-small', width: 640, height: 480 });
		const image = testAsset({ id: 'asset-image', kind: 'image', name: 'photo.png', width: 2560, height: 1440, duration: 3 });
		const audio = testAsset({ id: 'asset-audio', kind: 'audio', width: 0, height: 0 });
		const largeClip = createClip(large.id, 0, 0, 2);
		const smallClip = createClip(small.id, 2, 0, 2);
		const imageClip = createClip(image.id, 4, 0, 3);
		let next = addClipToTrack(project, trackId, largeClip);
		next = addClipToTrack(next, trackId, smallClip);
		next = addClipToTrack(next, trackId, imageClip);
		const assets = assetMap(large, small, image, audio);

		expect(largestTimelineVisual(next, assets)?.id).toBe('asset-image');
		expect(largestTimelineVisual(removeClip(next, imageClip.id), assets)?.id).toBe('asset-large');
		expect(largestTimelineVisual(removeClip(removeClip(next, imageClip.id), largeClip.id), assets)?.id).toBe('asset-small');
		expect(largestTimelineVisual(next, assetMap(audio))).toBeNull();
		expect(largestTimelineVisual(createProject(), assets)).toBeNull();

		// Clips on audio tracks do not count as visual media.
		let audioOnly = createProject();
		audioOnly = addTrack(audioOnly, createTrack('audio'));
		const audioTrackId = audioOnly.tracks[1].id;
		audioOnly = addClipToTrack(audioOnly, audioTrackId, createClip(large.id, 0, 0, 2));
		expect(largestTimelineVisual(audioOnly, assets)).toBeNull();
	});

	it('finds the largest visual by the size the export would hold', () => {
		const project = createProject();
		const trackId = project.tracks[0].id;
		// The odd clip carries more pixels, but the export frame is even, so the
		// even clip is the larger one as far as the output is concerned.
		const even = testAsset({ id: 'asset-even', width: 1920, height: 1080 });
		const odd = testAsset({ id: 'asset-odd', width: 1919, height: 1081 });
		let next = addClipToTrack(project, trackId, createClip(even.id, 0, 0, 2));
		next = addClipToTrack(next, trackId, createClip(odd.id, 2, 0, 2));
		const assets = assetMap(even, odd);

		expect(largestTimelineVisual(next, assets)?.id).toBe('asset-even');
	});

	it('counts effects as visual clips without letting them size the frame', () => {
		const project = createProject();
		const effect = testAsset({ id: 'effect-solid', name: 'Solid color', kind: 'image', effect: 'solid', width: 0, height: 0 });
		const next = addClipToTrack(project, project.tracks[0].id, createClip(effect.id, 0, 0, 3));

		expect(hasTimelineVisual(next, assetMap(effect))).toBe(true);
		expect(largestTimelineVisual(next, assetMap(effect))).toBeNull();
	});

	it('keeps the frame while an effect still draws in it', () => {
		const store = new EditorStore();
		watchResolutionShrink(store);
		store.addEffectClip('solid', { width: 1280, height: 720 });
		expect(store.project.width).toBe(1280);
		expect(store.project.height).toBe(720);

		store.removeClip(store.selectedClipId ?? '');

		expect(store.project.width).toBe(0);
		expect(store.project.height).toBe(0);
	});
});

describe('resolution shrink prompts', () => {
	it('prompts to lower the resolution when the evenized size shrinks', async () => {
		vi.mocked(choiceDialog).mockResolvedValue('decline');
		const big = testAsset({ id: 'asset-big', name: 'big.mp4', width: 1920, height: 1080 });
		const odd = testAsset({ id: 'asset-odd', name: 'odd.mp4', width: 1919, height: 1081 });
		const store = new EditorStore();
		watchResolutionShrink(store);
		store.addAssets([big, odd]);
		store.appendAssetClip('asset-big');
		store.appendAssetClip('asset-odd');
		const bigClipId = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-big')?.id ?? '';

		store.removeClip(bigClipId);
		await Promise.resolve();
		await Promise.resolve();

		// The odd clip carries more pixels, but the export frame is even, so the
		// resolution can still come down to the size it would be given.
		expect(choiceDialog).toHaveBeenCalledTimes(1);
	});

	it('prompts again when a cancelled prompt restored the removed clip', async () => {
		vi.mocked(choiceDialog).mockResolvedValue('cancel');
		const big = testAsset({ id: 'asset-big', name: 'big.mp4', width: 1920, height: 1080 });
		const small = testAsset({ id: 'asset-small', name: 'small.mp4', width: 640, height: 480 });
		const store = new EditorStore();
		watchResolutionShrink(store);
		store.addAssets([big, small]);
		store.appendAssetClip('asset-big');
		store.appendAssetClip('asset-small');
		const bigClipId = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-big')?.id ?? '';

		store.removeClip(bigClipId);
		await Promise.resolve();
		await Promise.resolve();
		expect(choiceDialog).toHaveBeenCalledTimes(1);
		expect(store.project.tracks[0].clips).toHaveLength(2);

		// The cancel restored the clip, so removing it again is a new shrink.
		store.removeClip(bigClipId);
		await Promise.resolve();
		await Promise.resolve();
		expect(choiceDialog).toHaveBeenCalledTimes(2);
	});
});
