import { describe, expect, it } from 'vitest';
import { replaceAv1Config } from './box-patch';

function box(type: string, payload: ArrayLike<number>): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(8 + payload.length);
	new DataView(bytes.buffer).setUint32(0, bytes.length, false);
	for (let index = 0; index < 4; index += 1) bytes[4 + index] = type.charCodeAt(index);
	bytes.set(payload as ArrayLike<number>, 8);
	return bytes;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	let length = 0;
	for (const part of parts) length += part.length;
	const output = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		output.set(part, offset);
		offset += part.length;
	}
	return output;
}

function buildFile(): Uint8Array<ArrayBuffer> {
	const av1c = box('av1C', [0x81, 0, 0, 0]);
	const colr = box('colr', [0x6e, 0x63, 0x6c, 0x78, 0, 1, 0, 13, 0, 1, 0]);
	const av01 = box('av01', [...new Uint8Array(78), ...av1c, ...colr]);
	const stsd = box('stsd', [0, 0, 0, 0, 0, 0, 0, 1, ...av01]);
	const stcoPayload = new Uint8Array(8 + 8);
	new DataView(stcoPayload.buffer).setUint32(4, 2, false);
	const stco = box('stco', stcoPayload);
	const stbl = box('stbl', concat([stsd, stco]));
	const minf = box('minf', stbl);
	const mdia = box('mdia', minf);
	const trak = box('trak', mdia);
	const moov = box('moov', trak);
	const mdat = box('mdat', [1, 2, 3, 4, 5, 6, 7, 8]);
	const file = concat([box('ftyp', [0x69, 0x73, 0x6f, 0x6d]), moov, mdat]);
	// Point the chunk offsets at the samples inside mdat.
	const mdatStart = file.length - mdat.length;
	const stcoType = indexOf(file, 'stco');
	const view = new DataView(file.buffer);
	view.setUint32(stcoType + 12, mdatStart + 8, false);
	view.setUint32(stcoType + 16, mdatStart + 12, false);
	return file;
}

function indexOf(buffer: Uint8Array, text: string): number {
	const needle = [...text].map((character) => character.charCodeAt(0));
	for (let index = 0; index + needle.length <= buffer.length; index += 1) {
		let match = true;
		for (let offset = 0; offset < needle.length; offset += 1) {
			if (buffer[index + offset] !== needle[offset]) {
				match = false;
				break;
			}
		}
		if (match) return index;
	}
	throw new Error(`missing ${text}`);
}

function readUint32(buffer: Uint8Array, offset: number): number {
	return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength).getUint32(offset, false);
}

describe('mp4 av1 config patch', () => {
	it('grows the av1C box and shifts the sizes and chunk offsets that follow', () => {
		const original = buildFile();
		const config = new Uint8Array([0x81, 0x08, 0, 0, 0x0a, 3, 1, 2, 3]);
		const patched = replaceAv1Config(original, config);
		expect(patched.length).toBe(original.length + 5);

		const av1c = indexOf(patched, 'av1C');
		expect(Array.from(patched.subarray(av1c + 4, av1c + 4 + config.length))).toEqual(Array.from(config));

		const moov = indexOf(patched, 'moov');
		expect(readUint32(patched, moov - 4)).toBe(readUint32(original, moov - 4) + 5);
		const stbl = indexOf(patched, 'stbl');
		expect(readUint32(patched, stbl - 4)).toBe(readUint32(original, stbl - 4) + 5);

		const stco = indexOf(patched, 'stco');
		const first = readUint32(patched, stco + 12);
		const second = readUint32(patched, stco + 16);
		expect(first).toBe(readUint32(original, indexOf(original, 'stco') + 12) + 5);
		expect(second).toBe(first + 4);
		expect(Array.from(patched.subarray(first, first + 4))).toEqual([1, 2, 3, 4]);
		expect(Array.from(patched.subarray(second, second + 4))).toEqual([5, 6, 7, 8]);
	});

	it('overwrites in place when the configuration keeps the same size', () => {
		const original = buildFile();
		const config = new Uint8Array([0x81, 0x08, 0x01, 0x02]);
		const patched = replaceAv1Config(original, config);
		expect(patched.length).toBe(original.length);
		const av1c = indexOf(patched, 'av1C');
		expect(Array.from(patched.subarray(av1c + 4, av1c + 8))).toEqual(Array.from(config));
	});
});
