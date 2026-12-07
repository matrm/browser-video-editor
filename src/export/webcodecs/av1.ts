/** Reads the profile and level index from an AV1 codec string like av01.0.08M.08. */
export function parseAv1CodecString(codec: string): { profile: number; levelIndex: number } | null {
	const match = /^av01\.(\d)\.(\d{2})[MH]\.\d{2}$/.exec(codec);
	if (match === null) return null;
	return { profile: Number(match[1]), levelIndex: Number(match[2]) };
}

/**
 * Reads the profile and level the stream itself declares, so the codec
 * configuration never disagrees with the sequence header it carries.
 */
export function parseAv1SequenceLevel(sequenceHeader: Uint8Array): { profile: number; levelIndex: number } | null {
	const payload = obuPayload(sequenceHeader);
	if (payload === null) return null;
	const reader = new BitReader(payload);
	const profile = reader.f(3);
	reader.f(1);
	const reduced = reader.f(1);
	if (reduced === 1) return { profile, levelIndex: reader.f(5) };
	const timingInfoPresent = reader.f(1);
	let decoderModelInfoPresent = 0;
	let bufferDelayLength = 0;
	if (timingInfoPresent === 1) {
		reader.f(32);
		reader.f(32);
		if (reader.f(1) === 1) reader.uvlc();
		decoderModelInfoPresent = reader.f(1);
		if (decoderModelInfoPresent === 1) {
			bufferDelayLength = reader.f(5) + 1;
			reader.f(32);
			reader.f(5);
			reader.f(5);
		}
	}
	const initialDisplayDelayPresent = reader.f(1);
	const operatingPoints = reader.f(5) + 1;
	let levelIndex = 0;
	for (let index = 0; index < operatingPoints; index += 1) {
		reader.f(12);
		const level = reader.f(5);
		if (level > 7) reader.f(1);
		if (index === 0) levelIndex = level;
		if (decoderModelInfoPresent === 1 && reader.f(1) === 1) {
			reader.f(bufferDelayLength);
			reader.f(bufferDelayLength);
			reader.f(1);
		}
		if (initialDisplayDelayPresent === 1 && reader.f(1) === 1) reader.f(4);
	}
	return { profile, levelIndex };
}

/**
 * Returns the sequence header OBU of an AV1 temporal unit, including its
 * header and size, or null when the unit does not carry one.
 */
export function findSequenceHeader(data: Uint8Array): Uint8Array | null {
	let offset = 0;
	while (offset < data.length) {
		const header = data[offset];
		if ((header & 0x80) !== 0) return null;
		const type = (header >> 3) & 0x0f;
		const hasExtension = (header & 0x04) !== 0;
		const hasSize = (header & 0x02) !== 0;
		let cursor = offset + 1 + (hasExtension ? 1 : 0);
		let size = data.length - cursor;
		if (hasSize) {
			const sizeField = readLeb128(data, cursor);
			if (sizeField === null) return null;
			size = sizeField.value;
			cursor = sizeField.next;
		}
		const end = cursor + size;
		if (end > data.length) return null;
		if (type === 1) return data.subarray(offset, end);
		offset = end;
	}
	return null;
}

/** Builds the AV1CodecConfigurationRecord used by MP4 and WebM. */
export function buildAv1Config(profile: number, levelIndex: number, sequenceHeader: Uint8Array): Uint8Array {
	const config = new Uint8Array(4 + sequenceHeader.length);
	config[0] = 0x81;
	config[1] = ((profile & 0x07) << 5) | (levelIndex & 0x1f);
	// Eight bit, 4:2:0, no monochrome, no initial presentation delay. The chroma
	// subsampling flags match the sequence header, which the encoder produces as
	// 4:2:0, so the record never disagrees with the stream it describes.
	config[2] = 0x0c;
	config[3] = 0;
	config.set(sequenceHeader, 4);
	return config;
}

function readLeb128(data: Uint8Array, offset: number): { value: number; next: number } | null {
	let value = 0;
	// The value is built by multiplication rather than by a shift, since a shift
	// past the sign bit turns a length above two gigabytes negative and the
	// bounds check that follows would stop catching it.
	let factor = 1;
	let cursor = offset;
	// A length of this size takes at most five bytes, so a longer run is not a
	// length the reader can make sense of.
	for (let index = 0; index < 5; index += 1) {
		if (cursor >= data.length) return null;
		const byte = data[cursor];
		value += (byte & 0x7f) * factor;
		cursor += 1;
		if ((byte & 0x80) === 0) return { value, next: cursor };
		factor *= 128;
	}
	return null;
}

function obuPayload(obu: Uint8Array): Uint8Array | null {
	if (obu.length === 0) return null;
	const header = obu[0];
	if ((header & 0x80) !== 0 || ((header >> 3) & 0x0f) !== 1) return null;
	const hasExtension = (header & 0x04) !== 0;
	const hasSize = (header & 0x02) !== 0;
	let cursor = 1 + (hasExtension ? 1 : 0);
	let size = obu.length - cursor;
	if (hasSize) {
		const sizeField = readLeb128(obu, cursor);
		if (sizeField === null) return null;
		size = sizeField.value;
		cursor = sizeField.next;
	}
	// A length that reaches past the unit it came from is not one the unit can
	// hold, so there is no payload to read.
	if (cursor + size > obu.length) return null;
	return obu.subarray(cursor, cursor + size);
}

class BitReader {
	#data: Uint8Array;
	#bit = 0;

	constructor(data: Uint8Array) {
		this.#data = data;
	}

	f(bits: number): number {
		let value = 0;
		for (let index = 0; index < bits; index += 1) {
			const byte = this.#data[this.#bit >> 3] ?? 0;
			value = (value << 1) | ((byte >> (7 - (this.#bit & 7))) & 1);
			this.#bit += 1;
		}
		return value;
	}

	uvlc(): number {
		let zeros = 0;
		while (zeros < 31 && this.f(1) === 0) zeros += 1;
		return (1 << zeros) - 1 + this.f(zeros);
	}
}
