import type { Asset, Project } from '../core/types';
import { buildAudioExportArgs } from './audio-args';
import { AUDIO_FORMAT_SPECS, DEFAULT_AUDIO_FORMAT, type AudioFormat } from './constants';
import { buildExportPlan } from './export-plan';
import { getFFmpeg } from './ffmpeg-client';
import { deleteInputFiles, probeAsset, runFfmpegCommand, throwIfAborted, writeInputFiles } from './ffmpeg-export';

export interface AudioExportOptions {
	format?: AudioFormat;
	/** Target audio bitrate in kbps; null or omitted uses the auto rate. */
	audioBitrateKbps?: number | null;
	onProgress?: (ratio: number, stage: string) => void;
	signal?: AbortSignal;
}

/** Exports the audio tracks of the project, mixed into one audio file. */
export async function exportAudio(project: Project, assets: Map<string, Asset>, options: AudioExportOptions = {}): Promise<Blob> {
	const spec = AUDIO_FORMAT_SPECS[options.format ?? DEFAULT_AUDIO_FORMAT];
	const outputFile = `output.${spec.extension}`;
	const plan = buildExportPlan(project, assets);
	if (plan.audio.length === 0) throw new Error('The project has no audio to export.');

	options.onProgress?.(0, 'Loading FFmpeg');
	const ffmpeg = await getFFmpeg(options.signal);
	throwIfAborted(options.signal);

	const { assetNames, writtenFiles } = await writeInputFiles(
		ffmpeg,
		plan.audio.map((segment) => segment.assetId),
		assets,
		options.signal
	);
	try {
		throwIfAborted(options.signal);
		const audioByAsset = new Map<string, boolean>();
		for (const [assetId, fileName] of assetNames) {
			const asset = assets.get(assetId);
			const probe = asset?.kind === 'image' ? { hasAudio: false } : await probeAsset(ffmpeg, fileName, options.signal);
			audioByAsset.set(assetId, probe.hasAudio);
		}
		throwIfAborted(options.signal);
		const args = buildAudioExportArgs({
			plan,
			assetNames,
			audioByAsset,
			outputName: outputFile,
			format: spec.id,
			audioBitrateKbps: options.audioBitrateKbps
		});
		const data = await runFfmpegCommand(ffmpeg, args, outputFile, {
			stage: 'Encoding audio',
			onProgress: options.onProgress,
			signal: options.signal
		});
		return new Blob([data], { type: spec.mimeType });
	} finally {
		await deleteInputFiles(ffmpeg, [...writtenFiles, outputFile]);
	}
}
