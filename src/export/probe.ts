import type { ExportPlan } from './export-plan';

export interface AssetProbe {
	hasAudio: boolean;
	fps: number | null;
}

// The rate FFmpeg prints as the average one, and the base rate it prints
// next to it. A rate that is not a plain number, like the "900k" of a
// bitrate, does not match either of them.
const AVERAGE_RATE = /Stream #\d+:\d+.*: Video:.*?,\s*([\d.]+)\s*fps/;
const BASE_RATE = /Stream #\d+:\d+.*: Video:.*?,\s*([\d.]+)\s*tbr/;

/** Reads the rate a stream line names, or null when it names none. */
function readRate(line: string, pattern: RegExp): number | null {
	const match = pattern.exec(line);
	if (!match) return null;
	const value = Number(match[1]);
	return value > 0 ? value : null;
}

/** Reads the audio stream and the video frame rate from the stream table FFmpeg logs. */
export function parseAssetProbe(logs: readonly string[]): AssetProbe {
	let hasAudio = false;
	let fps: number | null = null;
	for (const line of logs) {
		if (/Stream #\d+:\d+.*: Audio:/.test(line)) hasAudio = true;
		if (fps !== null) continue;
		// FFmpeg prints the average rate as "N/A" when it cannot work one out,
		// and the base rate next to it is the rate the source really runs at.
		const value = readRate(line, AVERAGE_RATE) ?? readRate(line, BASE_RATE);
		if (value !== null) fps = value;
	}
	return { hasAudio, fps };
}

/** Highest frame rate among the video assets the plan plays, if any is known. */
export function maxSourceFps(plan: ExportPlan, fpsByAsset: ReadonlyMap<string, number | null>): number | null {
	let fps: number | null = null;
	for (const segment of plan.video) {
		for (const layer of segment.layers) {
			const value = fpsByAsset.get(layer.assetId);
			if (value === null || value === undefined) continue;
			if (fps === null || value > fps) fps = value;
		}
	}
	return fps;
}
