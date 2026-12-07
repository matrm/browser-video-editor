import { vi } from 'vitest';
import type { Asset } from './core/types';

/** Polls an assertion on a short interval instead of the slow default one. */
export function waitFor(assertion: () => void): Promise<void> {
	return vi.waitFor(assertion, { interval: 1 });
}

/** Lets pending promise continuations run without a timer tick. */
export async function flushMicrotasks(steps = 1): Promise<void> {
	for (let step = 0; step < steps; step += 1) await Promise.resolve();
}

export function testAsset(overrides: Partial<Asset> = {}): Asset {
	return {
		id: 'asset-1',
		name: 'clip.mp4',
		file: new File([], 'clip.mp4', { type: 'video/mp4' }),
		url: 'blob:test',
		kind: 'video',
		duration: 10,
		width: 1920,
		height: 1080,
		thumbnail: null,
		...overrides
	};
}

export function assetMap(...assets: Asset[]): Map<string, Asset> {
	return new Map(assets.map((asset) => [asset.id, asset]));
}
