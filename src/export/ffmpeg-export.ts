import type { FFmpeg, LogEvent, ProgressEvent } from '@ffmpeg/ffmpeg';
import type { Asset } from '../core/types';
import { throwIfAborted } from './abort';
import { terminateFFmpeg } from './ffmpeg-client';
import { needsRasterizedInput, rasterizeImageInput } from './image-inputs';
import { parseAssetProbe, type AssetProbe } from './probe';

export { throwIfAborted } from './abort';

const LOG_TAIL_LENGTH = 12;
// How many of the tail's lines end up in the message, as the number of lines a
// reported one stands for. FFmpeg repeats its output, so a few of the most
// recent lines carry the real error.
const LOG_TAIL_REPORTED_FRACTION = 3;

export interface FfmpegRunOptions {
	/** Stage name reported to the progress callback while FFmpeg runs. */
	stage: string;
	onProgress?: (ratio: number, stage: string) => void;
	signal?: AbortSignal;
}

/** Input files written for an export, keyed by the asset they stand for. */
export interface WrittenInputs {
	assetNames: Map<string, string>;
	writtenFiles: string[];
	/** True for image inputs written as a looping frame list instead of one file. */
	sequenceByAsset: Map<string, boolean>;
	/** True for image inputs drawn in the browser instead of read from the source. */
	rasterizedByAsset: Map<string, boolean>;
}

/** Writes the given media assets into the FFmpeg filesystem, keyed by asset id. */
export async function writeInputFiles(
	ffmpeg: FFmpeg,
	assetIds: Iterable<string>,
	assets: Map<string, Asset>,
	signal?: AbortSignal
): Promise<WrittenInputs> {
	const assetNames = new Map<string, string>();
	const writtenFiles: string[] = [];
	const sequenceByAsset = new Map<string, boolean>();
	const rasterizedByAsset = new Map<string, boolean>();
	const writeFile = (path: string, data: Uint8Array) =>
		signal ? ffmpeg.writeFile(path, data, { signal }) : ffmpeg.writeFile(path, data);
	try {
		let index = 0;
		for (const assetId of new Set(assetIds)) {
			throwIfAborted(signal);
			const asset = assets.get(assetId);
			if (!asset) continue;
			// A generated effect has no source file. Its stream is built from a
			// filter source, so nothing is written for it.
			if (asset.effect) continue;
			const baseName = `input-${index}`;
			index += 1;
			// An image the export draws in the browser is written as the png
			// files or frame list FFmpeg reads instead of the source.
			const rasterized = (await needsRasterizedInput(asset)) ? await rasterizeImageInput(asset, baseName, signal) : null;
			if (rasterized) {
				for (const file of rasterized.files) {
					throwIfAborted(signal);
					await writeFile(file.name, file.data);
					writtenFiles.push(file.name);
				}
				assetNames.set(assetId, rasterized.entry);
				sequenceByAsset.set(assetId, rasterized.sequence);
				rasterizedByAsset.set(assetId, true);
				continue;
			}
			const fileName = `${baseName}${fileExtension(asset.name)}`;
			assetNames.set(assetId, fileName);
			sequenceByAsset.set(assetId, false);
			rasterizedByAsset.set(assetId, false);
			const data = new Uint8Array(await asset.file.arrayBuffer());
			throwIfAborted(signal);
			await writeFile(fileName, data);
			writtenFiles.push(fileName);
		}
	} catch (error) {
		// The files that already reached the worker would otherwise linger in
		// its filesystem, so they are removed before the error is reported.
		await deleteInputFiles(ffmpeg, writtenFiles);
		throw error;
	}
	return { assetNames, writtenFiles, sequenceByAsset, rasterizedByAsset };
}

/** Probes a file already written to the FFmpeg filesystem for the streams it holds. */
export async function probeAsset(ffmpeg: FFmpeg, fileName: string, signal?: AbortSignal): Promise<AssetProbe> {
	throwIfAborted(signal);
	const messages: string[] = [];
	const listener = (event: LogEvent) => messages.push(event.message);
	ffmpeg.on('log', listener);
	try {
		// Listing the streams exits with an error because no output file is given.
		await ffmpeg.exec(['-hide_banner', '-i', fileName], undefined, { signal });
	} catch {
		// A cancellation is reported instead of the exit error FFmpeg raises
		// when the worker stops. Other exit errors are ignored because the
		// stream table is already in the logs.
		throwIfAborted(signal);
	} finally {
		ffmpeg.off('log', listener);
	}
	throwIfAborted(signal);
	return parseAssetProbe(messages);
}

/** Runs an FFmpeg command, reports progress, and returns the bytes of the output file. */
export async function runFfmpegCommand(
	ffmpeg: FFmpeg,
	args: string[],
	outputFile: string,
	options: FfmpegRunOptions
): Promise<Uint8Array<ArrayBuffer>> {
	const onProgress = ({ progress }: ProgressEvent) => options.onProgress?.(Math.min(Math.max(progress, 0), 1), options.stage);
	const logTail: string[] = [];
	const onLog = (event: LogEvent) => {
		logTail.push(event.message);
		if (logTail.length > LOG_TAIL_LENGTH) logTail.shift();
	};
	ffmpeg.on('progress', onProgress);
	ffmpeg.on('log', onLog);
	let exitCode: number;
	try {
		exitCode = await runWithAbort(ffmpeg.exec(args), options.signal);
	} catch (error) {
		if (error instanceof DOMException && error.name === 'AbortError') throw error;
		// A native abort can surface as a plain value instead of an Error, so
		// the raw reason is folded into the message with the log tail.
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`FFmpeg stopped with an error. ${reason} ${logTail.slice(-logTailReportedLength()).join(' ')}`.trim());
	} finally {
		ffmpeg.off('progress', onProgress);
		ffmpeg.off('log', onLog);
	}
	throwIfAborted(options.signal);
	if (exitCode !== 0) {
		throw new Error(`FFmpeg stopped with an error. ${logTail.slice(-logTailReportedLength()).join(' ')}`.trim());
	}
	const data = (await ffmpeg.readFile(outputFile)) as Uint8Array<ArrayBuffer>;
	if (data.length === 0) throw new Error('FFmpeg produced an empty file.');
	return data;
}

/** Deletes files from the FFmpeg filesystem, ignoring the ones that are already gone. */
export async function deleteInputFiles(ffmpeg: FFmpeg, files: string[]): Promise<void> {
	for (const fileName of files) {
		await ffmpeg.deleteFile(fileName).catch(() => undefined);
	}
}

// The report uses a fraction of the tail, which rounds down, so a tail shorter
// than the fraction still leaves at least one line to report.
function logTailReportedLength(): number {
	return Math.max(1, Math.floor(LOG_TAIL_LENGTH / LOG_TAIL_REPORTED_FRACTION));
}

export function runWithAbort<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return task;
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => {
			terminateFFmpeg();
			reject(new DOMException('Export cancelled.', 'AbortError'));
		};
		// The command keeps running until the worker is torn down, so its
		// failure has to be handled here even when the signal is already
		// aborted and the command is never waited for.
		task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
		if (signal.aborted) {
			onAbort();
			return;
		}
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

function fileExtension(name: string): string {
	const match = /\.[a-z0-9]+$/i.exec(name);
	return match ? match[0].toLowerCase() : '.mp4';
}
