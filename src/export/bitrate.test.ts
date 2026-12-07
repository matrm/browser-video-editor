import { describe, expect, it } from 'vitest';
import { autoVideoBitrateKbps } from './bitrate';

describe('auto video bitrate', () => {
	it('sizes the rate by the output pixels and the codec efficiency', () => {
		const size = { width: 1920, height: 1080 };
		// The codecs differ in how many bits they need: VP8 the most, then
		// H.264, VP9, HEVC and AV1 the fewest.
		expect(autoVideoBitrateKbps(size, 30, 'mp4-h264')).toBe(6200);
		expect(autoVideoBitrateKbps(size, 30, 'webm-vp8')).toBe(7500);
		expect(autoVideoBitrateKbps(size, 30, 'webm-vp9')).toBe(5000);
		expect(autoVideoBitrateKbps(size, 30, 'mp4-hevc')).toBe(4400);
		expect(autoVideoBitrateKbps(size, 30, 'mp4-av1')).toBe(3700);
		expect(autoVideoBitrateKbps(size, 30, 'webm-av1')).toBe(3700);
	});

	it('scales with the resolution and the frame rate', () => {
		expect(autoVideoBitrateKbps({ width: 1280, height: 720 }, 30, 'mp4-h264')).toBe(2800);
		expect(autoVideoBitrateKbps({ width: 1920, height: 1080 }, 60, 'mp4-h264')).toBe(12400);
	});

	it('never suggests zero', () => {
		expect(autoVideoBitrateKbps({ width: 1, height: 1 }, 1, 'mp4-h264')).toBe(100);
	});
});
