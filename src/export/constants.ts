export type VideoFormat = 'mp4-h264' | 'mp4-hevc' | 'mp4-av1' | 'webm-av1' | 'webm-vp9' | 'webm-vp8';

export type WebcodecsVideoCodec = 'avc' | 'hevc' | 'av1' | 'vp9';
export type WebcodecsAudioCodec = 'aac' | 'opus';

interface VideoFormatBase {
	id: VideoFormat;
	label: string;
	extension: string;
	mimeType: string;
	/** Rough bits per pixel the auto bitrate targets for this codec. */
	bitsPerPixel: number;
}

export interface FfmpegFormatSpec extends VideoFormatBase {
	engine: 'ffmpeg';
	videoCodec: string;
	audioCodec: string;
	/** Encoder options that only apply to this codec. */
	encoderArgs: string[];
	/** Container options, e.g. the faststart flag only the MP4 family accepts. */
	containerArgs: string[];
}

export interface WebcodecsFormatSpec extends VideoFormatBase {
	engine: 'webcodecs';
	container: 'mp4' | 'webm';
	videoCodec: WebcodecsVideoCodec;
	audioCodec: WebcodecsAudioCodec;
	/** Codec strings tried in order until one is supported. */
	codecStrings: string[];
	/** Hardware is required; without it the format is unavailable or falls back. */
	hardwareOnly: boolean;
	/** The FFmpeg pipeline can take over when no hardware encoder exists. */
	ffmpeg?: {
		videoCodec: string;
		audioCodec: string;
		encoderArgs: string[];
		containerArgs: string[];
	};
}

export type VideoFormatSpec = FfmpegFormatSpec | WebcodecsFormatSpec;

export const VIDEO_FORMAT_SPECS: Record<VideoFormat, VideoFormatSpec> = {
	'mp4-h264': {
		id: 'mp4-h264',
		label: 'MP4 (H.264)',
		extension: 'mp4',
		mimeType: 'video/mp4',
		engine: 'webcodecs',
		container: 'mp4',
		videoCodec: 'avc',
		audioCodec: 'aac',
		// H.264 hardware encoding exists on virtually every GPU.
		codecStrings: ['avc1.640033', 'avc1.64002a', 'avc1.640028', 'avc1.4d0032', 'avc1.4d002a', 'avc1.42001f'],
		hardwareOnly: true,
		ffmpeg: {
			videoCodec: 'libx264',
			audioCodec: 'aac',
			encoderArgs: ['-preset', 'ultrafast'],
			containerArgs: ['-movflags', '+faststart']
		},
		bitsPerPixel: 0.1
	},
	'mp4-hevc': {
		id: 'mp4-hevc',
		label: 'MP4 (HEVC)',
		extension: 'mp4',
		mimeType: 'video/mp4',
		engine: 'webcodecs',
		container: 'mp4',
		videoCodec: 'hevc',
		audioCodec: 'aac',
		codecStrings: ['hvc1.1.6.L153.B0', 'hvc1.1.6.L150.B0', 'hvc1.1.6.L123.B0', 'hvc1.1.6.L120.B0', 'hvc1.1.6.L93.B0', 'hev1.1.6.L120.B0'],
		hardwareOnly: true,
		// HEVC needs fewer bits than H.264 and VP9 for the same quality.
		bitsPerPixel: 0.07
	},
	'mp4-av1': {
		id: 'mp4-av1',
		label: 'MP4 (AV1)',
		extension: 'mp4',
		mimeType: 'video/mp4',
		engine: 'webcodecs',
		container: 'mp4',
		videoCodec: 'av1',
		audioCodec: 'aac',
		codecStrings: ['av01.0.13M.08', 'av01.0.12M.08', 'av01.0.09M.08', 'av01.0.08M.08', 'av01.0.05M.08', 'av01.0.04M.08'],
		hardwareOnly: true,
		// AV1 is the most efficient of the codecs offered.
		bitsPerPixel: 0.06
	},
	'webm-av1': {
		id: 'webm-av1',
		label: 'WebM (AV1)',
		extension: 'webm',
		mimeType: 'video/webm',
		engine: 'webcodecs',
		container: 'webm',
		videoCodec: 'av1',
		audioCodec: 'opus',
		codecStrings: ['av01.0.13M.08', 'av01.0.12M.08', 'av01.0.09M.08', 'av01.0.08M.08', 'av01.0.05M.08', 'av01.0.04M.08'],
		hardwareOnly: true,
		bitsPerPixel: 0.06
	},
	'webm-vp9': {
		id: 'webm-vp9',
		label: 'WebM (VP9)',
		extension: 'webm',
		mimeType: 'video/webm',
		// Encoded by the browser through WebCodecs, which VP9 needs because the
		// wasm core's VP9 encoder is broken. Hardware VP9 is rare, so software
		// is allowed here.
		engine: 'webcodecs',
		container: 'webm',
		videoCodec: 'vp9',
		audioCodec: 'opus',
		codecStrings: ['vp09.00.50.08', 'vp09.00.40.08', 'vp09.00.10.08'],
		hardwareOnly: false,
		// VP9 needs fewer bits than H.264 but more than HEVC and AV1.
		bitsPerPixel: 0.08
	},
	'webm-vp8': {
		id: 'webm-vp8',
		label: 'WebM (VP8)',
		extension: 'webm',
		mimeType: 'video/webm',
		engine: 'ffmpeg',
		// The wasm core's VP9 encoder crashes and libx265 deadlocks, so WebM
		// through FFmpeg uses VP8, which encodes reliably.
		videoCodec: 'libvpx',
		encoderArgs: ['-deadline', 'realtime', '-cpu-used', '5'],
		// libopus overflows the core's stack once the filter graph is in play,
		// so WebM audio uses Vorbis, which the core encodes reliably.
		audioCodec: 'libvorbis',
		containerArgs: [],
		bitsPerPixel: 0.12
	}
};

export const VIDEO_FORMATS = Object.values(VIDEO_FORMAT_SPECS);
export const DEFAULT_VIDEO_FORMAT: VideoFormat = 'mp4-h264';

export type AudioFormat = 'mp3' | 'm4a' | 'wav' | 'flac' | 'ogg';

export interface AudioFormatSpec {
	id: AudioFormat;
	label: string;
	extension: string;
	mimeType: string;
	/** FFmpeg encoder name. */
	codec: string;
	/** Lossless formats encode without a target bitrate. */
	lossless: boolean;
	containerArgs: string[];
}

export const AUDIO_FORMAT_SPECS: Record<AudioFormat, AudioFormatSpec> = {
	mp3: {
		id: 'mp3',
		label: 'MP3',
		extension: 'mp3',
		mimeType: 'audio/mpeg',
		codec: 'libmp3lame',
		lossless: false,
		containerArgs: []
	},
	m4a: {
		id: 'm4a',
		label: 'M4A (AAC)',
		extension: 'm4a',
		mimeType: 'audio/mp4',
		codec: 'aac',
		lossless: false,
		containerArgs: ['-movflags', '+faststart']
	},
	wav: {
		id: 'wav',
		label: 'WAV',
		extension: 'wav',
		mimeType: 'audio/wav',
		codec: 'pcm_s16le',
		lossless: true,
		containerArgs: []
	},
	flac: {
		id: 'flac',
		label: 'FLAC',
		extension: 'flac',
		mimeType: 'audio/flac',
		codec: 'flac',
		lossless: true,
		containerArgs: []
	},
	ogg: {
		id: 'ogg',
		label: 'OGG (Vorbis)',
		extension: 'ogg',
		mimeType: 'audio/ogg',
		codec: 'libvorbis',
		lossless: false,
		containerArgs: []
	}
};

export const AUDIO_FORMATS = Object.values(AUDIO_FORMAT_SPECS);
export const DEFAULT_AUDIO_FORMAT: AudioFormat = 'mp3';

export interface ResolutionPreset {
	id: string;
	/** Multiplier on the project's output size. */
	scale: number;
}

export const RESOLUTION_PRESETS: ResolutionPreset[] = [
	{ id: '0.25', scale: 0.25 },
	{ id: '0.5', scale: 0.5 },
	{ id: '0.75', scale: 0.75 },
	{ id: '1', scale: 1 },
	{ id: '1.5', scale: 1.5 },
	{ id: '2', scale: 2 }
];

export const DEFAULT_RESOLUTION_ID = '1';

export const VIDEO_FPS_OPTIONS = [24, 25, 30, 50, 60];
export const AUTO_VIDEO_FPS_ID = 'auto';

export const GIF_FPS_OPTIONS = [8, 10, 12, 15, 20];
export const DEFAULT_GIF_FPS = 12;

export interface GifScaleOption {
	id: string;
	/** Multiplier on the project's output size. */
	scale: number;
}

export const GIF_SCALE_OPTIONS: GifScaleOption[] = [
	{ id: '1', scale: 1 },
	{ id: '0.75', scale: 0.75 },
	{ id: '0.5', scale: 0.5 },
	{ id: '0.25', scale: 0.25 },
	{ id: '0.125', scale: 0.125 }
];

export const DEFAULT_GIF_SCALE = 0.5;
export const GIF_COLOR_OPTIONS = [64, 128, 256];
export const DEFAULT_GIF_COLORS = 256;
export const MAX_GIF_COLORS = 256;
// Frames sampled across the timeline to build the shared palette.
export const GIF_PALETTE_SAMPLES = 8;
// Alpha at or below this counts as fully transparent, since GIF has no
// partial transparency.
export const GIF_ALPHA_THRESHOLD = 128;
// Channel difference treated as unchanged. Codec noise is around this size and
// is below what the palette can show, so matching it exactly would redraw
// pixels that look the same.
export const GIF_FRAME_TOLERANCE = 8;
export const GIF_FRAME_BYTES_PER_PIXEL_UPPER_BOUND = 1.6;
export const GIF_FRAME_OVERHEAD_BYTES = 2048;
// The delay of a GIF frame is a 16-bit count of hundredths of a second.
export const GIF_MAX_DELAY = 0xffff;
export const INITIAL_GIF_BUFFER_BYTES = 1024 * 1024;
export const MAX_GIF_BUFFER_BYTES = 384 * 1024 * 1024;

export const AUDIO_SAMPLE_RATE = 48000;
export const AUDIO_CHANNEL_LAYOUT = 'stereo';
export const AUTO_AUDIO_BITRATE_KBPS = 128;
export const VIDEO_PIXEL_FORMAT = 'yuv420p';
