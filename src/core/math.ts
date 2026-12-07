export function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}

/** Rounds down to the nearest even integer, with a positive minimum. */
export function toEven(value: number): number {
	return Math.max(2, Math.floor(value / 2) * 2);
}
