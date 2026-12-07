import { MIN_CLIP_DURATION } from './constants';
import { type Size } from './geometry';
import { createId } from './ids';
import { clamp, toEven } from './math';
import type { Asset, Clip, CropRect, Project, Track, TrackKind } from './types';

export function createTrack(kind: TrackKind): Track {
	return { id: createId('track'), kind, enabled: true, locked: false, volume: 1, clips: [] };
}

export function createProject(): Project {
	return { tracks: [createTrack('video')], width: 0, height: 0, crop: null };
}

export function createClip(
	assetId: string,
	start: number,
	sourceStart: number,
	sourceEnd: number,
	crop: CropRect | null = null,
	pairId: string | null = null
): Clip {
	return {
		id: createId('clip'),
		assetId,
		start,
		sourceStart,
		sourceEnd,
		crop,
		scale: 1,
		offsetX: 0,
		offsetY: 0,
		volume: 1,
		pairId,
		detached: false
	};
}

/** Marks every clip of a pair as detached or attached. */
export function setPairDetached(project: Project, pairId: string, detached: boolean): Project {
	let changed = false;
	const tracks = project.tracks.map((track) => {
		let trackChanged = false;
		const clips = track.clips.map((clip) => {
			if (clip.pairId !== pairId || clip.detached === detached) return clip;
			trackChanged = true;
			return { ...clip, detached };
		});
		if (!trackChanged) return track;
		changed = true;
		return { ...track, clips };
	});
	return changed ? { ...project, tracks } : project;
}

export function clipEnd(clip: Clip): number {
	return clip.start + Math.max(0, clip.sourceEnd - clip.sourceStart);
}

export function trackDuration(track: Track): number {
	return track.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
}

/** Returns the free time after a point on a track, or zero when a clip covers it. */
export function availableTrackTime(track: Track, start: number): number {
	let next = Number.POSITIVE_INFINITY;
	for (const clip of track.clips) {
		if (clip.start <= start && start < clipEnd(clip)) return 0;
		if (clip.start > start) next = Math.min(next, clip.start);
	}
	return next - start;
}

export function projectDuration(project: Project): number {
	return project.tracks.reduce((end, track) => Math.max(end, trackDuration(track)), 0);
}

export function findTrack(project: Project, trackId: string): Track | undefined {
	return project.tracks.find((track) => track.id === trackId);
}

export function findTrackOfClip(project: Project, clipId: string): Track | undefined {
	return project.tracks.find((track) => track.clips.some((clip) => clip.id === clipId));
}

/**
 * Adds a track. Video tracks stay above audio tracks, and a new track stacks
 * above the existing ones of its kind so higher numbers sit higher.
 */
export function addTrack(project: Project, track: Track): Project {
	const tracks = [...project.tracks];
	if (track.kind === 'video') {
		tracks.unshift(track);
	} else {
		const firstAudio = tracks.findIndex((item) => item.kind === 'audio');
		if (firstAudio === -1) tracks.push(track);
		else tracks.splice(firstAudio, 0, track);
	}
	return { ...project, tracks };
}

export function removeTrack(project: Project, trackId: string): Project {
	const tracks = project.tracks.filter((track) => track.id !== trackId);
	return tracks.length === project.tracks.length ? project : { ...project, tracks };
}

function mapTrack(project: Project, trackId: string, update: (track: Track) => Track): Project {
	let changed = false;
	const tracks = project.tracks.map((track) => {
		if (track.id !== trackId) return track;
		const next = update(track);
		changed = next !== track;
		return next;
	});
	return changed ? { ...project, tracks } : project;
}

/** Adds a clip to a track, keeping the track clips sorted by start time. */
export function addClipToTrack(project: Project, trackId: string, clip: Clip): Project {
	return mapTrack(project, trackId, (track) => {
		const clips = [...track.clips];
		const index = clips.findIndex((item) => item.start > clip.start);
		if (index === -1) clips.push(clip);
		else clips.splice(index, 0, clip);
		return { ...track, clips };
	});
}

export function removeClip(project: Project, clipId: string): Project {
	let changed = false;
	const tracks = project.tracks.map((track) => {
		const clips = track.clips.filter((clip) => clip.id !== clipId);
		if (clips.length === track.clips.length) return track;
		changed = true;
		return { ...track, clips };
	});
	return changed ? { ...project, tracks } : project;
}

export function updateClip(project: Project, clipId: string, update: (clip: Clip) => Clip): Project {
	let changed = false;
	const tracks = project.tracks.map((track) => {
		let trackChanged = false;
		const clips = track.clips.map((clip) => {
			if (clip.id !== clipId) return clip;
			const next = update(clip);
			trackChanged = next !== clip;
			return next;
		});
		if (!trackChanged) return track;
		changed = true;
		return { ...track, clips };
	});
	return changed ? { ...project, tracks } : project;
}

/** Sets the pair identifier of a single clip. */
export function setClipPair(project: Project, clipId: string, pairId: string | null): Project {
	return updateClip(project, clipId, (clip) => (clip.pairId === pairId ? clip : { ...clip, pairId }));
}

/**
 * Moves one edge of a clip within its source asset. The start edge also moves
 * the clip position, and both edges stop at the neighbouring clips on the track.
 * Still images pass an infinite asset duration and allow negative source times,
 * so their edges move freely.
 */
export function trimClip(
	project: Project,
	clipId: string,
	edge: 'start' | 'end',
	sourceTime: number,
	assetDuration: number,
	allowNegativeSource = false
): Project {
	const track = findTrackOfClip(project, clipId);
	if (!track) return project;
	const index = track.clips.findIndex((clip) => clip.id === clipId);
	const previousEnd = index > 0 ? clipEnd(track.clips[index - 1]) : 0;
	const nextStart = index < track.clips.length - 1 ? track.clips[index + 1].start : Number.POSITIVE_INFINITY;

	return updateClip(project, clipId, (current) => {
		if (edge === 'start') {
			const lowest = current.sourceStart - (current.start - previousEnd);
			// A clip that is already shorter than the minimum has no room to
			// shrink, so its own start is the highest the edge may move.
			const highest = Math.max(current.sourceStart, current.sourceEnd - MIN_CLIP_DURATION);
			let sourceStart = clamp(sourceTime, allowNegativeSource ? lowest : Math.max(0, lowest), highest);
			// The clip start is recomputed from the stored source times, which
			// can round a hair before the position bound the neighbour set, so
			// the deficit is taken back off the source edge while the start
			// still crosses it. A step smaller than one place would round away,
			// so it moves by a whole place at least and the start can end up a
			// hair late instead.
			for (let attempt = 0; attempt < 2; attempt += 1) {
				const deficit = previousEnd - (current.start + (sourceStart - current.sourceStart));
				if (deficit <= 0) break;
				const step = Math.max(deficit, Number.EPSILON * Math.abs(sourceStart));
				sourceStart = Math.min(highest, sourceStart + step);
			}
			if (sourceStart === current.sourceStart) return current;
			return { ...current, sourceStart, start: current.start + (sourceStart - current.sourceStart) };
		}
		const highest = Math.min(assetDuration, current.sourceStart + (nextStart - current.start));
		// A clip that is already shorter than the minimum has no room to
		// shrink, so its own end is the lowest the edge may move.
		const lowest = Math.min(current.sourceEnd, current.sourceStart + MIN_CLIP_DURATION);
		let sourceEnd = clamp(sourceTime, lowest, highest);
		// The clip end is recomputed from the stored source times, which can
		// round a hair past the position bound the neighbour set, so the excess
		// is taken back off the source edge while the end still crosses it. A
		// step smaller than one place would round away, so it moves by a whole
		// place at least and the edge can end up a hair short instead.
		for (let attempt = 0; attempt < 2; attempt += 1) {
			const excess = current.start + (sourceEnd - current.sourceStart) - nextStart;
			if (excess <= 0) break;
			const step = Math.max(excess, Number.EPSILON * Math.abs(sourceEnd));
			sourceEnd = Math.max(current.sourceStart, sourceEnd - step);
		}
		return sourceEnd === current.sourceEnd ? current : { ...current, sourceEnd };
	});
}

/**
 * Moves a clip to another start time, and to another track of the same kind
 * when given. The clip lands in the nearest gap that fits its duration, so
 * clips on a track never overlap.
 */
export function moveClip(project: Project, clipId: string, targetTrackId: string, start: number): Project {
	const source = findTrackOfClip(project, clipId);
	const target = findTrack(project, targetTrackId);
	if (!source || !target || source.kind !== target.kind) return project;
	const clip = source.clips.find((item) => item.id === clipId);
	if (!clip) return project;
	const duration = Math.max(0, clip.sourceEnd - clip.sourceStart);
	const others = target.clips.filter((item) => item.id !== clipId);
	const nextStart = fitClipStart(others, duration, Math.max(0, start));
	if (source.id === target.id && nextStart === clip.start) return project;
	return addClipToTrack(removeClip(project, clipId), target.id, { ...clip, start: nextStart });
}

// A length and a gap that describe the same amount can round differently, so
// an exactly fitting gap only has to match within this tolerance.
export const GAP_EPSILON = 1e-9;

// Returns the candidate clamped into the gap between clips that lies closest
// to it. The trailing gap always fits, so there is always a valid result.
function fitClipStart(others: Clip[], duration: number, candidate: number): number {
	let best = candidate;
	let bestDistance = Number.POSITIVE_INFINITY;
	let previousEnd = 0;
	for (let index = 0; index <= others.length; index += 1) {
		const gapEnd = index < others.length ? others[index].start : Number.POSITIVE_INFINITY;
		if (gapEnd - previousEnd + GAP_EPSILON >= duration) {
			// The fit can be a hair short, so the clamp floor wins there instead
			// of an upper bound that lands before the gap starts.
			const upper = gapEnd === Number.POSITIVE_INFINITY ? gapEnd : Math.max(previousEnd, gapEnd - duration);
			// A candidate a hair past the bound only passes it by rounding, so it
			// keeps its exact position instead of snapping back behind the bound.
			const insideRounding = candidate >= previousEnd && candidate - upper <= GAP_EPSILON;
			const start = insideRounding ? candidate : clamp(candidate, previousEnd, upper);
			const distance = Math.abs(start - candidate);
			if (distance < bestDistance) {
				bestDistance = distance;
				best = start;
			}
		}
		if (index < others.length) previousEnd = Math.max(previousEnd, clipEnd(others[index]));
	}
	return best;
}

/** Splits a clip at a source time. The first half keeps the original identifier. */
export function splitClip(project: Project, clipId: string, sourceTime: number): Project {
	const track = findTrackOfClip(project, clipId);
	if (!track) return project;
	const index = track.clips.findIndex((clip) => clip.id === clipId);
	const clip = track.clips[index];
	if (sourceTime <= clip.sourceStart + MIN_CLIP_DURATION || sourceTime >= clip.sourceEnd - MIN_CLIP_DURATION) return project;
	const first: Clip = { ...clip, sourceEnd: sourceTime };
	const second: Clip = { ...clip, id: createId('clip'), start: clip.start + (sourceTime - clip.sourceStart), sourceStart: sourceTime };
	return mapTrack(project, track.id, (current) => {
		const clips = [...current.clips];
		clips.splice(index, 1, first, second);
		return { ...current, clips };
	});
}

/**
 * Sets the source region a clip shows, in source pixels, or null for the whole
 * source. The crop masks the clip where it draws, so it leaves the clip's
 * transform alone.
 */
export function setClipCrop(project: Project, clipId: string, crop: CropRect | null): Project {
	return updateClip(project, clipId, (clip) => {
		if (crop === null) return clip.crop === null ? clip : { ...clip, crop: null };
		return { ...clip, crop };
	});
}

/** Toggles a track on or off. Its clips still count towards the project length while it is off. */
export function setTrackEnabled(project: Project, trackId: string, enabled: boolean): Project {
	return mapTrack(project, trackId, (track) => (track.enabled === enabled ? track : { ...track, enabled }));
}

/** Sets an audio track gain, clamped between silence and full volume. */
export function setTrackVolume(project: Project, trackId: string, volume: number): Project {
	const next = clamp(volume, 0, 1);
	return mapTrack(project, trackId, (track) => (track.volume === next ? track : { ...track, volume: next }));
}

/** Locked tracks take no edits at all, not even the synced ones from an attached pair. */
export function setTrackLocked(project: Project, trackId: string, locked: boolean): Project {
	return mapTrack(project, trackId, (track) => (track.locked === locked ? track : { ...track, locked }));
}

export interface ClipTransform {
	scale: number;
	offsetX: number;
	offsetY: number;
}

/** Scales a clip and moves it. Offset bounds are the caller's job. */
export function setClipTransform(project: Project, clipId: string, transform: ClipTransform): Project {
	return updateClip(project, clipId, (clip) => {
		if (clip.scale === transform.scale && clip.offsetX === transform.offsetX && clip.offsetY === transform.offsetY) return clip;
		return { ...clip, scale: transform.scale, offsetX: transform.offsetX, offsetY: transform.offsetY };
	});
}

/** Sets the playback volume of an audio clip, clamped between silence and full volume. */
export function setClipVolume(project: Project, clipId: string, volume: number): Project {
	const next = clamp(volume, 0, 1);
	return updateClip(project, clipId, (clip) => (clip.volume === next ? clip : { ...clip, volume: next }));
}

/** Returns the gain an audio clip plays at: its own volume times its track's. */
export function clipGain(clipVolume: number, trackVolume: number): number {
	return clamp(clipVolume, 0, 1) * clamp(trackVolume, 0, 1);
}

/**
 * The source range a clip shows, clamped to what its asset can provide. Image
 * clips keep their own range, which carries the animation offset of a trim or
 * a split; only real media is clamped to the range the source file holds.
 * Returns null when the range is empty.
 */
export function clipSourceRange(clip: Clip, asset: Asset): { sourceStart: number; sourceEnd: number } | null {
	const sourceStart = asset.kind === 'image' ? clip.sourceStart : clamp(clip.sourceStart, 0, asset.duration);
	const sourceEnd = asset.kind === 'image' ? clip.sourceEnd : clamp(clip.sourceEnd, sourceStart, asset.duration);
	return sourceEnd - sourceStart <= 0 ? null : { sourceStart, sourceEnd };
}

/** Scales every clip's frame-space offset, used when the project frame changes size. */
export function scaleClipOffsets(project: Project, scaleX: number, scaleY: number): Project {
	let changed = false;
	const tracks = project.tracks.map((track) => {
		let trackChanged = false;
		const clips = track.clips.map((clip) => {
			if (clip.offsetX === 0 && clip.offsetY === 0) return clip;
			const offsetX = Math.round(clip.offsetX * scaleX);
			const offsetY = Math.round(clip.offsetY * scaleY);
			if (offsetX === clip.offsetX && offsetY === clip.offsetY) return clip;
			trackChanged = true;
			return { ...clip, offsetX, offsetY };
		});
		if (!trackChanged) return track;
		changed = true;
		return { ...track, clips };
	});
	return changed ? { ...project, tracks } : project;
}

/** Sets the project frame resolution that all clips are fitted into. */
export function setProjectFrame(project: Project, width: number, height: number): Project {
	if (project.width === width && project.height === height) return project;
	return { ...project, width, height };
}

/** Sets the output crop in project frame pixels. */
export function setProjectCrop(project: Project, crop: CropRect | null): Project {
	if (crop === null) return project.crop === null ? project : { ...project, crop: null };
	return { ...project, crop };
}

/** Returns the project frame size, falling back to the first visual media clip on a video track when unset. */
export function projectFrameSize(project: Project, assets: ReadonlyMap<string, Asset>): Size {
	if (project.width > 0 && project.height > 0) {
		return { width: toEven(project.width), height: toEven(project.height) };
	}
	for (const track of project.tracks) {
		if (track.kind !== 'video') continue;
		for (const clip of track.clips) {
			const asset = assets.get(clip.assetId);
			// Effects use the project frame, so a project without one cannot
			// take its resolution from an effect.
			if (asset && asset.kind !== 'audio' && !asset.effect) {
				return { width: toEven(asset.width), height: toEven(asset.height) };
			}
		}
	}
	return { width: 2, height: 2 };
}
