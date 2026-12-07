import { formatSeconds } from '../core/time';
import type { Asset } from '../core/types';
import { animatedImageFor } from '../media/animated-image';
import { throwIfAborted } from './abort';
import { hasWebpAnimation, isApngFile, isAvifFile, isGifFile, isPngFile, isWebpFile } from '../media/media';

export interface RasterizedInputFile {
	name: string;
	data: Uint8Array<ArrayBuffer>;
}

/** Files the export writes into the FFmpeg filesystem in place of an image it draws in the browser. */
export interface RasterizedInput {
	/** The files, in the order FFmpeg reads them. */
	files: RasterizedInputFile[];
	/** The file the filter graph opens: the drawn image or its frame list. */
	entry: string;
	/** True when the entry is a frame list, which FFmpeg reads as a sequence. */
	sequence: boolean;
}

/** True for image assets the export has to draw in the browser before FFmpeg reads them. */
export async function needsRasterizedInput(asset: Asset): Promise<boolean> {
	if (asset.kind !== 'image') return false;
	// FFmpeg's own decoder refuses avif images without a hardware accelerator
	// and skips the frames of an animated webp, so the browser, which already
	// showed the image, draws them instead. Animated gif and apng files use the
	// browser's clamped timing and looping, while FFmpeg's demuxers use the raw
	// file timing, so the decoded frames are drawn too. A gif or apng the
	// browser did not decode as an animation keeps its original demuxer path,
	// which can still animate it even when the decoded frames are unavailable.
	if (asset.animated === true && isGifFile(asset.file)) return true;
	if (asset.animated === true && isPngFile(asset.file) && (await isApngFile(asset.file))) return true;
	if (isAvifFile(asset.file)) return true;
	return isWebpFile(asset.file) && (await hasWebpAnimation(asset.file));
}

/**
 * Builds a concat list that shows each frame for the length of its time slot.
 * The last frame is listed a second time so the demuxer reads its duration as
 * well, which the format otherwise drops.
 */
export function frameSequenceScript(frameNames: readonly string[], starts: readonly number[], duration: number): string {
	const lines = ['ffconcat version 1.0'];
	starts.forEach((start, index) => {
		const end = index + 1 < starts.length ? starts[index + 1] : duration;
		lines.push(`file ${frameNames[index]}`, `duration ${formatSeconds(end - start)}`);
	});
	lines.push(`file ${frameNames[frameNames.length - 1]}`);
	return lines.join('\n');
}

/**
 * Draws an image in the browser and returns png files FFmpeg can read in its
 * place: a frame list holding the animation's frames with their timing for an
 * animation, and a single png for a still.
 */
export async function rasterizeImageInput(asset: Asset, baseName: string, signal?: AbortSignal): Promise<RasterizedInput> {
	try {
		throwIfAborted(signal);
		// The animation is decoded for the preview already, so the same frames
		// are drawn again here rather than a second decode running.
		const animation = asset.animated === true ? await animatedImageFor(asset) : null;
		if (animation) {
			const starts = animation.frameStarts;
			const frameNames = starts.map((_, index) => `${baseName}-${index}.png`);
			const files: RasterizedInputFile[] = [];
			for (const [index, frameName] of frameNames.entries()) {
				throwIfAborted(signal);
				const frame = animation.frameAt(starts[index]);
				if (!frame) throw new Error('The frame could not be drawn for export.');
				files.push({ name: frameName, data: await encodePng(frame, asset.width, asset.height, signal) });
			}
			const listName = `${baseName}.txt`;
			files.push({ name: listName, data: encodeText(frameSequenceScript(frameNames, starts, animation.duration)) });
			return { files, entry: listName, sequence: true };
		}
		const image = await createImageBitmap(asset.file);
		try {
			throwIfAborted(signal);
			const name = `${baseName}.png`;
			return { files: [{ name, data: await encodePng(image, asset.width, asset.height, signal) }], entry: name, sequence: false };
		} finally {
			image.close();
		}
	} catch {
		throwIfAborted(signal);
		throw new Error('The image could not be prepared for export.');
	}
}

// Draws a source at its full size and encodes it as a png.
async function encodePng(
	source: CanvasImageSource,
	width: number,
	height: number,
	signal?: AbortSignal
): Promise<Uint8Array<ArrayBuffer>> {
	throwIfAborted(signal);
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('The image could not be drawn for export.');
	context.drawImage(source, 0, 0, width, height);
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
	throwIfAborted(signal);
	if (!blob) throw new Error('The image could not be encoded for export.');
	return new Uint8Array(await blob.arrayBuffer());
}

function encodeText(text: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(text);
}
