import { DEFAULT_SOLID_COLOR, DEFAULT_WAVEFORM_COLOR } from '../core/color';
import type { Rect } from '../core/geometry';
import { clamp } from '../core/math';
import { clipGain, clipSourceRange } from '../core/project';
import type { Asset, Project, VisualEffectKind } from '../core/types';

// The waveform is decoded at the same rate the audio mix uses, so the samples
// the preview draws and the samples an FFmpeg showwaves graph sees line up.
const WAVEFORM_SAMPLE_RATE = 48_000;
const MIN_WINDOW_SECONDS = 0.001;
const SUB_SAMPLES = 4;

/** Mono samples decoded from one audio source. */
export interface DecodedAudio {
	sampleRate: number;
	samples: Float32Array;
}

/** One audio clip placed on the timeline, with the gain the mix applies. */
export interface TimelineAudioClip {
	assetId: string;
	start: number;
	end: number;
	sourceStart: number;
	gain: number;
}

const decodedByFile = new WeakMap<File, Promise<DecodedAudio | null>>();

/** Decodes an asset's audio to mono samples, or resolves null when it has none. */
export function loadAudioSamples(asset: Asset): Promise<DecodedAudio | null> {
	let pending = decodedByFile.get(asset.file);
	if (!pending) {
		pending = decodeAudio(asset);
		// Only a decoded result is kept. A null is either a file with no audio,
		// which costs little to decode again, or a failure a later call may not
		// repeat, so neither becomes the file's permanent answer.
		void pending.then((decoded) => {
			if (!decoded) decodedByFile.delete(asset.file);
		});
		decodedByFile.set(asset.file, pending);
	}
	return pending;
}

async function decodeAudio(asset: Asset): Promise<DecodedAudio | null> {
	if (asset.kind === 'image' || asset.file.size === 0 || typeof OfflineAudioContext === 'undefined') return null;
	try {
		const context = new OfflineAudioContext(1, 1, WAVEFORM_SAMPLE_RATE);
		const buffer = await context.decodeAudioData(await asset.file.arrayBuffer());
		const channels = buffer.numberOfChannels;
		const samples = new Float32Array(buffer.length);
		for (let channel = 0; channel < channels; channel += 1) {
			const data = buffer.getChannelData(channel);
			for (let index = 0; index < data.length; index += 1) samples[index] += data[index] / channels;
		}
		return { sampleRate: buffer.sampleRate, samples };
	} catch {
		// A video without an audio stream and a file the browser cannot decode
		// both leave the waveform quiet instead of failing the preview.
		return null;
	}
}

/** Flattens the enabled audio tracks into the clips a waveform should read. */
export function timelineAudioClips(project: Project, assets: ReadonlyMap<string, Asset>): TimelineAudioClip[] {
	const clips: TimelineAudioClip[] = [];
	for (const track of project.tracks) {
		if (track.kind !== 'audio' || !track.enabled) continue;
		for (const clip of track.clips) {
			const asset = assets.get(clip.assetId);
			if (!asset) continue;
			// The range is the one the export encodes, so the waveform does not
			// promise sound the exported file does not carry.
			const range = clipSourceRange(clip, asset);
			if (range === null) continue;
			clips.push({
				assetId: clip.assetId,
				start: clip.start,
				end: clip.start + (range.sourceEnd - range.sourceStart),
				sourceStart: range.sourceStart,
				gain: clipGain(clip.volume, track.volume)
			});
		}
	}
	return clips;
}

/**
 * Returns one signed amplitude per output column for the window that starts at
 * a project time. A column uses the strongest of a few samples inside its share
 * of the window, which keeps peaks visible when one column covers many samples.
 */
export function waveformSamples(
	clips: readonly TimelineAudioClip[],
	sources: ReadonlyMap<string, DecodedAudio>,
	time: number,
	columns: number,
	windowSeconds: number
): Float32Array {
	const count = Math.max(1, Math.floor(columns));
	const samples = new Float32Array(count);
	const duration = Math.max(MIN_WINDOW_SECONDS, windowSeconds);
	for (let column = 0; column < count; column += 1) {
		const from = time + (column / count) * duration;
		const to = time + ((column + 1) / count) * duration;
		samples[column] = strongestSample(clips, sources, from, to);
	}
	return samples;
}

// Picks the signed sample with the largest magnitude in a short interval, so a
// positive peak is not cancelled by an equally large negative one.
function strongestSample(
	clips: readonly TimelineAudioClip[],
	sources: ReadonlyMap<string, DecodedAudio>,
	from: number,
	to: number
): number {
	let strongest = 0;
	let magnitude = 0;
	for (let step = 0; step < SUB_SAMPLES; step += 1) {
		const time = from + ((step + 0.5) / SUB_SAMPLES) * (to - from);
		const value = mixedSampleAt(clips, sources, time);
		const nextMagnitude = Math.abs(value);
		if (nextMagnitude > magnitude) {
			magnitude = nextMagnitude;
			strongest = value;
		}
	}
	return strongest;
}

/** Returns the mixed signed sample at a project time, clamped to the audio range. */
export function mixedSampleAt(
	clips: readonly TimelineAudioClip[],
	sources: ReadonlyMap<string, DecodedAudio>,
	time: number
): number {
	let value = 0;
	for (const clip of clips) {
		if (time < clip.start || time >= clip.end) continue;
		const source = sources.get(clip.assetId);
		if (!source) continue;
		value += sampleAt(source, clip.sourceStart + (time - clip.start)) * clip.gain;
	}
	return clamp(value, -1, 1);
}

function sampleAt(source: DecodedAudio, time: number): number {
	const position = time * source.sampleRate;
	const index = Math.floor(position);
	if (index < 0 || index >= source.samples.length) return 0;
	const next = Math.min(index + 1, source.samples.length - 1);
	const fraction = position - index;
	return source.samples[index] + (source.samples[next] - source.samples[index]) * fraction;
}

/** Options for drawing a generated visual into a rectangle. */
export interface EffectDrawOptions {
	/** Project time of the frame being drawn. */
	time: number;
	clips: readonly TimelineAudioClip[];
	sources: ReadonlyMap<string, DecodedAudio>;
	/** Seconds of audio one frame covers, matching the export frame rate. */
	windowSeconds: number;
	/** Fill color of a solid or line color of a waveform, normalized to #rrggbb. */
	color?: string;
}

/** Draws a generated effect into a rectangle in the current canvas transform. */
export function drawEffectContent(
	context: CanvasRenderingContext2D,
	effect: VisualEffectKind,
	rect: Rect,
	options: EffectDrawOptions
): void {
	if (effect === 'solid') {
		context.fillStyle = options.color ?? DEFAULT_SOLID_COLOR;
		context.fillRect(rect.x, rect.y, rect.width, rect.height);
		return;
	}
	drawWaveform(
		context,
		rect,
		waveformSamples(options.clips, options.sources, options.time, rect.width, options.windowSeconds),
		options.color ?? DEFAULT_WAVEFORM_COLOR
	);
}

function drawWaveform(context: CanvasRenderingContext2D, rect: Rect, samples: Float32Array, color: string): void {
	if (rect.width <= 0 || rect.height <= 0) return;
	const center = rect.y + rect.height / 2;
	const half = rect.height / 2;
	const step = rect.width / samples.length;
	const lineWidth = Math.max(1, Math.min(step * 0.7, rect.height * 0.08));
	context.save();
	context.strokeStyle = color;
	context.lineCap = 'round';
	context.lineWidth = lineWidth;
	context.beginPath();
	let hasSignal = false;
	for (let index = 0; index < samples.length; index += 1) {
		const amplitude = Math.min(1, Math.abs(samples[index]));
		if (amplitude < 0.005) continue;
		hasSignal = true;
		const x = rect.x + (index + 0.5) * step;
		const height = amplitude * half;
		context.moveTo(x, center - height);
		context.lineTo(x, center + height);
	}
	if (hasSignal) context.stroke();
	// A quiet or missing audio source still shows the effect's baseline, so a
	// black frame is not mistaken for a broken clip.
	context.globalAlpha = hasSignal ? 0.25 : 0.7;
	context.lineWidth = 1;
	context.beginPath();
	context.moveTo(rect.x, center);
	context.lineTo(rect.x + rect.width, center);
	context.stroke();
	context.restore();
}
