import { describe, expect, it } from 'vitest';
import type { CropRect } from '../core/types';
import { VIDEO_FORMAT_SPECS, type VideoFormat } from './constants';
import type { AudioSegment, ExportPlan, VideoLayer, VideoSegment } from './export-plan';
import { buildVideoExportArgs } from './video-args';

const FRAME_WIDTH = 1280;
const FRAME_HEIGHT = 720;

function layer(
	assetId: string,
	sourceStart: number,
	sourceEnd: number,
	crop: CropRect | null = null,
	scale = 1,
	offsetX = 0,
	offsetY = 0,
	assetWidth = FRAME_WIDTH,
	assetHeight = FRAME_HEIGHT,
	effectColor?: string
): VideoLayer {
	return { assetId, assetWidth, assetHeight, sourceStart, sourceEnd, crop, scale, offsetX, offsetY, effectColor };
}

function segment(duration: number, layers: VideoLayer[] = []): VideoSegment {
	return { duration, layers };
}

function audioSegment(assetId: string, start: number, sourceStart: number, sourceEnd: number, volume = 1): AudioSegment {
	return { assetId, start, sourceStart, sourceEnd, volume };
}

function plan(overrides: Partial<ExportPlan> = {}): ExportPlan {
	return {
		video: [],
		audio: [],
		duration: 0,
		frameWidth: FRAME_WIDTH,
		frameHeight: FRAME_HEIGHT,
		crop: null,
		outputWidth: FRAME_WIDTH,
		outputHeight: FRAME_HEIGHT,
		...overrides
	};
}

// Models how ffmpeg shows a layer over time: the trim filter drops frames
// outside its bounds, setpts moves the kept frames, and the overlay draws the
// latest frame at or before each output frame. Returns the source time of the
// frame shown at an output time, or null when no frame has been reached yet.
function shownSourceTime(chain: string, fps: number, time: number): number | null {
	const trim = /trim=(?:start=([\d.]+):)?end=([\d.]+)/.exec(chain);
	if (!trim) throw new Error(`missing trim in ${chain}`);
	const trimStart = trim[1] === undefined ? 0 : Number(trim[1]);
	const trimEnd = Number(trim[2]);
	const expression = /setpts=([^,]+)/.exec(chain)?.[1];
	if (!expression) throw new Error(`missing setpts in ${chain}`);
	const frames: number[] = [];
	for (let index = 0; index / fps < trimEnd; index += 1) frames.push(index / fps);
	const kept = frames.filter((source) => source >= trimStart - 1e-9);
	const first = kept[0] ?? 0;
	let offset = 0;
	for (const term of expression.matchAll(/([+-][\d.]+)\/TB/g)) offset += Number(term[1]);
	let shown: number | null = null;
	for (const source of kept) {
		const placed = expression.includes('STARTPTS') ? source - first + offset : source + offset;
		if (placed <= time + 1e-9) shown = source;
	}
	return shown;
}

describe('ffmpeg video arguments', () => {
	it('fits a clip into the project frame without audio', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2.5, [layer('asset-1', 1, 3.5, null, 1, 0, 0, 640, 360)])], duration: 2.5 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4'
		});
		expect(args.slice(0, 2)).toEqual(['-i', 'input-0.mp4']);
		expect(args).not.toContain('-c:a');
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=black:s=1280x720:r=30:d=2.500000,trim=end_frame=75[base]');
		expect(filter).toContain(
			'[0:v]trim=end=3.500000,setpts=PTS-1.000000/TB,setsar=1,scale=1280:720[l0_0]'
		);
		expect(filter).toContain("[base][l0_0]overlay=(W-w)/2:(H-h)/2:enable='gte(t,0.000000)*lt(t,2.500000)'[m0_0]");
		expect(filter).toContain('[m0_0]setsar=1,format=yuv420p[vout]');
		expect(args[args.length - 1]).toBe('output.mp4');
	});

	it('renders the frame grid through the gaps instead of a segment per cut', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(1.5), segment(2, [layer('asset-1', 0, 2)])], duration: 3.5 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=black:s=1280x720:r=30:d=3.500000,trim=end_frame=105[base]');
		// The layer of the segment after the gap is placed at the gap's end.
		expect(filter).toContain('[0:v]trim=end=2.000000,setpts=PTS+1.500000/TB,setsar=1[l1_0]');
		expect(filter).toContain("[base][l1_0]overlay=(W-w)/2:(H-h)/2:enable='gte(t,1.500000)*lt(t,3.500000)'[m1_0]");
		// One clock for the whole timeline, so no segment can round a cut off it.
		expect(filter).not.toContain('concat');
	});

	it('covers the last frame of a timeline whose segment durations round short', () => {
		// The durations of a cut timeline can sum to a different double than the
		// plan duration, which rounds the frame count one lower, so the grid has
		// to be sized from the plan duration the render loops walk.
		const durations = [0.51, 2.0199999999999996, 2.02];
		expect(durations.reduce((sum, duration) => sum + duration, 0)).toBeLessThan(4.55);
		const args = buildVideoExportArgs({
			plan: plan({ video: durations.map((duration) => segment(duration)), duration: 4.55 }),
			assetNames: new Map(),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=black:s=1280x720:r=30:d=4.550000,trim=end_frame=137[base]');
	});

	it('applies the output crop and scale to the frame grid', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(1), segment(2, [layer('asset-1', 0, 2)])],
				duration: 3,
				crop: { x: 0, y: 0, width: 1000, height: 500 },
				outputWidth: 500,
				outputHeight: 250
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=black:s=1000x500:r=30:d=3.000000,trim=end_frame=90[base]');
		expect(filter).toContain('[m1_0]scale=500:250,setsar=1,format=yuv420p[vout]');
	});

	it('extends the canvas when the crop reaches outside the frame', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2)])],
				duration: 2,
				crop: { x: -100, y: -50, width: 1000, height: 600 },
				outputWidth: 1000,
				outputHeight: 600
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		// The base is the extended output area and the layer keeps its frame
		// position, shifted by the crop origin.
		expect(filter).toContain('color=c=black:s=1000x600');
		expect(filter).toContain("[base][l0_0]overlay=x=100.000:y=50.000:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
		expect(filter).toContain('[m0_0]setsar=1,format=yuv420p[vout]');
	});

	it('composes upper layers over lower ones', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2), layer('asset-2', 0, 2)])], duration: 2 }),
			assetNames: new Map([
				['asset-1', 'input-0.mp4'],
				['asset-2', 'input-1.mp4']
			]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain("[base][l0_0]overlay=(W-w)/2:(H-h)/2:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
		expect(filter).toContain("[m0_0][l0_1]overlay=(W-w)/2:(H-h)/2:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_1]");
		expect(filter).toContain('[m0_1]setsar=1,format=yuv420p[vout]');
	});

	it('builds a solid color from a color source instead of an input file', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('effect-solid', 0, 2, null, 1, 0, 0, 1280, 720, '#2A6FDB')])],
				duration: 2
			}),
			assetNames: new Map(),
			audioByAsset: new Map(),
			effectByAsset: new Map([['effect-solid', 'solid']]),
			outputName: 'output.mp4'
		});
		expect(args).not.toContain('-i');
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=0x2a6fdb:s=1280x720:r=30:d=2.000000,setpts=PTS-STARTPTS,setsar=1[l0_0]');
		expect(filter).toContain("[base][l0_0]overlay=(W-w)/2:(H-h)/2:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
	});

	it('renders a waveform from the audio mix and keeps an audio output copy', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('effect-wave', 0, 2, null, 1, 0, 0, 1280, 720, '#2A6FDB')])],
				audio: [audioSegment('asset-audio', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-audio', 'input-0.webm']]),
			audioByAsset: new Map([['asset-audio', true]]),
			effectByAsset: new Map([['effect-wave', 'waveform']]),
			outputName: 'output.mp4'
		});
		expect(args.filter((value) => value === '-i')).toHaveLength(1);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[aout]asplit=2[amain][wf0]');
		expect(filter).toContain(
			'[wf0]showwaves=s=1280x720:mode=cline:rate=30:colors=0x2a6fdb,format=rgba,trim=start=0.000000:end=2.000000,setpts=PTS-STARTPTS,setsar=1[l0_0]'
		);
		expect(args).toContain('[amain]');
		expect(args).toContain('-c:a');
	});

	it('gives every waveform layer its own copy of the audio mix', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [
					segment(2, [
						layer('effect-wave-a', 0, 2, null, 1, 0, 0, 1280, 720),
						layer('effect-wave-b', 0, 2, null, 1, 0, 0, 1280, 720)
					])
				],
				audio: [audioSegment('asset-audio', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-audio', 'input-0.webm']]),
			audioByAsset: new Map([['asset-audio', true]]),
			effectByAsset: new Map([
				['effect-wave-a', 'waveform'],
				['effect-wave-b', 'waveform']
			]),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[aout]asplit=3[amain][wf0][wf1]');
		expect(filter.match(/showwaves=/g)).toHaveLength(2);
	});

	it('drives a waveform from silence when the project has no audio', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('effect-wave', 0, 2, null, 1, 0, 0, 640, 360)])], duration: 2 }),
			assetNames: new Map(),
			audioByAsset: new Map(),
			effectByAsset: new Map([['effect-wave', 'waveform']]),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('anullsrc=channel_layout=stereo:sample_rate=48000:d=2.000000,asplit=1[wf0]');
		expect(args).not.toContain('[amain]');
		expect(args).not.toContain('[aout]');
		expect(args).not.toContain('-c:a');
	});

	it('shrinks a layer toward the frame center', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2, null, 0.5)])], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('scale=640:360[l0_0]');
	});

	it('enlarges a layer around the frame center', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2, null, 1.5)])], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('scale=1920:1080[l0_0]');
	});

	it('moves a layer by its frame offset', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2, null, 1, 120, -60)])], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain("overlay=x=120.000:y=-60.000:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
	});

	it('keeps a clip crop in place inside the layer display', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				// The crop is taken in the scaled space, so the kept region stays
				// where it is on the layer instead of being refitted to the frame.
				video: [segment(2, [layer('asset-1', 0, 2, { x: 80, y: 45, width: 320, height: 180 }, 1, 0, 0, 640, 360)])],
				duration: 2,
				crop: { x: 100, y: 50, width: 800, height: 600 },
				outputWidth: 400,
				outputHeight: 300
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('trim=end=2.000000,setpts=PTS,setsar=1,scale=1280:720,crop=640:360:160:90');
		expect(filter).toContain('color=c=black:s=800x600');
		expect(filter).toContain("[base][l0_0]overlay=x=60.000:y=40.000:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
		expect(filter).toContain('[m0_0]scale=400:300,setsar=1,format=yuv420p[vout]');
	});

	it('keeps a tiny crop size encodable when a clip is scaled far down', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				// The drawn layer is two pixels across, so a small source crop
				// covers a fraction of a pixel and would round to a single one.
				video: [segment(2, [layer('asset-1', 0, 2, { x: 0, y: 0, width: 6, height: 6 }, 0.0016, 0, 0, 1920, 1080)])],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		const crop = /crop=(\d+):(\d+):(\d+):(\d+)/.exec(filter);
		if (!crop) throw new Error('missing crop filter');
		const width = Number(crop[1]);
		const height = Number(crop[2]);
		// Chroma subsampling masks odd crop sizes down to zero, which aborts
		// the encode, so the emitted size has to be even and positive.
		expect(width % 2).toBe(0);
		expect(height % 2).toBe(0);
		expect(width).toBeGreaterThanOrEqual(2);
		expect(height).toBeGreaterThanOrEqual(2);
	});

	it('keeps the crop window inside the scaled layer and places it there', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				// A 16x16 source drawn at 6x6: the crop reaches the far edge,
				// and its rounded window would run one pixel past the layer.
				video: [segment(2, [layer('asset-1', 0, 2, { x: 12, y: 12, width: 4, height: 4 }, 6 / 720, 0, 0, 16, 16)])],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		const crop = /crop=(\d+):(\d+):(\d+):(\d+)/.exec(filter);
		if (!crop) throw new Error('missing crop filter');
		const [width, height, x, y] = [Number(crop[1]), Number(crop[2]), Number(crop[3]), Number(crop[4])];
		// The window has to fit in the 6x6 layer the filter runs on, or the
		// crop is silently moved and the kept content lands elsewhere.
		expect(x + width).toBeLessThanOrEqual(6);
		expect(y + height).toBeLessThanOrEqual(6);
		// The overlay places the window the filter produced, not a fraction
		// it may have moved away from.
		const overlay = /overlay=x=([\d.-]+):y=([\d.-]+)/.exec(filter);
		if (!overlay) throw new Error('missing overlay');
		expect(Number(overlay[1])).toBe(640 - 3 + x);
		expect(Number(overlay[2])).toBe(360 - 3 + y);
	});

	it('enlarges a cropped layer with its transform', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2, { x: 0, y: 0, width: 640, height: 360 }, 2)])],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		// The source is doubled by the transform while the crop keeps its place
		// inside that, so a zoom does not resize the clip.
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('scale=2560:1440,crop=1280:720:0:0');
		expect(filter).toContain("overlay=x=-640.000:y=-360.000:enable='gte(t,0.000000)*lt(t,2.000000)'[m0_0]");
	});

	it('loops still image inputs for the length of their layers', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(3, [layer('asset-image', 0, 3)]), segment(2, [layer('asset-image', 0, 2), layer('asset-1', 0, 2)])],
				duration: 5
			}),
			assetNames: new Map([
				['asset-image', 'input-0.png'],
				['asset-1', 'input-1.mp4']
			]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-image', true]]),
			outputName: 'output.mp4'
		});
		expect(args.slice(0, 6)).toEqual(['-loop', '1', '-t', '3.000000', '-i', 'input-0.png']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=start=0.000000:end=3.000000,setpts=PTS-STARTPTS,setsar=1[l0_0]');
		expect(filter).toContain('[0:v]trim=start=0.000000:end=2.000000,setpts=PTS-STARTPTS+3.000000/TB,setsar=1[l1_0]');
	});

	it('draws still images from the start of their looped input', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(4, [layer('asset-image', -1, 3)])], duration: 4 }),
			assetNames: new Map([['asset-image', 'input-0.png']]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-image', true]]),
			outputName: 'output.mp4'
		});
		expect(args.slice(0, 6)).toEqual(['-loop', '1', '-t', '4.000000', '-i', 'input-0.png']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=start=0.000000:end=4.000000,setpts=PTS-STARTPTS,setsar=1[l0_0]');
	});

	it('loops gif inputs through the animation stored in the file', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-gif', 0, 2)])], duration: 2 }),
			assetNames: new Map([['asset-gif', 'input-0.gif']]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-gif', true]]),
			ignoreLoopByAsset: new Map([['asset-gif', true]]),
			outputName: 'output.mp4'
		});
		expect(args.slice(0, 6)).toEqual(['-ignore_loop', '0', '-t', '2.000000', '-i', 'input-0.gif']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=start=0.000000:end=2.000000,setpts=PTS-STARTPTS,setsar=1[l0_0]');
	});

	it('trims animated image inputs by their source range', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-gif', 1, 3)])], duration: 2 }),
			assetNames: new Map([['asset-gif', 'input-0.gif']]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-gif', true]]),
			ignoreLoopByAsset: new Map([['asset-gif', true]]),
			animatedByAsset: new Map([['asset-gif', true]]),
			outputName: 'output.mp4'
		});
		// The input reaches the source end, and the trim keeps the offset.
		expect(args.slice(0, 6)).toEqual(['-ignore_loop', '0', '-t', '3.000000', '-i', 'input-0.gif']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=end=3.000000,setpts=PTS-1.000000/TB,setsar=1[l0_0]');
	});

	it('loops apng inputs through the animation stored in the file', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-apng', 1, 3)])], duration: 2 }),
			assetNames: new Map([['asset-apng', 'input-0.png']]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-apng', true]]),
			ignoreLoopByAsset: new Map([['asset-apng', true]]),
			animatedByAsset: new Map([['asset-apng', true]]),
			outputName: 'output.mp4'
		});
		// The apng demuxer has no -loop option either, so the input uses
		// -ignore_loop like gif inputs do.
		expect(args.slice(0, 6)).toEqual(['-ignore_loop', '0', '-t', '3.000000', '-i', 'input-0.png']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=end=3.000000,setpts=PTS-1.000000/TB,setsar=1[l0_0]');
	});

	it('reads rasterized animation inputs as looping frame lists', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-avif', 1, 3)])], duration: 2 }),
			assetNames: new Map([['asset-avif', 'input-0.txt']]),
			audioByAsset: new Map(),
			imageByAsset: new Map([['asset-avif', true]]),
			sequenceByAsset: new Map([['asset-avif', true]]),
			animatedByAsset: new Map([['asset-avif', true]]),
			outputName: 'output.mp4'
		});
		// A frame list has no demuxer looping of its own, so FFmpeg rewinds it
		// again and again while the concat demuxer reads the list.
		expect(args.slice(0, 10)).toEqual(['-stream_loop', '-1', '-f', 'concat', '-safe', '0', '-t', '3.000000', '-i', 'input-0.txt']);
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('[0:v]trim=end=3.000000,setpts=PTS-1.000000/TB,setsar=1[l0_0]');
	});

	it('reuses one input for an asset used by video and audio', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2)])],
				audio: [audioSegment('asset-1', 0, 0, 2), audioSegment('asset-2', 2, 0, 2)],
				duration: 4
			}),
			assetNames: new Map([
				['asset-1', 'input-0.mp4'],
				['asset-2', 'input-1.mp4']
			]),
			audioByAsset: new Map([
				['asset-1', true],
				['asset-2', true]
			]),
			outputName: 'output.mp4'
		});
		expect(args.filter((value) => value === '-i')).toHaveLength(2);
		expect(args.filter((value) => value === 'input-0.mp4')).toHaveLength(1);
	});

	it('mixes audio segments at their timeline positions', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(4, [layer('asset-1', 0, 4)])],
				audio: [audioSegment('asset-1', 0, 0, 2), audioSegment('asset-2', 2.5, 1, 3, 0.5)],
				duration: 4
			}),
			assetNames: new Map([
				['asset-1', 'input-0.mp4'],
				['asset-2', 'input-1.mp4']
			]),
			audioByAsset: new Map([
				['asset-1', true],
				['asset-2', true]
			]),
			outputName: 'output.mp4'
		});
		expect(args).toContain('-c:a');
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain(
			'[0:a]atrim=start=0.000000:end=2.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=1.000,adelay=0:all=1[a0]'
		);
		expect(filter).toContain(
			'[1:a]atrim=start=1.000000:end=3.000000,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=0.500,adelay=2500:all=1[a1]'
		);
		expect(filter).toContain('[a0][a1]amix=inputs=2:duration=longest:normalize=0,apad,atrim=duration=4.000000,asetpts=PTS-STARTPTS[aout]');
		expect(args).toContain('[aout]');
	});

	it('drops audio segments whose asset has no audio stream', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2)])],
				audio: [audioSegment('asset-1', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4'
		});
		expect(args).not.toContain('-c:a');
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).not.toContain('amix');
	});

	it('leaves out the video chain and mapping for an audio-only plan', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				audio: [audioSegment('asset-1', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.webm']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.webm',
			format: 'webm-vp8'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).not.toContain('color=c=black');
		expect(filter).toContain('amix');
		expect(args).not.toContain('[vout]');
		expect(args).toContain('[aout]');
	});

	it('uses the codec, container and audio codec of the selected format', () => {
		const request = (format: VideoFormat) => ({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2)])],
				audio: [audioSegment('asset-1', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: `output.${VIDEO_FORMAT_SPECS[format].extension}`,
			format
		});

		const h264 = buildVideoExportArgs(request('mp4-h264'));
		expect(h264[h264.indexOf('-c:v') + 1]).toBe('libx264');
		expect(h264[h264.indexOf('-c:a') + 1]).toBe('aac');
		expect(h264[h264.indexOf('-movflags') + 1]).toBe('+faststart');

		const vp8 = buildVideoExportArgs(request('webm-vp8'));
		expect(vp8[vp8.indexOf('-c:v') + 1]).toBe('libvpx');
		expect(vp8.slice(vp8.indexOf('-c:v') + 2, vp8.indexOf('-c:v') + 6)).toEqual([
			'-deadline',
			'realtime',
			'-cpu-used',
			'5'
		]);
		expect(vp8[vp8.indexOf('-c:a') + 1]).toBe('libvorbis');
		expect(vp8).not.toContain('-movflags');
	});

	it('sizes the auto bitrate from the output pixels and the codec', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2)])], duration: 2, outputWidth: 1920, outputHeight: 1080 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4'
		});
		expect(args[args.indexOf('-b:v') + 1]).toBe('6200k');
		expect(args[args.indexOf('-maxrate') + 1]).toBe('6200k');
		expect(args[args.indexOf('-bufsize') + 1]).toBe('12400k');
	});

	it('uses the requested frame rate for the whole timeline and the auto bitrate', () => {
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', 0, 2)])], duration: 2, outputWidth: 1920, outputHeight: 1080 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', false]]),
			outputName: 'output.mp4',
			fps: 60
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		expect(filter).toContain('color=c=black:s=1280x720:r=60:d=2.000000,trim=end_frame=120[base]');
		expect(filter).toContain('[0:v]trim=end=2.000000,setpts=PTS,setsar=1[l0_0]');
		expect(filter).toContain('[m0_0]scale=1920:1080,setsar=1,format=yuv420p[vout]');
		expect(args[args.indexOf('-b:v') + 1]).toBe('12400k');
	});

	it('uses custom video and audio bitrates when given', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				video: [segment(2, [layer('asset-1', 0, 2)])],
				audio: [audioSegment('asset-1', 0, 0, 2)],
				duration: 2
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.mp4',
			videoBitrateKbps: 3500,
			audioBitrateKbps: 192
		});
		expect(args[args.indexOf('-b:v') + 1]).toBe('3500k');
		expect(args[args.indexOf('-bufsize') + 1]).toBe('7000k');
		expect(args[args.indexOf('-b:a') + 1]).toBe('192k');
	});

	it('keeps a mid-frame source start on the frame that covers it', () => {
		const fps = 30;
		// The source start sits inside a frame, so the frame covering the cut
		// differs from the first frame that starts after it.
		const sourceStart = 0.95;
		const args = buildVideoExportArgs({
			plan: plan({ video: [segment(2, [layer('asset-1', sourceStart, sourceStart + 2)])], duration: 2 }),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		const chain = /\[0:v\]([^[]*)\[l0_0\]/.exec(filter)?.[1];
		if (!chain) throw new Error(`missing layer chain in ${filter}`);
		for (let tick = 0; tick < 2 * fps; tick += 1) {
			const time = tick / fps;
			const covering = Math.floor((sourceStart + time) * fps + 1e-6) / fps;
			expect(shownSourceTime(chain, fps, time)).toBeCloseTo(covering, 6);
		}
	});

	it('keeps the cut at its exact time on one base frame grid', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				// A cut that does not land on a frame: 1.005 seconds is 30.15
				// frames at 30 fps. The base still runs on one grid and stops at
				// the frame count of the exact plan length, while the overlay
				// switches at the cut and the audio mix keeps that length.
				video: [segment(1.005), segment(2, [layer('asset-1', 0, 2)])],
				audio: [audioSegment('asset-1', 0, 0, 3.005)],
				duration: 3.005
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map([['asset-1', true]]),
			outputName: 'output.mp4'
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		// The frame count matches what the canvas pipelines render.
		expect(filter).toContain('trim=end_frame=90');
		expect(filter.match(/color=c=black/g)).toHaveLength(1);
		expect(filter.match(/end_frame=/g)).toHaveLength(1);
		expect(filter).not.toContain('concat');
		// The layer of the second segment starts where its audio does.
		expect(filter).toContain("enable='gte(t,1.005000)*lt(t,3.005000)'");
		expect(filter).toContain('atrim=duration=3.005000');
	});

	it('does not let a layer running past the last frame extend the video', () => {
		const args = buildVideoExportArgs({
			plan: plan({
				// The plan holds thirty frames, but the layer's source runs to
				// 1.01 seconds and keeps a frame on the next tick. The overlay
				// would draw that frame as one more output frame.
				video: [segment(1.01, [layer('asset-1', 0, 1.01)])],
				duration: 1.01
			}),
			assetNames: new Map([['asset-1', 'input-0.mp4']]),
			audioByAsset: new Map(),
			outputName: 'output.mp4',
			fps: 30
		});
		const filter = args[args.indexOf('-filter_complex') + 1];
		// The layer keeps a frame on the tick after the plan's last one, so the
		// encoder is capped at the frame count the render loops walk.
		expect(filter).toContain('[0:v]trim=end=1.010000');
		expect(args[args.indexOf('-frames:v') + 1]).toBe('30');
	});
});
