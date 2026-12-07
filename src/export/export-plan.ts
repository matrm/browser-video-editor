import { toEvenCrop, toEvenOutput } from '../core/crop';
import { scaleSize, type Size } from '../core/geometry';
import { clipGain, clipSourceRange, projectDuration, projectFrameSize } from '../core/project';
import type { Asset, CropRect, Project } from '../core/types';

export interface VideoLayer {
	assetId: string;
	assetWidth: number;
	assetHeight: number;
	sourceStart: number;
	sourceEnd: number;
	/** Region of the source the clip shows, in source pixels; null shows the whole source. */
	crop: CropRect | null;
	scale: number;
	offsetX: number;
	offsetY: number;
	/** Fill color of a solid or line color of a waveform. */
	effectColor?: string;
}

export interface VideoSegment {
	duration: number;
	/** Clips covering the range, ordered from the bottom video track to the top. */
	layers: VideoLayer[];
}

export interface AudioSegment {
	assetId: string;
	/** Position on the project timeline. */
	start: number;
	sourceStart: number;
	sourceEnd: number;
	volume: number;
}

export interface ExportPlan {
	video: VideoSegment[];
	audio: AudioSegment[];
	duration: number;
	frameWidth: number;
	frameHeight: number;
	crop: CropRect | null;
	outputWidth: number;
	outputHeight: number;
}

export interface ExportPlanOptions {
	/** Multiplier on the frame or crop size; omitted keeps it as is. */
	outputScale?: number;
}

interface PreparedClip {
	trackIndex: number;
	assetId: string;
	assetWidth: number;
	assetHeight: number;
	start: number;
	end: number;
	sourceStart: number;
	sourceEnd: number;
	crop: CropRect | null;
	scale: number;
	offsetX: number;
	offsetY: number;
	effectColor?: string;
}

const TIME_EPSILON = 1e-9;

/**
 * Builds a render plan from the project. Video tracks are flattened with upper
 * tracks covering lower ones, gaps become black frames, and audio tracks are
 * kept as positioned segments to mix.
 */
export function buildExportPlan(
	project: Project,
	assets: ReadonlyMap<string, Asset>,
	options: ExportPlanOptions = {}
): ExportPlan {
	const prepared: PreparedClip[] = [];
	const audio: AudioSegment[] = [];
	const duration = projectDuration(project);
	// Effects draw at the project resolution rather than carrying a size of
	// their own, so the frame is needed before the layers are prepared.
	const frame = projectFrameSize(project, assets);

	project.tracks.forEach((track, trackIndex) => {
		if (!track.enabled) return;
		for (const clip of track.clips) {
			const asset = assets.get(clip.assetId);
			if (!asset) continue;
			// Image clips keep their own source range, which carries the
			// animation offset of trims and splits. Only real media is clamped
			// to the range the source file can provide.
			const range = clipSourceRange(clip, asset);
			if (range === null) continue;
			const { sourceStart, sourceEnd } = range;
			if (track.kind === 'video' && asset.kind !== 'audio') {
				const sourceWidth = asset.effect ? frame.width : asset.width;
				const sourceHeight = asset.effect ? frame.height : asset.height;
				prepared.push({
					trackIndex,
					assetId: clip.assetId,
					assetWidth: sourceWidth,
					assetHeight: sourceHeight,
					start: clip.start,
					end: clip.start + (sourceEnd - sourceStart),
					sourceStart,
					sourceEnd,
					crop: clip.crop ? toEvenCrop(clip.crop, sourceWidth, sourceHeight) : null,
					scale: clip.scale,
					offsetX: clip.offsetX,
					offsetY: clip.offsetY,
					effectColor: asset.effect ? asset.effectColor : undefined
				});
			} else if (track.kind === 'audio') {
				audio.push({
					assetId: clip.assetId,
					start: clip.start,
					sourceStart,
					sourceEnd,
					volume: clipGain(clip.volume, track.volume)
				});
			}
		}
	});

	const video: VideoSegment[] = [];
	if (duration > 0) {
		const boundaries = new Set<number>([0, duration]);
		for (const item of prepared) {
			boundaries.add(item.start);
			boundaries.add(item.end);
		}
		const times = [...boundaries].filter((time) => time >= 0 && time <= duration).sort((a, b) => a - b);
		for (let index = 0; index < times.length - 1; index += 1) {
			const from = times[index];
			const to = times[index + 1];
			if (to - from <= TIME_EPSILON) continue;
			const layers = coveringClips(prepared, from, to).map((clip) => ({
				assetId: clip.assetId,
				assetWidth: clip.assetWidth,
				assetHeight: clip.assetHeight,
				sourceStart: clip.sourceStart + (from - clip.start),
				sourceEnd: clip.sourceStart + (to - clip.start),
				crop: clip.crop,
				scale: clip.scale,
				offsetX: clip.offsetX,
				offsetY: clip.offsetY,
				effectColor: clip.effectColor
			}));
			video.push({ duration: to - from, layers });
		}
	}

	// The crop is the output area and may reach outside the frame to extend
	// the canvas, so it is rounded but never clamped to the frame.
	const crop = project.crop ? toEvenOutput(project.crop) : null;
	const base: Size = crop ? { width: crop.width, height: crop.height } : frame;
	const outputScale = options.outputScale ?? 1;
	const output = outputScale === 1 ? base : scaleSize(base, outputScale);

	return {
		video,
		audio,
		duration,
		frameWidth: frame.width,
		frameHeight: frame.height,
		crop,
		outputWidth: output.width,
		outputHeight: output.height
	};
}

// Clips covering the range, sorted from the bottom video track to the top.
function coveringClips(clips: PreparedClip[], from: number, to: number): PreparedClip[] {
	return clips
		.filter((clip) => clip.start <= from + TIME_EPSILON && clip.end >= to - TIME_EPSILON)
		.sort((a, b) => b.trackIndex - a.trackIndex);
}
