import { clipEnd, clipGain } from '../core/project';
import type { Asset, Clip, Project } from '../core/types';
import { PAUSED_SEEK_EPSILON } from './constants';

const SYNC_EPSILON = 0.25;

interface TrackEntry {
	element: HTMLAudioElement;
	clipId: string;
	/** True once the element has been placed at the clip's source time. */
	placed: boolean;
}

/** Plays the audio track clips of the project in sync with the playhead. */
export class AudioMixer {
	#entries = new Map<string, TrackEntry>();

	sync(project: Project, assets: ReadonlyMap<string, Asset>, time: number, playing: boolean): void {
		for (const track of project.tracks) {
			if (track.kind !== 'audio') continue;
			// A track that is off or silent still has to stop what it was
			// playing, since skipping it would leave its element running.
			if (!track.enabled || track.volume <= 0) {
				this.#stop(track.id);
				continue;
			}
			const clip = activeClip(track.clips, time);
			const asset = clip ? assets.get(clip.assetId) : undefined;
			if (!clip || !asset) {
				this.#stop(track.id);
				continue;
			}
			let entry = this.#entries.get(track.id);
			if (!entry || entry.clipId !== clip.id) {
				this.#stop(track.id);
				entry = { element: createAudioElement(asset.url), clipId: clip.id, placed: false };
				this.#entries.set(track.id, entry);
			}
			const target = Math.max(0, clip.sourceStart + (time - clip.start));
			const element = entry.element;
			element.volume = clipGain(clip.volume, track.volume);
		// A fresh element sits at the start of its media, so it has to be
		// placed at the clip's source time before it plays. The drift the
		// sync tolerates is a correction for a running element, so it cannot
		// stand in for that first placement: a head trim of less than the
		// tolerance would otherwise be ignored for the whole clip. A paused
		// element does not advance itself either, so it follows the playhead
		// as closely as the paused preview does, or the sound would start the
		// playback behind the picture and stay there.
		const tolerance = playing ? SYNC_EPSILON : PAUSED_SEEK_EPSILON;
		if (!entry.placed || Math.abs(element.currentTime - target) > tolerance) {
				element.currentTime = target;
				entry.placed = true;
			}
			if (playing) {
				if (element.paused) void element.play().catch(() => undefined);
			} else if (!element.paused) {
				element.pause();
			}
		}
		// A track that left the project has no entry to visit in the loop, so
		// its element is stopped here instead of being left to play on.
		const audioTrackIds = new Set(project.tracks.filter((track) => track.kind === 'audio').map((track) => track.id));
		for (const trackId of [...this.#entries.keys()]) {
			if (!audioTrackIds.has(trackId)) this.#stop(trackId);
		}
	}

	#stop(trackId: string): void {
		const entry = this.#entries.get(trackId);
		if (!entry) return;
		entry.element.pause();
		entry.element.removeAttribute('src');
		entry.element.load();
		this.#entries.delete(trackId);
	}
}

function activeClip(clips: Clip[], time: number): Clip | null {
	for (let index = clips.length - 1; index >= 0; index -= 1) {
		const clip = clips[index];
		if (time >= clip.start && time < clipEnd(clip)) return clip;
	}
	return null;
}

function createAudioElement(url: string): HTMLAudioElement {
	const element = document.createElement('audio');
	element.preload = 'auto';
	element.src = url;
	return element;
}
