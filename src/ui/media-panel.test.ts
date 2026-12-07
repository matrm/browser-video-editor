import { describe, expect, it } from 'vitest';
import { testAsset } from '../test-helpers';
import { describeAsset } from './media-panel';

describe('media card details', () => {
	it('shows the size and the length of a video', () => {
		expect(describeAsset(testAsset())).toEqual(['1920x1080', '00:10.00']);
	});

	it('shows the length of an animation, since it has a real one', () => {
		const animation = testAsset({ kind: 'image', animated: true, width: 480, height: 270, duration: 4 });
		expect(describeAsset(animation)).toEqual(['480x270', '00:04.00']);
	});

	it('leaves the length off a still image, whose duration is only a default', () => {
		const still = testAsset({ kind: 'image', duration: 5 });
		expect(describeAsset(still)).toEqual(['1920x1080']);
	});

	it('shows only the length for audio, which has no size to report', () => {
		expect(describeAsset(testAsset({ kind: 'audio', width: 0, height: 0, duration: 7 }))).toEqual(['00:07.00']);
	});
});
