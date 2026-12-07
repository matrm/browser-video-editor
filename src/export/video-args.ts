import { DEFAULT_SOLID_COLOR, DEFAULT_WAVEFORM_COLOR, normalizeHexColor } from '../core/color';
import { DEFAULT_EXPORT_FPS } from '../core/constants';
import { clipDisplayRect, cropScaledRegion, type Rect, type Size } from '../core/geometry';
import { clamp } from '../core/math';
import { formatSeconds } from '../core/time';
import type { CropRect, VisualEffectKind } from '../core/types';
import { autoVideoBitrateKbps } from './bitrate';
import {
	AUDIO_CHANNEL_LAYOUT,
	AUDIO_SAMPLE_RATE,
	AUTO_AUDIO_BITRATE_KBPS,
	DEFAULT_VIDEO_FORMAT,
	VIDEO_FORMAT_SPECS,
	VIDEO_PIXEL_FORMAT,
	type FfmpegFormatSpec,
	type VideoFormat
} from './constants';
import { buildAudioMix } from './audio-args';
import type { ExportPlan, VideoLayer } from './export-plan';
import { frameCount } from './frame-timing';
import { toFfmpegSpec } from './webcodecs/support';

export interface VideoExportRequest {
	plan: ExportPlan;
	assetNames: Map<string, string>;
	audioByAsset: Map<string, boolean>;
	/** True for image assets, whose inputs are looped so they can cover every layer. */
	imageByAsset?: Map<string, boolean>;
	/** True for images whose demuxer has no -loop option, like gif and apng. */
	ignoreLoopByAsset?: Map<string, boolean>;
	/** True for image inputs written as a frame list that FFmpeg reads as a sequence. */
	sequenceByAsset?: Map<string, boolean>;
	/** True for animated image assets, which keep their source range. */
	animatedByAsset?: Map<string, boolean>;
	/** Visual effects generated from project content instead of a source file. */
	effectByAsset?: ReadonlyMap<string, VisualEffectKind>;
	outputName: string;
	format?: VideoFormat;
	/** Target video bitrate in kbps; null or omitted uses the format's auto rate. */
	videoBitrateKbps?: number | null;
	/** Target audio bitrate in kbps; null or omitted uses the auto rate. */
	audioBitrateKbps?: number | null;
	fps?: number;
}

// Images have no timeline of their own, so their input must run long enough to
// cover every layer that draws them. Animated images are trimmed like timed
// media, so their input has to reach the last source time instead.
function imageInputDuration(plan: ExportPlan, assetId: string, animated: boolean): number {
	let duration = 0;
	for (const segment of plan.video) {
		for (const layer of segment.layers) {
			if (layer.assetId !== assetId) continue;
			duration = Math.max(duration, animated ? layer.sourceEnd : layer.sourceEnd - layer.sourceStart);
		}
	}
	return duration;
}

// A pixel size FFmpeg can encode: rounded to an even number and kept positive.
function evenSize(value: number): number {
	return Math.max(2, Math.round(value / 2) * 2);
}

// The window a scaled layer is cut to. It has to sit inside that layer, or the
// crop filter moves it back to fit and the kept content lands somewhere the
// overlay does not place it.
function cropWindow(region: Rect, drawn: Size): CropRect {
	const width = Math.min(evenSize(region.width), drawn.width);
	const height = Math.min(evenSize(region.height), drawn.height);
	return {
		x: clamp(Math.round(region.x), 0, drawn.width - width),
		y: clamp(Math.round(region.y), 0, drawn.height - height),
		width,
		height
	};
}

// The FFmpeg pipeline can run a WebCodecs format when the format declares an
// FFmpeg fallback, like MP4 (H.264) does.
function resolveFfmpegSpec(format: VideoFormat): FfmpegFormatSpec {
	const spec = VIDEO_FORMAT_SPECS[format];
	if (spec.engine === 'ffmpeg') return spec;
	if (spec.ffmpeg !== undefined) return toFfmpegSpec(spec);
	throw new Error(`${spec.label} is not encoded by FFmpeg.`);
}

/** Builds the FFmpeg command line for a plan. */
export function buildVideoExportArgs(request: VideoExportRequest): string[] {
	const {
		plan,
		assetNames,
		audioByAsset,
		imageByAsset = new Map<string, boolean>(),
		ignoreLoopByAsset = new Map<string, boolean>(),
		sequenceByAsset = new Map<string, boolean>(),
		animatedByAsset = new Map<string, boolean>(),
		effectByAsset = new Map<string, VisualEffectKind>(),
		outputName
	} = request;
	const spec = resolveFfmpegSpec(request.format ?? DEFAULT_VIDEO_FORMAT);
	const fps = request.fps ?? DEFAULT_EXPORT_FPS;
	const videoBitrateKbps =
		request.videoBitrateKbps ?? autoVideoBitrateKbps({ width: plan.outputWidth, height: plan.outputHeight }, fps, spec.id);
	const audioBitrateKbps = request.audioBitrateKbps ?? AUTO_AUDIO_BITRATE_KBPS;
	const audioSegments = plan.audio.filter((segment) => audioByAsset.get(segment.assetId));

	const args: string[] = [];
	const inputIndex = new Map<string, number>();
	const ensureInput = (assetId: string) => {
		if (inputIndex.has(assetId)) return;
		// Effects have no source file to open; their streams come from filters.
		if (effectByAsset.has(assetId)) return;
		const fileName = assetNames.get(assetId);
		if (!fileName) return;
		inputIndex.set(assetId, inputIndex.size);
		if (imageByAsset.get(assetId)) {
			// A rasterized animation is read from a frame list, which has no
			// demuxer looping of its own, so FFmpeg rewinds the whole input
			// while the concat demuxer reads the list again and again. The gif
			// and apng demuxers have no -loop option; they repeat the animation
			// according to the file itself and need -ignore_loop to be off.
			const wrap = sequenceByAsset.get(assetId)
				? ['-stream_loop', '-1', '-f', 'concat', '-safe', '0']
				: ignoreLoopByAsset.get(assetId)
					? ['-ignore_loop', '0']
					: ['-loop', '1'];
			const duration = imageInputDuration(plan, assetId, animatedByAsset.get(assetId) === true);
			args.push(...wrap, '-t', formatSeconds(duration), '-i', fileName);
			return;
		}
		args.push('-i', fileName);
	};
	for (const segment of plan.video) {
		for (const layer of segment.layers) ensureInput(layer.assetId);
	}
	for (const segment of audioSegments) ensureInput(segment.assetId);

	const chain: string[] = [];
	// The output area is the crop when the project is cropped; the crop may
	// reach outside the frame to extend the canvas.
	const areaWidth = plan.crop?.width ?? plan.frameWidth;
	const areaHeight = plan.crop?.height ?? plan.frameHeight;

	// Every output frame ends at the same size and format, and the pixel aspect
	// ratio is forced again because scaling can otherwise adjust it to preserve
	// the source display aspect.
	const outputFilters: string[] = [];
	if (plan.outputWidth !== areaWidth || plan.outputHeight !== areaHeight) {
		outputFilters.push(`scale=${plan.outputWidth}:${plan.outputHeight}`);
	}
	outputFilters.push('setsar=1', `format=${VIDEO_PIXEL_FORMAT}`);
	const outputSuffix = outputFilters.join(',');

	const frame = { width: plan.frameWidth, height: plan.frameHeight };
	const segmentStarts: number[] = [];
	let timelineTime = 0;
	for (const segment of plan.video) {
		segmentStarts.push(timelineTime);
		timelineTime += segment.duration;
	}

	// The render loops walk this many frames, so the encoder writes exactly as
	// many even when an overlay keeps a frame past the plan's grid.
	const frames = frameCount(plan.duration, fps);
	const audioMix = buildAudioMix(plan, audioByAsset, inputIndex);
	let audioOutputLabel: string | null = audioMix.hasAudio ? 'aout' : null;

	// Waveform layers share one copy of the audio mix per layer, so every
	// effect sees the same edited and volume-adjusted sound the file carries.
	const waveformLayers: { segmentIndex: number; layerIndex: number; start: number; end: number; layer: VideoLayer }[] = [];
	plan.video.forEach((segment, segmentIndex) => {
		const start = segmentStarts[segmentIndex];
		segment.layers.forEach((layer, layerIndex) => {
			if (effectByAsset.get(layer.assetId) === 'waveform') {
				waveformLayers.push({ segmentIndex, layerIndex, start, end: start + segment.duration, layer });
			}
		});
	});
	const waveformFilters: string[] = [];
	if (waveformLayers.length > 0) {
		const labels = waveformLayers.map((_, index) => `[wf${index}]`).join('');
		if (audioMix.hasAudio) {
			waveformFilters.push(`[aout]asplit=${waveformLayers.length + 1}[amain]${labels}`);
			audioOutputLabel = 'amain';
		} else {
			waveformFilters.push(
				`anullsrc=channel_layout=${AUDIO_CHANNEL_LAYOUT}:sample_rate=${AUDIO_SAMPLE_RATE}:d=${formatSeconds(plan.duration)},asplit=${waveformLayers.length}${labels}`
			);
		}
		waveformLayers.forEach((item, index) => {
			const geometry = layerGeometry(item.layer, frame);
			waveformFilters.push(
				`[wf${index}]${waveformEffectFilters(item.layer, geometry.drawn, geometry.cropRect, fps, item.start, item.end, item.layer.effectColor)}[l${item.segmentIndex}_${item.layerIndex}]`
			);
		});
	}

	if (plan.video.length > 0) {
		// One base covers the whole timeline on the output frame grid, so a cut
		// cannot add a frame or move the frames after it. Each layer is moved
		// to the time its segment starts at and shown over that window, so the
		// base samples the frame that covers every time. The grid is sized
		// from the timeline duration the render loops walk, since the segment
		// durations summed up can round to one frame fewer.
		chain.push(
			`color=c=black:s=${areaWidth}x${areaHeight}:r=${fps}:d=${formatSeconds(plan.duration)},trim=end_frame=${frames}[base]`
		);
		if (audioMix.hasAudio) chain.push(...audioMix.filters);
		chain.push(...waveformFilters);
		let current = 'base';
		plan.video.forEach((segment, index) => {
			const segmentStart = segmentStarts[index];
			const segmentEnd = segmentStart + segment.duration;
			segment.layers.forEach((layer, layerIndex) => {
				const effect = effectByAsset.get(layer.assetId);
				const geometry = layerGeometry(layer, frame);
				const label = `l${index}_${layerIndex}`;
				if (effect === 'solid') {
					chain.push(
						`${solidEffectFilters(geometry.drawn, geometry.cropRect, fps, segmentStart, segmentEnd, layer.effectColor)}[${label}]`
					);
				} else if (effect !== 'waveform') {
					const input = inputIndex.get(layer.assetId);
					if (input === undefined) return;
					// Stills draw from the start of their looped input for the length
					// of the layer, while animated images keep their source range like
					// timed media so trims and splits stay in step with the preview.
					const image = imageByAsset.get(layer.assetId) === true;
					const animated = image && animatedByAsset.get(layer.assetId) === true;
					const still = image && !animated;
					const trimStart = still ? 0 : layer.sourceStart;
					const trimEnd = still ? layer.sourceEnd - layer.sourceStart : layer.sourceEnd;
					// The layer keeps its own rate and is moved to the time its segment
					// starts at, so the overlay samples the frame covering each time
					// the way the canvas pipelines do. Timed media is only trimmed at
					// the source end: a trim at the source start drops the frame that
					// covers a mid-frame cut, so the source offset is taken out of the
					// timestamps instead and every frame keeps its place.
					const segmentShift = segmentStart === 0 ? '' : `+${formatSeconds(segmentStart)}/TB`;
					const sourceShift = !still && trimStart > 0 ? `-${formatSeconds(trimStart)}/TB` : '';
					const videoFilters = [
						still
							? `trim=start=${formatSeconds(trimStart)}:end=${formatSeconds(trimEnd)}`
							: `trim=end=${formatSeconds(trimEnd)}`,
						still ? `setpts=PTS-STARTPTS${segmentShift}` : `setpts=PTS${sourceShift}${segmentShift}`,
						'setsar=1'
					];
					if (geometry.drawn.width !== layer.assetWidth || geometry.drawn.height !== layer.assetHeight) {
						videoFilters.push(`scale=${geometry.drawn.width}:${geometry.drawn.height}`);
					}
					if (geometry.cropRect) videoFilters.push(cropFilter(geometry.cropRect));
					chain.push(`[${input}:v]${videoFilters.join(',')}[${label}]`);
				}
				// The kept window sits at its place inside the layer's whole
				// display, which is fitted and scaled around the frame center.
				const centerX = plan.frameWidth / 2 - (plan.crop?.x ?? 0) + layer.offsetX;
				const centerY = plan.frameHeight / 2 - (plan.crop?.y ?? 0) + layer.offsetY;
				const position = {
					x: centerX - geometry.drawn.width / 2 + (geometry.cropRect?.x ?? 0),
					y: centerY - geometry.drawn.height / 2 + (geometry.cropRect?.y ?? 0)
				};
				const centered = plan.crop === null && layer.offsetX === 0 && layer.offsetY === 0 && !layer.crop;
				const placement = centered ? '(W-w)/2:(H-h)/2' : `x=${position.x.toFixed(3)}:y=${position.y.toFixed(3)}`;
				// The window is half open like the timeline, so a frame at a cut
				// belongs to the segment that starts there.
				const window = `enable='gte(t,${formatSeconds(segmentStart)})*lt(t,${formatSeconds(segmentEnd)})'`;
				chain.push(`[${current}][${label}]overlay=${placement}:${window}[m${index}_${layerIndex}]`);
				current = `m${index}_${layerIndex}`;
			});
		});
		chain.push(`[${current}]${outputSuffix}[vout]`);
	} else if (audioMix.hasAudio) {
		chain.push(...audioMix.filters);
	}

	if (chain.length > 0) args.push('-filter_complex', chain.join(';'));
	if (plan.video.length > 0) args.push('-map', '[vout]', '-frames:v', String(frames));
	if (audioMix.hasAudio && audioOutputLabel !== null) args.push('-map', `[${audioOutputLabel}]`);
	args.push(
		'-c:v',
		spec.videoCodec,
		...spec.encoderArgs,
		'-b:v',
		`${videoBitrateKbps}k`,
		'-maxrate',
		`${videoBitrateKbps}k`,
		'-bufsize',
		`${videoBitrateKbps * 2}k`,
		'-pix_fmt',
		VIDEO_PIXEL_FORMAT
	);
	if (audioMix.hasAudio) args.push('-c:a', spec.audioCodec, '-b:a', `${audioBitrateKbps}k`);
	args.push(...spec.containerArgs, outputName);
	return args;
}

interface LayerGeometry {
	drawn: Size;
	cropRect: CropRect | null;
}

// The size a layer is drawn at, and the crop window inside that drawing.
function layerGeometry(layer: VideoLayer, frame: Size): LayerGeometry {
	const source = { width: layer.assetWidth, height: layer.assetHeight };
	const display = clipDisplayRect(source, frame, layer.scale, 0, 0);
	const drawn = { width: evenSize(display.width), height: evenSize(display.height) };
	const region = cropScaledRegion(source, layer.crop, drawn);
	return { drawn, cropRect: layer.crop ? cropWindow(region, drawn) : null };
}

function ffmpegColor(value: string | undefined, fallback: string): string {
	return `0x${normalizeHexColor(value, fallback).slice(1)}`;
}

function cropFilter(cropRect: CropRect): string {
	// The output pixel format is chroma subsampled, which masks odd crop sizes
	// down to zero and aborts the encode, so the size rounds to an even one like
	// the drawn layer's does.
	return `crop=${cropRect.width}:${cropRect.height}:${cropRect.x}:${cropRect.y}`;
}

function segmentShiftFilter(segmentStart: number): string {
	return `setpts=PTS-STARTPTS${segmentStart === 0 ? '' : `+${formatSeconds(segmentStart)}/TB`}`;
}

// A solid color source is generated at the size the layer draws at, so it needs
// no input file and cannot introduce a missing-media gap.
function solidEffectFilters(
	drawn: Size,
	cropRect: CropRect | null,
	fps: number,
	segmentStart: number,
	segmentEnd: number,
	color: string | undefined
): string {
	const fill = ffmpegColor(color, DEFAULT_SOLID_COLOR);
	const filters = [
		`color=c=${fill}:s=${drawn.width}x${drawn.height}:r=${fps}:d=${formatSeconds(segmentEnd - segmentStart)}`,
		segmentShiftFilter(segmentStart),
		'setsar=1'
	];
	if (cropRect) filters.push(cropFilter(cropRect));
	return filters.join(',');
}

// The showwaves filter draws the mixed audio into a transparent frame, so the
// same clip can also be placed over a video as a live waveform overlay.
function waveformEffectFilters(
	layer: VideoLayer,
	drawn: Size,
	cropRect: CropRect | null,
	fps: number,
	segmentStart: number,
	segmentEnd: number,
	color: string | undefined
): string {
	const filters = [
		`showwaves=s=${layer.assetWidth}x${layer.assetHeight}:mode=cline:rate=${fps}:colors=${ffmpegColor(color, DEFAULT_WAVEFORM_COLOR)}`,
		'format=rgba',
		`trim=start=${formatSeconds(segmentStart)}:end=${formatSeconds(segmentEnd)}`,
		segmentShiftFilter(segmentStart),
		'setsar=1'
	];
	if (drawn.width !== layer.assetWidth || drawn.height !== layer.assetHeight) {
		filters.push(`scale=${drawn.width}:${drawn.height}`);
	}
	if (cropRect) filters.push(cropFilter(cropRect));
	return filters.join(',');
}
