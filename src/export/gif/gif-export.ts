import { GifWriter } from 'omggif';
import { scaleSize } from '../../core/geometry';
import type { Asset, Project } from '../../core/types';
import { TimelineRenderer } from '../frame-source';
import {
	DEFAULT_GIF_COLORS,
	DEFAULT_GIF_FPS,
	DEFAULT_GIF_SCALE,
	GIF_FRAME_BYTES_PER_PIXEL_UPPER_BOUND,
	GIF_FRAME_OVERHEAD_BYTES,
	GIF_PALETTE_SAMPLES,
	INITIAL_GIF_BUFFER_BYTES,
	MAX_GIF_BUFFER_BYTES
} from '../constants';
import { buildExportPlan } from '../export-plan';
import { frameDelays } from '../frame-timing';
import type { EncodedGifFrame } from './encoder';
import GifWorker from './gif-worker?worker&inline';

export interface GifExportOptions {
	fps?: number;
	/** Multiplier on the project's output size; omitted uses the default. */
	scale?: number;
	/** Palette size for the shared palette and any per-frame palettes. */
	colors?: number;
	/** Breaks up gradients with ordered dithering before quantizing. */
	dither?: boolean;
	/** Keeps the background transparent instead of filling it with black. */
	transparentBackground?: boolean;
	onProgress?: (ratio: number, stage: string) => void;
	signal?: AbortSignal;
}

/** Exports the project as an animated GIF, rendering frames and encoding them in a worker. */
export async function exportGif(project: Project, assets: Map<string, Asset>, options: GifExportOptions = {}): Promise<Blob> {
	const fps = options.fps ?? DEFAULT_GIF_FPS;
	const plan = buildExportPlan(project, assets);
	// A timeline made of gaps still has video segments, so the plan is only
	// drawable when one of them actually covers a clip.
	if (!plan.video.some((segment) => segment.layers.length > 0)) throw new Error('There is nothing to export.');

	const size = scaleSize({ width: plan.outputWidth, height: plan.outputHeight }, options.scale ?? DEFAULT_GIF_SCALE);
	// Frames run on one grid across the whole timeline, so the rounding of the
	// delays never restarts at a cut and the total stays true.
	const delays = frameDelays(plan.duration, fps);

	const canvas = document.createElement('canvas');
	canvas.width = size.width;
	canvas.height = size.height;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('The browser does not support the required canvas features.');

	const transparentBackground = options.transparentBackground === true;
	const renderer = new TimelineRenderer(plan, assets, size, fps, { transparentBackground, composeToCanvas: true });
	let worker: EncoderWorker | null = null;
	try {
		worker = startEncoderWorker({
			width: size.width,
			height: size.height,
			colors: options.colors ?? DEFAULT_GIF_COLORS,
			dither: options.dither === true,
			transparentBackground,
			signal: options.signal
		});
		const render = (index: number) => renderer.render(context, index);
		// A few frames spread across the timeline give the shared palette a
		// representative sample without rendering the whole timeline twice.
		const sampleCount = Math.min(GIF_PALETTE_SAMPLES, delays.length);
		for (let sample = 0; sample < sampleCount; sample += 1) {
			throwIfAborted(options.signal);
			const index = Math.floor(((sample + 0.5) * delays.length) / sampleCount);
			await render(index);
			worker.sample(context.getImageData(0, 0, size.width, size.height).data.buffer as ArrayBuffer);
			options.onProgress?.((sample + 1) / sampleCount, 'Preparing palette');
		}
		const palette = await worker.start();
		let buffer: Uint8Array<ArrayBuffer> = new Uint8Array(Math.min(INITIAL_GIF_BUFFER_BYTES, MAX_GIF_BUFFER_BYTES));
		const writer = new GifWriter(buffer, size.width, size.height, { loop: 0, palette });
		for (let index = 0; index < delays.length; index += 1) {
			throwIfAborted(options.signal);
			await render(index);
			const frame = await worker.frame(context.getImageData(0, 0, size.width, size.height).data.buffer as ArrayBuffer, delays[index]);
			if (frame !== null) buffer = writeFrame(writer, buffer, frame);
			options.onProgress?.((index + 1) / delays.length, 'Rendering frames');
		}
		const last = await worker.flush();
		if (last !== null) buffer = writeFrame(writer, buffer, last);
		const length = writer.end();
		if (length > buffer.length) throw new Error('The GIF buffer overflowed.');
		return new Blob([buffer.subarray(0, length)], { type: 'image/gif' });
	} finally {
		worker?.terminate();
		renderer.dispose();
	}
}

interface WorkerOptions {
	width: number;
	height: number;
	colors: number;
	dither: boolean;
	transparentBackground: boolean;
	signal?: AbortSignal;
}

interface EncoderWorker {
	sample(pixels: ArrayBuffer): void;
	start(): Promise<number[]>;
	frame(pixels: ArrayBuffer, delay: number): Promise<EncodedGifFrame | null>;
	flush(): Promise<EncodedGifFrame | null>;
	terminate(): void;
}

type WorkerMessage =
	| { type: 'ready'; palette: number[] }
	| { type: 'frame'; frame: EncodedGifFrame | null }
	| { type: 'flushed'; frame: EncodedGifFrame | null }
	| { type: 'error'; message: string };

// The worker handles one request at a time, so a single pending request is
// enough to route its replies.
function startEncoderWorker(options: WorkerOptions): EncoderWorker {
	const worker = new GifWorker();
	let pending: { resolve: (value: unknown) => void; reject: (error: unknown) => void } | null = null;
	let failure: Error | null = null;
	const fail = (error: Error) => {
		failure = error;
		if (pending !== null) {
			const current = pending;
			pending = null;
			current.reject(error);
		}
	};
	worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
		const message = event.data;
		if (message.type === 'error') {
			fail(new Error(message.message));
			return;
		}
		if (pending === null) return;
		const current = pending;
		pending = null;
		if (message.type === 'ready') current.resolve(message.palette);
		else current.resolve(message.frame);
	};
	worker.onerror = (event) => fail(new Error(event.message || 'The GIF encoder failed.'));
	const onAbort = () => {
		worker.terminate();
		fail(new DOMException('Export cancelled.', 'AbortError'));
	};
	options.signal?.addEventListener('abort', onAbort, { once: true });
	const request = <T>(message: unknown, transfer: Transferable[] = []): Promise<T> => {
		if (failure !== null) return Promise.reject(failure);
		return new Promise<T>((resolve, reject) => {
			pending = { resolve: resolve as (value: unknown) => void, reject };
			worker.postMessage(message, transfer);
		});
	};
	worker.postMessage({
		type: 'init',
		width: options.width,
		height: options.height,
		colors: options.colors,
		dither: options.dither,
		transparentBackground: options.transparentBackground
	});
	return {
		sample(pixels) {
			worker.postMessage({ type: 'sample', pixels }, [pixels]);
		},
		start: () => request<number[]>({ type: 'start' }),
		frame: (pixels, delay) => request<EncodedGifFrame | null>({ type: 'frame', pixels, delay }, [pixels]),
		flush: () => request<EncodedGifFrame | null>({ type: 'flush' }),
		terminate() {
			options.signal?.removeEventListener('abort', onAbort);
			worker.terminate();
		}
	};
}

function writeFrame(writer: GifWriter, buffer: Uint8Array<ArrayBuffer>, frame: EncodedGifFrame): Uint8Array<ArrayBuffer> {
	// omggif does not check its buffer, so it is grown before each frame with
	// room for the worst case the LZW encoder can produce.
	const needed = frame.width * frame.height * GIF_FRAME_BYTES_PER_PIXEL_UPPER_BOUND + GIF_FRAME_OVERHEAD_BYTES;
	if (writer.getOutputBufferPosition() + needed > buffer.length) {
		buffer = growBuffer(writer, buffer, needed);
	}
	writer.addFrame(frame.x, frame.y, frame.width, frame.height, frame.indexedPixels, {
		palette: frame.palette ?? undefined,
		delay: frame.delay,
		disposal: frame.disposal,
		transparent: frame.transparentIndex
	});
	return buffer;
}

function growBuffer(writer: GifWriter, buffer: Uint8Array<ArrayBuffer>, needed: number): Uint8Array<ArrayBuffer> {
	const position = writer.getOutputBufferPosition();
	const required = position + needed;
	if (required > MAX_GIF_BUFFER_BYTES) {
		throw new Error('The GIF is too large to encode. Lower the frame rate or size, or trim the video.');
	}
	let length = buffer.length;
	while (length < required) length = Math.min(length * 2, MAX_GIF_BUFFER_BYTES);
	const grown = new Uint8Array(length);
	grown.set(buffer.subarray(0, position));
	writer.setOutputBuffer(grown);
	return grown;
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}
