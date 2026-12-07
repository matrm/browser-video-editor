import {
	BufferTarget,
	EncodedAudioPacketSource,
	EncodedPacket,
	EncodedVideoPacketSource,
	Mp4OutputFormat,
	Output
} from 'mediabunny';
import { DEFAULT_EXPORT_FPS } from '../../core/constants';
import type { Size } from '../../core/geometry';
import type { Asset, Project } from '../../core/types';
import { autoVideoBitrateKbps } from '../bitrate';
import { AUDIO_SAMPLE_RATE, AUTO_AUDIO_BITRATE_KBPS, type WebcodecsAudioCodec, type WebcodecsFormatSpec } from '../constants';
import { buildExportPlan, type ExportPlan } from '../export-plan';
import type { VideoExportOptions } from '../video-export';
import { frameCount } from '../frame-timing';
import { TimelineRenderer } from '../frame-source';
import { replaceAv1Config } from '../mp4/box-patch';
import { WebmWriter, type WebmColor } from '../webm/webm-writer';
import { detectSourceFps } from '../source-fps';
import { buildAv1Config, findSequenceHeader, parseAv1CodecString, parseAv1SequenceLevel } from './av1';
import { chooseVideoCodec, type SupportProbe } from './support';

// The number of samples an audio frame holds. An AAC-LC frame is always 1024
// samples long, while an Opus frame is twenty milliseconds, which is 960
// samples at the export's sample rate. The chunks the encoder is given have
// to sit on the grid of the codec, since the container times the audio by the
// frames it holds.
const AAC_FRAME_SAMPLES = 1024;
const OPUS_FRAME_SAMPLES = 960;
// Chrome's AAC encoder fails its flush when it is given less than two frames,
// so a shorter input is padded with silence.
const AAC_MIN_SAMPLES = AAC_FRAME_SAMPLES * 2;
const KEYFRAME_INTERVAL_SECONDS = 2;
// How long the export may work before handing the thread back to the browser.
// Its awaits only reach microtasks, so without this the page stays frozen and
// the cancel button is never even seen.
const UI_BUDGET_MS = 20;
const MAX_VIDEO_QUEUE = 4;
// A browser that never fires dequeue would otherwise leave the export waiting
// forever, so the wait also ends on a timer.
const VIDEO_QUEUE_WAIT_MS = 100;
const MICROSECONDS_PER_SECOND = 1_000_000;
const NANOSECONDS_PER_SECOND = 1_000_000_000;

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = {
	bt709: 1,
	smpte170m: 6,
	'iec61966-2-1': 13,
	'bt2020-10': 14,
	smpte2084: 16
};
const MATRIX: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
const COLOR_UNSPECIFIED = 2;

interface VideoSample {
	chunk: EncodedVideoChunk;
	metadata?: EncodedVideoChunkMetadata;
}

interface AudioSample {
	chunk: EncodedAudioChunk;
	metadata?: EncodedAudioChunkMetadata;
}

interface AudioEncodeResult {
	samples: AudioSample[];
	codecPrivate: Uint8Array | null;
}

/** Exports the project through the browser's encoders, into MP4 or WebM. */
export async function exportWebcodecsVideo(
	project: Project,
	assets: Map<string, Asset>,
	options: VideoExportOptions,
	spec: WebcodecsFormatSpec
): Promise<Blob> {
	const plan = buildExportPlan(project, assets, { outputScale: options.outputScale });
	if (plan.video.length === 0 && plan.audio.length === 0) throw new Error('There is nothing to export.');
	const size = evenSize({ width: plan.outputWidth, height: plan.outputHeight });
	const fps = options.fps ?? (await detectSourceFps(plan, assets)) ?? DEFAULT_EXPORT_FPS;
	const videoBitrateKbps = options.videoBitrateKbps ?? autoVideoBitrateKbps(size, fps, spec.id);
	const audioBitrateKbps = options.audioBitrateKbps ?? AUTO_AUDIO_BITRATE_KBPS;
	const probe: SupportProbe = {
		width: size.width,
		height: size.height,
		fps,
		bitrateKbps: videoBitrateKbps,
		audioBitrateKbps,
		needsAudio: plan.audio.length > 0
	};
	const choice = await chooseVideoCodec(spec, probe);
	if (choice === null) throw new Error(`This browser cannot encode ${spec.label}.`);
	const { codec, acceleration } = choice;
	const hasVideo = plan.video.length > 0;

	const videoSamples: VideoSample[] = [];
	let color: WebmColor | undefined;
	let videoCodecPrivate: Uint8Array | null = null;
	let videoFailure: DOMException | null = null;
	const canvas = document.createElement('canvas');
	canvas.width = size.width;
	canvas.height = size.height;
	// The frame is always filled, so the canvas needs no alpha of its own, and
	// a source drawn into it is composited the same way either way.
	const context = canvas.getContext('2d', { alpha: false });
	if (!context) throw new Error('The browser does not support the required canvas features.');
	const renderer = new TimelineRenderer(plan, assets, size, fps, {
		onPlayedSource: (asset) =>
			options.onNotice?.(`${asset.name} is played instead of decoded, so its part of the export runs at its playback speed.`)
	});
	// The encoder is made after the canvas and the renderer, so the block that
	// closes it covers the whole of its life.
	const videoEncoder = hasVideo
		? new VideoEncoder({
				output: (chunk, metadata) => {
					videoSamples.push({ chunk, metadata });
					const description = metadata?.decoderConfig?.description;
					if (videoCodecPrivate === null && description) videoCodecPrivate = toBytes(description);
					const space = metadata?.decoderConfig?.colorSpace;
					if (color === undefined && space) color = mapColor(space);
					// Chrome does not describe AV1 streams, so the sequence header
					// is taken from the first key frame to build the codec
					// configuration the containers require.
					if (spec.videoCodec === 'av1' && videoCodecPrivate === null) {
						const sequenceHeader = findSequenceHeader(copyChunk(chunk));
						if (sequenceHeader !== null) {
							const parsed = parseAv1SequenceLevel(sequenceHeader) ?? parseAv1CodecString(codec);
							if (parsed !== null) videoCodecPrivate = buildAv1Config(parsed.profile, parsed.levelIndex, sequenceHeader);
						}
					}
				},
				error: (error) => {
					videoFailure = error;
				}
			})
		: null;
	try {
		if (videoEncoder !== null) {
			videoEncoder.configure({
				codec,
				width: size.width,
				height: size.height,
				bitrate: videoBitrateKbps * 1000,
				framerate: fps,
				// The codec string was probed at this acceleration, so the encoder
				// has to be asked for the same one: without it the browser may
				// quietly switch to a software encoder the probe would not have
				// measured against.
				hardwareAcceleration: acceleration
			});
			const totalFrames = Math.max(1, frameCount(plan.duration, fps));
			const keyframeInterval = Math.max(1, Math.round(fps * KEYFRAME_INTERVAL_SECONDS));
			const yieldToUi = createUiYield();
			for (let index = 0; index < totalFrames; index += 1) {
				await yieldToUi();
				throwIfAborted(options.signal);
				if (videoFailure !== null) throw videoFailure;
				// A source the reader hands over whole is encoded without being
				// drawn into the canvas first, so it takes no extra composition
				// pass on the way.
				const whole = await renderer.render(context, index);
				const timestamp = Math.round((index * MICROSECONDS_PER_SECOND) / fps);
				const nextTimestamp = Math.round(((index + 1) * MICROSECONDS_PER_SECOND) / fps);
				const init = { timestamp, duration: nextTimestamp - timestamp };
				const frame = whole === null ? new VideoFrame(canvas, init) : new VideoFrame(whole, init);
				videoEncoder.encode(frame, { keyFrame: index % keyframeInterval === 0 });
				frame.close();
				if (videoEncoder.encodeQueueSize > MAX_VIDEO_QUEUE) {
					await waitForEncoderQueue(videoEncoder, options.signal, () => videoFailure);
				}
				options.onProgress?.((index + 1) / totalFrames, 'Encoding video');
			}
			await videoEncoder.flush();
			if (videoFailure !== null) throw videoFailure;
		}

		const audio = plan.audio.length > 0 ? await encodeAudio(plan, assets, plan.duration, audioBitrateKbps, spec, options) : null;
		const durationNs = Math.round(plan.duration * NANOSECONDS_PER_SECOND);
		if (spec.container === 'mp4') {
			const target = new BufferTarget();
			const output = new Output({
				format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
				target
			});
			const videoSource = hasVideo ? new EncodedVideoPacketSource(spec.videoCodec) : null;
			if (videoSource !== null) {
				// The size is known here, so the track is described even when the
				// encoder's first chunk omits the coded size. AV1's configuration
				// is patched into the file after muxing, since Mediabunny builds
				// it from the codec string alone.
				const videoConfig: VideoDecoderConfig = {
					codec,
					codedWidth: size.width,
					codedHeight: size.height,
					...(spec.videoCodec !== 'av1' && videoCodecPrivate !== null ? { description: videoCodecPrivate } : {})
				};
				output.addVideoTrack(videoSource, { frameRate: fps, decoderConfig: videoConfig });
			}
			const audioSource = audio === null ? null : new EncodedAudioPacketSource('aac');
			if (audioSource !== null) output.addAudioTrack(audioSource);
			await output.start();
			if (videoSource !== null) {
				for (const sample of videoSamples) {
					await videoSource.add(EncodedPacket.fromEncodedChunk(sample.chunk), sample.metadata);
				}
				videoSource.close();
			}
			if (audio !== null && audioSource !== null) {
				for (const sample of audio.samples) {
					await audioSource.add(EncodedPacket.fromEncodedChunk(sample.chunk), sample.metadata);
				}
				audioSource.close();
			}
			await output.finalize();
			const buffer = target.buffer;
			if (buffer === null) throw new Error('The mp4 output was not finalized.');
			const data = new Uint8Array(buffer);
			return new Blob([spec.videoCodec === 'av1' && videoCodecPrivate !== null ? replaceAv1Config(data, videoCodecPrivate) : data], {
				type: spec.mimeType
			});
		}

		const writer = new WebmWriter({
			video:
				hasVideo
					? {
							codecId: webmVideoCodecId(spec.videoCodec),
							width: size.width,
							height: size.height,
							frameRate: fps,
							color,
							codecPrivate: videoCodecPrivate ?? undefined
						}
					: undefined,
			audio:
				audio === null
					? undefined
					: {
							codecId: 'A_OPUS',
							sampleRate: AUDIO_SAMPLE_RATE,
							channels: 2,
							codecPrivate: audio.codecPrivate ?? buildOpusHead(2, AUDIO_SAMPLE_RATE)
						}
		});
		for (const sample of videoSamples) {
			writer.addChunk({
				trackNumber: 1,
				timestampNs: sample.chunk.timestamp * 1000,
				keyframe: sample.chunk.type === 'key',
				data: copyChunk(sample.chunk)
			});
		}
		if (audio !== null) {
			for (const sample of audio.samples) {
				writer.addChunk({
					trackNumber: 2,
					timestampNs: sample.chunk.timestamp * 1000,
					keyframe: true,
					data: copyChunk(sample.chunk)
				});
			}
		}
		return new Blob([writer.finish(durationNs)], { type: spec.mimeType });
	} finally {
		if (videoEncoder !== null && videoEncoder.state !== 'closed') videoEncoder.close();
		renderer.dispose();
	}
}

/**
 * Waits for the encoder queue to make room, ending the wait when the encoder
 * fails, the export is cancelled, or the browser never sends a dequeue event.
 */
export async function waitForEncoderQueue(
	encoder: VideoEncoder,
	signal: AbortSignal | undefined,
	failure: () => DOMException | null
): Promise<void> {
	throwIfAborted(signal);
	const current = failure();
	if (current !== null) throw current;
	await new Promise<void>((resolve, reject) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout>;
		const cleanup = () => {
			clearTimeout(timer);
			encoder.removeEventListener('dequeue', finish);
			signal?.removeEventListener('abort', onAbort);
		};
		const finish = () => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve();
		};
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(error);
		};
		const onAbort = () => fail(new DOMException('Export cancelled.', 'AbortError'));
		timer = setTimeout(finish, VIDEO_QUEUE_WAIT_MS);
		encoder.addEventListener('dequeue', finish, { once: true });
		signal?.addEventListener('abort', onAbort, { once: true });
	});
	const after = failure();
	if (after !== null) throw after;
	throwIfAborted(signal);
}

/**
 * Returns where an audio segment can play inside a decoded buffer. Container
 * metadata can describe more audio than the decoder produces, and a start past
 * the decoded end makes the source throw, so the segment is clamped to what
 * the buffer holds, or dropped when nothing of it is left.
 */
export function audioBufferWindow(
	bufferDuration: number,
	sourceStart: number,
	sourceEnd: number
): { offset: number; length: number } | null {
	const offset = Math.min(sourceStart, bufferDuration);
	const end = Math.min(sourceEnd, bufferDuration);
	if (end <= offset) return null;
	return { offset, length: end - offset };
}

/** The number of samples one audio frame of the codec holds. */
export function audioFrameSamples(codec: WebcodecsAudioCodec): number {
	return codec === 'aac' ? AAC_FRAME_SAMPLES : OPUS_FRAME_SAMPLES;
}

export interface AudioChunk {
	/** The first sample of the chunk in the mixed audio. */
	offset: number;
	/** The number of samples the chunk holds. */
	frames: number;
	/** The time the chunk starts at, in microseconds. */
	timestamp: number;
}

/**
 * The chunks the mixed audio is encoded in, one codec frame at a time. The
 * last chunk is short when the audio does not fill a whole frame, and a short
 * AAC input is padded because its encoder cannot flush fewer than two frames.
 */
export function audioChunkPlan(totalSamples: number, codec: WebcodecsAudioCodec): AudioChunk[] {
	const frameSamples = audioFrameSamples(codec);
	const padded = codec === 'aac' ? Math.max(totalSamples, AAC_MIN_SAMPLES) : totalSamples;
	const chunks: AudioChunk[] = [];
	for (let offset = 0; offset < padded; offset += frameSamples) {
		chunks.push({
			offset,
			frames: Math.min(frameSamples, padded - offset),
			timestamp: Math.round((offset / AUDIO_SAMPLE_RATE) * MICROSECONDS_PER_SECOND)
		});
	}
	return chunks;
}

async function encodeAudio(
	plan: ExportPlan,
	assets: Map<string, Asset>,
	duration: number,
	bitrateKbps: number,
	spec: WebcodecsFormatSpec,
	options: VideoExportOptions
): Promise<AudioEncodeResult | null> {
	const context = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * AUDIO_SAMPLE_RATE)), AUDIO_SAMPLE_RATE);
	const decoded = new Map<string, AudioBuffer>();
	let added = 0;
	for (const segment of plan.audio) {
		const asset = assets.get(segment.assetId);
		if (!asset) continue;
		let buffer = decoded.get(segment.assetId);
		if (buffer === undefined) {
			try {
				buffer = await context.decodeAudioData(await asset.file.arrayBuffer());
			} catch {
				// A clip can exist for a file that holds no audio stream, like a
				// silent video, so a failed decode just leaves it out.
				continue;
			}
			decoded.set(segment.assetId, buffer);
		}
		const region = audioBufferWindow(buffer.duration, segment.sourceStart, segment.sourceEnd);
		if (region === null) continue;
		const source = context.createBufferSource();
		source.buffer = buffer;
		const gain = context.createGain();
		gain.gain.value = segment.volume;
		source.connect(gain);
		gain.connect(context.destination);
		source.start(segment.start, region.offset, region.length);
		added += 1;
	}
	if (added === 0) return null;
	throwIfAborted(options.signal);
	options.onProgress?.(0, 'Encoding audio');
	const mixed = await context.startRendering();
	throwIfAborted(options.signal);

	const samples: AudioSample[] = [];
	let codecPrivate: Uint8Array | null = null;
	let failure: DOMException | null = null;
	const encoder = new AudioEncoder({
		output: (chunk, metadata) => {
			samples.push({ chunk, metadata });
			const description = metadata?.decoderConfig?.description;
			if (codecPrivate === null && description) codecPrivate = toBytes(description);
		},
		error: (error) => {
			failure = error;
		}
	});
	try {
		encoder.configure({
			codec: spec.audioCodec === 'aac' ? 'mp4a.40.2' : 'opus',
			sampleRate: AUDIO_SAMPLE_RATE,
			numberOfChannels: 2,
			bitrate: bitrateKbps * 1000
		});
		const left = mixed.getChannelData(0);
		const right = mixed.numberOfChannels > 1 ? mixed.getChannelData(1) : left;
		const chunks = audioChunkPlan(mixed.length, spec.audioCodec);
		const encoded = chunks.reduce((sum, chunk) => sum + chunk.frames, 0);
		const yieldToUi = createUiYield();
		for (const chunk of chunks) {
			// Encoding every chunk is synchronous, so a long track would keep the
			// cancel button and its progress from being delivered just like the
			// video loop would.
			await yieldToUi();
			throwIfAborted(options.signal);
			if (failure !== null) throw failure;
			const data = new Float32Array(chunk.frames * 2);
			data.set(left.subarray(chunk.offset, chunk.offset + chunk.frames), 0);
			data.set(right.subarray(chunk.offset, chunk.offset + chunk.frames), chunk.frames);
			const audioData = new AudioData({
				format: 'f32-planar',
				sampleRate: AUDIO_SAMPLE_RATE,
				numberOfFrames: chunk.frames,
				numberOfChannels: 2,
				timestamp: chunk.timestamp,
				data
			});
			encoder.encode(audioData);
			audioData.close();
			options.onProgress?.((chunk.offset + chunk.frames) / encoded, 'Encoding audio');
		}
		await encoder.flush();
		if (failure !== null) throw failure;
	} finally {
		if (encoder.state !== 'closed') encoder.close();
	}
	return { samples, codecPrivate };
}

// Hands the main thread back to the browser once the export has used up its
// share of it, so painting and input keep up with a long encode. A timer works
// as a last resort, but it is clamped, so a scheduler that yields at once is
// used where the browser has one.
function createUiYield(budgetMs = UI_BUDGET_MS): () => Promise<void> {
	let last = performance.now();
	return async () => {
		if (performance.now() - last < budgetMs) return;
		last = performance.now();
		const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
		if (typeof scheduler?.yield === 'function') await scheduler.yield();
		else await new Promise<void>((resolve) => setTimeout(resolve, 0));
	};
}

function webmVideoCodecId(codec: WebcodecsFormatSpec['videoCodec']): string {
	switch (codec) {
		case 'av1':
			return 'V_AV1';
		case 'vp9':
			return 'V_VP9';
		case 'avc':
			return 'V_MPEG4/ISO/AVC';
		case 'hevc':
			return 'V_MPEGH/ISO/HEVC';
	}
}

function evenSize(size: Size): Size {
	return {
		width: Math.max(2, Math.round(size.width / 2) * 2),
		height: Math.max(2, Math.round(size.height / 2) * 2)
	};
}

/** Maps a decoder colour space to the values of the Matroska Colour element. */
export function mapColor(space: VideoColorSpaceInit): WebmColor {
	return {
		primaries: PRIMARIES[space.primaries ?? ''] ?? COLOR_UNSPECIFIED,
		transfer: TRANSFER[space.transfer ?? ''] ?? COLOR_UNSPECIFIED,
		matrix: MATRIX[space.matrix ?? ''] ?? COLOR_UNSPECIFIED,
		// The Matroska range is an enum where zero means unspecified, so a
		// missing value stays unspecified instead of claiming broadcast range.
		range: space.fullRange === undefined || space.fullRange === null ? 0 : space.fullRange ? 2 : 1
	};
}

function buildOpusHead(channels: number, sampleRate: number): Uint8Array {
	const bytes = new Uint8Array(19);
	bytes.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]);
	bytes[8] = 1;
	bytes[9] = channels;
	new DataView(bytes.buffer).setUint32(12, sampleRate, true);
	bytes[18] = 0;
	return bytes;
}

function copyChunk(chunk: EncodedVideoChunk | EncodedAudioChunk): Uint8Array {
	const data = new Uint8Array(chunk.byteLength);
	chunk.copyTo(data);
	return data;
}

function toBytes(value: AllowSharedBufferSource): Uint8Array {
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
	}
	return new Uint8Array((value as ArrayBuffer).slice(0));
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}
