import { describe, expect, it } from 'vitest';
import { WebmWriter, type WebmChunk } from './webm-writer';

const ID = {
	ebml: 0x1a45dfa3,
	docType: 0x4282,
	segment: 0x18538067,
	info: 0x1549a966,
	timecodeScale: 0x2ad7b1,
	muxingApp: 0x4d80,
	writingApp: 0x5741,
	duration: 0x4489,
	tracks: 0x1654ae6b,
	trackEntry: 0xae,
	trackNumber: 0xd7,
	trackType: 0x83,
	codecId: 0x86,
	codecPrivate: 0x63a2,
	defaultDuration: 0x23e383,
	video: 0xe0,
	pixelWidth: 0xb0,
	pixelHeight: 0xba,
	colour: 0x55b0,
	matrixCoefficients: 0x55b1,
	range: 0x55b9,
	transferCharacteristics: 0x55ba,
	primaries: 0x55bb,
	audio: 0xe1,
	channels: 0x9f,
	cluster: 0x1f43b675,
	timecode: 0xe7,
	simpleBlock: 0xa3,
	cues: 0x1c53bb6b,
	cuePoint: 0xbb,
	cueTime: 0xb3,
	cueClusterPosition: 0xf1
} as const;

const CONTAINER_IDS = new Set<number>([
	ID.ebml,
	ID.segment,
	ID.info,
	ID.tracks,
	ID.trackEntry,
	ID.video,
	ID.colour,
	ID.audio,
	ID.cluster,
	ID.cues,
	ID.cuePoint,
	0xb7
]);

interface Node {
	id: number;
	payload: Uint8Array;
	children: Node[];
}

function readId(bytes: Uint8Array, offset: number): { id: number; length: number } {
	const first = bytes[offset];
	let length = 1;
	while (length <= 4 && (first & (1 << (8 - length))) === 0) length += 1;
	let id = 0;
	for (let index = 0; index < length; index += 1) id = id * 256 + bytes[offset + index];
	return { id, length };
}

function readSize(bytes: Uint8Array, offset: number): { size: number; length: number } {
	const first = bytes[offset];
	let length = 1;
	while (length <= 8 && (first & (1 << (8 - length))) === 0) length += 1;
	let size = first & ((1 << (8 - length)) - 1);
	for (let index = 1; index < length; index += 1) size = size * 256 + bytes[offset + index];
	return { size, length };
}

// The width a finished file writes the SimpleBlock's size field in, which shows
// whether the element size is in its shortest form.
function simpleBlockSizeWidths(bytes: Uint8Array, payloadLength: number): number[] {
	const widths: number[] = [];
	for (let offset = 0; offset + 2 <= bytes.length; offset += 1) {
		const id = readId(bytes, offset);
		if (id.id !== ID.simpleBlock) continue;
		offset += id.length - 1;
		const size = readSize(bytes, offset + 1);
		if (size.size !== payloadLength) continue;
		widths.push(size.length);
		offset += size.length + size.size;
	}
	return widths;
}

function parse(bytes: Uint8Array, start: number, end: number): Node[] {
	const nodes: Node[] = [];
	let offset = start;
	while (offset < end) {
		const id = readId(bytes, offset);
		const size = readSize(bytes, offset + id.length);
		const dataStart = offset + id.length + size.length;
		const dataEnd = dataStart + size.size;
		const payload = bytes.subarray(dataStart, dataEnd);
		nodes.push({
			id: id.id,
			payload,
			children: CONTAINER_IDS.has(id.id) ? parse(bytes, dataStart, dataEnd) : []
		});
		offset = dataEnd;
	}
	return nodes;
}

function find(nodes: Node[], id: number): Node[] {
	return nodes.filter((node) => node.id === id);
}

function first(nodes: Node[], id: number): Node {
	const matches = find(nodes, id);
	if (matches.length === 0) throw new Error(`missing element ${id.toString(16)}`);
	return matches[0];
}

function uint(node: Node, id: number): number {
	const payload = first(node.children, id).payload;
	let value = 0;
	for (const byte of payload) value = value * 256 + byte;
	return value;
}

function text(node: Node, id: number): string {
	return new TextDecoder().decode(first(node.children, id).payload);
}

function float(node: Node, id: number): number {
	const payload = first(node.children, id).payload;
	return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getFloat64(0, false);
}

function chunk(trackNumber: number, timestampNs: number, keyframe: boolean, data: string): WebmChunk {
	return { trackNumber, timestampNs, keyframe, data: new TextEncoder().encode(data) };
}

describe('webm writer', () => {
	it('writes a webm header and the declared tracks', () => {
		const writer = new WebmWriter({
			video: { codecId: 'V_AV1', width: 320, height: 240, frameRate: 30, codecPrivate: new Uint8Array([7, 8]) },
			audio: { codecId: 'A_OPUS', sampleRate: 48000, channels: 2, codecPrivate: new Uint8Array([1, 2, 3]) }
		});
		writer.addChunk(chunk(1, 0, true, 'video'));
		const bytes = writer.finish(1_000_000_000);
		const root = parse(bytes, 0, bytes.length);
		expect(text(first(root, ID.ebml), ID.docType)).toBe('webm');
		const segment = first(root, ID.segment);
		expect(float(first(segment.children, ID.info), ID.duration)).toBeCloseTo(1000, 3);
		const entries = find(first(segment.children, ID.tracks).children, ID.trackEntry);
		expect(entries).toHaveLength(2);
		expect(uint(entries[0], ID.trackNumber)).toBe(1);
		expect(text(entries[0], ID.codecId)).toBe('V_AV1');
		expect(first(entries[0].children, ID.codecPrivate).payload).toEqual(new Uint8Array([7, 8]));
		expect(uint(first(entries[0].children, ID.video), ID.pixelWidth)).toBe(320);
		expect(uint(first(entries[0].children, ID.video), ID.pixelHeight)).toBe(240);
		expect(uint(entries[1], ID.trackNumber)).toBe(2);
		expect(text(entries[1], ID.codecId)).toBe('A_OPUS');
		expect(uint(first(entries[1].children, ID.audio), ID.channels)).toBe(2);
		expect(first(entries[1].children, ID.codecPrivate).payload).toEqual(new Uint8Array([1, 2, 3]));
	});

	it('starts a new cluster at each video keyframe and keeps relative timestamps', () => {
		const writer = new WebmWriter({ video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30 } });
		writer.addChunk(chunk(1, 0, true, 'a'));
		writer.addChunk(chunk(1, 33_000_000, false, 'b'));
		writer.addChunk(chunk(1, 66_000_000, true, 'c'));
		writer.addChunk(chunk(1, 99_000_000, false, 'd'));
		const bytes = writer.finish(132_000_000);
		const root = parse(bytes, 0, bytes.length);
		const clusters = find(first(root, ID.segment).children, ID.cluster);
		expect(clusters).toHaveLength(2);
		expect(uint(clusters[0], ID.timecode)).toBe(0);
		expect(uint(clusters[1], ID.timecode)).toBe(66);
		const blocks = find(clusters[0].children, ID.simpleBlock);
		expect(blocks).toHaveLength(2);
		const second = blocks[1].payload;
		expect(second[0]).toBe(0x81);
		expect(new DataView(second.buffer, second.byteOffset, second.byteLength).getInt16(1, false)).toBe(33);
		expect(second[3]).toBe(0x00);
		expect(blocks[0].payload[3]).toBe(0x80);
	});

	it('writes cues that point at the keyframe clusters', () => {
		const writer = new WebmWriter({ video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30 } });
		writer.addChunk(chunk(1, 0, true, 'a'));
		writer.addChunk(chunk(1, 66_000_000, true, 'b'));
		const bytes = writer.finish(132_000_000);
		const root = parse(bytes, 0, bytes.length);
		const cues = first(first(root, ID.segment).children, ID.cues);
		const points = find(cues.children, ID.cuePoint);
		expect(points).toHaveLength(2);
		expect(uint(points[0], ID.cueTime)).toBe(0);
		expect(uint(points[1], ID.cueTime)).toBe(66);
		const positions = points.map((point) => uint(first(point.children, 0xb7), ID.cueClusterPosition));
		expect(positions[0]).toBeGreaterThan(0);
		expect(positions[1]).toBeGreaterThan(positions[0]);
	});

	it('writes the video track entry children in schema order', () => {
		// Matroska lists DefaultDuration before CodecID, so a strict validator
		// rejects the entry when the codec private data sits between the two.
		const writer = new WebmWriter({ video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30, codecPrivate: new Uint8Array([1]) } });
		writer.addChunk(chunk(1, 0, true, 'a'));
		const bytes = writer.finish(132_000_000);
		const root = parse(bytes, 0, bytes.length);
		const tracks = first(first(root, ID.segment).children, ID.tracks);
		const entry = first(tracks.children, ID.trackEntry);
		const order = entry.children.map((child) => child.id);
		expect(order.indexOf(ID.defaultDuration)).toBeGreaterThanOrEqual(0);
		expect(order.indexOf(ID.defaultDuration)).toBeLessThan(order.indexOf(ID.codecId));
		expect(order.indexOf(ID.codecId)).toBeLessThan(order.indexOf(ID.codecPrivate));
		expect(order.indexOf(ID.codecPrivate)).toBeLessThan(order.indexOf(ID.video));
	});

	it('writes the info and colour children in schema order', () => {
		const writer = new WebmWriter({
			video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30, color: { primaries: 1, transfer: 1, matrix: 1, range: 1 } }
		});
		writer.addChunk(chunk(1, 0, true, 'a'));
		const bytes = writer.finish(132_000_000);
		const root = parse(bytes, 0, bytes.length);
		const segment = first(root, ID.segment);

		// Matroska lists Duration before MuxingApp and WritingApp.
		const info = first(segment.children, ID.info);
		const infoOrder = info.children.map((child) => child.id);
		expect(infoOrder.indexOf(ID.timecodeScale)).toBeLessThan(infoOrder.indexOf(ID.duration));
		expect(infoOrder.indexOf(ID.duration)).toBeLessThan(infoOrder.indexOf(ID.muxingApp));
		expect(infoOrder.indexOf(ID.muxingApp)).toBeLessThan(infoOrder.indexOf(ID.writingApp));

		// Matroska lists Range before TransferCharacteristics and Primaries.
		const tracks = first(segment.children, ID.tracks);
		const entry = first(tracks.children, ID.trackEntry);
		const colour = first(first(entry.children, ID.video).children, ID.colour);
		expect(colour.children.map((child) => child.id)).toEqual([
			ID.matrixCoefficients,
			ID.range,
			ID.transferCharacteristics,
			ID.primaries
		]);
	});

	it('interleaves audio and video chunks by timestamp', () => {
		const writer = new WebmWriter({
			video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30 },
			audio: { codecId: 'A_OPUS', sampleRate: 48000, channels: 2, codecPrivate: new Uint8Array([0]) }
		});
		writer.addChunk(chunk(2, 20_000_000, true, 'a1'));
		writer.addChunk(chunk(1, 0, true, 'v0'));
		writer.addChunk(chunk(2, 0, true, 'a0'));
		const bytes = writer.finish(40_000_000);
		const root = parse(bytes, 0, bytes.length);
		const cluster = first(first(root, ID.segment).children, ID.cluster);
		const blocks = find(cluster.children, ID.simpleBlock);
		expect(blocks.map((block) => block.payload[0])).toEqual([0x81, 0x82, 0x82]);
	});

	it('writes element sizes in the shortest form the value needs', () => {
		// All data bits set in a size vint is the reserved unknown-size marker,
		// so a length-n vint carries 0 .. 2^(7n)-2. A payload of exactly 127
		// bytes therefore needs two bytes, as does 16383 three.
		const payloads = [126, 127, 128, 16382, 16383, 16384];
		const widths = payloads.map((payload) => {
			const writer = new WebmWriter({ video: { codecId: 'V_VP9', width: 64, height: 64, frameRate: 30 } });
			// The SimpleBlock carries a four byte header of its own, so the data
			// is sized to make the payload land on the value under test.
			writer.addChunk({ trackNumber: 1, timestampNs: 0, keyframe: true, data: new Uint8Array(payload - 4) });
			const bytes = writer.finish(40_000_000);
			const found = simpleBlockSizeWidths(bytes, payload);
			expect(found).toHaveLength(1);
			return found[0];
		});
		expect(widths).toEqual([1, 2, 2, 2, 3, 3]);
	});
});
