import { FFmpeg } from '@ffmpeg/ffmpeg';

const CORE_URL = 'ffmpeg/ffmpeg-core.js';
const WASM_URL = 'ffmpeg/ffmpeg-core.wasm';

let instance: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;

/** Returns a loaded FFmpeg instance, downloading and initializing the wasm core once. */
export async function getFFmpeg(signal?: AbortSignal): Promise<FFmpeg> {
	if (instance?.loaded) return instance;
	if (loading) return loading;
	throwIfAborted(signal);
	// A worker whose script cannot be fetched fails silently, so the core file
	// is checked first and a missing server reports an error instead of
	// leaving the export waiting on a request that will never finish.
	await assertCoreReachable(signal);
	// The check suspends, so a load may have started in the meantime.
	if (loading) return loading;
	const ffmpeg = instance ?? (instance = new FFmpeg());
	// Only the worker this load owns may be discarded; a newer load can have
	// replaced the module's instance while this one was unwinding.
	const onAbort = () => {
		if (instance === ffmpeg) terminateFFmpeg();
	};
	signal?.addEventListener('abort', onAbort, { once: true });
	const pending = ffmpeg
		.load(
			{
				coreURL: assetUrl(CORE_URL),
				wasmURL: assetUrl(WASM_URL)
			},
			{ signal }
		)
		.then(() => ffmpeg)
		.catch((error) => {
			if (instance === ffmpeg) terminateFFmpeg();
			// Terminating the worker rejects the load first, so the abort is
			// reported as a cancellation instead of a load failure.
			if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
			throw loadError(error);
		})
		.finally(() => {
			if (loading === pending) loading = null;
			signal?.removeEventListener('abort', onAbort);
		});
	loading = pending;
	return pending;
}

/** Terminates the worker and clears the cached instance so the next export reloads it. */
export function terminateFFmpeg(): void {
	const current = instance;
	instance = null;
	loading = null;
	if (current) void current.terminate();
}

async function assertCoreReachable(signal?: AbortSignal): Promise<void> {
	// Some static servers reject HEAD with 405, so a failed HEAD still gets a
	// ranged GET before the core is reported missing.
	const requests: RequestInit[] = [{ method: 'HEAD' }, { method: 'GET', headers: { Range: 'bytes=0-0' } }];
	for (const request of requests) {
		try {
			const response = await fetch(assetUrl(CORE_URL), { ...request, signal });
			// A reachable server can still answer the core path with an error, so
			// the status decides whether the worker has a script to load.
			if (response.ok) return;
		} catch (error) {
			if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
		}
	}
	throw new Error('Could not reach the export engine. Check the connection and try again.');
}

function loadError(error: unknown): Error {
	if (error instanceof DOMException && error.name === 'AbortError') return error;
	const detail = error instanceof Error ? error.message : String(error);
	return new Error(`Could not load the export engine. ${detail}`);
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}

function assetUrl(path: string): string {
	return new URL(path, document.baseURI).href;
}
