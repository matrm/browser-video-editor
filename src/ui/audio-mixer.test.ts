import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addClipToTrack, addTrack, createClip, createProject, createTrack, removeTrack, setTrackEnabled, setTrackVolume } from '../core/project';
import type { Asset, Project, Track } from '../core/types';
import { testAsset } from '../test-helpers';
import { AudioMixer } from './audio-mixer';

// Minimal stand-in for the audio elements the mixer creates, so the test can
// watch play and stop calls without a DOM.
class FakeAudio {
	preload = '';
	src = '';
	volume = 1;
	currentTime = 0;
	paused = true;
	playCalls = 0;
	pauseCalls = 0;
	removeCalls = 0;

	play(): Promise<void> {
		this.playCalls += 1;
		this.paused = false;
		return Promise.resolve();
	}

	pause(): void {
		this.pauseCalls += 1;
		this.paused = true;
	}

	removeAttribute(): void {
		this.removeCalls += 1;
	}

	load(): void {}
}

const audio = testAsset({ id: 'music', name: 'music.mp3', kind: 'audio', width: 0, height: 0, duration: 30 });
const assets = new Map<string, Asset>([[audio.id, audio]]);

function projectWithAudioClip(): { project: Project; track: Track } {
	let project = createProject();
	project = addTrack(project, createTrack('audio'));
	const track = project.tracks.find((item) => item.kind === 'audio') as Track;
	project = addClipToTrack(project, track.id, createClip(audio.id, 0, 0, 10));
	return { project, track };
}

describe('audio mixer', () => {
	const elements: FakeAudio[] = [];

	beforeEach(() => {
		elements.length = 0;
		vi.stubGlobal('document', {
			createElement: () => {
				const element = new FakeAudio();
				elements.push(element);
				return element;
			}
		});
	});

	afterEach(() => vi.unstubAllGlobals());

	it('plays the active clip of an enabled track', () => {
		const mixer = new AudioMixer();
		const { project } = projectWithAudioClip();
		mixer.sync(project, assets, 2, true);
		expect(elements).toHaveLength(1);
		expect(elements[0].paused).toBe(false);
		expect(elements[0].playCalls).toBe(1);
		expect(elements[0].currentTime).toBe(2);
	});

	it('places a new element at the source offset of the clip', () => {
		const mixer = new AudioMixer();
		let project = createProject();
		project = addTrack(project, createTrack('audio'));
		const track = project.tracks.find((item) => item.kind === 'audio') as Track;
		// A head trim of less than the drift the sync tolerates, so the element
		// has to be placed at the offset rather than left at the start.
		project = addClipToTrack(project, track.id, createClip(audio.id, 0, 0.2, 10));
		mixer.sync(project, assets, 0, true);
		expect(elements[0].currentTime).toBe(0.2);
	});

	it('follows a small scrub while the playback is paused', () => {
		const mixer = new AudioMixer();
		const { project } = projectWithAudioClip();
		mixer.sync(project, assets, 5, false);
		expect(elements[0].currentTime).toBe(5);

		// A paused element does not advance itself, so it has to follow the
		// playhead even for a move smaller than the drift the sync tolerates
		// for a running one. Otherwise the sound starts the playback behind
		// the picture and stays there.
		mixer.sync(project, assets, 5.1, false);
		expect(elements[0].currentTime).toBe(5.1);
	});

	it('stops a playing track when it becomes muted', () => {
		const mixer = new AudioMixer();
		const { project, track } = projectWithAudioClip();
		mixer.sync(project, assets, 0, true);
		expect(elements[0].paused).toBe(false);

		mixer.sync(setTrackEnabled(project, track.id, false), assets, 0, true);
		expect(elements[0].paused).toBe(true);
		expect(elements[0].pauseCalls).toBe(1);
	});

	it('stops a playing track when its volume reaches zero', () => {
		const mixer = new AudioMixer();
		const { project, track } = projectWithAudioClip();
		mixer.sync(project, assets, 0, true);
		expect(elements[0].paused).toBe(false);

		mixer.sync(setTrackVolume(project, track.id, 0), assets, 0, true);
		expect(elements[0].paused).toBe(true);
		expect(elements[0].pauseCalls).toBe(1);
	});

	it('stops a playing track when it is removed from the project', () => {
		const mixer = new AudioMixer();
		const { project, track } = projectWithAudioClip();
		mixer.sync(project, assets, 0, true);
		expect(elements[0].paused).toBe(false);

		mixer.sync(removeTrack(project, track.id), assets, 0, true);
		expect(elements[0].paused).toBe(true);
		expect(elements[0].pauseCalls).toBe(1);
	});

	it('plays a track again after it is unmuted', () => {
		const mixer = new AudioMixer();
		const { project, track } = projectWithAudioClip();
		const muted = setTrackEnabled(project, track.id, false);
		mixer.sync(muted, assets, 0, true);
		expect(elements).toHaveLength(0);

		mixer.sync(project, assets, 0, true);
		expect(elements).toHaveLength(1);
		expect(elements[0].paused).toBe(false);
	});
});
