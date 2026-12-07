interface Mp4Box {
	type: string;
	start: number;
	size: number;
}

const CONTAINER_TYPES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd']);
const VISUAL_SAMPLE_ENTRIES = new Set(['av01', 'avc1', 'hvc1', 'hev1', 'vp09']);
const AUDIO_SAMPLE_ENTRIES = new Set(['mp4a']);
const SAMPLE_ENTRY_TYPES = new Set([...VISUAL_SAMPLE_ENTRIES, ...AUDIO_SAMPLE_ENTRIES]);

/**
 * Replaces the AV1 codec configuration in an MP4 buffer, growing the box and
 * fixing the sizes of its parents and the chunk offsets that follow it.
 */
export function replaceAv1Config(buffer: Uint8Array<ArrayBuffer>, config: Uint8Array): Uint8Array<ArrayBuffer> {
	const root = readBoxes(buffer, 0, buffer.length);
	const found = findBox(buffer, root, 'av1C', []);
	if (found === null) return buffer;
	const { box, ancestors } = found;
	const delta = config.length - (box.size - 8);
	if (delta === 0) {
		buffer.set(config, box.start + 8);
		return buffer;
	}

	const updated = new Uint8Array(buffer.length + delta);
	updated.set(buffer.subarray(0, box.start), 0);
	writeUint32(updated, box.start, 8 + config.length);
	for (let index = 0; index < 4; index += 1) updated[box.start + 4 + index] = 'av1C'.charCodeAt(index);
	updated.set(config, box.start + 8);
	updated.set(buffer.subarray(box.start + box.size), box.start + box.size + delta);
	for (const ancestor of ancestors) writeUint32(updated, ancestor.start, ancestor.size + delta);

	const offsetTables: Mp4Box[] = [];
	collectBoxes(buffer, root, ['stco', 'co64'], offsetTables);
	for (const table of offsetTables) {
		const start = table.start >= box.start + box.size ? table.start + delta : table.start;
		const count = readUint32(updated, start + 12);
		const entrySize = table.type === 'stco' ? 4 : 8;
		for (let index = 0; index < count; index += 1) {
			const entry = start + 16 + index * entrySize;
			const value = entrySize === 4 ? readUint32(updated, entry) : readUint64(updated, entry);
			if (value < box.start + box.size) continue;
			if (entrySize === 4) writeUint32(updated, entry, value + delta);
			else writeUint64(updated, entry, value + delta);
		}
	}
	return updated;
}

function findBox(buffer: Uint8Array, boxes: Mp4Box[], type: string, ancestors: Mp4Box[]): { box: Mp4Box; ancestors: Mp4Box[] } | null {
	for (const box of boxes) {
		if (box.type === type) return { box, ancestors };
		if (!hasChildren(box)) continue;
		const found = findBox(buffer, readBoxes(buffer, childStart(box), box.start + box.size), type, [...ancestors, box]);
		if (found !== null) return found;
	}
	return null;
}

function collectBoxes(buffer: Uint8Array, boxes: Mp4Box[], types: string[], found: Mp4Box[]): void {
	for (const box of boxes) {
		if (types.includes(box.type)) found.push(box);
		if (!hasChildren(box)) continue;
		collectBoxes(buffer, readBoxes(buffer, childStart(box), box.start + box.size), types, found);
	}
}

function hasChildren(box: Mp4Box): boolean {
	return CONTAINER_TYPES.has(box.type) || SAMPLE_ENTRY_TYPES.has(box.type);
}

function childStart(box: Mp4Box): number {
	// The sample description box carries a full box header and an entry count,
	// a visual sample entry carries 78 bytes of fields before its boxes and an
	// audio sample entry carries 28.
	if (box.type === 'stsd') return box.start + 8 + 8;
	if (VISUAL_SAMPLE_ENTRIES.has(box.type)) return box.start + 8 + 78;
	if (AUDIO_SAMPLE_ENTRIES.has(box.type)) return box.start + 8 + 28;
	return box.start + 8;
}

function readBoxes(buffer: Uint8Array, start: number, end: number): Mp4Box[] {
	const boxes: Mp4Box[] = [];
	let offset = start;
	while (offset + 8 <= end) {
		let size = readUint32(buffer, offset);
		const type = String.fromCharCode(buffer[offset + 4], buffer[offset + 5], buffer[offset + 6], buffer[offset + 7]);
		let header = 8;
		if (size === 1) {
			size = readUint64(buffer, offset + 8);
			header = 16;
		} else if (size === 0) {
			size = end - offset;
		}
		if (size < header || offset + size > end) break;
		boxes.push({ type, start: offset, size });
		offset += size;
	}
	return boxes;
}

function readUint32(buffer: Uint8Array, offset: number): number {
	return ((buffer[offset] << 24) | (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3]) >>> 0;
}

function readUint64(buffer: Uint8Array, offset: number): number {
	return readUint32(buffer, offset) * 0x100000000 + readUint32(buffer, offset + 4);
}

function writeUint32(buffer: Uint8Array, offset: number, value: number): void {
	buffer[offset] = (value >>> 24) & 0xff;
	buffer[offset + 1] = (value >>> 16) & 0xff;
	buffer[offset + 2] = (value >>> 8) & 0xff;
	buffer[offset + 3] = value & 0xff;
}

function writeUint64(buffer: Uint8Array, offset: number, value: number): void {
	writeUint32(buffer, offset, Math.floor(value / 0x100000000));
	writeUint32(buffer, offset + 4, value % 0x100000000);
}
