export function frameCount(duration: number, fps: number): number {
	return Math.max(1, Math.round(duration * fps));
}

/** Returns the delay in hundredths of a second for a frame, distributing rounding error. */
export function frameDelay(index: number, fps: number): number {
	const current = Math.round((index * 100) / fps);
	const next = Math.round(((index + 1) * 100) / fps);
	return next - current;
}

/**
 * Distributes the delays of a whole timeline on one frame grid, so the total
 * stays true no matter how many cuts the timeline has.
 */
export function frameDelays(duration: number, fps: number): number[] {
	return Array.from({ length: frameCount(duration, fps) }, (_, index) => frameDelay(index, fps));
}

/**
 * Returns the segment each timeline frame belongs to. The grid covers the whole
 * timeline, so the caller names that timeline's duration: the render loops walk
 * that many frames, and a grid sized from the segment lengths summed up can
 * round to one frame fewer. Frames past the last segment keep it, since a cut
 * leaves nothing later to draw.
 */
export function frameSegments(durations: readonly number[], fps: number, total: number): number[] {
	const count = frameCount(total, fps);
	const segments: number[] = [];
	let index = 0;
	let start = 0;
	for (let frame = 0; frame < count; frame += 1) {
		const time = frame / fps;
		while (index < durations.length - 1 && time >= start + durations[index]) {
			start += durations[index];
			index += 1;
		}
		segments.push(index);
	}
	return segments;
}

/** Returns the project time each segment starts at. */
export function segmentStartTimes(durations: readonly number[]): number[] {
	const starts: number[] = [];
	let start = 0;
	for (const duration of durations) {
		starts.push(start);
		start += duration;
	}
	return starts;
}
