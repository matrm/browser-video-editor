import type { Size } from '../core/geometry';
import { VIDEO_FORMAT_SPECS, type VideoFormat } from './constants';

/** Estimates a target video bitrate in kbps from the output pixels and the codec. */
export function autoVideoBitrateKbps(size: Size, fps: number, format: VideoFormat): number {
	const spec = VIDEO_FORMAT_SPECS[format];
	const bitsPerSecond = size.width * size.height * fps * spec.bitsPerPixel;
	return Math.max(100, Math.round(bitsPerSecond / 100_000) * 100);
}
