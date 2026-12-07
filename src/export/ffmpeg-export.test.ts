import type { FFmpeg } from '@ffmpeg/ffmpeg';
import { describe, expect, it, vi } from 'vitest';
import type { Asset } from '../core/types';
import { assetMap, testAsset } from '../test-helpers';
import { probeAsset, runWithAbort, writeInputFiles } from './ffmpeg-export';
import { rasterizeImageInput } from './image-inputs';

vi.mock('./image-inputs', () => ({
	needsRasterizedInput: (asset: Asset) => /\.avif$/i.test(asset.name),
	rasterizeImageInput: vi.fn(async () => ({
		files: [{ name: 'input-0.png', data: new Uint8Array([7, 8]) }],
		entry: 'input-0.png',
		sequence: false
	}))
}));

function fakeFfmpeg(): { ffmpeg: FFmpeg; writeFile: ReturnType<typeof vi.fn> } {
	const writeFile = vi.fn(async () => undefined);
	const ffmpeg = { writeFile, deleteFile: vi.fn(async () => undefined) } as unknown as FFmpeg;
	return { ffmpeg, writeFile };
}

// The runtime reports a promise nobody handles, which is what a cancelled
// export command must not leave behind.
interface UnhandledTracker {
	on(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
	off(event: 'unhandledRejection', listener: (reason: unknown) => void): void;
}

function unhandledRejections(): UnhandledTracker {
	return (globalThis as unknown as { process: UnhandledTracker }).process;
}

describe('export input files', () => {
	it('writes rasterized files in place of an input FFmpeg cannot read', async () => {
		const { ffmpeg, writeFile } = fakeFfmpeg();
		const avif = testAsset({ id: 'asset-avif', name: 'photo.avif', kind: 'image', file: new File([], 'photo.avif', { type: 'image/avif' }) });
		const result = await writeInputFiles(ffmpeg, ['asset-avif'], assetMap(avif));
		expect(rasterizeImageInput).toHaveBeenCalledWith(avif, 'input-0', undefined);
		expect(result.assetNames.get('asset-avif')).toBe('input-0.png');
		expect(result.writtenFiles).toEqual(['input-0.png']);
		expect(result.sequenceByAsset.get('asset-avif')).toBe(false);
		expect(result.rasterizedByAsset.get('asset-avif')).toBe(true);
		expect(writeFile).toHaveBeenCalledWith('input-0.png', new Uint8Array([7, 8]));
	});

	it('writes the original file for inputs FFmpeg reads on its own', async () => {
		const { ffmpeg, writeFile } = fakeFfmpeg();
		const png = testAsset({
			id: 'asset-png',
			name: 'photo.png',
			kind: 'image',
			file: new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })
		});
		const result = await writeInputFiles(ffmpeg, ['asset-png'], assetMap(png));
		expect(rasterizeImageInput).not.toHaveBeenCalled();
		expect(result.assetNames.get('asset-png')).toBe('input-0.png');
		expect(result.writtenFiles).toEqual(['input-0.png']);
		expect(result.sequenceByAsset.get('asset-png')).toBe(false);
		expect(result.rasterizedByAsset.get('asset-png')).toBe(false);
		expect(writeFile.mock.calls[0][1]).toEqual(new Uint8Array([1, 2, 3]));
	});

	it('stops writing inputs when the export is cancelled', async () => {
		const { ffmpeg, writeFile } = fakeFfmpeg();
		const png = testAsset({
			id: 'asset-png',
			name: 'photo.png',
			kind: 'image',
			file: new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' })
		});

		await expect(writeInputFiles(ffmpeg, ['asset-png'], assetMap(png), AbortSignal.abort())).rejects.toMatchObject({
			name: 'AbortError'
		});
		expect(writeFile).not.toHaveBeenCalled();
	});

	it('stops probing inputs when the export is cancelled', async () => {
		const exec = vi.fn(async () => 0);
		const ffmpeg = {
			on: vi.fn(),
			off: vi.fn(),
			exec
		} as unknown as FFmpeg;

		await expect(probeAsset(ffmpeg, 'input-0.mp4', AbortSignal.abort())).rejects.toMatchObject({
			name: 'AbortError'
		});
		expect(exec).not.toHaveBeenCalled();
	});
});

describe('cancelling an export command', () => {
	// The command keeps running until the worker is torn down, so its failure
	// has to be handled even when the export is already cancelled and nobody
	// waits for the command any more.
	it('handles the command when the signal is already aborted', async () => {
		const rejections: unknown[] = [];
		const onUnhandled = (reason: unknown) => rejections.push(reason);
		const tracker = unhandledRejections();
		tracker.on('unhandledRejection', onUnhandled);
		try {
			const command = new Promise<number>((_resolve, reject) => {
				setTimeout(() => reject(new Error('the worker was terminated')), 0);
			});
			await expect(runWithAbort(command, AbortSignal.abort())).rejects.toThrow('Export cancelled');
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(rejections).toHaveLength(0);
		} finally {
			tracker.off('unhandledRejection', onUnhandled);
		}
	});

	it('handles the command when the signal aborts later', async () => {
		const rejections: unknown[] = [];
		const onUnhandled = (reason: unknown) => rejections.push(reason);
		const tracker = unhandledRejections();
		tracker.on('unhandledRejection', onUnhandled);
		try {
			const controller = new AbortController();
			const command = new Promise<number>((_resolve, reject) => {
				setTimeout(() => reject(new Error('the worker was terminated')), 0);
			});
			const running = runWithAbort(command, controller.signal);
			controller.abort();
			await expect(running).rejects.toThrow('Export cancelled');
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(rejections).toHaveLength(0);
		} finally {
			tracker.off('unhandledRejection', onUnhandled);
		}
	});
});
