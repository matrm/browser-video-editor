import { AUDIO_SAMPLE_RATE, AUTO_AUDIO_BITRATE_KBPS, type FfmpegFormatSpec, type VideoFormatSpec, type WebcodecsAudioCodec, type WebcodecsFormatSpec } from '../constants';

export interface SupportProbe {
	width: number;
	height: number;
	fps: number;
	/** Video target bitrate in kbps. */
	bitrateKbps: number;
	/** Audio target bitrate in kbps; omitted probes the auto rate. */
	audioBitrateKbps?: number;
	needsAudio: boolean;
}

export interface FormatSupport {
	/** The export can run with this format on this machine. */
	enabled: boolean;
	/** Which pipeline the export will use. */
	engine: 'webcodecs' | 'ffmpeg';
}

/** The acceleration the encoder is asked for, which decides hardware or software. */
export type VideoAcceleration = 'prefer-hardware' | 'prefer-software';

export interface VideoCodecChoice {
	codec: string;
	/** The acceleration the probe accepted the codec string with. */
	acceleration: VideoAcceleration;
}

const videoCache = new Map<string, Promise<boolean>>();
const audioCache = new Map<string, Promise<boolean>>();

/** Checks whether the browser can encode a codec string at the probe's size, frame rate and bitrate. */
export function isVideoCodecSupported(
	codecString: string,
	probe: SupportProbe,
	acceleration: 'no-preference' | 'prefer-hardware' | 'prefer-software'
): Promise<boolean> {
	// The encoder answers for the whole configuration it is handed, so a change
	// of frame rate or bitrate is a different question the cache must not answer
	// from an earlier probe of the same codec, size and acceleration.
	const key = `${codecString}|${probe.width}x${probe.height}|${probe.fps}|${probe.bitrateKbps}|${acceleration}`;
	let cached = videoCache.get(key);
	if (cached === undefined) {
		cached = probeVideo(codecString, probe, acceleration);
		videoCache.set(key, cached);
	}
	return cached;
}

/** Checks whether the browser can encode an audio codec. */
export function isAudioCodecSupported(codec: WebcodecsAudioCodec, bitrateKbps: number): Promise<boolean> {
	const key = `${codec}|${bitrateKbps}`;
	let cached = audioCache.get(key);
	if (cached === undefined) {
		cached = probeAudio(codec, bitrateKbps);
		audioCache.set(key, cached);
	}
	return cached;
}

/** Picks the first codec string the machine can encode, preferring hardware, along with the acceleration it was accepted with. */
export async function chooseVideoCodec(spec: WebcodecsFormatSpec, probe: SupportProbe): Promise<VideoCodecChoice | null> {
	for (const codecString of spec.codecStrings) {
		if (await isVideoCodecSupported(codecString, probe, 'prefer-hardware')) return { codec: codecString, acceleration: 'prefer-hardware' };
	}
	if (spec.hardwareOnly) return null;
	for (const codecString of spec.codecStrings) {
		if (await isVideoCodecSupported(codecString, probe, 'prefer-software')) return { codec: codecString, acceleration: 'prefer-software' };
	}
	return null;
}

/** Works out whether a format can run here and which engine it uses. */
export async function detectFormatSupport(spec: VideoFormatSpec, probe: SupportProbe): Promise<FormatSupport> {
	if (spec.engine === 'ffmpeg') return { enabled: true, engine: 'ffmpeg' };
	const codec = await chooseVideoCodec(spec, probe);
	if (codec === null) {
		return spec.ffmpeg === undefined ? { enabled: false, engine: 'webcodecs' } : { enabled: true, engine: 'ffmpeg' };
	}
	if (probe.needsAudio && !(await isAudioCodecSupported(spec.audioCodec, probe.audioBitrateKbps ?? AUTO_AUDIO_BITRATE_KBPS))) {
		return spec.ffmpeg === undefined ? { enabled: false, engine: 'webcodecs' } : { enabled: true, engine: 'ffmpeg' };
	}
	return { enabled: true, engine: 'webcodecs' };
}

/** Builds the FFmpeg spec used when a WebCodecs format falls back. */
export function toFfmpegSpec(spec: WebcodecsFormatSpec): FfmpegFormatSpec {
	if (spec.ffmpeg === undefined) throw new Error(`${spec.label} has no FFmpeg fallback.`);
	return {
		id: spec.id,
		label: spec.label,
		extension: spec.extension,
		mimeType: spec.mimeType,
		bitsPerPixel: spec.bitsPerPixel,
		engine: 'ffmpeg',
		...spec.ffmpeg
	};
}

async function probeVideo(
	codecString: string,
	probe: SupportProbe,
	acceleration: 'no-preference' | 'prefer-hardware' | 'prefer-software'
): Promise<boolean> {
	if (typeof VideoEncoder === 'undefined') return false;
	try {
		const result = await VideoEncoder.isConfigSupported({
			codec: codecString,
			width: probe.width,
			height: probe.height,
			bitrate: probe.bitrateKbps * 1000,
			framerate: probe.fps,
			hardwareAcceleration: acceleration
		});
		return result.supported === true;
	} catch {
		return false;
	}
}

async function probeAudio(codec: WebcodecsAudioCodec, bitrateKbps: number): Promise<boolean> {
	if (typeof AudioEncoder === 'undefined') return false;
	try {
		const result = await AudioEncoder.isConfigSupported({
			codec: codec === 'aac' ? 'mp4a.40.2' : 'opus',
			sampleRate: AUDIO_SAMPLE_RATE,
			numberOfChannels: 2,
			bitrate: bitrateKbps * 1000
		});
		return result.supported === true;
	} catch {
		return false;
	}
}
