// Decimal times like 0.29 are stored a hair below their value, which a plain
// floor would round down to the previous centisecond.
const CENTISECOND_TOLERANCE = 1e-6;

function pad(value: number, length = 2): string {
	return String(value).padStart(length, '0');
}

/** Formats seconds as h:mm:ss.cc or m:ss.cc. */
export function formatTime(seconds: number): string {
	const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
	const whole = Math.floor(safe);
	// A time a hair below a whole second must not reach a hundred centiseconds,
	// which would print a third digit.
	const centiseconds = Math.min(99, Math.floor((safe - whole) * 100 + CENTISECOND_TOLERANCE));
	return `${formatClock(whole)}.${pad(centiseconds)}`;
}

/** Formats seconds as h:mm:ss or m:ss. */
export function formatClock(seconds: number): string {
	const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
	const whole = Math.floor(safe);
	const secs = whole % 60;
	const minutes = Math.floor(whole / 60) % 60;
	const hours = Math.floor(whole / 3600);
	const base = `${pad(minutes)}:${pad(secs)}`;
	return hours > 0 ? `${hours}:${base}` : base;
}

/** Formats a number for ffmpeg filter arguments without locale separators. */
export function formatSeconds(seconds: number): string {
	return seconds.toFixed(6);
}
