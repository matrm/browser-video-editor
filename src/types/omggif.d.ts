declare module 'omggif' {
	export interface GifWriterOptions {
		loop?: number;
		palette?: number[];
		background?: number;
	}

	export interface GifFrameOptions {
		palette?: number[];
		delay?: number;
		disposal?: number;
		transparent?: number;
	}

	export class GifWriter {
		constructor(buf: Uint8Array, width: number, height: number, options?: GifWriterOptions);
		/** Writes one indexed-color frame and returns the new buffer position. */
		addFrame(
			x: number,
			y: number,
			width: number,
			height: number,
			indexedPixels: Uint8Array | number[],
			options?: GifFrameOptions
		): number;
		/** Writes the GIF trailer and returns the total byte length written. */
		end(): number;
		getOutputBuffer(): Uint8Array;
		getOutputBufferPosition(): number;
		setOutputBuffer(buffer: Uint8Array): void;
		setOutputBufferPosition(position: number): void;
	}
}
