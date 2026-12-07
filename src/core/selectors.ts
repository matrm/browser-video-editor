import { fitScale, type Size } from './geometry';
import { clamp } from './math';
import { clipEnd } from './project';
import type { Asset, Clip, Project } from './types';

export interface ClipPlacement {
	clip: Clip;
	trackId: string;
	start: number;
	end: number;
}

export function clipDuration(clip: Clip): number {
	return Math.max(0, clip.sourceEnd - clip.sourceStart);
}

/**
 * Returns how much of its framed source a clip displays on the frame. A source
 * larger than the frame reports less than the full size, and the clip
 * transform scales that value further. Cropping does not change the displayed
 * scale.
 */
export function clipDisplayScale(clip: Clip, asset: Asset, frame: Size): number {
	return fitScale({ width: asset.width, height: asset.height }, frame) * clip.scale;
}

export function findPlacement(project: Project, clipId: string): ClipPlacement | null {
	for (let trackIndex = 0; trackIndex < project.tracks.length; trackIndex += 1) {
		const track = project.tracks[trackIndex];
		const clip = track.clips.find((item) => item.id === clipId);
		if (clip) return { clip, trackId: track.id, start: clip.start, end: clipEnd(clip) };
	}
	return null;
}

function contains(placement: ClipPlacement, time: number): boolean {
	return time >= placement.start && time < placement.end;
}

/** Returns the clip on the topmost video track at a project time. */
export function videoPlacementAt(project: Project, time: number): ClipPlacement | null {
	for (let trackIndex = 0; trackIndex < project.tracks.length; trackIndex += 1) {
		const track = project.tracks[trackIndex];
		if (track.kind !== 'video' || !track.enabled) continue;
		for (const clip of track.clips) {
			const placement: ClipPlacement = { clip, trackId: track.id, start: clip.start, end: clipEnd(clip) };
			if (contains(placement, time)) return placement;
		}
	}
	return null;
}

/**
 * Returns the clip visible on each enabled video track at a time, ordered from
 * the bottom track to the top so callers can draw them in layer order.
 */
export function videoPlacementsAt(project: Project, time: number): ClipPlacement[] {
	const placements: ClipPlacement[] = [];
	for (let trackIndex = project.tracks.length - 1; trackIndex >= 0; trackIndex -= 1) {
		const track = project.tracks[trackIndex];
		if (track.kind !== 'video' || !track.enabled) continue;
		for (const clip of track.clips) {
			const placement: ClipPlacement = { clip, trackId: track.id, start: clip.start, end: clipEnd(clip) };
			if (contains(placement, time)) {
				placements.push(placement);
				break;
			}
		}
	}
	return placements;
}

export function hasClips(project: Project): boolean {
	return project.tracks.some((track) => track.clips.length > 0);
}

/** Returns the earliest clip start time, or zero when the timeline is empty. */
export function timelineStart(project: Project): number {
	let earliest = Number.POSITIVE_INFINITY;
	for (const track of project.tracks) {
		for (const clip of track.clips) earliest = Math.min(earliest, clip.start);
	}
	return Number.isFinite(earliest) ? earliest : 0;
}

export function projectTimeToSource(placement: ClipPlacement, time: number): number {
	const offset = clamp(time - placement.start, 0, clipDuration(placement.clip));
	return placement.clip.sourceStart + offset;
}

export function sourceTimeToProject(placement: ClipPlacement, sourceTime: number): number {
	return placement.start + (sourceTime - placement.clip.sourceStart);
}
