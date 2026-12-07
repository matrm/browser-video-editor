import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake FFmpeg that records its instances and lets a test control each load.
// Terminating rejects the pending load once the worker has shut down, like the
// real worker does.
vi.mock('@ffmpeg/ffmpeg', () => {
	class FakeFFmpeg {
		static instances: FakeFFmpeg[] = [];
		loaded = false;
		terminated = false;
		resolveLoad: (() => void) | null = null;
		rejectLoad: ((error: unknown) => void) | null = null;

		constructor() {
			FakeFFmpeg.instances.push(this);
		}

		load(): Promise<void> {
			return new Promise<void>((resolve, reject) => {
				this.resolveLoad = resolve;
				this.rejectLoad = reject;
			});
		}

		terminate(): Promise<void> {
			this.terminated = true;
			const reject = this.rejectLoad;
			setTimeout(() => reject?.(new Error('terminated')), 0);
			return Promise.resolve();
		}
	}
	return { FFmpeg: FakeFFmpeg };
});

interface FakeInstance {
	loaded: boolean;
	terminated: boolean;
	resolveLoad: (() => void) | null;
	rejectLoad: ((error: unknown) => void) | null;
}

const { getFFmpeg, terminateFFmpeg } = await import('./ffmpeg-client');
const { FFmpeg } = (await import('@ffmpeg/ffmpeg')) as unknown as { FFmpeg: { instances: FakeInstance[] } };

async function settle(): Promise<void> {
	for (let index = 0; index < 8; index += 1) await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('ffmpeg client', () => {
	beforeEach(() => {
		terminateFFmpeg();
		FFmpeg.instances.length = 0;
		vi.stubGlobal('document', { baseURI: 'http://localhost/' });
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })));
	});

	afterEach(() => {
		terminateFFmpeg();
		vi.unstubAllGlobals();
	});

	it('reports a core file the server answers without', async () => {
		vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));

		await expect(getFFmpeg()).rejects.toThrow('Could not reach the export engine.');
		// The worker is not worth starting when its core cannot be fetched.
		expect(FFmpeg.instances).toHaveLength(0);
	});

	it('falls back to get when the server rejects head', async () => {
		const methods: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const method = init?.method ?? 'GET';
				methods.push(method);
				return method === 'HEAD' ? { ok: false, status: 405 } : { ok: true, status: 200 };
			})
		);

		const pending = getFFmpeg();
		await settle();

		expect(methods).toEqual(['HEAD', 'GET']);
		expect(FFmpeg.instances).toHaveLength(1);
		FFmpeg.instances[0].loaded = true;
		FFmpeg.instances[0].resolveLoad?.();
		await expect(pending).resolves.toBeTruthy();
	});

	it('keeps a cancelled load from terminating the next load', async () => {
		const first = new AbortController();
		const cancelled = getFFmpeg(first.signal);
		// The rejection is read after the next load starts; mark it handled now
		// so it does not surface as an unhandled rejection in the meantime.
		void cancelled.catch(() => undefined);
		await settle();
		expect(FFmpeg.instances).toHaveLength(1);

		first.abort();
		// The next export starts while the cancelled load is still unwinding.
		const next = getFFmpeg();
		await settle();
		expect(FFmpeg.instances).toHaveLength(2);

		await expect(cancelled).rejects.toThrow();
		// The cancelled load's failure must not reach the newer instance.
		expect(FFmpeg.instances[1].terminated).toBe(false);
		FFmpeg.instances[1].loaded = true;
		FFmpeg.instances[1].resolveLoad?.();
		await expect(next).resolves.toBeTruthy();
	});
});
