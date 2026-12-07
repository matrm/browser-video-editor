const MEDIA_EVENT_TIMEOUT_MS = 60_000;
const FRAME_WAIT_TIMEOUT_MS = 100;

/** Waits for a media event, rejecting if the element errors or the wait times out. */
export function waitForMediaEvent(target: HTMLMediaElement, event: string, timeoutMs = MEDIA_EVENT_TIMEOUT_MS): Promise<void> {
	return new Promise((resolve, reject) => {
		const cleanup = () => {
			clearTimeout(timer);
			target.removeEventListener(event, onEvent);
			target.removeEventListener('error', onError);
		};
		const onEvent = () => {
			cleanup();
			resolve();
		};
		const onError = () => {
			cleanup();
			reject(new Error('The video could not be loaded.'));
		};
		const timer = setTimeout(() => {
			cleanup();
			reject(new Error(`Timed out waiting for "${event}".`));
		}, timeoutMs);
		target.addEventListener(event, onEvent, { once: true });
		target.addEventListener('error', onError, { once: true });
	});
}

/**
 * Waits for the browser to present a frame for the current playback position,
 * ending the wait when the frame arrives or the wait times out.
 */
export function waitForFrame(video: HTMLVideoElement): Promise<void> {
	const requestFrame = (video as HTMLVideoElement & { requestVideoFrameCallback?: (callback: () => void) => number })
		.requestVideoFrameCallback;
	return new Promise((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(finish, FRAME_WAIT_TIMEOUT_MS);
		if (typeof requestFrame === 'function') {
			requestFrame.call(video, finish);
		} else {
			requestAnimationFrame(finish);
		}
	});
}
