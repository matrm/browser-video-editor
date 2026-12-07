// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { addClipToTrack, addTrack, createClip, createProject, createTrack } from '../../core/project';
import { assetMap, testAsset } from '../../test-helpers';
import { exportGif } from './gif-export';

describe('gif export', () => {
	it('rejects a project that has audio but no visual clip', async () => {
		const audio = testAsset({ id: 'audio-1', name: 'voice.wav', kind: 'audio', width: 0, height: 0, duration: 2 });
		let project = createProject();
		project = addTrack(project, createTrack('audio'));
		const track = project.tracks.find((item) => item.kind === 'audio');
		if (!track) throw new Error('missing audio track');
		project = addClipToTrack(project, track.id, createClip(audio.id, 0, 0, 1));

		await expect(exportGif(project, assetMap(audio))).rejects.toThrow('There is nothing to export.');
	});
});
