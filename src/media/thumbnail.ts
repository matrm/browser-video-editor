const THUMBNAIL_WIDTH = 160;
// Browsers cap the size of a canvas, and one past the cap draws nothing, so a
// tall source is scaled inside the cap as well.
const THUMBNAIL_MAX_HEIGHT = 4096;
const THUMBNAIL_QUALITY = 0.7;

/** Time into a clip's media used for its thumbnail, in seconds. */
export const THUMBNAIL_TIME = 0.5;

// The size a thumbnail takes: the source scaled down to the thumbnail width,
// and further down when its height would pass the cap.
function thumbnailSize(width: number, height: number): { width: number; height: number } | null {
	if (width <= 0 || height <= 0) return null;
	const scale = Math.min(1, THUMBNAIL_WIDTH / width, THUMBNAIL_MAX_HEIGHT / height);
	// Both sides take the same scale, so a rounded width cannot push the height
	// past the cap the scale was chosen against.
	const thumbWidth = Math.max(1, Math.round(width * scale));
	const thumbHeight = Math.max(1, Math.round(height * scale));
	return { width: thumbWidth, height: thumbHeight };
}

/** Draws a downscaled JPEG thumbnail of a source, or returns null when it cannot. */
export function drawThumbnail(source: CanvasImageSource, width: number, height: number): string | null {
	const size = thumbnailSize(width, height);
	if (!size) return null;
	try {
		const canvas = document.createElement('canvas');
		canvas.width = size.width;
		canvas.height = size.height;
		const context = canvas.getContext('2d');
		if (!context) return null;
		context.drawImage(source, 0, 0, size.width, size.height);
		const data = canvas.toDataURL('image/jpeg', THUMBNAIL_QUALITY);
		// A canvas the browser could not back reports failure this way instead
		// of throwing, and callers read a missing thumbnail as no thumbnail.
		return data === 'data:,' ? null : data;
	} catch {
		return null;
	}
}
