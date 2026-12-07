export interface WebmColor {
	primaries: number;
	transfer: number;
	matrix: number;
	range: number;
}

export interface WebmVideoTrack {
	codecId: string;
	width: number;
	height: number;
	frameRate: number;
	color?: WebmColor;
	/** AV1 carries its codec configuration here; VP9 does not need one. */
	codecPrivate?: Uint8Array;
}

export interface WebmAudioTrack {
	codecId: string;
	sampleRate: number;
	channels: number;
	codecPrivate: Uint8Array;
}

export interface WebmChunk {
	/** WebM track number; the video track is the first and the audio track the second. */
	trackNumber: number;
	timestampNs: number;
	keyframe: boolean;
	data: Uint8Array;
}

export interface WebmWriterOptions {
	video?: WebmVideoTrack;
	audio?: WebmAudioTrack;
}

const ID = {
	ebml: 0x1a45dfa3,
	ebmlVersion: 0x4286,
	ebmlReadVersion: 0x42f7,
	ebmlMaxIdLength: 0x42f2,
	ebmlMaxSizeLength: 0x42f3,
	docType: 0x4282,
	docTypeVersion: 0x4287,
	docTypeReadVersion: 0x4285,
	segment: 0x18538067,
	info: 0x1549a966,
	timecodeScale: 0x2ad7b1,
	muxingApp: 0x4d80,
	writingApp: 0x5741,
	duration: 0x4489,
	tracks: 0x1654ae6b,
	trackEntry: 0xae,
	trackNumber: 0xd7,
	trackUid: 0x73c5,
	trackType: 0x83,
	codecId: 0x86,
	codecPrivate: 0x63a2,
	defaultDuration: 0x23e383,
	video: 0xe0,
	pixelWidth: 0xb0,
	pixelHeight: 0xba,
	colour: 0x55b0,
	matrixCoefficients: 0x55b1,
	transferCharacteristics: 0x55ba,
	primaries: 0x55bb,
	range: 0x55b9,
	audio: 0xe1,
	samplingFrequency: 0xb5,
	channels: 0x9f,
	cluster: 0x1f43b675,
	timecode: 0xe7,
	simpleBlock: 0xa3,
	cues: 0x1c53bb6b,
	cuePoint: 0xbb,
	cueTime: 0xb3,
	cueTrackPositions: 0xb7,
	cueTrack: 0xf7,
	cueClusterPosition: 0xf1
} as const;

const TRACK_TYPE_VIDEO = 1;
const TRACK_TYPE_AUDIO = 2;
const TIMECODE_SCALE_NS = 1_000_000;
const CLUSTER_MAX_MS = 5_000;
const APP_NAME = 'browser-video-editor';
// Cue positions are written with a fixed width so the Cues size does not
// depend on the values it holds, which keeps the offsets a single pass.
const CUE_POSITION_BYTES = 8;

/** Writes encoded chunks into a WebM (Matroska subset) file. */
export class WebmWriter {
	#options: WebmWriterOptions;
	#chunks: WebmChunk[] = [];

	constructor(options: WebmWriterOptions) {
		if (!options.video && !options.audio) throw new Error('A WebM file needs at least one track.');
		this.#options = options;
	}

	/** Adds an encoded chunk; chunks may arrive in any order. */
	addChunk(chunk: WebmChunk): void {
		this.#chunks.push(chunk);
	}

	/** Builds the complete file. */
	finish(durationNs: number): Uint8Array<ArrayBuffer> {
		const clusters = this.#buildClusters();
		const cues = buildCues(clusters);
		const info = buildInfo(durationNs);
		const tracks = this.#buildTracks();
		const cuesSize = cues === null ? 0 : cues.byteLength;
		const dataStart = info.byteLength + tracks.byteLength + cuesSize;
		const payloads: Uint8Array[] = [info, tracks];
		if (cues !== null) payloads.push(buildCuesWithPositions(clusters, dataStart));
		for (const cluster of clusters) payloads.push(cluster.data);
		const segment = element(ID.segment, concat(payloads));
		return concat([buildHeader(), segment]);
	}

	#buildTracks(): Uint8Array {
		const entries: Uint8Array[] = [];
		if (this.#options.video) {
			const video = this.#options.video;
			const colour = video.color;
			const videoInfo = element(
				ID.video,
				concat([
					element(ID.pixelWidth, uintBytes(video.width)),
					element(ID.pixelHeight, uintBytes(video.height)),
					colour === undefined
						? new Uint8Array(0)
						: element(
								ID.colour,
								concat([
									element(ID.matrixCoefficients, uintBytes(colour.matrix)),
									element(ID.range, uintBytes(colour.range)),
									element(ID.transferCharacteristics, uintBytes(colour.transfer)),
									element(ID.primaries, uintBytes(colour.primaries))
								])
							)
				])
			);
		entries.push(
			element(
				ID.trackEntry,
				concat([
					element(ID.trackNumber, uintBytes(1)),
					element(ID.trackUid, uintBytes(1)),
					element(ID.trackType, uintBytes(TRACK_TYPE_VIDEO)),
					element(ID.defaultDuration, uintBytes(Math.round(1_000_000_000 / video.frameRate))),
					element(ID.codecId, stringBytes(video.codecId)),
					video.codecPrivate === undefined ? new Uint8Array(0) : element(ID.codecPrivate, video.codecPrivate),
					videoInfo
				])
			)
		);
		}
		if (this.#options.audio) {
			const audio = this.#options.audio;
			entries.push(
				element(
					ID.trackEntry,
					concat([
						element(ID.trackNumber, uintBytes(2)),
						element(ID.trackUid, uintBytes(2)),
						element(ID.trackType, uintBytes(TRACK_TYPE_AUDIO)),
						element(ID.codecId, stringBytes(audio.codecId)),
						element(ID.codecPrivate, audio.codecPrivate),
						element(
							ID.audio,
							concat([element(ID.samplingFrequency, floatBytes(audio.sampleRate)), element(ID.channels, uintBytes(audio.channels))])
						)
					])
				)
			);
		}
		return element(ID.tracks, concat(entries));
	}

	#buildClusters(): { timecodeMs: number; data: Uint8Array; keyframe: boolean }[] {
		const chunks = [...this.#chunks].sort((a, b) => a.timestampNs - b.timestampNs || a.trackNumber - b.trackNumber);
		const clusters: { timecodeMs: number; blocks: Uint8Array[]; keyframe: boolean }[] = [];
		let current: { timecodeMs: number; blocks: Uint8Array[]; keyframe: boolean } | null = null;
		for (const chunk of chunks) {
			const timestampMs = Math.round(chunk.timestampNs / TIMECODE_SCALE_NS);
			if (
				current === null ||
				(chunk.trackNumber === 1 && chunk.keyframe && current.blocks.length > 0) ||
				timestampMs - current.timecodeMs >= CLUSTER_MAX_MS
			) {
				current = { timecodeMs: timestampMs, blocks: [], keyframe: chunk.trackNumber === 1 && chunk.keyframe };
				clusters.push(current);
			}
			const relative = timestampMs - current.timecodeMs;
			current.blocks.push(buildSimpleBlock(chunk.trackNumber, relative, chunk.keyframe, chunk.data));
		}
		return clusters.map((cluster) => ({
			timecodeMs: cluster.timecodeMs,
			keyframe: cluster.keyframe,
			data: element(
				ID.cluster,
				concat([element(ID.timecode, uintBytes(cluster.timecodeMs)), ...cluster.blocks])
			)
		}));
	}
}

function buildHeader(): Uint8Array {
	return element(
		ID.ebml,
		concat([
			element(ID.ebmlVersion, uintBytes(1)),
			element(ID.ebmlReadVersion, uintBytes(1)),
			element(ID.ebmlMaxIdLength, uintBytes(4)),
			element(ID.ebmlMaxSizeLength, uintBytes(8)),
			element(ID.docType, stringBytes('webm')),
			element(ID.docTypeVersion, uintBytes(2)),
			element(ID.docTypeReadVersion, uintBytes(2))
		])
	);
}

function buildInfo(durationNs: number): Uint8Array {
	return element(
		ID.info,
		concat([
			element(ID.timecodeScale, uintBytes(TIMECODE_SCALE_NS)),
			element(ID.duration, floatBytes(durationNs / TIMECODE_SCALE_NS)),
			element(ID.muxingApp, stringBytes(APP_NAME)),
			element(ID.writingApp, stringBytes(APP_NAME))
		])
	);
}

function buildCues(clusters: { timecodeMs: number; data: Uint8Array; keyframe: boolean }[]): Uint8Array | null {
	const points: Uint8Array[] = [];
	clusters.forEach((cluster, index) => {
		if (!cluster.keyframe) return;
		points.push(
			element(
				ID.cuePoint,
				concat([
					element(ID.cueTime, uintBytes(cluster.timecodeMs)),
					element(
						ID.cueTrackPositions,
						concat([
							element(ID.cueTrack, uintBytes(1)),
							element(ID.cueClusterPosition, fixedBytes(index, CUE_POSITION_BYTES))
						])
					)
				])
			)
		);
	});
	if (points.length === 0) return null;
	return element(ID.cues, concat(points));
}

function buildCuesWithPositions(
	clusters: { timecodeMs: number; data: Uint8Array; keyframe: boolean }[],
	dataStart: number
): Uint8Array {
	const offsets: number[] = [];
	let offset = dataStart;
	for (const cluster of clusters) {
		offsets.push(offset);
		offset += cluster.data.byteLength;
	}
	const points: Uint8Array[] = [];
	clusters.forEach((cluster, index) => {
		if (!cluster.keyframe) return;
		points.push(
			element(
				ID.cuePoint,
				concat([
					element(ID.cueTime, uintBytes(cluster.timecodeMs)),
					element(
						ID.cueTrackPositions,
						concat([
							element(ID.cueTrack, uintBytes(1)),
							element(ID.cueClusterPosition, fixedBytes(offsets[index], CUE_POSITION_BYTES))
						])
					)
				])
			)
		);
	});
	return element(ID.cues, concat(points));
}

function buildSimpleBlock(trackNumber: number, relativeMs: number, keyframe: boolean, data: Uint8Array): Uint8Array {
	const header = new Uint8Array(4);
	// The track number is a vint, so the length marker is ORed into the byte.
	header[0] = 0x80 | trackNumber;
	new DataView(header.buffer).setInt16(1, relativeMs, false);
	header[3] = keyframe ? 0x80 : 0x00;
	return element(ID.simpleBlock, concat([header, data]));
}

function element(id: number, payload: Uint8Array): Uint8Array {
	const idBytes = uintBytes(id);
	return concat([idBytes, sizeBytes(payload.byteLength), payload]);
}

function sizeBytes(value: number): Uint8Array {
	let length = 1;
	// A size vint with all data bits set is the reserved unknown-size marker,
	// so a length-n vint carries 0 .. 2^(7n)-2 and the value moves up a byte
	// once it no longer fits.
	while (length < 8 && value > 2 ** (7 * length) - 2) length += 1;
	const bytes = new Uint8Array(length);
	let remaining = value;
	for (let index = length - 1; index >= 0; index -= 1) {
		bytes[index] = remaining & 0xff;
		remaining = Math.floor(remaining / 256);
	}
	bytes[0] |= 1 << (8 - length);
	return bytes;
}

function uintBytes(value: number): Uint8Array {
	if (value === 0) return new Uint8Array([0]);
	const bytes: number[] = [];
	let remaining = value;
	while (remaining > 0) {
		bytes.unshift(remaining & 0xff);
		remaining = Math.floor(remaining / 256);
	}
	return new Uint8Array(bytes);
}

function fixedBytes(value: number, length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	let remaining = value;
	for (let index = length - 1; index >= 0; index -= 1) {
		bytes[index] = remaining & 0xff;
		remaining = Math.floor(remaining / 256);
	}
	return bytes;
}

function floatBytes(value: number): Uint8Array {
	const bytes = new Uint8Array(8);
	new DataView(bytes.buffer).setFloat64(0, value, false);
	return bytes;
}

function stringBytes(value: string): Uint8Array {
	return new TextEncoder().encode(value);
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	let length = 0;
	for (const part of parts) length += part.byteLength;
	const output = new Uint8Array(length);
	let offset = 0;
	for (const part of parts) {
		output.set(part, offset);
		offset += part.byteLength;
	}
	return output;
}
