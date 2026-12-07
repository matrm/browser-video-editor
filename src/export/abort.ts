/** Throws an AbortError when the export has already been cancelled. */
export function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}
