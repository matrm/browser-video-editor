import { describe, expect, it } from 'vitest';
import { DEFAULT_IMAGE_DURATION } from '../core/constants';
import { createEffectAsset } from './effects';

describe('generated effects', () => {
	it('creates a solid color without a resolution of its own', () => {
		const asset = createEffectAsset('solid');

		expect(asset.kind).toBe('image');
		expect(asset.effect).toBe('solid');
		expect(asset.name).toBe('Solid color');
		expect(asset.effectColor).toBe('#000000');
		expect(asset.width).toBe(0);
		expect(asset.height).toBe(0);
		expect(asset.duration).toBe(DEFAULT_IMAGE_DURATION);
		expect(asset.thumbnail).toContain('data:image/svg+xml');
	});

	it('keeps the chosen solid color on the asset and its poster', () => {
		const asset = createEffectAsset('solid', '#2A6FDB');

		expect(asset.effectColor).toBe('#2a6fdb');
		expect(decodeURIComponent(asset.thumbnail ?? '')).toContain('fill="#2a6fdb"');
	});

	it('creates a waveform with a poster that stands in for its live frames', () => {
		const asset = createEffectAsset('waveform');

		expect(asset.kind).toBe('image');
		expect(asset.effect).toBe('waveform');
		expect(asset.name).toBe('Audio waveform');
		expect(asset.file.name).toBe('waveform-effect.png');
		expect(asset.effectColor).toBe('#ffffff');
		expect(asset.width).toBe(0);
		expect(asset.height).toBe(0);
		expect(asset.duration).toBe(DEFAULT_IMAGE_DURATION);
		expect(asset.thumbnail).toContain('stroke');
		expect(asset.url).toBe(asset.thumbnail);
	});

	it('keeps the chosen waveform color on the asset and its poster', () => {
		const asset = createEffectAsset('waveform', '#FF0000');

		expect(asset.effectColor).toBe('#ff0000');
		expect(decodeURIComponent(asset.thumbnail ?? '')).toContain('stroke="#ff0000"');
	});
});
