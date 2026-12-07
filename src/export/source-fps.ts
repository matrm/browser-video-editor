import { DEFAULT_EXPORT_FPS } from '../core/constants';
import type { Asset } from '../core/types';
import { waitForMediaEvent } from '../media/media-events';
import type { ExportPlan } from './export-plan';

const FPS_SAMPLE_FRAMES = 12;
const FPS_SAMPLE_TIMEOUT_MS = 1000;

// Measuring plays the source, so the answer is kept per file: a support probe,
// the encoder and the export dialog all ask for the same rate.
const measurements = new WeakMap<File, Promise<number | null>>();

/**
 * Returns the frame rate an export runs at: the rate that was asked for, the
 * fastest source rate when none was, and the default rate as a last resort.
 */
export async function resolveExportFps(plan: ExportPlan, assets: ReadonlyMap<string, Asset>, requested?: number | null): Promise<number> {
	return requested ?? (await detectSourceFps(plan, assets)) ?? DEFAULT_EXPORT_FPS;
}

/** Fastest frame rate among the video assets the plan plays, if any is known. */
export async function detectSourceFps(plan: ExportPlan, assets: ReadonlyMap<string, Asset>): Promise<number | null> {
	const assetIds = new Set<string>();
	for (const segment of plan.video) {
		for (const layer of segment.layers) assetIds.add(layer.assetId);
	}
	let fastest: number | null = null;
	for (const assetId of assetIds) {
		const asset = assets.get(assetId);
		if (!asset || asset.kind !== 'video') continue;
		const fps = await measureAssetFps(asset);
		if (fps !== null && (fastest === null || fps > fastest)) fastest = fps;
	}
	return fastest;
}

function measureAssetFps(asset: Asset): Promise<number | null> {
	let pending = measurements.get(asset.file);
	if (!pending) {
		pending = measureFps(asset);
		measurements.set(asset.file, pending);
	}
	return pending;
}

// Plays a short muted stretch and measures how many frames are presented over
// it, which gives the source rate without a demuxer.
async function measureFps(asset: Asset): Promise<number | null> {
	const video = document.createElement('video');
	// The probe waits for the first frame, which a browser left to its default
	// preload setting may never fetch. Asking for the data makes loadeddata
	// arrive instead of waiting on an event that is not coming.
	video.preload = 'auto';
	video.src = asset.url;
	video.muted = true;
	video.playsInline = true;
	try {
		await waitForMediaEvent(video, 'loadeddata');
		if (typeof video.requestVideoFrameCallback !== 'function') return null;
		const times: number[] = [];
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, FPS_SAMPLE_TIMEOUT_MS);
			const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
				times.push(metadata.mediaTime);
				if (times.length >= FPS_SAMPLE_FRAMES) {
					clearTimeout(timer);
					resolve();
					return;
				}
				video.requestVideoFrameCallback(onFrame);
			};
			video.requestVideoFrameCallback(onFrame);
			void video.play().catch(() => {
				clearTimeout(timer);
				resolve();
			});
		});
		video.pause();
		return estimateFrameRate(times);
	} catch {
		return null;
	} finally {
		video.removeAttribute('src');
		video.load();
	}
}

// The rounding of the timestamps on the grid of the container is worth a
// fraction of a frame, so a measured rate this close to a whole one is
// snapped to it.
const RATE_TOLERANCE = 0.01;

/**
 * Estimates the frame rate a source runs at from the times of the frames it
 * presented. The gaps between the frames are the frame interval of the source
 * rounded onto the timestamp grid of the container, so the smallest of them
 * is up to a grid step below the real interval and the rate it gives is too
 * high: a thirty frame source on a millisecond grid would measure as thirty
 * and a third frames a second. The gaps that are close to the middle one are
 * the intervals the source really has, and their average is the rate it runs
 * at. A frame the browser dropped stretches the gap it leaves behind, so it
 * is left out instead of stretching the average.
 */
export function estimateFrameRate(times: readonly number[]): number | null {
	const gaps: number[] = [];
	for (let index = 1; index < times.length; index += 1) {
		const gap = times[index] - times[index - 1];
		// A frame presented twice shows up as two frames at the same time.
		if (gap > 0) gaps.push(gap);
	}
	if (gaps.length < 2) return null;
	const sorted = [...gaps].sort((left, right) => left - right);
	const middle = sorted[Math.floor(sorted.length / 2)];
	const kept = gaps.filter((gap) => gap <= middle * 1.5);
	const total = kept.reduce((sum, gap) => sum + gap, 0);
	if (total <= 0) return null;
	const fps = kept.length / total;
	// Snap the measured rate to the common integer rates, which keeps the
	// output timing clean.
	const snapped = Math.round(fps);
	if (Math.abs(fps - snapped) > snapped * RATE_TOLERANCE) return fps;
	// The measured rate is only as precise as the frame intervals it was
	// measured from, so it is only rounded away when the difference it
	// corrects is covered by the uncertainty those intervals carry: the step
	// of the grid the timestamps were rounded to, and the noise of the sum
	// they were added up in. A source that was measured exactly carries no
	// uncertainty, so a rate like the twenty nine point ninety seven frames
	// a second of a broadcast source keeps the rate it runs at.
	const spread = Math.max(...kept) - Math.min(...kept);
	const uncertainty = (fps * spread) / total + fps * Number.EPSILON * kept.length;
	return Math.abs(fps - snapped) <= uncertainty ? snapped : fps;
}
