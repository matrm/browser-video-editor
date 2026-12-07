export const DEFAULT_SOLID_COLOR = '#000000';
export const DEFAULT_WAVEFORM_COLOR = '#ffffff';

const HEX_COLOR = /^#?([0-9a-f]{6})$/i;

/** Parses a #rrggbb or rrggbb value, returning lowercase, or null when invalid. */
export function parseHexColor(value: string | null | undefined): string | null {
	const match = value?.trim().match(HEX_COLOR);
	return match ? `#${match[1].toLowerCase()}` : null;
}

/** Returns a lowercase #rrggbb color, falling back when the value is not one. */
export function normalizeHexColor(value: string | undefined, fallback = DEFAULT_SOLID_COLOR): string {
	return parseHexColor(value) ?? fallback;
}
