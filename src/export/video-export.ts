import { DEFAULT_EXPORT_FPS } from '../core/constants';
import type { Asset, Project, VisualEffectKind } from '../core/types';
import { isApngFile, isGifFile, isPngFile } from '../media/media';
import { autoVideoBitrateKbps } from './bitrate';
import { AUTO_AUDIO_BITRATE_KBPS, DEFAULT_VIDEO_FORMAT, VIDEO_FORMAT_SPECS, type FfmpegFormatSpec, type VideoFormat } from './constants';
import { buildExportPlan } from './export-plan';
import { getFFmpeg } from './ffmpeg-client';
import { deleteInputFiles, probeAsset, runFfmpegCommand, throwIfAborted, writeInputFiles } from './ffmpeg-export';
import { maxSourceFps } from './probe';
import { resolveExportFps } from './source-fps';
import { buildVideoExportArgs } from './video-args';
import { detectFormatSupport, toFfmpegSpec } from './webcodecs/support';
import { exportWebcodecsVideo } from './webcodecs/webcodecs-export';

export interface VideoExportOptions {
	format?: VideoFormat;
	/** Target video bitrate in kbps; null or omitted uses the format's auto rate. */
	videoBitrateKbps?: number | null;
	/** Target audio bitrate in kbps; null or omitted uses the auto rate. */
	audioBitrateKbps?: number | null;
	/** Multiplier on the project's output size; omitted keeps it as is. */
	outputScale?: number;
	/** Frame rate; null or omitted follows the fastest source frame rate. */
	fps?: number | null;
	onProgress?: (ratio: number, stage: string) => void;
	/** Called with a message about the export that the user should see while it runs. */
	onNotice?: (message: string) => void;
	signal?: AbortSignal;
}

/** Exports the project as a video file, through FFmpeg or the browser's encoders. */
export async function exportVideo(project: Project, assets: Map<string, Asset>, options: VideoExportOptions = {}): Promise<Blob> {
	const spec = VIDEO_FORMAT_SPECS[options.format ?? DEFAULT_VIDEO_FORMAT];
	const plan = buildExportPlan(project, assets, { outputScale: options.outputScale });
	if (!plan.video.some((segment) => segment.layers.length > 0)) {
		if (plan.audio.length === 0) throw new Error('There is nothing to export.');
		throw new Error('The project has no visual clips. Use the Audio tab to export its audio.');
	}
	if (spec.engine === 'ffmpeg') return exportFfmpegVideo(project, assets, options, spec);
	const size = { width: plan.outputWidth, height: plan.outputHeight };
	// The probe has to check the rate the export encodes at, since a rate it never
	// looked at is the one the encoder can refuse. The FFmpeg path measures its own
	// rate from the written files and is not affected by the probe.
	const fps = await resolveExportFps(plan, assets, options.fps);
	// The probe answers for the configuration the encoder is given, so the
	// bitrates it checks are the same numbers the encoder is configured with.
	const videoBitrateKbps = options.videoBitrateKbps ?? autoVideoBitrateKbps(size, fps, spec.id);
	const audioBitrateKbps = options.audioBitrateKbps ?? AUTO_AUDIO_BITRATE_KBPS;
	const support = await detectFormatSupport(spec, {
		width: size.width,
		height: size.height,
		fps,
		bitrateKbps: videoBitrateKbps,
		audioBitrateKbps,
		needsAudio: plan.audio.length > 0
	});
	if (!support.enabled) throw new Error(`This browser cannot encode ${spec.label}. Try a different format.`);
	if (support.engine === 'ffmpeg') return exportFfmpegVideo(project, assets, options, toFfmpegSpec(spec));
	return exportWebcodecsVideo(project, assets, { ...options, fps, videoBitrateKbps, audioBitrateKbps }, spec);
}

// The gif and apng demuxers have no -loop option and repeat the animation
// according to the file's own loop metadata, so their inputs are left to that
// metadata instead of being looped by an option.
async function loopsInDemuxer(asset: Asset): Promise<boolean> {
	if (isGifFile(asset.file)) return true;
	return isPngFile(asset.file) && (await isApngFile(asset.file));
}

async function exportFfmpegVideo(
	project: Project,
	assets: Map<string, Asset>,
	options: VideoExportOptions,
	spec: FfmpegFormatSpec
): Promise<Blob> {
	const outputFile = `output.${spec.extension}`;
	const plan = buildExportPlan(project, assets, { outputScale: options.outputScale });
	if (plan.video.length === 0 && plan.audio.length === 0) throw new Error('There is nothing to export.');

	options.onProgress?.(0, 'Loading FFmpeg');
	const ffmpeg = await getFFmpeg(options.signal);
	throwIfAborted(options.signal);

	const usedAssetIds = new Set<string>();
	for (const segment of plan.video) {
		for (const layer of segment.layers) usedAssetIds.add(layer.assetId);
	}
	for (const segment of plan.audio) usedAssetIds.add(segment.assetId);
	const { assetNames, writtenFiles, sequenceByAsset, rasterizedByAsset } = await writeInputFiles(ffmpeg, usedAssetIds, assets, options.signal);
	try {
		throwIfAborted(options.signal);
		const audioByAsset = new Map<string, boolean>();
		const fpsByAsset = new Map<string, number | null>();
		const imageByAsset = new Map<string, boolean>();
		const ignoreLoopByAsset = new Map<string, boolean>();
		const animatedByAsset = new Map<string, boolean>();
		const effectByAsset = new Map<string, VisualEffectKind>();
		for (const [assetId, asset] of assets) {
			if (asset.effect) effectByAsset.set(assetId, asset.effect);
		}
		for (const [assetId, fileName] of assetNames) {
			const asset = assets.get(assetId);
			const image = asset?.kind === 'image';
			const probe = image ? { hasAudio: false, fps: null } : await probeAsset(ffmpeg, fileName, options.signal);
			audioByAsset.set(assetId, probe.hasAudio);
			fpsByAsset.set(assetId, probe.fps);
			imageByAsset.set(assetId, image);
			// A rasterized image is a png or frame list, so the source demuxer's
			// loop option no longer applies to the file FFmpeg reads.
			ignoreLoopByAsset.set(assetId, asset && !rasterizedByAsset.get(assetId) ? await loopsInDemuxer(asset) : false);
			animatedByAsset.set(assetId, asset?.animated === true);
		}
		throwIfAborted(options.signal);

		// The export follows the fastest source unless a rate is chosen, so a
		// high frame rate source does not come out at the default rate.
		const fps = options.fps ?? maxSourceFps(plan, fpsByAsset) ?? DEFAULT_EXPORT_FPS;

		const args = buildVideoExportArgs({
			plan,
			assetNames,
			audioByAsset,
			imageByAsset,
			ignoreLoopByAsset,
			sequenceByAsset,
			animatedByAsset,
			effectByAsset,
			outputName: outputFile,
			format: spec.id,
			videoBitrateKbps: options.videoBitrateKbps,
			audioBitrateKbps: options.audioBitrateKbps,
			fps
		});

		const data = await runFfmpegCommand(ffmpeg, args, outputFile, {
			stage: 'Encoding video',
			onProgress: options.onProgress,
			signal: options.signal
		});
		return new Blob([data], { type: spec.mimeType });
	} finally {
		await deleteInputFiles(ffmpeg, [...writtenFiles, outputFile]);
	}
}
