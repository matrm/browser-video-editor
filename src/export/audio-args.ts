import { formatSeconds } from '../core/time';
import {
	AUDIO_CHANNEL_LAYOUT,
	AUDIO_SAMPLE_RATE,
	AUTO_AUDIO_BITRATE_KBPS,
	AUDIO_FORMAT_SPECS,
	DEFAULT_AUDIO_FORMAT,
	type AudioFormat
} from './constants';
import type { AudioSegment, ExportPlan } from './export-plan';

export interface AudioExportRequest {
	plan: ExportPlan;
	assetNames: Map<string, string>;
	audioByAsset: Map<string, boolean>;
	outputName: string;
	format?: AudioFormat;
	/** Target audio bitrate in kbps; null or omitted uses the auto rate. */
	audioBitrateKbps?: number | null;
}

export interface AudioMix {
	/** Segments that hold an audio stream, in mix order. */
	segments: AudioSegment[];
	/** Filter graph entries for the segments and their mix. */
	filters: string[];
	hasAudio: boolean;
}

/**
 * Builds the filter graph entries that trim every audio segment, delay it to
 * its timeline position, and mix them into one `[aout]` stream that lasts the
 * plan's duration. Segments whose asset has no audio stream or no written input
 * are dropped.
 */
export function buildAudioMix(
	plan: ExportPlan,
	audioByAsset: ReadonlyMap<string, boolean>,
	inputIndex: ReadonlyMap<string, number>
): AudioMix {
	const segments = plan.audio.filter((segment) => audioByAsset.get(segment.assetId) === true && inputIndex.has(segment.assetId));
	if (segments.length === 0) return { segments, filters: [], hasAudio: false };
	const filters = segments.map((segment, index) => {
		const input = inputIndex.get(segment.assetId);
		const delayMs = Math.max(0, Math.round(segment.start * 1000));
		const audioFilters = [
			`atrim=start=${formatSeconds(segment.sourceStart)}:end=${formatSeconds(segment.sourceEnd)}`,
			'asetpts=PTS-STARTPTS',
			`aresample=${AUDIO_SAMPLE_RATE}`,
			`aformat=channel_layouts=${AUDIO_CHANNEL_LAYOUT}`,
			`volume=${segment.volume.toFixed(3)}`,
			`adelay=${delayMs}:all=1`
		];
		return `[${input}:a]${audioFilters.join(',')}[a${index}]`;
	});
	const audioLabels = segments.map((_, index) => `[a${index}]`).join('');
	filters.push(
		`${audioLabels}amix=inputs=${segments.length}:duration=longest:normalize=0,apad,atrim=duration=${formatSeconds(plan.duration)},asetpts=PTS-STARTPTS[aout]`
	);
	return { segments, filters, hasAudio: true };
}

/** Builds the FFmpeg command line for an audio-only export of a plan. */
export function buildAudioExportArgs(request: AudioExportRequest): string[] {
	const { plan, assetNames, audioByAsset, outputName } = request;
	const spec = AUDIO_FORMAT_SPECS[request.format ?? DEFAULT_AUDIO_FORMAT];
	const audioBitrateKbps = request.audioBitrateKbps ?? AUTO_AUDIO_BITRATE_KBPS;

	const args: string[] = [];
	const inputIndex = new Map<string, number>();
	for (const segment of plan.audio) {
		if (audioByAsset.get(segment.assetId) !== true || inputIndex.has(segment.assetId)) continue;
		const fileName = assetNames.get(segment.assetId);
		if (!fileName) continue;
		inputIndex.set(segment.assetId, inputIndex.size);
		args.push('-i', fileName);
	}

	const mix = buildAudioMix(plan, audioByAsset, inputIndex);
	if (!mix.hasAudio) throw new Error('The project has no audio to export.');
	args.push('-filter_complex', mix.filters.join(';'), '-map', '[aout]', '-c:a', spec.codec);
	if (!spec.lossless) args.push('-b:a', `${audioBitrateKbps}k`);
	args.push(...spec.containerArgs, outputName);
	return args;
}
