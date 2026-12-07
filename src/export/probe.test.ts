import { describe, expect, it } from 'vitest';
import type { ExportPlan } from './export-plan';
import { maxSourceFps, parseAssetProbe } from './probe';

const INPUT_INFO = [
	"Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input-0.mp4':",
	'  Duration: 00:00:05.00, start: 0.000000, bitrate: 2000 kb/s',
	'  Stream #0:0(und): Video: h264 (avc1 / 0x31637661), yuv420p(tv, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 30 fps, 30 tbr, 15360 tbn',
	'  Stream #0:1(und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s',
	'  Stream #0:2(und): Video: mjpeg (Baseline), yuvj420p(pc), 640x480, 25 fps, 25 tbr'
];

function plan(layerFps: string[]): ExportPlan {
	return {
		video: layerFps.map((assetId) => ({
			duration: 1,
			layers: [{ assetId, assetWidth: 1920, assetHeight: 1080, sourceStart: 0, sourceEnd: 1, crop: null, scale: 1, offsetX: 0, offsetY: 0 }]
		})),
		audio: [],
		duration: 1,
		frameWidth: 1920,
		frameHeight: 1080,
		crop: null,
		outputWidth: 1920,
		outputHeight: 1080
	};
}

describe('asset probe', () => {
	it('reads the audio stream and the first video frame rate', () => {
		expect(parseAssetProbe(INPUT_INFO)).toEqual({ hasAudio: true, fps: 30 });
	});

	it('keeps a fractional frame rate', () => {
		const logs = ['  Stream #0:0: Video: h264, yuv420p, 1920x1080, 59.94 fps, 59.94 tbr'];
		expect(parseAssetProbe(logs).fps).toBe(59.94);
	});

	it('falls back to the base rate when the average rate is unknown', () => {
		// FFmpeg prints the average rate as "N/A" when it cannot work one out,
		// and the base rate next to it is the rate the source really runs at.
		const logs = ['  Stream #0:0: Video: mpeg2video (Main), yuv420p(tv), 720x576 [SAR 16:15 DAR 4:3], N/A fps, 25 tbr, 25 tbn'];
		expect(parseAssetProbe(logs).fps).toBe(25);
	});

	it('ignores a base rate that is not a plain number', () => {
		const logs = ['  Stream #0:0: Video: mpeg2video, yuv420p, 720x576, 900k tbr, 25 tbn'];
		expect(parseAssetProbe(logs).fps).toBeNull();
	});

	it('reports no frame rate when there is no video stream', () => {
		const logs = ['  Stream #0:0: Audio: aac (LC), 48000 Hz, stereo, fltp, 128 kb/s'];
		expect(parseAssetProbe(logs)).toEqual({ hasAudio: true, fps: null });
	});

	it('ignores a zero or capped frame rate', () => {
		expect(parseAssetProbe(['  Stream #0:0: Video: vp8, yuv420p, 640x480, 0 fps, 1k tbr']).fps).toBeNull();
		expect(parseAssetProbe(['  Stream #0:0: Video: vp8, yuv420p, 640x480, 1k fps, 1k tbr']).fps).toBeNull();
	});

	it('uses the fastest source frame rate of the played layers', () => {
		const fpsByAsset = new Map<string, number | null>([
			['asset-30', 30],
			['asset-60', 60],
			['asset-image', null]
		]);
		expect(maxSourceFps(plan(['asset-30', 'asset-image', 'asset-60']), fpsByAsset)).toBe(60);
		expect(maxSourceFps(plan(['asset-image']), fpsByAsset)).toBeNull();
		expect(maxSourceFps(plan(['asset-30']), new Map())).toBeNull();
	});
});
