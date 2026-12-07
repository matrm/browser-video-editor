import { GIF_ALPHA_THRESHOLD } from '../constants';
import { FrameEncoder, type EncodedGifFrame } from './encoder';
import { accumulatePalette, createPaletteAccumulator, paletteFromAccumulator, type PaletteAccumulator } from './quantize';

interface InitMessage {
	type: 'init';
	width: number;
	height: number;
	colors: number;
	dither: boolean;
	transparentBackground: boolean;
}

interface SampleMessage {
	type: 'sample';
	pixels: ArrayBuffer;
}

interface StartMessage {
	type: 'start';
}

interface FrameMessage {
	type: 'frame';
	pixels: ArrayBuffer;
	delay: number;
}

interface FlushMessage {
	type: 'flush';
}

type EncoderMessage = InitMessage | SampleMessage | StartMessage | FrameMessage | FlushMessage;

const scope = self as unknown as {
	onmessage: ((event: MessageEvent<EncoderMessage>) => void) | null;
	postMessage(message: unknown, transfer?: Transferable[]): void;
};

let width = 0;
let height = 0;
let colors = 0;
let dither = false;
let transparentBackground = false;
let accumulator: PaletteAccumulator | null = null;
let encoder: FrameEncoder | null = null;

scope.onmessage = (event) => {
	try {
		handle(event.data);
	} catch (error) {
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) });
	}
};

function handle(message: EncoderMessage): void {
	switch (message.type) {
		case 'init':
			width = message.width;
			height = message.height;
			colors = message.colors;
			dither = message.dither;
			transparentBackground = message.transparentBackground;
			accumulator = createPaletteAccumulator();
			break;
		case 'sample':
			accumulatePalette(requireAccumulator(), new Uint8ClampedArray(message.pixels), {
				alphaThreshold: transparentBackground ? GIF_ALPHA_THRESHOLD : undefined
			});
			break;
		case 'start': {
			const globalPalette = paletteFromAccumulator(requireAccumulator(), { maxColors: colors, transparent: true });
			accumulator = null;
			encoder = new FrameEncoder({ width, height, colors, dither, transparentBackground, globalPalette });
			scope.postMessage({ type: 'ready', palette: globalPalette });
			break;
		}
		case 'frame': {
			const frame = requireEncoder().push(new Uint8ClampedArray(message.pixels), message.delay);
			postFrame('frame', frame);
			break;
		}
		case 'flush':
			postFrame('flushed', requireEncoder().flush());
			break;
	}
}

function postFrame(type: 'frame' | 'flushed', frame: EncodedGifFrame | null): void {
	scope.postMessage({ type, frame }, frame === null ? [] : [frame.indexedPixels.buffer]);
}

function requireAccumulator(): PaletteAccumulator {
	if (accumulator === null) throw new Error('The GIF encoder received frames before it was initialized.');
	return accumulator;
}

function requireEncoder(): FrameEncoder {
	if (encoder === null) throw new Error('The GIF encoder received frames before its palette was built.');
	return encoder;
}
