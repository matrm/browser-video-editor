import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClip, createProject } from '../core/project';
import type { Asset } from '../core/types';
import { seekMedia } from '../media/video-pool';
import { testAsset } from '../test-helpers';
import { buildExportPlan } from './export-plan';
import type { ExportPlan } from './export-plan';
import { frameCount } from './frame-timing';
import { DecodedVideoSource } from './decoded-frame-source';
import { TimelineRenderer } from './frame-source';

vi.mock('../media/media-events', () => ({ waitForMediaEvent: () => Promise.resolve() }));
vi.mock('../media/video-pool', () => ({
	seekMedia: vi.fn(
		async (video: { currentTime: number; emitFrame?: (time: number) => void; seek?: (time: number) => void }, time: number) => {
			if (video.seek) video.seek(time);
			else {
				video.currentTime = time;
				video.emitFrame?.(time);
			}
		}
	),
	VideoSourcePool: class {
		async imageAt(): Promise<never> {
			throw new Error('images are not used by this test.');
		}

		disposeAll(): void {}
	}
}));

// Runs a callback in a macrotask, so a presented frame lands after the
// renderer's synchronous draw rather than racing it, without the delay a real
// timer adds. Returns a cancel that closes the ports so the event loop frees.
function scheduleTask(callback: () => void): () => void {
	const channel = new MessageChannel();
	const close = () => {
		channel.port1.onmessage = null;
		channel.port1.close();
		channel.port2.close();
	};
	channel.port1.onmessage = () => {
		close();
		callback();
	};
	channel.port2.postMessage(null);
	return close;
}

// Stands in for the hidden video element the reader drives, decoding one frame
// per tick so the reader's playback loop can run.
class FakeVideo {
	src = '';
	muted = false;
	playsInline = false;
	preload = '';
	currentTime = 0;
	paused = true;
	ended = false;
	videoWidth = 1920;
	videoHeight = 1080;
	#callback: ((now: number, metadata: { mediaTime: number }) => void) | null = null;
	#cancel: (() => void) | null = null;

	requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void): number {
		this.#callback = callback;
		return 1;
	}

	emitFrame(time: number): void {
		this.currentTime = time;
		this.#callback?.(0, { mediaTime: time });
	}

	play(): Promise<void> {
		this.paused = false;
		const tick = () => {
			if (this.paused || this.ended) return;
			this.emitFrame(this.currentTime + 1 / 30);
			this.#cancel = scheduleTask(tick);
		};
		this.#cancel = scheduleTask(tick);
		return Promise.resolve();
	}

	pause(): void {
		this.paused = true;
		this.#cancel?.();
		this.#cancel = null;
	}

	removeAttribute(): void {}
	load(): void {}
}

// Models a variable frame rate video: a seek presents the frame whose interval
// contains the target and playback presents the following frame starts in
// order, so a long frame can be followed by much shorter ones.
class VfrVideo {
	src = '';
	muted = false;
	playsInline = false;
	preload = '';
	currentTime = 0;
	paused = true;
	ended = false;
	videoWidth = 1920;
	videoHeight = 1080;
	presented = 0;
	readonly frameStarts: number[];
	#index = 0;
	#callbacks: ((now: number, metadata: { mediaTime: number }) => void)[] = [];
	#cancel: (() => void) | null = null;

	constructor(frameStarts: number[]) {
		this.frameStarts = frameStarts;
	}

	requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void): number {
		this.#callbacks.push(callback);
		return 1;
	}

	seek(time: number): void {
		this.currentTime = time;
		let index = 0;
		for (let i = 0; i < this.frameStarts.length; i += 1) {
			if (this.frameStarts[i] <= time + 1e-9) index = i;
		}
		this.#index = index;
		this.#emit(this.frameStarts[index]);
	}

	#emit(mediaTime: number): void {
		this.presented = mediaTime;
		const callbacks = this.#callbacks;
		this.#callbacks = [];
		for (const callback of callbacks) callback(0, { mediaTime });
	}

	play(): Promise<void> {
		this.paused = false;
		const schedule = () => {
			if (this.paused || this.ended) return;
			this.#cancel = scheduleTask(() => {
				if (this.paused || this.ended) return;
				if (this.#index + 1 >= this.frameStarts.length) {
					this.ended = true;
					return;
				}
				this.#index += 1;
				this.currentTime = this.frameStarts[this.#index];
				this.#emit(this.currentTime);
				schedule();
			});
		};
		schedule();
		return Promise.resolve();
	}

	pause(): void {
		this.paused = true;
		this.#cancel?.();
		this.#cancel = null;
	}

	removeAttribute(): void {}
	load(): void {}
}

// A played source on a browser that has no frame callback API, so the reader
// has to seek it for every frame instead of following its playback.
class NoCallbackVideo {
	src = '';
	muted = false;
	playsInline = false;
	preload = '';
	currentTime = 0;
	paused = true;
	ended = false;
	videoWidth = 1920;
	videoHeight = 1080;

	play(): Promise<void> {
		this.paused = false;
		return Promise.resolve();
	}

	pause(): void {
		this.paused = true;
	}

	removeAttribute(): void {}
	load(): void {}
}

// Models a video that presents frames at a given rate: a seek presents the frame
// whose interval contains the target and playback presents the following frames
// in order, like a real element.
class FrameVideo {
	src = '';
	muted = false;
	playsInline = false;
	preload = '';
	currentTime = 0;
	paused = true;
	ended = false;
	videoWidth = 1920;
	videoHeight = 1080;
	presented = 0;
	#index = 0;
	#callbacks: ((now: number, metadata: { mediaTime: number }) => void)[] = [];
	#cancel: (() => void) | null = null;

	constructor(readonly sourceFps = 24) {}

	requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void): number {
		this.#callbacks.push(callback);
		return 1;
	}

	seek(time: number): void {
		this.currentTime = time;
		this.#index = Math.max(0, Math.floor(time * this.sourceFps + 1e-9));
		this.presented = this.#index / this.sourceFps;
		this.#emit(this.presented);
	}

	#emit(mediaTime: number): void {
		this.presented = mediaTime;
		const callbacks = this.#callbacks;
		this.#callbacks = [];
		for (const callback of callbacks) callback(0, { mediaTime });
	}

	play(): Promise<void> {
		this.paused = false;
		const schedule = () => {
			if (this.paused || this.ended) return;
			this.#cancel = scheduleTask(() => {
				if (this.paused || this.ended) return;
				this.#index += 1;
				this.currentTime = this.#index / this.sourceFps;
				this.#emit(this.currentTime);
				schedule();
			});
		};
		schedule();
		return Promise.resolve();
	}

	pause(): void {
		this.paused = true;
		this.#cancel?.();
		this.#cancel = null;
	}

	removeAttribute(): void {}
	load(): void {}
}

// A canvas the reader can copy a played frame onto. It records the source
// time of the frame it drew so the tests can tell which frame was handed over.
class FakeCanvas {
	width = 0;
	height = 0;
	presented = 0;

	getContext(): CanvasRenderingContext2D {
		return {
			drawImage: (source: { presented: number }) => {
				this.presented = source.presented;
			}
		} as unknown as CanvasRenderingContext2D;
	}
}

function stubDocument(createVideo: () => FakeVideo | NoCallbackVideo | FrameVideo | VfrVideo): void {
	vi.stubGlobal('document', {
		createElement: (tag?: string) => (tag === 'canvas' ? new FakeCanvas() : createVideo())
	});
}

function layer(sourceStart: number, sourceEnd: number) {
	return {
		assetId: 'shared',
		assetWidth: 1920,
		assetHeight: 1080,
		sourceStart,
		sourceEnd,
		crop: null,
		scale: 1,
		offsetX: 0,
		offsetY: 0
	};
}

describe('timeline renderer', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('seeks a shared reader when a later layer asks for an earlier source time', async () => {
		stubDocument(() => new FakeVideo());
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const plan: ExportPlan = {
			// A short clip, then a second clip of the same source region moved later.
			video: [
				{ duration: 0.2, layers: [layer(10, 10.2)] },
				{ duration: 0.3, layers: [layer(10, 10.3)] }
			],
			audio: [],
			duration: 0.5,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 12);
		await renderer.render(context, 0);
		await renderer.render(context, 1);
		vi.mocked(seekMedia).mockClear();

		// The second clip starts at source 10.05, behind the reader's last frame
		// of about 10.1, so the reader has to seek back to it.
		await renderer.render(context, 3);
		renderer.dispose();

		expect(vi.mocked(seekMedia).mock.calls.map((call) => call[1])).toContainEqual(expect.closeTo(10.05, 6));
	});

	it('draws the source frame whose interval contains each output time', async () => {
		stubDocument(() => new FrameVideo());
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const plan: ExportPlan = {
			video: [{ duration: 0.2, layers: [layer(0, 0.2)] }],
			audio: [],
			duration: 0.2,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const drawn: number[] = [];
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: (source: FrameVideo) => {
				drawn.push(source.presented);
			}
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
		for (let index = 0; index < 6; index += 1) {
			const whole = await renderer.render(context, index);
			if (whole !== null) drawn.push((whole as unknown as FrameVideo).presented);
		}
		renderer.dispose();

		// A 24 fps source exported at 30 fps holds each source frame for one or
		// two output frames, so the drawn frame is the one containing the time.
		const expected = [0, 1, 2, 3, 4, 5].map((index) => Math.floor((index / 30) * 24 + 1e-9) / 24);
		expect(drawn).toEqual(expected);
	});

	// A render loop walks every frame the plan duration asks for, so the frame
	// grid has to hold a segment for each of them. The segment lengths of a cut
	// timeline sum to a slightly different double than the plan's own duration,
	// which can round to one frame fewer on a grid that counts them its own way.
	it('renders the last frame of a timeline whose segments round one frame short', async () => {
		stubDocument(() => new FakeVideo());
		const asset: Asset = testAsset({ id: 'cut', name: 'cut.mp4' });
		const project = createProject();
		project.width = 1920;
		project.height = 1080;
		// Three contiguous clips on one source: a split of one clip into three.
		project.tracks[0].clips.push(
			createClip(asset.id, 0, 0, 0.51),
			createClip(asset.id, 0.51, 0, 2.02),
			createClip(asset.id, 2.53, 0, 2.02)
		);
		const plan = buildExportPlan(project, new Map([[asset.id, asset]]));
		const frames = frameCount(plan.duration, 30);
		// The summed segment durations land a hair below the plan duration here,
		// so the frame grid has to come from the plan duration itself.
		expect(plan.video.reduce((sum, segment) => sum + segment.duration, 0)).toBeLessThan(plan.duration);
		expect(frames).toBe(137);

		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
		for (let index = 0; index < frames; index += 1) {
			await renderer.render(context, index);
		}
		renderer.dispose();
	});

	// A seek presents the frame whose interval contains the target, exactly like
	// a real element, so the drawn frames can be checked against the source grid
	// for any pair of source and output rates.
	async function renderGrid(sourceFps: number, fps: number, frames: number): Promise<number[]> {
		stubDocument(() => new FrameVideo(sourceFps));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const duration = frames / fps;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const drawn: number[] = [];
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: (source: FrameVideo) => {
				drawn.push(source.presented);
			}
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, fps);
		for (let index = 0; index < frames; index += 1) {
			const whole = await renderer.render(context, index);
			if (whole !== null) drawn.push((whole as unknown as FrameVideo).presented);
		}
		renderer.dispose();
		return drawn.map((value) => Math.round(value * 1e6) / 1e6);
	}

	for (const [sourceFps, fps] of [
		[24, 25],
		[50, 60],
		[60, 50],
		[60, 25]
	]) {
		it(`draws the covering frame for every output frame of a ${sourceFps} fps source at ${fps} fps`, async () => {
			const frames = fps;
			const drawn = await renderGrid(sourceFps, fps, frames);
			// Each output frame holds the source frame whose interval contains
			// its time, so a late read shows up as a frame from the next one.
			const expected = Array.from(
				{ length: frames },
				(_, index) => Math.round(Math.floor((index / fps) * sourceFps + 1e-9) / sourceFps * 1e6) / 1e6
			);
			expect(drawn).toEqual(expected);
		});
	}

	// A rate whose frame boundaries drift against the output grid makes the
	// reader step past the covering frame on many output frames. The frame it
	// stepped past is kept and handed over, so the drift does not turn into a
	// seek back to it and the export does not spend its time decoding from
	// previous key frames.
	it('keeps playing through a rate that does not divide the output grid', async () => {
		stubDocument(() => new FrameVideo(30000 / 1001));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const fps = 30;
		const frames = 300;
		const duration = frames / fps;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, fps);
		vi.mocked(seekMedia).mockClear();
		for (let index = 0; index < frames; index += 1) {
			await renderer.render(context, index);
		}
		renderer.dispose();

		// Only loading the source asks for a seek. The drift itself steps past
		// frames, and every frame it steps past is kept instead.
		expect(vi.mocked(seekMedia).mock.calls.length).toBe(1);
	});

	// A webm keeps its timestamps on a millisecond grid, so the frame intervals
	// of a constant rate alternate between two lengths that differ by a step of
	// that grid. The reader still steps one frame at a time and keeps the frame
	// it passed instead of seeking back to it on nearly every output frame. A
	// seek decodes from the previous key frame, so the export would run many
	// times longer than the clip.
	it('keeps playing through a source whose timestamps sit on a millisecond grid', async () => {
		const frameStarts: number[] = [];
		for (let index = 0; index < 100; index += 1) {
			frameStarts.push(Math.round((index / 30) * 1000) / 1000);
		}
		stubDocument(() => new VfrVideo(frameStarts));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
		const fps = 30000 / 1001;
		const frames = 60;
		const duration = frames / fps;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, fps);
		vi.mocked(seekMedia).mockClear();
		for (let index = 0; index < frames; index += 1) {
			await renderer.render(context, index);
		}
		renderer.dispose();

		// Only loading the source asks for a seek. The grid itself must not add
		// any: every frame the reader steps past is kept.
		expect(vi.mocked(seekMedia).mock.calls.length).toBe(1);
	});

	it('reports a clip that has to be played instead of decoded', async () => {
		stubDocument(() => new FakeVideo());
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
		const played: string[] = [];
		const plan: ExportPlan = {
			video: [{ duration: 0.3, layers: [layer(0, 0.3)] }],
			audio: [],
			duration: 0.3,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30, {
			onPlayedSource: (source) => played.push(source.name)
		});
		for (let index = 0; index < 6; index += 1) {
			await renderer.render(context, index);
		}
		renderer.dispose();

		// The clip is opened once, so the slow path is reported once.
		expect(played).toEqual(['shared.webm']);
	});

	it('leaves a source to be played when the browser has no decoder', async () => {
		// A browser without WebCodecs cannot decode a file itself, so the clip is
		// read by playing it instead.
		expect(typeof VideoDecoder).toBe('undefined');
		expect(await DecodedVideoSource.open(testAsset({ name: 'clip.webm' }), 0)).toBeNull();
	});

	it('seeks a played source when the browser has no frame callback', async () => {
		stubDocument(() => new NoCallbackVideo());
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
		const duration = 0.2;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		vi.mocked(seekMedia).mockClear();
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);

		await expect(renderer.render(context, 0)).resolves.not.toBeNull();
		await expect(renderer.render(context, 1)).resolves.not.toBeNull();
		renderer.dispose();

		expect(vi.mocked(seekMedia).mock.calls.map((call) => call[1])).toEqual([0, expect.closeTo(1 / 30, 6)]);
	});

	// A browser frame stays valid after the element moves on, so the reader can
	// hand back the frame it stepped past instead of decoding back to it from
	// the previous key frame.
	it('keeps the frame it stepped past instead of seeking back to it', async () => {
		const frameStarts: number[] = [];
		for (let index = 0; index < 100; index += 1) frameStarts.push(Math.round((index / 30) * 1000) / 1000);
		let snapshots = 0;
		let closed = 0;
		class HeldFrame {
			readonly codedWidth = 1920;
			readonly codedHeight = 1080;
			readonly timestamp: number;
			constructor(_source: unknown, init: { timestamp: number }) {
				this.timestamp = init.timestamp;
				snapshots += 1;
			}

			close(): void {
				closed += 1;
			}
		}
		vi.stubGlobal('VideoFrame', HeldFrame);
		stubDocument(() => new VfrVideo(frameStarts));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
		const frames = 60;
		const duration = frames / 30;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: () => undefined
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
		vi.mocked(seekMedia).mockClear();
		for (let index = 0; index < frames; index += 1) {
			await renderer.render(context, index);
		}
		renderer.dispose();

		expect(snapshots).toBeGreaterThan(0);
		// Only loading the source asks for a seek. Every frame the reader steps
		// past is kept and handed over instead.
		expect(vi.mocked(seekMedia).mock.calls.length).toBe(1);
		// Every copy is released, so a long export does not grow the frames it
		// holds past the one it is keeping.
		expect(closed).toBe(snapshots);
	});

	it('draws the covering frame after two equal long frames end', async () => {
		// Two source frames of one second look like a stable rate, then the
		// source switches to a much shorter interval. The reader must not assume
		// the shorter frame still lasts the long interval it saw before.
		const frameStarts = [0, 1, 2];
		for (let step = 1; step <= 29; step += 1) frameStarts.push(2 + step / 30);
		stubDocument(() => new VfrVideo(frameStarts));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const frames = 90;
		const duration = frames / 30;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const drawn: number[] = [];
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: (source: { presented: number }) => {
				drawn.push(source.presented);
			}
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
		for (let index = 0; index < frames; index += 1) {
			const whole = await renderer.render(context, index);
			if (whole !== null) drawn.push((whole as unknown as { presented: number }).presented);
		}
		renderer.dispose();

		const expected = Array.from({ length: frames }, (_, index) => {
			const time = index / 30;
			let start = 0;
			for (const frameStart of frameStarts) {
				if (frameStart <= time + 1e-9) start = frameStart;
			}
			return Math.round(start * 1e6) / 1e6;
		});
		expect(drawn.map((value) => Math.round(value * 1e6) / 1e6)).toEqual(expected);
	});

	it('draws the covering frame of a variable frame rate source', async () => {
		// A one second frame, then half a second, then a thirty fps tail. The
		// long frame says nothing about how long the shorter frames that follow
		// it last, so the reader steps to each one to find its end.
		const frameStarts = [0, 1, 1.5, 1.6];
		for (let step = 1; step <= 14; step += 1) frameStarts.push(1.6 + step / 30);
		stubDocument(() => new VfrVideo(frameStarts));
		const asset: Asset = testAsset({ id: 'shared', name: 'shared.mp4' });
		const frames = 51;
		const duration = frames / 30;
		const plan: ExportPlan = {
			video: [{ duration, layers: [layer(0, duration)] }],
			audio: [],
			duration,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		};
		const drawn: number[] = [];
		const context = {
			fillStyle: '',
			fillRect: () => undefined,
			drawImage: (source: VfrVideo) => {
				drawn.push(source.presented);
			}
		} as unknown as CanvasRenderingContext2D;
		const renderer = new TimelineRenderer(plan, new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
		for (let index = 0; index < frames; index += 1) {
			const whole = await renderer.render(context, index);
			if (whole !== null) drawn.push((whole as unknown as VfrVideo).presented);
		}
		renderer.dispose();

		// Every output time must show the frame whose interval contains it.
		const expected = Array.from({ length: frames }, (_, index) => {
			const time = index / 30;
			let start = 0;
			for (const frameStart of frameStarts) {
				if (frameStart <= time + 1e-9) start = frameStart;
			}
			return Math.round(start * 1e6) / 1e6;
		});
		expect(drawn.map((value) => Math.round(value * 1e6) / 1e6)).toEqual(expected);
	});

	// A frame that is only the clip's picture is handed over as the source that
	// holds it, so the export can encode it without rasterizing it into a
	// canvas and converting it back. Anything the timeline composes still has
	// to be drawn, so the canvas is what the caller reads.
	describe('whole-frame handoff', () => {
		const framePlan = (layers: ExportPlan['video'][number]['layers']): ExportPlan => ({
			video: [{ duration: 1, layers }],
			audio: [],
			duration: 1,
			frameWidth: 1920,
			frameHeight: 1080,
			crop: null,
			outputWidth: 1920,
			outputHeight: 1080
		});
		const contextFor = (onDraw: () => void) =>
			({
				fillStyle: '',
				fillRect: () => undefined,
				drawImage: onDraw
			}) as unknown as CanvasRenderingContext2D;

		it('hands back the whole source when the frame is only the clip', async () => {
			stubDocument(() => new FrameVideo(30));
			const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
			let draws = 0;
			const renderer = new TimelineRenderer(framePlan([layer(0, 1)]), new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
			const whole = await renderer.render(contextFor(() => (draws += 1)), 0);
			renderer.dispose();

			expect(whole).not.toBeNull();
			expect(draws).toBe(0);
		});

		for (const [what, layers] of [
			['a transformed clip', [{ ...layer(0, 1), scale: 1.5 }]],
			['a cropped clip', [{ ...layer(0, 1), crop: { x: 0, y: 0, width: 960, height: 540 } }]],
			['a moved clip', [{ ...layer(0, 1), offsetX: 10 }]],
			['two layers', [layer(0, 1), layer(0, 1)]]
		] as const) {
			it(`draws ${what} on the canvas instead`, async () => {
				stubDocument(() => new FrameVideo(30));
				const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm' });
				let draws = 0;
				const renderer = new TimelineRenderer(framePlan([...layers]), new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
				const whole = await renderer.render(contextFor(() => (draws += 1)), 0);
				renderer.dispose();

				expect(whole).toBeNull();
				expect(draws).toBeGreaterThan(0);
			});
		}

		it('draws a layer whose source is not the export size', async () => {
			stubDocument(() => new FrameVideo(30));
			const asset: Asset = testAsset({ id: 'shared', name: 'shared.webm', width: 1280, height: 720 });
			let draws = 0;
			const renderer = new TimelineRenderer(framePlan([layer(0, 1)]), new Map([[asset.id, asset]]), { width: 1920, height: 1080 }, 30);
			const whole = await renderer.render(contextFor(() => (draws += 1)), 0);
			renderer.dispose();

			expect(whole).toBeNull();
			expect(draws).toBe(1);
		});
	});
});
