import { DEFAULT_EXPORT_FPS } from '../core/constants';
import { clampCrop, isFullFrame, toEvenCrop, toEvenOutput } from '../core/crop';
import { actualSizeScale, clipDisplayRect, containRect, cropDisplayRect, cropScaledRegion, fitScaledRect, type Rect, type Size } from '../core/geometry';
import { clamp } from '../core/math';
import { clipEnd, type ClipTransform } from '../core/project';
import {
	hasClips,
	projectTimeToSource,
	sourceTimeToProject,
	timelineStart,
	videoPlacementAt,
	videoPlacementsAt,
	type ClipPlacement
} from '../core/selectors';
import { formatTime } from '../core/time';
import type { Asset, Clip, CropRect } from '../core/types';
import { animatedImageFor, type AnimatedImage } from '../media/animated-image';
import { drawEffectContent, loadAudioSamples, timelineAudioClips, type DecodedAudio, type TimelineAudioClip } from '../media/audio-waveform';
import { waitForMediaEvent } from '../media/media-events';
import { AudioMixer } from './audio-mixer';
import { EDGE_PREVIEW_EPSILON, PAUSED_SEEK_EPSILON, SEEK_EPSILON, SNAP_PIXELS } from './constants';
import { CropOverlay, type CropSnap } from './crop-overlay';
import { requireElement } from './dom';
import { createIcon } from './icons';
import type { ChangeType, EditMode, EditorStore } from './store';

const SEEK_END_MARGIN = 0.001;
const SOURCE_AUDIO_FRAME = { width: 16, height: 9 };
// How far past the stage edge the pointer has to move to reach the full
// auto-zoom distance, and how much the view grows there, as a share of the
// frame size. The pointer's position sets the target, so holding it still
// stops the view instead of zooming the project away.
const AUTO_ZOOM_RAMP_PIXELS = 160;
const AUTO_ZOOM_DISTANCE = 0.4;
// How quickly the view eases toward that target, per second.
const AUTO_ZOOM_EASE = 12;
// The view search keeps the edit box inside the stage. The box may poke out by
// the tolerance without zooming, so small drags do not move the view back and
// forth.
const AUTO_ZOOM_STEP = 0.01;
const AUTO_ZOOM_MAX = 100;
const AUTO_ZOOM_TOLERANCE = 4;
// Scroll wheel zoom on the stage, applied on top of whatever the current edit
// mode fits, so the user can always zoom in or out and pan to a spot.
const VIEW_ZOOM_RATE = 0.0015;
const VIEW_ZOOM_MIN = 0.1;
const VIEW_ZOOM_MAX = 20;
// Browsers report line based wheel deltas without the line height, so this
// stands in for it when converting to the pixels the zoom rate expects.
const WHEEL_LINE_PIXELS = 16;
// WheelEvent.deltaMode's line and page values, fixed by the DOM spec. They are
// named here because the conversion also runs where no WheelEvent exists.
const WHEEL_DELTA_MODE_LINE = 1;
const WHEEL_DELTA_MODE_PAGE = 2;
// The clear space the view leaves under the pill that ends an edit session, so
// its buttons never cover an edit box handle.
const PILL_CLEARANCE = 6;
// The preview does not know the export frame rate, so the live waveform uses
// the default rate's frame window.
const WAVEFORM_WINDOW_SECONDS = 1 / DEFAULT_EXPORT_FPS;

export interface PreviewOptions {
	onRequestAdd: () => void;
}

/** Maps a pointer position on a seek bar to a media time in seconds. */
export function scrubTime(clientX: number, rect: { left: number; width: number }, duration: number): number {
	if (rect.width <= 0 || duration <= 0) return 0;
	return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
}

/**
 * Converts a wheel event's vertical delta to pixels, however the browser
 * reports it. Pixel deltas pass through, lines use a typical line height, and
 * pages use the height of the area being scrolled.
 */
export function wheelDeltaPixels(deltaY: number, deltaMode: number, pageHeight: number): number {
	if (deltaMode === WHEEL_DELTA_MODE_LINE) return deltaY * WHEEL_LINE_PIXELS;
	if (deltaMode === WHEEL_DELTA_MODE_PAGE) return deltaY * pageHeight;
	return deltaY;
}

/**
 * Returns the transform that draws a source region at a box, both in frame
 * coordinates. The region sits where its crop puts it inside the whole source
 * fitted to the frame, so scaling the box scales what is on screen rather than
 * the source behind it, and the box is returned exactly where it was dragged.
 * Passing the box of a transform back returns that same transform.
 */
export function clipTransformForCrop(source: Size, crop: CropRect | null, box: Rect, frame: Size): ClipTransform {
	const region = crop ?? { x: 0, y: 0, width: source.width, height: source.height };
	// The whole source fitted to the frame, and the region at its place in it.
	const display = fitScaledRect(source, frame, 1);
	const drawnWidth = (region.width / source.width) * display.width;
	const scale = drawnWidth > 0 ? box.width / drawnWidth : 1;
	// Placing the region means moving the source, so the shift is measured from
	// the source's own center, not the region's.
	const shiftX = (offset: number) => offset - frame.width / 2 + (0.5 - region.x / source.width) * display.width * scale;
	const shiftY = (offset: number) => offset - frame.height / 2 + (0.5 - region.y / source.height) * display.height * scale;
	return { scale, offsetX: shiftX(box.x), offsetY: shiftY(box.y) };
}

/** Returns the area an edit session shows: the base grown by margins, as a share of the frame. */
export function viewArea(base: CropRect, frame: Size, zoom: number): CropRect {
	const marginX = frame.width * zoom;
	const marginY = frame.height * zoom;
	return { x: base.x - marginX, y: base.y - marginY, width: base.width + marginX * 2, height: base.height + marginY * 2 };
}

/**
 * Returns where an area is drawn on the stage: fitted into the stage with the
 * top inset left out, then scaled and panned by the user's wheel view. The area
 * is only ever shown through this container, so anything the view has to keep
 * reachable has to fit inside it.
 */
export function viewContainer(
	area: CropRect,
	stage: Size,
	userZoom: number,
	panX: number,
	panY: number,
	insetY = 0
): CropRect {
	const usable = { width: stage.width, height: Math.max(0, stage.height - insetY) };
	const fit = containRect(area, usable);
	const width = fit.width * userZoom;
	const height = fit.height * userZoom;
	return {
		x: (stage.width - width) / 2 + panX,
		y: insetY + (usable.height - height) / 2 + panY,
		width,
		height
	};
}

/**
 * Returns where the output indicator is drawn, in screen pixels measured from
 * the shown area's corner. The indicator is a border a pixel wide, so its rect is
 * rounded: a fit that does not land on whole pixels would otherwise smear the
 * line across two rows and thin it out.
 */
export function indicatorRect(outline: CropRect, area: CropRect, scale: number): Rect {
	return {
		x: Math.round((outline.x - area.x) * scale),
		y: Math.round((outline.y - area.y) * scale),
		width: Math.round(outline.width * scale),
		height: Math.round(outline.height * scale)
	};
}

/**
 * Returns the part of the container the stage shows. A wheel zoom scales the
 * container without moving the area, and a wheel pan moves both without moving
 * the area, so either one can push a box off the stage edge where it is cut off
 * rather than at the container.
 */
export function viewWindow(container: Rect, stage: Size): Rect {
	const left = Math.max(0, container.x);
	const top = Math.max(0, container.y);
	const right = Math.min(stage.width, container.x + container.width);
	const bottom = Math.min(stage.height, container.y + container.height);
	return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/**
 * True while a box stays inside the part of the drawn area the stage shows, up
 * to the margin in screen pixels. A negative margin lets the box reach a little
 * past the edge so its handles stay grabbable.
 */
export function boxFitsView(
	box: CropRect,
	base: CropRect,
	frame: Size,
	stage: Size,
	userZoom: number,
	panX: number,
	panY: number,
	zoom: number,
	margin: number
): boolean {
	const area = viewArea(base, frame, zoom);
	const container = viewContainer(area, stage, userZoom, panX, panY);
	const window = viewWindow(container, stage);
	const scale = area.width > 0 ? container.width / area.width : 1;
	const left = container.x + (box.x - area.x) * scale;
	const top = container.y + (box.y - area.y) * scale;
	return (
		left >= window.x + margin &&
		top >= window.y + margin &&
		left + box.width * scale <= window.x + window.width - margin &&
		top + box.height * scale <= window.y + window.height - margin
	);
}

/**
 * Returns the smallest view zoom that keeps a box inside the stage, so a clip
 * or crop that reaches past the output, or a wheel view the user has pulled
 * in, still shows the whole box. The zoom is in frame shares, so the answer
 * grows with the frame rather than with the box.
 */
export function fitViewZoom(
	box: CropRect,
	base: CropRect,
	frame: Size,
	stage: Size,
	userZoom: number,
	panX: number,
	panY: number,
	margin: number
): number {
	let zoom = 0;
	while (zoom < AUTO_ZOOM_MAX && !boxFitsView(box, base, frame, stage, userZoom, panX, panY, zoom, margin)) zoom += AUTO_ZOOM_STEP;
	// A step past the fit keeps the handles clear of the stage edge.
	return zoom > 0 ? zoom + AUTO_ZOOM_STEP : 0;
}

/**
 * Returns the largest wheel zoom that still shows a box on the stage, so a mode
 * that has to keep a box in view stops the wheel before it would be cut off
 * instead of hiding part of it. The pan is the one in effect, since it decides
 * which part of the drawn area the stage shows, and the margin keeps a box that
 * lands exactly on the stage edge from counting as cut off.
 */
export function maxUserZoom(
	box: CropRect,
	base: CropRect,
	frame: Size,
	stage: Size,
	panX: number,
	panY: number,
	viewZoom: number,
	min: number,
	max: number,
	margin = -1
): number {
	const fits = (value: number) => boxFitsView(box, base, frame, stage, value, panX, panY, viewZoom, margin);
	if (fits(max)) return max;
	if (!fits(min)) return min;
	// A bigger zoom draws the area larger, so fitting gets harder from there on.
	let low = min;
	let high = max;
	for (let step = 0; step < 24; step += 1) {
		const middle = (low + high) / 2;
		if (fits(middle)) low = middle;
		else high = middle;
	}
	return low;
}

/**
 * True when the preview view has to be rebuilt: leaving an edit session restores
 * the normal fit and starting one never inherits the previous session's zoom.
 * Rendering with no change of mode - every playhead step of a playback or a
 * scrub - is not one of those, so the wheel zoom and pan survive them instead of
 * being thrown away on the next render.
 */
export function viewNeedsReset(previousMode: EditMode, nextMode: EditMode): boolean {
	return previousMode !== nextMode;
}

/**
 * Returns the crop a clip shows, as the export encodes it. A stored crop keeps
 * whole pixels, which the encoder rounds to even ones, so the preview draws the
 * rounded region: it has to show the same pixels the file carries rather than
 * the crop that was asked for.
 */
export function drawnClipCrop(crop: CropRect | null, source: Size): CropRect | null {
	return crop === null ? null : toEvenCrop(crop, source.width, source.height);
}

/**
 * Returns the source region the preview draws a placement from. The crop editor
 * shows the whole source of the clip it edits, so any part of it can be kept;
 * the editor draws that clip on top of the composition, so a clip another one
 * covers can be edited as well. The clips the editor does not work on keep the
 * crop the export uses, so the preview never paints a pixel the exported file
 * does not carry for them.
 */
export function drawnSourceRegion(
	placement: ClipPlacement,
	source: Size,
	cropEditor: boolean,
	editingClipId: string | null,
	onTop: boolean
): CropRect | null {
	if (cropEditor && onTop && editingClipId !== null && placement.clip.id === editingClipId) {
		return { x: 0, y: 0, width: source.width, height: source.height };
	}
	return drawnClipCrop(placement.clip.crop, source);
}

/**
 * Orders the clips a frame draws so the one an edit session works on is drawn
 * last, on top of the composition. The editor can then reach any part of a
 * clip another track covers.
 */
export function clipDrawOrder(placements: ClipPlacement[], editingClipId: string | null): ClipPlacement[] {
	if (editingClipId === null) return placements;
	const editing = placements.find((item) => item.clip.id === editingClipId);
	if (!editing) return placements;
	return [...placements.filter((item) => item.clip.id !== editingClipId), editing];
}

/** Shows the project at the playhead, composing crops and transforms like the export does. */
export class PreviewView {
	#store: EditorStore;
	#stage: HTMLElement;
	#frame: HTMLElement;
	#video: HTMLVideoElement;
	#image: HTMLImageElement;
	#canvas: HTMLCanvasElement;
	#context: CanvasRenderingContext2D | null;
	#empty: HTMLElement;
	#source: HTMLElement;
	#sourceName: HTMLElement;
	#pill: HTMLElement;
	#actualSizeButton: HTMLElement;
	#scrubber: HTMLElement;
	#scrubberFill: HTMLElement;
	#scrubberThumb: HTMLElement;
	#sourceAssetId: string | null = null;
	#cropOverlay: CropOverlay;
	#clipCropOverlay: CropOverlay;
	#transformOverlay: CropOverlay;
	#mixer = new AudioMixer();
	#layerMedia = new Map<string, HTMLVideoElement | HTMLImageElement>();
	#animations = new Map<string, AnimatedImage>();
	#audioSamples = new Map<string, DecodedAudio>();
	#audioTried = new Set<string>();
	#audioLoading = new Set<string>();
	#animationLoading = new Set<string>();
	#playButton: HTMLButtonElement;
	#goStartButton: HTMLButtonElement;
	#goItemStartButton: HTMLButtonElement;
	#goItemEndButton: HTMLButtonElement;
	#goEndButton: HTMLButtonElement;
	#timeLabel: HTMLElement;
	#clipLabel: HTMLElement;
	#currentClipId: string | null = null;
	#readyClipId: string | null = null;
	#loadToken = 0;
	#frameHandle: number | null = null;
	#viewZoom = 0;
	#viewPanX = 0;
	#viewPanY = 0;
	#userZoom = 1;
	#userPanX = 0;
	#userPanY = 0;
	#viewBase: CropRect | null = null;
	#viewAnchor: { x: number | null; y: number | null; screenX: number; screenY: number } | null = null;
	#lastEditMode: EditMode = 'none';
	#lastEditingClipId: string | null = null;
	#dragPointer: { x: number; y: number } | null = null;
	#autoZoomFrame: number | null = null;
	#autoZoomLast = 0;
	#autoZoomBase = 0;

	constructor(store: EditorStore, root: HTMLElement, options: PreviewOptions) {
		this.#store = store;
		root.innerHTML = `
			<div class="preview-stage">
				<div class="preview-frame">
					<video class="preview-video" playsinline muted preload="auto"></video>
					<img class="preview-image" alt="" hidden />
					<div class="preview-source" hidden>
						<span class="preview-source-icon"></span>
						<span class="preview-source-name"></span>
					</div>
					<div class="preview-scrubber" hidden title="Drag to seek">
						<div class="preview-scrubber-track">
							<div class="preview-scrubber-fill"></div>
							<div class="preview-scrubber-thumb"></div>
						</div>
					</div>
				</div>
				<canvas class="preview-canvas"></canvas>
				<div class="preview-empty">
					<p>Add media to start editing.</p>
					<button type="button" class="primary" data-action="add">Add media</button>
				</div>
				<div class="preview-pill" hidden>
					<button type="button" data-action="edit-cancel">Cancel</button>
					<button type="button" data-action="edit-reset">Reset</button>
					<button type="button" data-action="edit-actual-size" title="Draw one source pixel per output pixel" hidden>Actual size</button>
					<button type="button" class="primary" data-action="edit-apply">Apply</button>
				</div>
			</div>
			<div class="transport">
				<span class="transport-clip"></span>
				<div class="transport-buttons">
					<button type="button" class="transport-icon" data-action="go-start" title="Go to the start"></button>
					<button type="button" class="transport-icon" data-action="go-item-start" title="Go to the start of the selected item"></button>
					<button type="button" class="primary" data-action="play" title="Play or pause (Space)">Play</button>
					<button type="button" class="transport-icon" data-action="go-item-end" title="Go to the end of the selected item"></button>
					<button type="button" class="transport-icon" data-action="go-end" title="Go to the end"></button>
				</div>
				<span class="transport-time">00:00.00 / 00:00.00</span>
			</div>`;

		this.#stage = requireElement(root, '.preview-stage');
		this.#frame = requireElement(root, '.preview-frame');
		this.#video = requireElement(root, '.preview-video');
		this.#image = requireElement(root, '.preview-image');
		this.#canvas = requireElement(root, '.preview-canvas');
		this.#context = this.#canvas.getContext('2d');
		this.#empty = requireElement(root, '.preview-empty');
		this.#source = requireElement(root, '.preview-source');
		this.#sourceName = requireElement(root, '.preview-source-name');
		this.#pill = requireElement(root, '.preview-pill');
		this.#scrubber = requireElement(root, '.preview-scrubber');
		this.#scrubberFill = requireElement(root, '.preview-scrubber-fill');
		this.#scrubberThumb = requireElement(root, '.preview-scrubber-thumb');
		requireElement(root, '.preview-source-icon').append(createIcon('music'));
		this.#playButton = requireElement(root, '[data-action="play"]');
		this.#goStartButton = requireElement(root, '[data-action="go-start"]');
		this.#goItemStartButton = requireElement(root, '[data-action="go-item-start"]');
		this.#goItemEndButton = requireElement(root, '[data-action="go-item-end"]');
		this.#goEndButton = requireElement(root, '[data-action="go-end"]');
		this.#goStartButton.append(createIcon('skip-back'));
		this.#goItemStartButton.append(createIcon('chevrons-left'));
		this.#goItemEndButton.append(createIcon('chevrons-right'));
		this.#goEndButton.append(createIcon('skip-forward'));
		this.#timeLabel = requireElement(root, '.transport-time');
		this.#clipLabel = requireElement(root, '.transport-clip');
		this.#cropOverlay = new CropOverlay(this.#frame);
		this.#clipCropOverlay = new CropOverlay(this.#frame);
		this.#transformOverlay = new CropOverlay(this.#frame);

		requireElement(root, '[data-action="add"]').addEventListener('click', options.onRequestAdd);
		requireElement(root, '[data-action="play"]').addEventListener('click', () => this.#store.togglePlay());
		this.#goStartButton.addEventListener('click', () => this.#goToStart());
		this.#goItemStartButton.addEventListener('click', () => this.#goToItemStart());
		this.#goItemEndButton.addEventListener('click', () => this.#goToItemEnd());
		this.#goEndButton.addEventListener('click', () => this.#goToEnd());
		requireElement(root, '[data-action="edit-cancel"]').addEventListener('click', () => this.#store.cancelEditSession());
		requireElement(root, '[data-action="edit-reset"]').addEventListener('click', () => this.#resetEdit());
		this.#actualSizeButton = requireElement(root, '[data-action="edit-actual-size"]');
		this.#actualSizeButton.addEventListener('click', () => this.#setClipActualSize());
		requireElement(root, '[data-action="edit-apply"]').addEventListener('click', () => this.#store.setEditMode('none'));

		this.#video.addEventListener('seeked', () => this.#drawOutput());
		this.#video.addEventListener('loadeddata', () => this.#drawOutput());
		this.#image.addEventListener('load', () => this.#drawOutput());
		this.#video.addEventListener('timeupdate', () => {
			const asset = this.#store.selectedAsset();
			if (!asset) return;
			this.#updateSourceTime(asset);
			this.#updateScrubber(asset);
		});
		this.#video.addEventListener('ended', () => {
			if (this.#store.selectedAsset()) this.#store.setPlaying(false);
		});
		this.#scrubber.addEventListener('pointerdown', this.#onScrubberDown);
		this.#stage.addEventListener('wheel', this.#onWheel, { passive: false });
		// A stage resize can leave a box that has to stay visible past the edge,
		// so the view is fitted again on the new size.
		new ResizeObserver(() => {
			this.#updateLayout();
			if (this.#store.editMode !== 'none') this.#ensureViewVisible();
		}).observe(this.#stage);
		store.subscribe((changes) => this.#render(changes));
		this.#render(new Set<ChangeType>(['project', 'assets', 'playhead', 'playing', 'selection', 'editMode']));
	}

	#render(changes: ReadonlySet<ChangeType>): void {
		this.#playButton.textContent = this.#store.playing ? 'Pause' : 'Play';
		const mode = this.#store.editMode;
		const enteringEdit = mode !== 'none' && this.#lastEditMode !== mode;
		const editingClipId = mode === 'crop' || mode === 'transform' ? this.#store.selectedClipId : null;
		const editingClipChanged = editingClipId !== this.#lastEditingClipId;
		this.#lastEditingClipId = editingClipId;
		// Leaving an edit mode restores the normal fit, and so does starting a
		// new one, so it never inherits a previous session's zoom. The wheel view
		// goes with it, since a session that pulled the view in would otherwise
		// leave the output off the stage behind it.
		if (viewNeedsReset(this.#lastEditMode, mode)) {
			this.#viewZoom = 0;
			this.#viewPanX = 0;
			this.#viewPanY = 0;
			this.#userZoom = 1;
			this.#userPanX = 0;
			this.#userPanY = 0;
			this.#viewBase = null;
			this.#viewAnchor = null;
		}
		this.#lastEditMode = mode;
		// The pill is shown for every edit session, so it can always be finished here.
		const editing = mode !== 'none' && this.#store.selectedAsset() === null;
		this.#pill.hidden = !editing;
		// Only the transform session has a size to put back to.
		this.#actualSizeButton.hidden = mode !== 'transform';
		const hasTimeline = hasClips(this.#store.project) || this.#store.selectedAsset() !== null;
		const hasItem = this.#store.selectedClip() !== null || this.#store.selectedAsset() !== null;
		this.#goStartButton.disabled = !hasTimeline;
		this.#goEndButton.disabled = !hasTimeline;
		this.#goItemStartButton.disabled = !hasItem;
		this.#goItemEndButton.disabled = !hasItem;
		const sourceAsset = this.#store.selectedAsset();
		if (sourceAsset) {
			this.#playButton.disabled = sourceAsset.kind === 'image';
			this.#renderSource(sourceAsset, changes);
			return;
		}
		this.#playButton.disabled = false;
		this.#scrubber.hidden = true;
		const leavingSource = this.#sourceAssetId !== null;
		if (leavingSource) {
			// Leaving source preview restores the project video element.
			this.#sourceAssetId = null;
			this.#source.hidden = true;
			this.#image.hidden = true;
			this.#video.muted = true;
			this.#video.pause();
			this.#currentClipId = null;
			this.#readyClipId = null;
			this.#stopLoop();
		}

		// Source playback runs on the media element alone, so returning to the
		// timeline while it is playing has to start the frame loop that advances
		// the playhead.
		if (changes.has('playing') || (leavingSource && this.#store.playing)) {
			this.#syncPlaybackState();
			if (this.#store.playing) this.#startLoop();
		}
		if (changes.has('playhead') || changes.has('project') || changes.has('assets') || changes.has('selection')) {
			this.#timeLabel.textContent = `${formatTime(this.#store.playhead)} / ${formatTime(this.#store.totalDuration)}`;
		}

		if (!hasClips(this.#store.project)) {
			this.#currentClipId = null;
			this.#readyClipId = null;
			this.#cancelClipLoad();
			this.#clipLabel.textContent = '';
			this.#empty.hidden = false;
			this.#video.hidden = true;
			this.#image.hidden = true;
			this.#frame.hidden = true;
			this.#canvas.hidden = true;
			this.#cropOverlay.hide();
			this.#clipCropOverlay.hide();
			this.#transformOverlay.hide();
			this.#clearLayerMedia();
			// The project is gone, so nothing may keep playing. The mixer only
			// stops a track when it is synced, and this return would otherwise
			// skip the sync below.
			if (!this.#video.paused) this.#video.pause();
			this.#mixer.sync(this.#store.project, this.#store.assetMap, this.#store.playhead, false);
			return;
		}
		this.#empty.hidden = true;

		const time = this.#previewTime();
		const placement = videoPlacementAt(this.#store.project, time);
		const asset = placement ? this.#store.asset(placement.clip.assetId) : undefined;
		if (!placement || !asset) {
			this.#currentClipId = null;
			this.#readyClipId = null;
			this.#cancelClipLoad();
			this.#clipLabel.textContent = '';
			this.#video.hidden = true;
			this.#image.hidden = true;
			if (!this.#video.paused) this.#video.pause();
		} else if (asset.effect) {
			// An effect is drawn from the project instead of from a media
			// element, so no source is loaded for it.
			this.#cancelClipLoad();
			this.#video.hidden = true;
			this.#image.hidden = true;
			if (!this.#video.paused) this.#video.pause();
			this.#clipLabel.textContent = asset.name;
			this.#currentClipId = placement.clip.id;
			this.#readyClipId = null;
		} else if (asset.kind === 'image') {
			// A video clip the preview just left can still be loading, and its
			// continuation would seek the hidden element and mark it ready.
			this.#cancelClipLoad();
			this.#video.hidden = true;
			if (!this.#video.paused) this.#video.pause();
			this.#image.hidden = false;
			if (this.#image.dataset.assetId !== asset.id) {
				this.#image.dataset.assetId = asset.id;
				this.#image.src = asset.url;
			}
			this.#clipLabel.textContent = asset.name;
			this.#currentClipId = placement.clip.id;
			this.#readyClipId = null;
		} else {
			this.#video.hidden = false;
			this.#image.hidden = true;
			this.#clipLabel.textContent = asset.name;
			const clipChanged = this.#currentClipId !== placement.clip.id;
			if (clipChanged) {
				this.#currentClipId = placement.clip.id;
				this.#readyClipId = null;
				void this.#loadClip(placement, asset);
			} else if (this.#readyClipId === placement.clip.id) {
				this.#syncTime(placement);
			}
		}
		this.#syncLayerMedia(videoPlacementsAt(this.#store.project, time));
		this.#mixer.sync(this.#store.project, this.#store.assetMap, this.#store.playhead, this.#store.playing);
		this.#updateLayout();
		// An edit session starts with its box in view, even when the clip was
		// left outside the frame or the project output no longer covers it. A
		// session that follows the selection has to fit the new clip as well;
		// the fit is a no-op when the box already fits.
		if (enteringEdit || (editingClipChanged && editingClipId !== null)) this.#ensureViewVisible();
	}

	// The playhead can rest exactly on the project end, which belongs to no
	// clip; preview lookups step just inside the last clip so it keeps showing
	// its final frame instead of black.
	#previewTime(): number {
		const total = this.#store.totalDuration;
		const playhead = this.#store.playhead;
		return total > 0 && playhead >= total ? Math.max(0, total - EDGE_PREVIEW_EPSILON) : playhead;
	}

	#syncLayerMedia(placements: ClipPlacement[]): void {
		const seen = new Set<string>();
		for (let index = 0; index < placements.length - 1; index += 1) {
			const placement = placements[index];
			const asset = this.#store.asset(placement.clip.assetId);
			if (!asset) continue;
			// Effects are composed from the timeline in #drawOutput, so they
			// have no hidden media element to keep in sync.
			if (asset.effect) continue;
			seen.add(placement.trackId);
			let element = this.#layerMedia.get(placement.trackId);
			if (asset.kind === 'image') {
				if (element && !(element instanceof HTMLImageElement)) {
					this.#disposeLayerElement(element);
					element = undefined;
				}
				if (!element) {
					const image = new Image();
					image.addEventListener('load', () => this.#drawOutput());
					element = image;
					this.#layerMedia.set(placement.trackId, element);
				}
				if (element.dataset.assetId !== asset.id) {
					element.dataset.assetId = asset.id;
					element.src = asset.url;
				}
				continue;
			}
			if (element && !(element instanceof HTMLVideoElement)) {
				this.#disposeLayerElement(element);
				element = undefined;
			}
			if (!element) {
				const video = document.createElement('video');
				video.preload = 'auto';
				video.muted = true;
				video.playsInline = true;
				video.addEventListener('seeked', () => this.#drawOutput());
				video.addEventListener('loadeddata', () => this.#drawOutput());
				element = video;
				this.#layerMedia.set(placement.trackId, element);
			}
			if (element.dataset.assetId !== asset.id) {
				element.dataset.assetId = asset.id;
				element.src = asset.url;
			}
			this.#syncLayerTime(element, placement);
		}
		for (const [trackId, element] of [...this.#layerMedia]) {
			if (seen.has(trackId)) continue;
			this.#disposeLayerElement(element);
			this.#layerMedia.delete(trackId);
		}
	}

	#disposeLayerElement(element: HTMLVideoElement | HTMLImageElement): void {
		if (element instanceof HTMLVideoElement) {
			element.pause();
			element.removeAttribute('src');
			element.load();
			return;
		}
		element.removeAttribute('src');
	}

	#syncLayerTime(video: HTMLVideoElement, placement: ClipPlacement): void {
		const target = projectTimeToSource(placement, this.#previewTime());
		if (this.#store.playing) {
			if (video.paused) {
				video.currentTime = target;
				void video.play().catch(() => undefined);
				return;
			}
			if (Math.abs(video.currentTime - target) > 0.25) video.currentTime = target;
			return;
		}
		if (!video.paused) video.pause();
		if (Math.abs(video.currentTime - target) > PAUSED_SEEK_EPSILON) video.currentTime = target;
	}

	#clearLayerMedia(): void {
		for (const element of this.#layerMedia.values()) this.#disposeLayerElement(element);
		this.#layerMedia.clear();
	}

	#renderSource(asset: Asset, changes: ReadonlySet<ChangeType>): void {
		this.#cancelClipLoad();
		this.#stopLoop();
		this.#clearLayerMedia();
		this.#empty.hidden = true;
		this.#cropOverlay.hide();
		this.#clipCropOverlay.hide();
		this.#transformOverlay.hide();
		this.#frame.hidden = false;
		this.#canvas.hidden = true;
		this.#video.hidden = asset.kind !== 'video';
		this.#image.hidden = asset.kind !== 'image';
		this.#source.hidden = asset.kind !== 'audio';
		this.#scrubber.hidden = asset.kind === 'image';
		this.#clipLabel.textContent = asset.name;
		this.#sourceName.textContent = asset.name;

		if (asset.kind === 'image' && this.#image.dataset.assetId !== asset.id) {
			this.#image.dataset.assetId = asset.id;
			this.#image.src = asset.url;
		}
		if (this.#sourceAssetId !== asset.id) {
			this.#sourceAssetId = asset.id;
			this.#video.pause();
			// The project preview keeps the element muted; source preview plays sound.
			this.#video.muted = false;
			if (asset.kind !== 'image') this.#video.src = asset.url;
		}
		if (changes.has('playing') || changes.has('selection')) this.#syncSourcePlayback(asset);
		this.#updateSourceTime(asset);
		this.#updateScrubber(asset);
		this.#updateSourceLayout(asset);
	}

	#updateScrubber(asset: Asset): void {
		if (asset.kind === 'image') return;
		const ratio = asset.duration > 0 ? clamp((this.#video.currentTime || 0) / asset.duration, 0, 1) : 0;
		this.#scrubberFill.style.width = `${ratio * 100}%`;
		this.#scrubberThumb.style.left = `${ratio * 100}%`;
	}

	#onScrubberDown = (event: PointerEvent): void => {
		if (event.button !== 0) return;
		this.#scrub(event.clientX);
		const onMove = (moveEvent: PointerEvent) => this.#scrub(moveEvent.clientX);
		const onUp = () => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
		event.preventDefault();
	};

	#scrub(clientX: number): void {
		const asset = this.#store.selectedAsset();
		if (!asset || asset.kind === 'image') return;
		const rect = this.#scrubber.getBoundingClientRect();
		this.#video.currentTime = scrubTime(clientX, rect, asset.duration);
		this.#updateSourceTime(asset);
		this.#updateScrubber(asset);
	}

	#updateSourceTime(asset: Asset): void {
		if (asset.kind === 'image') {
			this.#timeLabel.textContent = `${asset.width}x${asset.height}`;
			return;
		}
		const current = Math.min(this.#video.currentTime || 0, asset.duration);
		this.#timeLabel.textContent = `${formatTime(current)} / ${formatTime(asset.duration)}`;
	}

	#updateSourceLayout(asset: Asset): void {
		const stageWidth = this.#stage.clientWidth;
		const stageHeight = this.#stage.clientHeight;
		if (stageWidth <= 0 || stageHeight <= 0) return;
		const size = asset.kind === 'audio' ? SOURCE_AUDIO_FRAME : { width: asset.width, height: asset.height };
		const box = containRect(size, { width: stageWidth, height: stageHeight });
		this.#frame.style.left = `${box.x}px`;
		this.#frame.style.top = `${box.y}px`;
		this.#frame.style.width = `${box.width}px`;
		this.#frame.style.height = `${box.height}px`;
		// The source preview frames the media itself, so the outline marks the
		// whole box.
		this.#frame.style.removeProperty('--frame-left');
		this.#frame.style.removeProperty('--frame-top');
		this.#frame.style.removeProperty('--frame-width');
		this.#frame.style.removeProperty('--frame-height');
	}

	// The output crop as the export renders it, so the preview never draws or
	// reports a pixel the exported file does not carry. A crop is rounded to
	// whole pixels when it is stored, and to even pixels here.
	#outputCrop(): CropRect | null {
		const crop = this.#store.project.crop;
		return crop === null ? null : toEvenOutput(crop);
	}

	#syncSourcePlayback(asset: Asset): void {
		const playing = this.#store.playing && asset.kind !== 'image';
		if (playing) void this.#video.play().catch(() => undefined);
		else this.#video.pause();
		if (!playing) this.#mixer.sync(this.#store.project, this.#store.assetMap, this.#store.playhead, false);
	}

	#resetEdit(): void {
		if (this.#store.editMode === 'resize') {
			this.#store.setProjectCrop(null);
			return;
		}
		const clip = this.#store.selectedClip();
		if (!clip) return;
		if (this.#store.editMode === 'crop') this.#store.setClipCrop(clip.id, null);
		else if (this.#store.editMode === 'transform') this.#store.setClipTransform(clip.id, { scale: 1, offsetX: 0, offsetY: 0 });
	}

	// Puts the clip at its actual size, one source pixel for one frame pixel, so a
	// source smaller than the output only takes up the part of it that size covers.
	// The clip keeps its place, so this is a size change on its own rather than the
	// transform reset the pill already offers.
	#setClipActualSize(): void {
		if (this.#store.editMode !== 'transform') return;
		const clip = this.#store.selectedClip();
		const asset = clip ? this.#store.asset(clip.assetId) : undefined;
		if (!clip || !asset) return;
		const scale = actualSizeScale(this.#assetSourceSize(asset, this.#store.frameSize), this.#store.frameSize);
		this.#store.setClipTransform(clip.id, { scale, offsetX: clip.offsetX, offsetY: clip.offsetY }, 'Set clip to actual size');
	}

	#goToStart(): void {
		const asset = this.#store.selectedAsset();
		if (asset) {
			this.#seekSource(0);
			return;
		}
		this.#store.setPlaying(false);
		this.#store.setPlayhead(timelineStart(this.#store.project));
	}

	#goToItemStart(): void {
		const asset = this.#store.selectedAsset();
		if (asset) {
			this.#seekSource(0);
			return;
		}
		const clip = this.#store.selectedClip();
		if (!clip) return;
		this.#store.setPlaying(false);
		this.#store.setPlayhead(clip.start);
	}

	#goToItemEnd(): void {
		const asset = this.#store.selectedAsset();
		if (asset) {
			this.#seekSource(asset.duration);
			return;
		}
		const clip = this.#store.selectedClip();
		if (!clip) return;
		this.#store.setPlaying(false);
		this.#store.setPlayhead(clipEnd(clip));
	}

	#goToEnd(): void {
		const asset = this.#store.selectedAsset();
		if (asset) {
			this.#seekSource(asset.duration);
			return;
		}
		this.#store.setPlaying(false);
		this.#store.setPlayhead(this.#store.totalDuration);
	}

	#seekSource(time: number): void {
		const asset = this.#store.selectedAsset();
		if (!asset || asset.kind === 'image') return;
		this.#store.setPlaying(false);
		this.#video.currentTime = clamp(time, 0, Math.max(0, asset.duration - SEEK_END_MARGIN));
		this.#updateSourceTime(asset);
	}

	#updateLayout(): void {
		const sourceAsset = this.#store.selectedAsset();
		if (sourceAsset) {
			this.#updateSourceLayout(sourceAsset);
			return;
		}
		if (!hasClips(this.#store.project)) {
			this.#frame.hidden = true;
			// The canvas sits beside the frame rather than inside it, so hiding
			// the frame does not hide the canvas.
			this.#canvas.hidden = true;
			this.#cropOverlay.hide();
			this.#clipCropOverlay.hide();
			this.#transformOverlay.hide();
			return;
		}
		const stageWidth = this.#stage.clientWidth;
		const stageHeight = this.#stage.clientHeight;
		if (stageWidth <= 0 || stageHeight <= 0) return;

		const frameSize = this.#store.frameSize;
		const editMode = this.#store.editMode;
		const crop = this.#outputCrop();
		// The frame element letterboxes the output and holds the edit boxes; the
		// canvas beside it covers the stage, so the crop and outline always line
		// up with what is drawn.
		const area = this.#displayArea(frameSize, editMode, crop);

		const box = this.#viewBox(area, { width: stageWidth, height: stageHeight });
		this.#frame.hidden = false;
		this.#frame.style.left = `${box.x}px`;
		this.#frame.style.top = `${box.y}px`;
		this.#frame.style.width = `${box.width}px`;
		this.#frame.style.height = `${box.height}px`;
		this.#canvas.hidden = false;

		const frameScale = area.width > 0 ? box.width / area.width : 1;
		const frameBox = { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
		// The outline always marks the project's output edges: the crop when
		// one is set, otherwise the frame. That is the area that ends up in
		// the exported video, so a clip of a different resolution is shown
		// against it and it stays clear what part of the scene lands in the
		// output. Edit modes show extra room around the output (the frame
		// while resizing, zoom margins while dragging past the stage), so the
		// outline is placed inside the shown area instead of tracing it.
		// Marking the frame while transforming is wrong: once the project is
		// resized, the frame is not where the output ends.
		const outline = crop ?? frameBox;
		const indicator = indicatorRect(outline, area, frameScale);
		this.#frame.style.setProperty('--frame-left', `${indicator.x}px`);
		this.#frame.style.setProperty('--frame-top', `${indicator.y}px`);
		this.#frame.style.setProperty('--frame-width', `${indicator.width}px`);
		this.#frame.style.setProperty('--frame-height', `${indicator.height}px`);

		if (editMode === 'none') {
			this.#cropOverlay.hide();
			this.#clipCropOverlay.hide();
			this.#transformOverlay.hide();
			this.#drawOutput();
			return;
		}
		this.#drawOutput();

		// The overlays work in the shown area, which starts as the output (the
		// crop, or the frame when there is none) and grows while a drag is held
		// past the stage, so edges can be dragged outside it to resize the
		// project or move the clip.
		const overlayBounds = { width: area.width, height: area.height };
		const overlayTransform = { offsetX: 0, offsetY: 0, scale: frameScale };
		const originX = -area.x;
		const originY = -area.y;
		// The project resize snaps to the frame edges and to the selected
		// clip's content edges, so the output can be fitted around a clip. The
		// transform snaps to the output edges (the indicator box), so the clip
		// can be lined up with what the exported video will show; snapping it
		// to its own edges would do nothing.
		const selectedClipId = this.#store.selectedClipId;
		const selectedClip =
			selectedClipId === null
				? undefined
				: videoPlacementsAt(this.#store.project, this.#previewTime()).find((item) => item.clip.id === selectedClipId);
		const selectedAsset = selectedClip ? this.#store.asset(selectedClip.clip.assetId) : undefined;
		const selectedBox = selectedClip && selectedAsset ? this.#clipContentBox(selectedClip.clip, selectedAsset, frameSize) : null;
		const snapBox = editMode === 'transform' ? outline : frameBox;
		const snapX = [snapBox.x, snapBox.x + snapBox.width];
		const snapY = [snapBox.y, snapBox.y + snapBox.height];
		if (editMode === 'resize' && selectedBox) {
			snapX.push(selectedBox.x, selectedBox.x + selectedBox.width);
			snapY.push(selectedBox.y, selectedBox.y + selectedBox.height);
		}
		const snap: CropSnap = {
			x: snapX,
			y: snapY,
			threshold: SNAP_PIXELS / (frameScale > 0 ? frameScale : 1)
		};
		if (editMode === 'resize') {
			this.#cropOverlay.show({
				rect: crop
					? { x: crop.x + originX, y: crop.y + originY, width: crop.width, height: crop.height }
					: { x: originX, y: originY, width: frameSize.width, height: frameSize.height },
				bounds: overlayBounds,
				transform: overlayTransform,
				originX,
				originY,
				interactive: true,
				masked: true,
				shiftAspectRatio: 'rect',
				snap,
				unbounded: true,
				onChange: (rect) =>
					this.#store.setProjectCrop({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }),
				onDragStart: () => {
					this.#beginViewDrag();
					this.#store.beginHistoryGroup();
				},
				onDragEnd: () => {
					this.#endViewDrag();
					this.#store.endHistoryGroup();
				}
			});
		} else {
			this.#cropOverlay.hide();
		}

		const editing = this.#editingClip();
		if (editing && editMode === 'crop') {
			const { placement: video, asset } = editing;
			// The crop draws over the clip's whole transformed display, so any
			// part of the source can be kept while the clip's edges stay put.
			// The box is in display coordinates, stays inside them, and a
			// full-content crop is stored as no crop at all.
			//
			// The box never leaves the display, and the view always shows the
			// whole display, so this drag does not move the view: the pointer
			// stays over the same pixels while the box grows, and the view
			// keeps the rest of the source where it is.
			const source = this.#assetSourceSize(asset, frameSize);
			const display = this.#clipBox(video.clip, asset, frameSize);
			if (display.width > 0 && display.height > 0) {
				// The box is in display coordinates, so the output edges are
				// measured from the display corner. That lets a clip bigger than
				// the output have its crop lined up with the render area.
				const displaySnap: CropSnap = {
					x: [outline.x - display.x, outline.x + outline.width - display.x],
					y: [outline.y - display.y, outline.y + outline.height - display.y],
					threshold: SNAP_PIXELS / (frameScale > 0 ? frameScale : 1)
				};
				this.#clipCropOverlay.show({
					rect: cropScaledRegion(source, drawnClipCrop(video.clip.crop, source), display),
					bounds: { width: display.width, height: display.height },
					transform: {
						offsetX: (display.x - area.x) * frameScale,
						offsetY: (display.y - area.y) * frameScale,
						scale: frameScale
					},
					originX: 0,
					originY: 0,
					interactive: true,
					masked: true,
					shiftAspectRatio: 'rect',
					snap: displaySnap,
					onChange: (rect) => {
						const region = clampCrop(
							{
								x: (rect.x / display.width) * source.width,
								y: (rect.y / display.height) * source.height,
								width: (rect.width / display.width) * source.width,
								height: (rect.height / display.height) * source.height
							},
							source.width,
							source.height
						);
						this.#store.setClipCrop(video.clip.id, isFullFrame(region, source.width, source.height) ? null : region);
					},
					onDragStart: () => this.#store.beginHistoryGroup(),
					onDragEnd: () => this.#store.endHistoryGroup()
				});
			} else {
				this.#clipCropOverlay.hide();
			}
		} else {
			this.#clipCropOverlay.hide();
		}

		if (editing && editMode === 'transform') {
			const { placement: video, asset } = editing;
			// The transform box is the part of the clip its crop keeps, so
			// transforming a cropped clip scales and moves what is on screen.
			// The kept region is drawn at the same aspect ratio its crop gives
			// it, and resetting the crop later puts the whole source back with
			// those pixels still in the same place.
			const source = this.#assetSourceSize(asset, frameSize);
			const crop = drawnClipCrop(video.clip.crop, source) ?? { x: 0, y: 0, width: source.width, height: source.height };
			const box = this.#clipContentBox(video.clip, asset, frameSize);
			this.#transformOverlay.show({
				rect: { x: box.x + originX, y: box.y + originY, width: box.width, height: box.height },
				bounds: overlayBounds,
				transform: overlayTransform,
				originX,
				originY,
				interactive: true,
				masked: true,
				shiftAspectRatio: crop.height > 0 ? crop.width / crop.height : null,
				lockAspectRatio: true,
				snap,
				unbounded: true,
				onChange: (rect) => {
					this.#store.setClipTransform(video.clip.id, clipTransformForCrop(source, crop, rect, frameSize));
				},
				onDragStart: () => {
					this.#beginViewDrag();
					this.#store.beginHistoryGroup();
				},
				onDragEnd: () => {
					this.#endViewDrag();
					this.#store.endHistoryGroup();
				}
			});
		} else {
			this.#transformOverlay.hide();
		}
	}

	// The area shown in the preview, in frame coordinates. Edit modes start at
	// the output and grow while their box is off the stage (auto, and while a
	// drag is held past the stage), so the edit lines stay reachable even when
	// the project crop is smaller than the box.
	#displayArea(frameSize: Size, editMode: EditMode, crop: CropRect | null): CropRect {
		if (editMode !== 'none') {
			const area = viewArea(this.#displayBase(frameSize, crop), frameSize, this.#viewZoom);
			return { ...area, x: area.x + this.#viewPanX, y: area.y + this.#viewPanY };
		}
		return crop ?? { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
	}

	// The area an edit session is built around, in frame coordinates. Resizing
	// and transforming start at the output (the crop, or the frame when there
	// is none), so a session begins from what the export will show. While a
	// drag is active the base is frozen, since a growing crop would otherwise
	// keep rescaling the view under the pointer instead of moving the dragged
	// edge. The clip crop editor adds the clip's whole display box, so the
	// entire clip is visible and its crop handles stay in view even when the
	// output no longer covers them.
	#displayBase(frameSize: Size, crop: CropRect | null): CropRect {
		if (this.#viewBase) return this.#viewBase;
		const base = crop ?? { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
		if (this.#store.editMode !== 'crop') return base;
		const editing = this.#editingClip();
		if (!editing) return base;
		const box = this.#clipBox(editing.placement.clip, editing.asset, frameSize);
		const left = Math.min(base.x, box.x);
		const top = Math.min(base.y, box.y);
		const right = Math.max(base.x + base.width, box.x + box.width);
		const bottom = Math.max(base.y + base.height, box.y + box.height);
		return { x: left, y: top, width: right - left, height: bottom - top };
	}

	// The frame element's screen rect: the shown area fitted into the stage,
	// then scaled and panned by the user's wheel view. Every mode lays its view
	// out this way, and the wheel view is dropped on a mode change, so a manual
	// view lives only as long as the mode it was made in.
	#viewBox(area: CropRect, stage: Size): CropRect {
		return viewContainer(area, stage, this.#userZoom, this.#userPanX, this.#userPanY, this.#pillInset());
	}

	// The top strip of the stage the pill covers. The view keeps every edit box
	// out from under it, so the pill never swallows a handle's pointer.
	#pillInset(): number {
		if (this.#pill.hidden) return 0;
		const pill = this.#pill.getBoundingClientRect();
		const stage = this.#stage.getBoundingClientRect();
		if (pill.height <= 0 || stage.height <= 0) return 0;
		return clamp(pill.bottom - stage.top + PILL_CLEARANCE, 0, stage.height);
	}

	// The stage the view fits into: the whole stage while the pill is away, and
	// the part below the pill while an edit session is open.
	#viewStage(stage: Size): Size {
		return { width: stage.width, height: Math.max(0, stage.height - this.#pillInset()) };
	}

	// Zooms the preview around the cursor, in any edit mode and while idle.
	#onWheel = (event: WheelEvent): void => {
		if (event.deltaY === 0 || this.#store.selectedAsset() !== null || !hasClips(this.#store.project)) return;
		const stageRect = this.#stage.getBoundingClientRect();
		if (stageRect.width <= 0 || stageRect.height <= 0) return;
		event.preventDefault();
		const frameSize = this.#store.frameSize;
		const crop = this.#outputCrop();
		const area = this.#displayArea(frameSize, this.#store.editMode, crop);
		if (area.width <= 0 || area.height <= 0) return;
		const stage = { width: stageRect.width, height: stageRect.height };
		const deltaY = wheelDeltaPixels(event.deltaY, event.deltaMode, stage.height);
		const usable = this.#viewStage(stage);
		const box = this.#viewBox(area, stage);
		const scale = box.width / area.width;
		if (scale <= 0) return;
		const cursorX = event.clientX - stageRect.left;
		const cursorY = event.clientY - stageRect.top;
		const projectX = area.x + (cursorX - box.x) / scale;
		const projectY = area.y + (cursorY - box.y) / scale;
		const requested = clamp(this.#userZoom * Math.exp(-deltaY * VIEW_ZOOM_RATE), VIEW_ZOOM_MIN, VIEW_ZOOM_MAX);
		// The crop editor has to keep the whole clip in view, so the wheel stops
		// there instead of hiding the part of the source a crop can grow back to.
		const required = this.#requiredVisibleBox();
		const zoom = required
			? Math.min(
					requested,
					maxUserZoom(required, this.#displayBase(frameSize, crop), frameSize, usable, this.#userPanX, this.#userPanY, this.#viewZoom, VIEW_ZOOM_MIN, VIEW_ZOOM_MAX)
				)
			: requested;
		if (zoom === this.#userZoom) return;
		// Keep the point under the cursor in place.
		const fit = containRect(area, usable);
		const width = fit.width * zoom;
		const height = fit.height * zoom;
		this.#userZoom = zoom;
		this.#userPanX = cursorX - (usable.width - width) / 2 - (projectX - area.x) * (width / area.width);
		this.#userPanY = cursorY - this.#pillInset() - (usable.height - height) / 2 - (projectY - area.y) * (height / area.height);
		this.#updateLayout();
	};

	// The box the view must not cut off, which is the clip's whole display while
	// cropping it, since a crop can always be taken back out.
	#requiredVisibleBox(): CropRect | null {
		if (this.#store.editMode !== 'crop') return null;
		const editing = this.#editingClip();
		if (!editing) return null;
		return this.#clipBox(editing.placement.clip, editing.asset, this.#store.frameSize);
	}

	// While an overlay drag is held past the stage, the view zooms out so the
	// edge can keep resizing the project instead of hitting the viewport. Only
	// the boxes in frame coordinates take part: the clip crop box is bounded by
	// the clip's display, which the view already shows, so following the
	// pointer there would only move the ground under the drag.
	#beginViewDrag(): void {
		const frameSize = this.#store.frameSize;
		const crop = this.#outputCrop();
		this.#dragPointer = null;
		this.#viewBase = this.#displayBase(frameSize, crop);
		this.#viewAnchor = this.#cropOverlay.dragAnchor() ?? this.#transformOverlay.dragAnchor();
		this.#autoZoomBase = this.#viewZoom;
		this.#autoZoomLast = performance.now();
		window.addEventListener('pointermove', this.#onViewPointerMove);
		if (this.#autoZoomFrame === null) this.#autoZoomFrame = requestAnimationFrame(this.#autoZoomTick);
	}

	#endViewDrag(): void {
		window.removeEventListener('pointermove', this.#onViewPointerMove);
		if (this.#autoZoomFrame !== null) {
			cancelAnimationFrame(this.#autoZoomFrame);
			this.#autoZoomFrame = null;
		}
		this.#dragPointer = null;
		this.#viewPanX = 0;
		this.#viewPanY = 0;
		this.#viewBase = null;
		this.#viewAnchor = null;
		this.#ensureViewVisible();
		// #ensureViewVisible can bail out (an overlay without a box, a hidden
		// stage), so lay the dropped pan out anyway instead of leaving the
		// last auto-zoom frame on screen.
		this.#updateLayout();
	}

	#onViewPointerMove = (event: PointerEvent): void => {
		this.#dragPointer = { x: event.clientX, y: event.clientY };
	};

	// Grows or shrinks the view so the edit box stays reachable inside the
	// stage, so a clip or crop dragged outside the frame can be grabbed again.
	#ensureViewVisible(): void {
		const frameSize = this.#store.frameSize;
		if (frameSize.width <= 0 || frameSize.height <= 0) return;
		const box = this.#fitTarget();
		if (!box) return;
		const stage = { width: this.#stage.clientWidth, height: this.#stage.clientHeight };
		if (stage.width <= 0 || stage.height <= 0) return;
		const editMode = this.#store.editMode;
		const crop = this.#outputCrop();
		const base = this.#displayBase(frameSize, crop);
		const minimum = this.#fitZoom(box, base, frameSize, this.#viewStage(stage), -AUTO_ZOOM_TOLERANCE);
		// The project crop is the base itself, so it always fits at zoom zero
		// and the view lands on the output. The transform only zooms out,
		// keeping the view steady while the clip is resized.
		this.#viewZoom = editMode === 'transform' ? Math.max(this.#viewZoom, minimum) : minimum;
		this.#updateLayout();
	}

	// The box the view has to keep reachable. The crop editor fits the clip's
	// whole display rather than the box it edits, so every part of the source
	// stays in view to crop back to: a clip transformed partly off screen grows
	// the view, and cropping it smaller must not shrink that back.
	#fitTarget(): CropRect | null {
		return this.#requiredVisibleBox() ?? this.#overlayBox();
	}

	#fitZoom(box: CropRect, base: CropRect, frameSize: Size, stage: Size, margin: number): number {
		return fitViewZoom(box, base, frameSize, stage, this.#userZoom, this.#userPanX, this.#userPanY, margin);
	}

	// Effects draw at the project resolution, while media uses its own source
	// size. Everything that fits a clip into the frame goes through this.
	#assetSourceSize(asset: Asset, frameSize: Size): Size {
		return asset.effect ? frameSize : { width: asset.width, height: asset.height };
	}

	// The clip's display rect: the whole source fitted at the clip scale, so a
	// transform sets its size and place and a crop never moves it.
	#clipBox(clip: Clip, asset: Asset, frameSize: Size): CropRect {
		return clipDisplayRect(this.#assetSourceSize(asset, frameSize), frameSize, clip.scale, clip.offsetX, clip.offsetY);
	}

	// The part of the clip's display that its crop shows, in frame coordinates.
	// The crop region keeps its place inside the display, so the kept content
	// never moves.
	#clipContentBox(clip: Clip, asset: Asset, frameSize: Size): CropRect {
		const source = this.#assetSourceSize(asset, frameSize);
		const crop = drawnClipCrop(clip.crop, source);
		return cropDisplayRect(this.#clipBox(clip, asset, frameSize), source, crop);
	}

	// The clip an edit session works on: the selected clip where it is shown.
	// It is drawn on top of the composition, so a clip another track covers can
	// be edited as well. A clip that cannot be edited gets no box, since a box
	// that can be dragged but changes nothing is worse than none at all.
	#editingClip(): { placement: ClipPlacement; asset: Asset } | null {
		const selectedClipId = this.#store.selectedClipId;
		if (selectedClipId === null) return null;
		if (!this.#store.canEditClip(selectedClipId)) return null;
		const placement = videoPlacementsAt(this.#store.project, this.#previewTime()).find((item) => item.clip.id === selectedClipId);
		if (!placement) return null;
		const asset = this.#store.asset(placement.clip.assetId);
		return asset ? { placement, asset } : null;
	}

	// The rectangle of the active edit box, in frame coordinates.
	#overlayBox(): CropRect | null {
		const editMode = this.#store.editMode;
		const frameSize = this.#store.frameSize;
		if (editMode === 'resize') {
			return this.#outputCrop() ?? { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
		}
		if (editMode !== 'crop' && editMode !== 'transform') return null;
		const editing = this.#editingClip();
		if (!editing) return null;
		// Both clip tools work on the part of the clip the crop keeps, so a
		// cropped clip is transformed as what is on screen.
		return this.#clipContentBox(editing.placement.clip, editing.asset, frameSize);
	}

	#autoZoomTick = (): void => {
		this.#autoZoomFrame = null;
		const now = performance.now();
		const delta = Math.min(0.25, (now - this.#autoZoomLast) / 1000);
		this.#autoZoomLast = now;
		const pointer = this.#dragPointer;
		if (pointer) {
			// Only a pointer leaving the stage needs the view to follow, since
			// that is where a drag would run into the window edge. The stage
			// letterboxes the output, and the output can be dragged past while
			// the view stays put: the canvas covers the stage, so what the box
			// covers is still drawn there.
			const stage = this.#stage.getBoundingClientRect();
			const overshoot = Math.max(stage.left - pointer.x, pointer.x - stage.right, stage.top - pointer.y, pointer.y - stage.bottom, 0);
			// The drag distance past the stage edge sets the zoom target, so the
			// view follows the pointer instead of zooming while it is held.
			const target = this.#autoZoomBase + (overshoot / AUTO_ZOOM_RAMP_PIXELS) * AUTO_ZOOM_DISTANCE;
			const zoom = this.#viewZoom + (target - this.#viewZoom) * Math.min(1, delta * AUTO_ZOOM_EASE);
			if (Math.abs(zoom - this.#viewZoom) > 0.001) {
				const frameSize = this.#store.frameSize;
				const crop = this.#outputCrop();
				const base = this.#displayBase(frameSize, crop);
				this.#viewZoom = zoom;
				const area = this.#displayArea(frameSize, this.#store.editMode, crop);
				// The view zooms around the drag's planted point, so the fixed
				// sides keep their place on screen while the dragged side moves.
				this.#applyViewAnchor(base, area);
				this.#updateLayout();
				this.#cropOverlay.updateDrag(pointer.x, pointer.y);
				this.#transformOverlay.updateDrag(pointer.x, pointer.y);
			}
		}
		this.#autoZoomFrame = requestAnimationFrame(this.#autoZoomTick);
	};

	// Pans the view so the drag's planted point keeps its screen position while
	// the zoom grows, instead of the whole box moving with the base area.
	#applyViewAnchor(base: CropRect, area: CropRect): void {
		const anchor = this.#viewAnchor;
		if (!anchor) return;
		const stageRect = this.#stage.getBoundingClientRect();
		if (stageRect.width <= 0 || stageRect.height <= 0) return;
		const box = this.#viewBox(area, { width: stageRect.width, height: stageRect.height });
		const scale = area.width > 0 ? box.width / area.width : 1;
		const marginX = (area.width - base.width) / 2;
		const marginY = (area.height - base.height) / 2;
		// #displayArea places the base at area.x = base.x - margin + pan, so
		// this pan restores the anchor's original screen position.
		if (anchor.x !== null) this.#viewPanX = anchor.x - base.x + marginX - (anchor.screenX - stageRect.left - box.x) / scale;
		if (anchor.y !== null) this.#viewPanY = anchor.y - base.y + marginY - (anchor.screenY - stageRect.top - box.y) / scale;
	}

	/** Draws the composed frame (clip crops, transforms, and the project crop) to the preview canvas. */
	#drawOutput(): void {
		const context = this.#context;
		if (!context || this.#canvas.hidden) return;
		const stageWidth = this.#stage.clientWidth;
		const stageHeight = this.#stage.clientHeight;
		if (stageWidth <= 0 || stageHeight <= 0) return;

		const frameSize = this.#store.frameSize;
		const editMode = this.#store.editMode;
		// The shown area is the output base (the crop, or the frame when there
		// is none); edit modes add zoom margins while dragging past the stage.
		const crop = this.#outputCrop();
		const area = this.#displayArea(frameSize, editMode, crop);
		const box = this.#viewBox(area, { width: stageWidth, height: stageHeight });
		// The canvas covers the whole stage rather than the letterboxed frame,
		// so a box dragged past the output still shows what it covers instead of
		// bare canvas, and a zoomed-in view never allocates a huge buffer.
		const ratio = window.devicePixelRatio || 1;
		const pixelWidth = Math.max(1, Math.round(stageWidth * ratio));
		const pixelHeight = Math.max(1, Math.round(stageHeight * ratio));
		if (this.#canvas.width !== pixelWidth) this.#canvas.width = pixelWidth;
		if (this.#canvas.height !== pixelHeight) this.#canvas.height = pixelHeight;
		const unit = area.width > 0 ? box.width / area.width : 1;
		const scale = unit * ratio;
		context.setTransform(1, 0, 0, 1, 0, 0);
		context.fillStyle = '#000000';
		context.fillRect(0, 0, pixelWidth, pixelHeight);
		context.setTransform(scale, 0, 0, scale, box.x * ratio, box.y * ratio);

		// With no tool open the preview is the export, so only the output
		// rectangle is drawn. An edit tool also shows what lies outside it, since
		// that is where a box is dragged to and has to be seen while it is there.
		if (editMode === 'none') {
			const output = crop ?? { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
			context.save();
			context.beginPath();
			context.rect(output.x - area.x, output.y - area.y, output.width, output.height);
			context.clip();
		}

		// Every visible track is drawn from the bottom up, so the uncovered parts
		// of an upper clip reveal the tracks below it. An edit session works on
		// the selected clip, which is drawn on top of the composition, so a clip
		// another track covers can be reached as well. The clip crop editor draws
		// it with its whole source, so any part of it can be kept, and leaves the
		// rest of the composition as it is, so what the crop covers is visible
		// while it is made.
		const cropEditor = editMode === 'crop';
		const selectedClipId = this.#store.selectedClipId;
		const placements = videoPlacementsAt(this.#store.project, this.#previewTime());
		const hasWaveform = placements.some((placement) => this.#store.asset(placement.clip.assetId)?.effect === 'waveform');
		const audioClips = hasWaveform ? timelineAudioClips(this.#store.project, this.#store.assetMap) : [];
		if (hasWaveform) this.#loadWaveformSources(audioClips);
		const editing = editMode === 'crop' || editMode === 'transform' ? selectedClipId : null;
		const editingPlacement = editing === null ? null : (placements.find((item) => item.clip.id === editing) ?? null);
		for (const placement of clipDrawOrder(placements, editing)) {
			const asset = this.#store.asset(placement.clip.assetId);
			if (!asset) continue;
			if (asset.effect) {
				const sourceSize = this.#assetSourceSize(asset, frameSize);
				const region = drawnSourceRegion(placement, sourceSize, cropEditor, selectedClipId, placement === editingPlacement);
				const display = this.#clipBox(placement.clip, asset, frameSize);
				const dest = cropDisplayRect(display, sourceSize, region);
				if (dest.width <= 0 || dest.height <= 0) continue;
				context.save();
				context.beginPath();
				context.rect(dest.x - area.x, dest.y - area.y, dest.width, dest.height);
				context.clip();
				drawEffectContent(
					context,
					asset.effect,
					{ x: display.x - area.x, y: display.y - area.y, width: display.width, height: display.height },
					{
						time: this.#previewTime(),
						clips: audioClips,
						sources: this.#audioSamples,
						windowSeconds: WAVEFORM_WINDOW_SECONDS,
						color: asset.effectColor
					}
				);
				context.restore();
				continue;
			}
			const top = placement.clip.id === this.#currentClipId;
			const element = top ? (asset.kind === 'image' ? this.#image : this.#video) : this.#layerMedia.get(placement.trackId);
			if (!element) continue;
			let source: CanvasImageSource = element;
			if (asset.kind === 'image') {
				// Animated images are drawn from their decoded frames so they
				// follow the playhead and keep the clip's source offset; the
				// still first frame stands in until the frames are ready.
				const frame = this.#animationFrame(asset, projectTimeToSource(placement, this.#previewTime()));
				if (frame) {
					source = frame;
				} else if (!(element instanceof HTMLImageElement) || !element.complete || element.naturalWidth === 0) {
					continue;
				}
			} else if (element instanceof HTMLVideoElement) {
				if (top && this.#readyClipId !== placement.clip.id) continue;
				if (element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) continue;
			}

			// A crop keeps its place inside the clip's whole display, so the kept
			// content never moves and zooming is a transform on the clip. The crop
			// editor draws the whole source so any part of it can be kept.
			const sourceSize = this.#assetSourceSize(asset, frameSize);
			const region = drawnSourceRegion(placement, sourceSize, cropEditor, selectedClipId, placement === editingPlacement);
			const display = this.#clipBox(placement.clip, asset, frameSize);
			const dest = cropDisplayRect(display, sourceSize, region);
			context.drawImage(
				source,
				region?.x ?? 0,
				region?.y ?? 0,
				region?.width ?? sourceSize.width,
				region?.height ?? sourceSize.height,
				dest.x - area.x,
				dest.y - area.y,
				dest.width,
				dest.height
			);
		}
		if (editMode === 'none') context.restore();
	}

	// Starts decoding every audio source the waveform reads, then redraws once a
	// source is ready. A waveform following an edited timeline therefore fills
	// in as each source finishes loading instead of staying flat.
	#loadWaveformSources(clips: readonly TimelineAudioClip[]): void {
		for (const clip of clips) {
			if (this.#audioTried.has(clip.assetId) || this.#audioLoading.has(clip.assetId)) continue;
			const asset = this.#store.asset(clip.assetId);
			if (!asset) continue;
			this.#audioLoading.add(clip.assetId);
			void loadAudioSamples(asset).then((samples) => {
				this.#audioLoading.delete(clip.assetId);
				this.#audioTried.add(clip.assetId);
				if (!samples) return;
				this.#audioSamples.set(clip.assetId, samples);
				this.#drawOutput();
			});
		}
	}

	// Decodes an animated image on first use and returns the frame at a time
	// once it is ready.
	#animationFrame(asset: Asset, time: number): ImageBitmap | null {
		if (!asset.animated) return null;
		const animation = this.#animations.get(asset.id);
		if (animation) return animation.frameAt(time);
		if (!this.#animationLoading.has(asset.id)) {
			this.#animationLoading.add(asset.id);
			void animatedImageFor(asset).then((loaded) => {
				this.#animationLoading.delete(asset.id);
				if (!loaded) return;
				this.#animations.set(asset.id, loaded);
				this.#drawOutput();
			});
		}
		return null;
	}

	// Ends a pending clip load, so its continuation cannot touch a source the
	// preview has moved away from.
	#cancelClipLoad(): void {
		this.#loadToken += 1;
	}

	async #loadClip(placement: ClipPlacement, asset: Asset): Promise<void> {
		const token = (this.#loadToken += 1);
		const video = this.#video;
		if (video.src !== asset.url) {
			video.src = asset.url;
		}
		if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
			try {
				await waitForMediaEvent(video, 'loadedmetadata');
			} catch {
				// A media element that errored or timed out here cannot present a
				// frame, so the load ends instead of waiting for one again.
				return;
			}
		}
		if (token !== this.#loadToken) return;
		if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
			await waitForMediaEvent(video, 'loadeddata').catch(() => undefined);
		}
		if (token !== this.#loadToken) return;
		// The playhead moves on while the media loads, so the seek target is
		// read once everything is ready instead of at the moment the load
		// started; otherwise the picture steps back and the sound runs on.
		const sourceTime = projectTimeToSource(placement, this.#previewTime());
		video.currentTime = clamp(sourceTime, 0, Math.max(0, (video.duration || sourceTime) - SEEK_END_MARGIN));
		this.#readyClipId = placement.clip.id;
		// Playback can also have started while the load ran, so the current
		// state decides instead of the one the load began under.
		if (this.#store.playing) void video.play().catch(() => undefined);
	}

	#syncTime(placement: ClipPlacement): void {
		const video = this.#video;
		const sourceTime = projectTimeToSource(placement, this.#previewTime());
		// A paused preview follows the playhead to the frame it lands on, so a
		// slow scrub cannot leave the picture behind; during playback the
		// element advances by itself and only a large drift is worth a seek.
		const epsilon = this.#store.playing ? SEEK_EPSILON : PAUSED_SEEK_EPSILON;
		if (Math.abs(video.currentTime - sourceTime) > epsilon) {
			video.currentTime = clamp(sourceTime, 0, Math.max(0, (video.duration || sourceTime) - SEEK_END_MARGIN));
		}
	}

	#syncPlaybackState(): void {
		const video = this.#video;
		if (this.#store.playing) {
			if (video.paused && this.#readyClipId) void video.play().catch(() => undefined);
		} else if (!video.paused) {
			video.pause();
		}
		if (!this.#store.playing) this.#mixer.sync(this.#store.project, this.#store.assetMap, this.#store.playhead, false);
	}

	#stopLoop(): void {
		if (this.#frameHandle === null) return;
		cancelAnimationFrame(this.#frameHandle);
		this.#frameHandle = null;
	}

	#startLoop(): void {
		if (this.#frameHandle !== null) return;
		let last = performance.now();
		const tick = () => {
			this.#frameHandle = null;
			if (!this.#store.playing) return;
			const now = performance.now();
			const delta = Math.min(0.25, (now - last) / 1000);
			last = now;

			const project = this.#store.project;
			const placement = videoPlacementAt(project, this.#previewTime());
			if (placement && this.#readyClipId === placement.clip.id) {
				const video = this.#video;
				if (video.currentTime >= placement.clip.sourceEnd - SEEK_END_MARGIN || video.ended) {
					const next = clipEnd(placement.clip) + SEEK_END_MARGIN;
					this.#store.setPlayhead(Math.min(next, this.#store.totalDuration));
					if (next >= this.#store.totalDuration) this.#store.setPlaying(false);
				} else {
					this.#store.setPlayhead(sourceTimeToProject(placement, video.currentTime));
				}
			} else {
				const next = this.#store.playhead + delta;
				this.#store.setPlayhead(Math.min(next, this.#store.totalDuration));
				if (next >= this.#store.totalDuration) this.#store.setPlaying(false);
			}
			this.#syncLayerMedia(videoPlacementsAt(project, this.#previewTime()));
			this.#drawOutput();
			this.#mixer.sync(project, this.#store.assetMap, this.#store.playhead, this.#store.playing);
			this.#frameHandle = requestAnimationFrame(tick);
		};
		this.#frameHandle = requestAnimationFrame(tick);
	}
}
