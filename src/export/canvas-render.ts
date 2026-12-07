import { clipDisplayRect, cropDisplayRect, type Rect, type Size } from '../core/geometry';
import type { Asset } from '../core/types';
import { drawEffectContent, type EffectDrawOptions } from '../media/audio-waveform';
import type { ExportPlan, VideoLayer } from './export-plan';

/** Fills the whole canvas with black. */
export function fillBlack(context: CanvasRenderingContext2D, size: Size): void {
	context.fillStyle = '#000000';
	context.fillRect(0, 0, size.width, size.height);
}

/** Draws one layer's source region at its fitted, scaled and cropped place. */
export function drawLayerFrame(
	context: CanvasRenderingContext2D,
	source: CanvasImageSource,
	asset: Asset,
	layer: VideoLayer,
	plan: ExportPlan,
	target: Size
): void {
	// The whole source is fitted at the clip scale, so a transform sets the
	// layer's size and place, and the crop keeps its place inside that box, so
	// the kept content never moves.
	const sourceSize = { width: asset.width, height: asset.height };
	const frame = { width: plan.frameWidth, height: plan.frameHeight };
	const display = clipDisplayRect(sourceSize, frame, layer.scale, layer.offsetX, layer.offsetY);
	const dest = cropDisplayRect(display, sourceSize, layer.crop);
	const baseWidth = plan.crop?.width ?? plan.frameWidth;
	const baseHeight = plan.crop?.height ?? plan.frameHeight;
	const scaleX = baseWidth > 0 ? target.width / baseWidth : 1;
	const scaleY = baseHeight > 0 ? target.height / baseHeight : 1;
	const region = layer.crop;
	context.drawImage(
		source,
		region?.x ?? 0,
		region?.y ?? 0,
		region?.width ?? sourceSize.width,
		region?.height ?? sourceSize.height,
		(dest.x - (plan.crop?.x ?? 0)) * scaleX,
		(dest.y - (plan.crop?.y ?? 0)) * scaleY,
		dest.width * scaleX,
		dest.height * scaleY
	);
}

/**
 * Draws a generated effect at the place its clip occupies. The effect fills the
 * whole clip display and a crop clips the kept part without moving it, exactly
 * like a source file drawn by drawLayerFrame.
 */
export function drawEffectLayer(
	context: CanvasRenderingContext2D,
	asset: Asset,
	layer: VideoLayer,
	plan: ExportPlan,
	target: Size,
	options: EffectDrawOptions
): void {
	if (!asset.effect) return;
	// The effect draws at the project frame rather than at an asset size.
	const sourceSize = { width: plan.frameWidth, height: plan.frameHeight };
	const frame = sourceSize;
	const display = clipDisplayRect(sourceSize, frame, layer.scale, layer.offsetX, layer.offsetY);
	const dest = cropDisplayRect(display, sourceSize, layer.crop);
	const baseWidth = plan.crop?.width ?? plan.frameWidth;
	const baseHeight = plan.crop?.height ?? plan.frameHeight;
	const scaleX = baseWidth > 0 ? target.width / baseWidth : 1;
	const scaleY = baseHeight > 0 ? target.height / baseHeight : 1;
	const drawRect: Rect = {
		x: (display.x - (plan.crop?.x ?? 0)) * scaleX,
		y: (display.y - (plan.crop?.y ?? 0)) * scaleY,
		width: display.width * scaleX,
		height: display.height * scaleY
	};
	const clipRect: Rect = {
		x: (dest.x - (plan.crop?.x ?? 0)) * scaleX,
		y: (dest.y - (plan.crop?.y ?? 0)) * scaleY,
		width: dest.width * scaleX,
		height: dest.height * scaleY
	};
	if (clipRect.width <= 0 || clipRect.height <= 0) return;
	context.save();
	context.beginPath();
	context.rect(clipRect.x, clipRect.y, clipRect.width, clipRect.height);
	context.clip();
	drawEffectContent(context, asset.effect, drawRect, { ...options, color: asset.effectColor ?? options.color });
	context.restore();
}
