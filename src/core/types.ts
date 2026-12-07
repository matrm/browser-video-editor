export type AssetKind = 'video' | 'audio' | 'image';

/** A visual generated from project content rather than a source file. */
export type VisualEffectKind = 'solid' | 'waveform';

export interface Asset {
	id: string;
	name: string;
	file: File;
	url: string;
	kind: AssetKind;
	/**
	 * Images report a duration used as their default clip length: the length
	 * of the animation for animated images, and a synthetic default otherwise.
	 */
	duration: number;
	width: number;
	height: number;
	/** Data URL preview frame, or null for audio and failed captures. */
	thumbnail: string | null;
	/** True when an image file holds an animation, like an animated GIF. */
	animated?: boolean;
	/** Start time of each animation frame, in seconds, for frame aligned edits. */
	frameStarts?: number[];
	/** Generated visual effect. The asset has no source file of its own. */
	effect?: VisualEffectKind;
	/** Fill color of a solid or line color of a waveform, normalized to #rrggbb. */
	effectColor?: string;
}

export interface CropRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Clip {
	id: string;
	assetId: string;
	/** Position of the clip on the track, in project time. */
	start: number;
	sourceStart: number;
	sourceEnd: number;
	/** Source region the clip shows, in source pixels; null shows the whole source. */
	crop: CropRect | null;
	/**
	 * Scales the clip around the center of the source fitted into the frame, so
	 * the value that draws one source pixel per frame pixel depends on how the
	 * frame and the source sizes compare.
	 */
	scale: number;
	/** Position offset from the frame center, in frame pixels. */
	offsetX: number;
	offsetY: number;
	/** Playback volume for audio clips, from silence to full volume. */
	volume: number;
	/** Shared by the video and audio clips created from one import. */
	pairId: string | null;
	/** Detached pairs stay independent until their edges are dragged together. */
	detached: boolean;
}

export type TrackKind = 'video' | 'audio';

export interface Track {
	id: string;
	kind: TrackKind;
	/**
	 * Hidden video tracks and muted audio tracks are skipped when the project
	 * is drawn, played and exported, but their clips still count towards its
	 * length.
	 */
	enabled: boolean;
	/** Locked tracks take no edits at all, not even the synced ones from an attached pair. */
	locked: boolean;
	/** Audio track gain from silence to full volume, multiplied with each clip's own volume. */
	volume: number;
	clips: Clip[];
}

export interface Project {
	tracks: Track[];
	width: number;
	height: number;
	crop: CropRect | null;
}
