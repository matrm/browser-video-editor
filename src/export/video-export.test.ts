import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXPORT_FPS } from '../core/constants';
import { addClipToTrack, addTrack, createClip, createProject, createTrack } from '../core/project';
import { assetMap, testAsset } from '../test-helpers';
import { autoVideoBitrateKbps } from './bitrate';
import { buildExportPlan } from './export-plan';
import type { SupportProbe } from './webcodecs/support';

vi.mock('./source-fps', () => ({
	resolveExportFps: vi.fn(async (_plan: unknown, _assets: unknown, requested?: number | null) => requested ?? 60)
}));

vi.mock('./webcodecs/support', () => ({
	detectFormatSupport: vi.fn(async () => ({ enabled: true, engine: 'webcodecs' })),
	toFfmpegSpec: vi.fn()
}));

vi.mock('./webcodecs/webcodecs-export', () => ({
	exportWebcodecsVideo: vi.fn(async () => new Blob())
}));

const { exportVideo } = await import('./video-export');
const { detectFormatSupport } = await import('./webcodecs/support');
const { exportWebcodecsVideo } = await import('./webcodecs/webcodecs-export');
const { resolveExportFps } = await import('./source-fps');

const base = createProject();
const project = addClipToTrack(base, base.tracks[0].id, createClip('asset-1', 0, 0, 4));
const asset = testAsset();

const audioAsset = testAsset({ id: 'asset-2', name: 'music.mp3', kind: 'audio', width: 0, height: 0 });
function projectWithAudio() {
	const base = createProject();
	const withVideo = addClipToTrack(base, base.tracks[0].id, createClip('asset-1', 0, 0, 4));
	const audioTrack = createTrack('audio');
	const withTrack = addTrack(withVideo, audioTrack);
	return addClipToTrack(withTrack, audioTrack.id, createClip('asset-2', 0, 0, 4));
}

describe('video export frame rate', () => {
	beforeEach(() => {
		vi.mocked(detectFormatSupport).mockClear();
		vi.mocked(exportWebcodecsVideo).mockClear();
		vi.mocked(resolveExportFps).mockClear();
	});

	it('probes format support at the frame rate the export encodes at', async () => {
		await exportVideo(project, assetMap(asset), { format: 'mp4-h264' });

		const probe: SupportProbe | undefined = vi.mocked(detectFormatSupport).mock.calls.at(-1)?.[1];
		const passed = vi.mocked(exportWebcodecsVideo).mock.calls.at(-1)?.[2];
		// A rate the probe never checked is the one the encoder can refuse, so the
		// two have to be the same number rather than each resolved on its own.
		expect(passed?.fps).toBe(60);
		expect(probe?.fps).toBe(passed?.fps);
		expect(probe?.fps).not.toBe(DEFAULT_EXPORT_FPS);

		// The bitrate the probe checks comes from that same rate.
		const plan = buildExportPlan(project, assetMap(asset));
		const size = { width: plan.outputWidth, height: plan.outputHeight };
		expect(probe?.bitrateKbps).toBe(autoVideoBitrateKbps(size, 60, 'mp4-h264'));
	});

	it('hands the resolved rate to the encoder instead of leaving it to measure again', async () => {
		await exportVideo(project, assetMap(asset), { format: 'mp4-h264' });
		expect(vi.mocked(resolveExportFps)).toHaveBeenCalledTimes(1);
		// The encoder still runs at the resolved rate even though it receives no
		// request of its own, so its own measurement is never reached.
		expect(vi.mocked(exportWebcodecsVideo).mock.calls.at(-1)?.[2].fps).toBe(60);
	});

	it('uses a requested frame rate for the probe and the encoder alike', async () => {
		await exportVideo(project, assetMap(asset), { format: 'mp4-h264', fps: 50 });
		const probe: SupportProbe | undefined = vi.mocked(detectFormatSupport).mock.calls.at(-1)?.[1];
		const passed = vi.mocked(exportWebcodecsVideo).mock.calls.at(-1)?.[2];
		expect(vi.mocked(resolveExportFps)).toHaveBeenCalledWith(expect.anything(), expect.anything(), 50);
		expect(passed?.fps).toBe(50);
		expect(probe?.fps).toBe(50);
	});

	it('reports a format the browser cannot encode before anything runs', async () => {
		vi.mocked(detectFormatSupport).mockResolvedValueOnce({ enabled: false, engine: 'webcodecs' });
		await expect(exportVideo(project, assetMap(asset), { format: 'mp4-av1' })).rejects.toThrow(/cannot encode/);
		expect(vi.mocked(exportWebcodecsVideo)).not.toHaveBeenCalled();
	});

	it('refuses video export when the project has no visual clips', async () => {
		const audioTrack = createTrack('audio');
		const audioOnly = addClipToTrack(addTrack(createProject(), audioTrack), audioTrack.id, createClip('asset-2', 0, 0, 4));

		await expect(exportVideo(audioOnly, assetMap(audioAsset))).rejects.toThrow(/Audio tab/);
		expect(vi.mocked(detectFormatSupport)).not.toHaveBeenCalled();
		expect(vi.mocked(exportWebcodecsVideo)).not.toHaveBeenCalled();
	});

	it('exports an audio-only project once a generated visual is on the timeline', async () => {
		const base = createProject();
		const videoTrackId = base.tracks[0].id;
		const audioTrack = createTrack('audio');
		let project = addClipToTrack(addTrack(base, audioTrack), audioTrack.id, createClip('asset-2', 0, 0, 4));
		project = addClipToTrack(project, videoTrackId, createClip('effect-1', 0, 0, 4));
		const effect = testAsset({ id: 'effect-1', name: 'Audio waveform', kind: 'image', effect: 'waveform', width: 1280, height: 720, duration: 4 });

		await exportVideo(project, assetMap(audioAsset, effect), { format: 'mp4-h264' });

		expect(vi.mocked(detectFormatSupport)).toHaveBeenCalledOnce();
		expect(vi.mocked(exportWebcodecsVideo)).toHaveBeenCalledOnce();
	});

	it('probes the custom bitrates the encoder will be configured with', async () => {
		await exportVideo(projectWithAudio(), assetMap(asset, audioAsset), {
			format: 'mp4-h264',
			videoBitrateKbps: 25000,
			audioBitrateKbps: 192
		});

		const probe: SupportProbe | undefined = vi.mocked(detectFormatSupport).mock.calls.at(-1)?.[1];
		const passed = vi.mocked(exportWebcodecsVideo).mock.calls.at(-1)?.[2];
		// An override the probe never checked is the one the encoder can refuse,
		// so the probe has to answer with the same numbers the encoder gets.
		expect(passed?.videoBitrateKbps).toBe(25000);
		expect(probe?.bitrateKbps).toBe(25000);
		expect(passed?.audioBitrateKbps).toBe(192);
		expect(probe?.audioBitrateKbps).toBe(192);
	});

	it('probes the auto bitrates when the request leaves them open', async () => {
		await exportVideo(projectWithAudio(), assetMap(asset, audioAsset), { format: 'mp4-h264' });
		const probe: SupportProbe | undefined = vi.mocked(detectFormatSupport).mock.calls.at(-1)?.[1];
		const passed = vi.mocked(exportWebcodecsVideo).mock.calls.at(-1)?.[2];
		expect(probe?.bitrateKbps).toBe(passed?.videoBitrateKbps);
		expect(probe?.audioBitrateKbps).toBe(passed?.audioBitrateKbps);
	});
});
