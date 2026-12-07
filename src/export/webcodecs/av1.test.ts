import { describe, expect, it } from 'vitest';
import { buildAv1Config, findSequenceHeader, parseAv1CodecString, parseAv1SequenceLevel } from './av1';

function sequenceHeaderObu(payload: number[]): number[] {
	// Forbidden bit 0, type 1 (sequence header), no extension, size present.
	return [0x0a, payload.length, ...payload];
}

function frameObu(payload: number[]): number[] {
	// Forbidden bit 0, type 6 (frame), no extension, size present.
	return [0x32, payload.length, ...payload];
}

describe('av1 helpers', () => {
	it('reads the profile and level index from a codec string', () => {
		expect(parseAv1CodecString('av01.0.08M.08')).toEqual({ profile: 0, levelIndex: 8 });
		expect(parseAv1CodecString('av01.2.13H.10')).toEqual({ profile: 2, levelIndex: 13 });
		expect(parseAv1CodecString('vp09.00.10.08')).toBeNull();
	});

	it('finds the sequence header in a temporal unit', () => {
		const unit = new Uint8Array([...sequenceHeaderObu([1, 2, 3]), ...frameObu([9, 9])]);
		const header = findSequenceHeader(unit);
		expect(header).not.toBeNull();
		expect(Array.from(header ?? [])).toEqual(sequenceHeaderObu([1, 2, 3]));
	});

	it('returns null when the unit has no sequence header', () => {
		expect(findSequenceHeader(new Uint8Array(frameObu([9, 9])))).toBeNull();
	});

	it('rejects an obu length that does not fit', () => {
		// A length of five bytes that reaches far past the data it came from is
		// not one the unit can hold, so it carries no sequence header and its
		// header cannot be read either.
		const unit = new Uint8Array([0x0a, 0x80, 0x80, 0x80, 0x80, 0x7f, 0x00]);
		expect(findSequenceHeader(unit)).toBeNull();
		expect(parseAv1SequenceLevel(unit)).toBeNull();
	});

	it('reads the level the sequence header declares', () => {
		// Captured from Chrome's AV1 encoder.
		const header = new Uint8Array([0x0a, 0x0c, 0x00, 0x00, 0x00, 0x42, 0x1e, 0x7f, 0xdf, 0xc0, 0x02, 0x19, 0x80, 0x40]);
		expect(parseAv1SequenceLevel(header)).toEqual({ profile: 0, levelIndex: 8 });
	});

	it('reads a reduced still picture header', () => {
		// A still picture with a reduced header.
		const header = new Uint8Array([0x0a, 0x02, 0x1a, 0x00]);
		expect(parseAv1SequenceLevel(header)).toEqual({ profile: 0, levelIndex: 8 });
	});

	it('builds the codec configuration record around the sequence header', () => {
		const header = new Uint8Array(sequenceHeaderObu([4, 5]));
		const config = buildAv1Config(0, 8, header);
		// The second byte holds the profile and level; the third holds the tier,
		// bit depth, and 4:2:0 chroma flags.
		expect(Array.from(config.subarray(0, 4))).toEqual([0x81, 0x08, 0x0c, 0x00]);
		expect(Array.from(config.subarray(4))).toEqual(Array.from(header));
	});
});
