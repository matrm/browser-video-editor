import { clamp } from '../core/math';
import { clipEnd } from '../core/project';
import { formatClock, formatTime } from '../core/time';
import type { Asset, Clip } from '../core/types';
import { DRAG_THRESHOLD, MIN_TIMELINE_WIDTH, PLAYHEAD_EDGE_MARGIN, PLAYHEAD_SCROLL_ANCHOR, SNAP_PIXELS, TICK_INTERVALS, TICK_MIN_SPACING } from './constants';
import { confirmDialog } from './confirm-dialog';
import { element, requireElement } from './dom';
import { createIcon } from './icons';
import type { ChangeType, EditorStore } from './store';

/** Renders the track timeline and handles scrubbing, selection, and trimming. */
export class TimelineView {
	#store: EditorStore;
	#scroll: HTMLElement;
	#content: HTMLElement;
	#ruler: HTMLElement;
	#rows: HTMLElement;
	#gutter: HTMLElement;
	#playhead: HTMLElement;
	#rowNodes = new Map<string, HTMLElement>();
	#headerNodes = new Map<string, HTMLElement>();
	#clipNodes = new Map<string, HTMLElement>();
	#splitButton: HTMLButtonElement;
	#duplicateButton: HTMLButtonElement;
	#deleteButton: HTMLButtonElement;
	#deleteLeftButton: HTMLButtonElement;
	#deleteRightButton: HTMLButtonElement;
	#rulerKey = '';

	constructor(store: EditorStore, root: HTMLElement) {
		this.#store = store;
		root.innerHTML = `
			<div class="timeline-toolbar">
				<div class="timeline-actions">
					<button type="button" data-action="split" title="Split the clip at the playhead (S)">Split</button>
					<button type="button" data-action="duplicate" title="Duplicate the selected clip">Duplicate</button>
					<button type="button" data-action="delete" title="Delete the selected clip">Delete</button>
					<button type="button" data-action="delete-left" title="Delete the selected clip before the playhead">Delete left</button>
					<button type="button" data-action="delete-right" title="Delete the selected clip after the playhead">Delete right</button>
				</div>
				<div class="timeline-zoom">
					<button type="button" data-action="zoom-out" title="Zoom out">-</button>
					<button type="button" data-action="zoom-fit" title="Fit the whole project">Fit</button>
					<button type="button" data-action="zoom-in" title="Zoom in">+</button>
				</div>
			</div>
			<div class="timeline-body">
				<div class="timeline-gutter">
					<div class="timeline-gutter-ruler"></div>
				</div>
				<div class="timeline-scroll">
					<div class="timeline-content">
						<div class="timeline-ruler"></div>
						<div class="timeline-rows"></div>
						<div class="timeline-playhead"></div>
					</div>
				</div>
			</div>`;

		this.#scroll = requireElement(root, '.timeline-scroll');
		this.#content = requireElement(root, '.timeline-content');
		this.#ruler = requireElement(root, '.timeline-ruler');
		this.#rows = requireElement(root, '.timeline-rows');
		this.#gutter = requireElement(root, '.timeline-gutter');
		this.#playhead = requireElement(root, '.timeline-playhead');
		this.#splitButton = requireElement(root, '[data-action="split"]');
		this.#duplicateButton = requireElement(root, '[data-action="duplicate"]');
		this.#deleteButton = requireElement(root, '[data-action="delete"]');
		this.#deleteLeftButton = requireElement(root, '[data-action="delete-left"]');
		this.#deleteRightButton = requireElement(root, '[data-action="delete-right"]');

		this.#splitButton.addEventListener('click', () => this.#store.splitAtPlayhead());
		this.#duplicateButton.addEventListener('click', () => this.#store.duplicateSelected());
		this.#deleteButton.addEventListener('click', () => this.#store.deleteSelected());
		this.#deleteLeftButton.addEventListener('click', () => this.#store.deleteSelectedLeft());
		this.#deleteRightButton.addEventListener('click', () => this.#store.deleteSelectedRight());
		requireElement(root, '[data-action="zoom-in"]').addEventListener('click', () => this.#store.setZoom(this.#store.zoom * 1.5));
		requireElement(root, '[data-action="zoom-out"]').addEventListener('click', () => this.#store.setZoom(this.#store.zoom / 1.5));
		requireElement(root, '[data-action="zoom-fit"]').addEventListener('click', () => this.#fit());
		this.#ruler.addEventListener('pointerdown', this.#onRulerPointerDown);
		this.#rows.addEventListener('pointerdown', this.#onRowsPointerDown);
		this.#rows.addEventListener('dblclick', this.#onRowsDoubleClick);
		this.#rows.addEventListener('click', this.#onRowsClick);
		this.#gutter.addEventListener('click', this.#onGutterClick);
		document.addEventListener('pointerdown', this.#onDocumentPointerDown);
		window.addEventListener('resize', this.#onWindowResize);

		store.subscribe((changes) => this.#render(changes));
		this.#renderAll();
	}

	#renderAll(): void {
		this.#renderTracks();
		this.#renderRuler();
		this.#renderClips();
		this.#renderSelection();
		this.#updateWidth();
		this.#renderPlayhead();
		this.#renderButtons();
	}

	#render(changes: ReadonlySet<ChangeType>): void {
		if (changes.has('project') || changes.has('assets') || changes.has('zoom')) {
			this.#renderTracks();
			this.#renderRuler();
			this.#renderClips();
		}
		if (changes.has('project') || changes.has('selection')) this.#renderSelection();
		// The content width bounds the scroll change the playhead makes, so it
		// has to be in place first or the scroll is clamped to the old width.
		this.#updateWidth();
		// A moving playhead or a changing scale can carry it out of view, while
		// an edit in place must not scroll the timeline away from the user.
		if (changes.has('playhead') || changes.has('zoom')) this.#renderPlayhead();
		if (changes.has('project') || changes.has('selection') || changes.has('playhead')) this.#renderButtons();
	}

	#renderTracks(): void {
		const tracks = this.#store.project.tracks;
		const selectedTrackId = this.#store.selectedTrackId;
		// Numbers count down so the newest track, at the top, has the highest one.
		let videoIndex = tracks.filter((track) => track.kind === 'video').length + 1;
		let audioIndex = tracks.filter((track) => track.kind === 'audio').length + 1;
		let index = 0;
		for (const track of tracks) {
			const label = track.kind === 'video' ? `Video ${(videoIndex -= 1)}` : `Audio ${(audioIndex -= 1)}`;
			let row = this.#rowNodes.get(track.id);
			if (!row) {
				row = element('div', 'timeline-track');
				row.dataset.trackId = track.id;
				this.#rowNodes.set(track.id, row);
			}
			row.classList.toggle('is-selected', track.id === selectedTrackId);
			insertNodeAt(this.#rows, row, index);

			let header = this.#headerNodes.get(track.id);
			if (!header) {
				header = element('div', 'track-header');
				header.dataset.trackId = track.id;
				const trackId = track.id;
				const labelNode = element('span', 'track-label');
				const lock = element('button', 'icon track-lock');
				lock.type = 'button';
				lock.dataset.action = 'lock-track';
				const toggle = element('button', 'icon track-toggle');
				toggle.type = 'button';
				toggle.dataset.action = 'toggle-track';
				const volume = element('button', 'icon track-volume');
				volume.type = 'button';
				volume.dataset.action = 'track-volume';
				const popup = element('div', 'track-volume-popup');
				popup.hidden = true;
				const input = document.createElement('input');
				input.type = 'range';
				input.min = '0';
				input.max = '100';
				input.step = '1';
				input.value = '100';
				input.dataset.action = 'track-volume-input';
				input.title = 'Track volume';
				const valueLabel = element('span', 'track-volume-value', '100%');
				// The drag is one undo step. The release is watched on the window
				// because a range input fires no change event when the pointer
				// leaves it without moving the value.
				let adjusting = false;
				let release: (() => void) | null = null;
				let endOnPointerDown: (() => void) | null = null;
				const dropRelease = () => {
					if (release === null) return;
					window.removeEventListener('pointerup', release);
					window.removeEventListener('pointercancel', release);
					release = null;
				};
				const dropPointerWatch = () => {
					if (endOnPointerDown === null) return;
					window.removeEventListener('pointerdown', endOnPointerDown, true);
					endOnPointerDown = null;
				};
				const endAdjust = () => {
					dropRelease();
					dropPointerWatch();
					if (!adjusting) return;
					adjusting = false;
					delete popup.dataset.adjusting;
					this.#store.endHistoryGroup();
				};
				const beginAdjust = () => {
					if (adjusting) return;
					adjusting = true;
					// The render skips the popup while a drag is in progress, since
					// rewriting the value the pointer is setting fights the drag.
					popup.dataset.adjusting = 'true';
					this.#store.beginHistoryGroup();
					// A keyboard adjustment stays open until focus leaves, so a
					// press that starts the next edit has to close it first or
					// that edit joins the volume undo step.
					endOnPointerDown = () => endAdjust();
					window.addEventListener('pointerdown', endOnPointerDown, true);
				};
				input.addEventListener('pointerdown', () => {
					beginAdjust();
					// A drag that is already open watches for its own release, so
					// the watch is replaced rather than doubled.
					dropRelease();
					const onRelease = () => endAdjust();
					release = onRelease;
					window.addEventListener('pointerup', onRelease);
					window.addEventListener('pointercancel', onRelease);
				});
				input.addEventListener('input', () => {
					// A keyboard step fires the input event without any pointer
					// event, so the group starts here as well, or every step
					// would be an undo step of its own.
					beginAdjust();
					valueLabel.textContent = `${input.value}%`;
					this.#store.setTrackVolume(trackId, Number(input.value) / 100);
				});
				// The interaction ends when the pointer is released or the slider
				// is left behind; a change event fires on every keyboard step, so
				// it cannot end it.
				input.addEventListener('blur', endAdjust);
				popup.append(input, valueLabel);
				const remove = element('button', 'icon track-delete');
				remove.type = 'button';
				remove.dataset.action = 'delete-track';
				remove.title = 'Delete track';
				remove.append(createIcon('trash'));
				header.append(labelNode, lock, toggle, volume, popup, remove);
				this.#headerNodes.set(track.id, header);
			}
			const labelNode = header.querySelector<HTMLElement>('.track-label');
			if (labelNode) labelNode.textContent = label;
		const lock = header.querySelector<HTMLButtonElement>('.track-lock');
		if (lock) {
			// Only replace the icon when it changes so a focused button never
			// has its children swapped during a re-render.
			const icon = track.locked ? 'lock' : 'unlock';
			if (lock.dataset.icon !== icon) {
				lock.dataset.icon = icon;
				lock.replaceChildren(createIcon(icon));
			}
			lock.title = track.locked ? 'Unlock track' : 'Lock track (clips cannot be edited)';
			lock.classList.toggle('is-on', track.locked);
			lock.setAttribute('aria-pressed', String(track.locked));
		}
			header.classList.toggle('is-locked', track.locked);
			// The store refuses to delete a locked track, so the button cannot
			// offer an action that would end in a silent no-op.
			const remove = header.querySelector<HTMLButtonElement>('.track-delete');
			if (remove) {
				remove.disabled = track.locked;
				remove.title = track.locked ? 'Unlock the track to delete it' : 'Delete track';
			}
			const isVideo = track.kind === 'video';
			// Only replace the icon when it changes so a focused button never
			// has its children swapped during a re-render.
			const toggle = header.querySelector<HTMLButtonElement>('.track-toggle');
			if (toggle) {
				toggle.hidden = !isVideo;
				const icon = track.enabled ? 'eye' : 'eye-off';
				if (toggle.dataset.icon !== icon) {
					toggle.dataset.icon = icon;
					toggle.replaceChildren(createIcon(icon));
				}
				toggle.title = track.enabled ? 'Hide track' : 'Show track';
				toggle.classList.toggle('is-off', !track.enabled);
				toggle.setAttribute('aria-pressed', String(!track.enabled));
			}
			const volume = header.querySelector<HTMLButtonElement>('.track-volume');
			const popup = header.querySelector<HTMLElement>('.track-volume-popup');
			const volumeInput = popup?.querySelector<HTMLInputElement>('input');
			const volumeValue = popup?.querySelector<HTMLElement>('.track-volume-value');
			if (volume && volumeInput) {
				const muted = track.volume <= 0;
				const icon = muted ? 'volume-off' : track.volume >= 1 ? 'volume-high' : 'volume';
				if (volume.dataset.icon !== icon) {
					volume.dataset.icon = icon;
					volume.replaceChildren(createIcon(icon));
				}
				volume.hidden = isVideo;
				volume.title = `Track volume: ${Math.round(track.volume * 100)}%`;
				volume.classList.toggle('is-off', muted);
				volume.setAttribute('aria-pressed', String(muted));
				// An open popup still follows the store: a change made elsewhere,
				// like an undo, has to reach it, because the value it shows is
				// where the next drag on the slider starts from.
				if (popup && (popup.hidden || popup.dataset.adjusting !== 'true')) {
					volumeInput.value = String(Math.round(track.volume * 100));
					if (volumeValue) volumeValue.textContent = `${volumeInput.value}%`;
				}
			}
			const mutedTrack = isVideo ? !track.enabled : track.volume <= 0;
			header.classList.toggle('is-selected', track.id === selectedTrackId);
			header.classList.toggle('is-off', mutedTrack);
			row.classList.toggle('is-off', mutedTrack);
			row.classList.toggle('is-locked', track.locked);
			insertNodeAt(this.#gutter, header, index + 1);
			index += 1;
		}

		for (const [trackId, node] of this.#rowNodes) {
			if (tracks.some((track) => track.id === trackId)) continue;
			node.remove();
			this.#rowNodes.delete(trackId);
		}
		for (const [trackId, node] of this.#headerNodes) {
			if (tracks.some((track) => track.id === trackId)) continue;
			node.remove();
			this.#headerNodes.delete(trackId);
		}
	}

	#renderRuler(): void {
		const duration = this.#store.totalDuration;
		const zoom = this.#store.zoom;
		// The viewport decides which labels run past the scrollable area, and it
		// changes with the layout rather than with the timeline, so it is part of
		// what makes the ruler worth rebuilding.
		const rulerKey = `${duration}:${zoom}:${this.#scroll.clientWidth}`;
		if (this.#rulerKey === rulerKey) return;
		this.#rulerKey = rulerKey;
		this.#ruler.replaceChildren();
		this.#ruler.hidden = duration <= 0;
		if (duration <= 0) return;
		const interval = chooseTickInterval(zoom);
		const useClock = interval >= 1;
		const ticks: HTMLElement[] = [];
		for (const time of rulerTickTimes(duration, interval)) {
			const tick = element('div', 'ruler-tick');
			tick.style.left = `${time * zoom}px`;
			tick.textContent = useClock ? formatClock(time) : formatTime(time);
			ticks.push(tick);
		}
		this.#ruler.append(...ticks);
		// Labels that would cross the right edge are drawn to the left of their
		// tick so they never extend the scrollable timeline area. The area is
		// as wide as the content, which keeps a minimum width and fills the
		// viewport when it is wider.
		const contentWidth = Math.max(duration * zoom, this.#scroll.clientWidth, MIN_TIMELINE_WIDTH);
		for (const tick of ticks) {
			if (tick.offsetLeft + tick.offsetWidth > contentWidth) tick.classList.add('is-end');
		}
	}

	#renderClips(): void {
		const zoom = this.#store.zoom;
		const seen = new Set<string>();
		for (const track of this.#store.project.tracks) {
			const row = this.#rowNodes.get(track.id);
			if (!row) continue;
			for (const clip of track.clips) {
				seen.add(clip.id);
				let node = this.#clipNodes.get(clip.id);
				if (!node) {
					node = this.#createClipNode(clip.id);
					this.#clipNodes.set(clip.id, node);
				}
				if (node.parentElement !== row) row.append(node);
				const duration = Math.max(0, clip.sourceEnd - clip.sourceStart);
				node.style.left = `${clip.start * zoom}px`;
				node.style.width = `${Math.max(2, duration * zoom)}px`;
				const label = node.querySelector<HTMLElement>('.timeline-clip-label');
				const asset = this.#store.asset(clip.assetId);
				if (label) label.textContent = asset ? asset.name : 'Missing media';
				this.#applyThumbnail(node, asset, track.kind === 'video');
				node.classList.toggle('is-locked', track.locked);
			}
		}
		for (const [clipId, node] of this.#clipNodes) {
			if (seen.has(clipId)) continue;
			node.remove();
			this.#clipNodes.delete(clipId);
		}
	}

	// Video clips show one captured frame at their head, while images fill the
	// clip with their captured still so animated images do not play on the
	// timeline. Audio and failed captures keep the flat fill.
	#applyThumbnail(node: HTMLElement, asset: Asset | undefined, visual: boolean): void {
		const url = visual && asset ? asset.thumbnail ?? (asset.kind === 'image' ? asset.url : null) : null;
		const key = asset && url ? `${asset.id}:${asset.kind}` : '';
		if (node.dataset.thumb === key) return;
		node.dataset.thumb = key;
		node.classList.toggle('has-thumbnail', key !== '');
		node.classList.toggle('is-video', key !== '' && asset?.kind === 'video');
		node.classList.toggle('is-image', key !== '' && asset?.kind === 'image');
		if (key === '') node.style.removeProperty('--clip-thumb');
		else node.style.setProperty('--clip-thumb', `url("${url}")`);
	}

	#createClipNode(clipId: string): HTMLElement {
		const node = element('div', 'timeline-clip');
		node.dataset.clipId = clipId;
		const start = element('div', 'clip-handle clip-handle-start');
		start.dataset.handle = 'start';
		const end = element('div', 'clip-handle clip-handle-end');
		end.dataset.handle = 'end';
		node.append(element('span', 'timeline-clip-label'), start, end);
		return node;
	}

	#renderSelection(): void {
		const selectedClipId = this.#store.selectedClipId;
		const selectedTrackId = this.#store.selectedTrackId;
		for (const [clipId, node] of this.#clipNodes) {
			node.classList.toggle('is-selected', clipId === selectedClipId);
		}
		for (const [trackId, node] of this.#rowNodes) {
			node.classList.toggle('is-selected', trackId === selectedTrackId);
		}
		for (const [trackId, node] of this.#headerNodes) {
			node.classList.toggle('is-selected', trackId === selectedTrackId);
		}
	}

	#renderPlayhead(): void {
		const x = this.#store.playhead * this.#store.zoom;
		this.#playhead.style.transform = `translateX(${x}px)`;
		const scroll = this.#scroll;
		const viewLeft = scroll.scrollLeft;
		const viewRight = viewLeft + scroll.clientWidth;
		if (x < viewLeft || x > viewRight - PLAYHEAD_EDGE_MARGIN) {
			scroll.scrollLeft = Math.max(0, x - scroll.clientWidth * PLAYHEAD_SCROLL_ANCHOR);
		}
	}

	#renderButtons(): void {
		this.#splitButton.disabled = !this.#store.canSplitAtPlayhead();
		this.#duplicateButton.disabled = !this.#store.canDuplicateSelected();
		this.#deleteButton.disabled = !this.#store.canDeleteSelected();
		this.#deleteLeftButton.disabled = !this.#store.canDeleteLeft();
		this.#deleteRightButton.disabled = !this.#store.canDeleteRight();
	}

	#updateWidth(): void {
		const width = Math.max(this.#store.totalDuration * this.#store.zoom, MIN_TIMELINE_WIDTH);
		this.#content.style.width = `${width}px`;
	}

	#fit(): void {
		const duration = this.#store.totalDuration;
		if (duration <= 0) return;
		const available = Math.max(MIN_TIMELINE_WIDTH, this.#scroll.clientWidth - PLAYHEAD_EDGE_MARGIN);
		this.#store.setZoom(available / duration);
	}

	#rawTimeFromClientX(clientX: number, origin: number): number {
		return (clientX - origin) / this.#store.zoom;
	}

	#timeFromClientX(clientX: number, origin: number): number {
		return clamp(this.#rawTimeFromClientX(clientX, origin), 0, this.#store.totalDuration);
	}

	// The place on the content a gesture starts at. The view scrolls to keep
	// the playhead in sight, and the content slides under the pointer while it
	// does, so a gesture measures from where it began rather than from the
	// content as it stands.
	#gestureOrigin(): number {
		return this.#content.getBoundingClientRect().left;
	}

	#onRulerPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0) return;
		this.#startScrub(event);
	};

	// The viewport decides which ruler labels run past the scrollable area, and
	// a window resize changes it without a store change to render on.
	#onWindowResize = (): void => {
		this.#renderRuler();
	};

	#onRowsPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0) return;
		const target = event.target as HTMLElement;
		const clipNode = target.closest<HTMLElement>('.timeline-clip');
		if (!clipNode) {
			// Empty space on a track only selects it. The playhead stays where
			// it is, so picking a track does not move the view of the project.
			const row = target.closest<HTMLElement>('.timeline-track');
			if (row?.dataset.trackId) this.#store.selectTrack(row.dataset.trackId);
			return;
		}
		const clipId = clipNode.dataset.clipId;
		if (!clipId) return;
		this.#store.selectClip(clipId);
		const handle = target.closest<HTMLElement>('.clip-handle');
		if (!handle) {
			this.#startMove(event, clipId);
			return;
		}
		const edge = handle.dataset.handle === 'start' ? 'start' : 'end';
		this.#startTrim(event, clipId, edge);
	};

	#onRowsDoubleClick = (event: MouseEvent): void => {
		const clip = this.#clipFromEvent(event);
		if (!clip) return;
		this.#store.setPlaying(false);
		this.#store.setPlayhead(clip.start);
	};

	// A third click moves the playhead to the end of the clip instead.
	#onRowsClick = (event: MouseEvent): void => {
		if (event.detail !== 3) return;
		const clip = this.#clipFromEvent(event);
		if (!clip) return;
		this.#store.setPlaying(false);
		this.#store.setPlayhead(clipEnd(clip));
	};

	#clipFromEvent(event: MouseEvent): Clip | null {
		const clipNode = (event.target as HTMLElement).closest<HTMLElement>('.timeline-clip');
		const clipId = clipNode?.dataset.clipId;
		return clipId ? this.#clipOf(clipId) : null;
	}

	#onGutterClick = (event: MouseEvent): void => {
		const target = event.target as HTMLElement;
		const header = target.closest<HTMLElement>('.track-header');
		const trackId = header?.dataset.trackId;
		if (!header || !trackId) return;
		if (target.closest('[data-action="delete-track"]')) {
			void this.#confirmRemoveTrack(trackId);
			return;
		}
		if (target.closest('[data-action="toggle-track"]')) {
			const track = this.#store.project.tracks.find((item) => item.id === trackId);
			if (track) this.#store.setTrackEnabled(trackId, !track.enabled);
			return;
		}
		if (target.closest('[data-action="lock-track"]')) {
			const track = this.#store.project.tracks.find((item) => item.id === trackId);
			if (track) this.#store.setTrackLocked(trackId, !track.locked);
			return;
		}
		if (target.closest('[data-action="track-volume"]')) {
			const popup = header.querySelector<HTMLElement>('.track-volume-popup');
			const input = popup?.querySelector<HTMLInputElement>('input');
			const valueLabel = popup?.querySelector<HTMLElement>('.track-volume-value');
			const track = this.#store.project.tracks.find((item) => item.id === trackId);
			if (!popup || !input || !track) return;
			const opening = popup.hidden;
			this.#closeVolumePopups();
			popup.hidden = !opening;
			if (opening) {
				input.value = String(Math.round(track.volume * 100));
				if (valueLabel) valueLabel.textContent = `${input.value}%`;
				// Center the popup over its button and tuck it just above it. The
				// transform centers it, so the text width never shifts it.
				const buttonRect = (target.closest('[data-action="track-volume"]') as HTMLElement).getBoundingClientRect();
				const headerRect = header.getBoundingClientRect();
				popup.style.left = `${Math.round(buttonRect.left - headerRect.left + buttonRect.width / 2)}px`;
				popup.style.right = 'auto';
				popup.style.bottom = `${Math.round(headerRect.bottom - buttonRect.top + 6)}px`;
			}
			return;
		}
		if (target.closest('.track-volume-popup')) return;
		this.#store.selectTrack(trackId);
	};

	#onDocumentPointerDown = (event: PointerEvent): void => {
		const target = event.target as HTMLElement;
		if (target.closest('.track-volume-popup') || target.closest('[data-action="track-volume"]')) return;
		this.#closeVolumePopups();
	};

	#closeVolumePopups(): void {
		for (const header of this.#headerNodes.values()) {
			const popup = header.querySelector<HTMLElement>('.track-volume-popup');
			if (popup) popup.hidden = true;
		}
	}

	async #confirmRemoveTrack(trackId: string): Promise<void> {
		const track = this.#store.project.tracks.find((item) => item.id === trackId);
		if (!track) return;
		const label = track.kind === 'video' ? 'video track' : 'audio track';
		const confirmed = await confirmDialog(`Delete this ${label} and all of its clips?`);
		if (confirmed) this.#store.removeTrack(trackId);
	}

	#startScrub(event: PointerEvent): void {
		this.#store.setPlaying(false);
		const origin = this.#gestureOrigin();
		this.#store.setPlayhead(this.#timeFromClientX(event.clientX, origin));
		const onMove = (moveEvent: PointerEvent) => {
			this.#store.setPlayhead(this.#timeFromClientX(moveEvent.clientX, origin));
		};
		const onUp = () => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
		event.preventDefault();
	}

	#startMove(event: PointerEvent, clipId: string): void {
		if (this.#store.isClipLocked(clipId)) return;
		const clip = this.#clipOf(clipId);
		if (!clip) return;
		const initial = clip.start;
		const origin = this.#gestureOrigin();
		const startTime = this.#rawTimeFromClientX(event.clientX, origin);
		const node = this.#clipNodes.get(clipId);
		let dragging = false;
		const onMove = (moveEvent: PointerEvent) => {
			if (!dragging) {
				const moved = Math.abs(moveEvent.clientX - event.clientX) >= DRAG_THRESHOLD || Math.abs(moveEvent.clientY - event.clientY) >= DRAG_THRESHOLD;
				if (!moved) return;
				dragging = true;
				node?.classList.add('is-dragging');
				this.#store.beginHistoryGroup();
			}
			const projectTime = this.#rawTimeFromClientX(moveEvent.clientX, origin);
			const trackId = this.#trackIdForDrag(clipId, moveEvent.clientX, moveEvent.clientY);
			if (!trackId) return;
			this.#store.moveClip(clipId, trackId, initial + (projectTime - startTime), SNAP_PIXELS / this.#store.zoom);
		};
		const onUp = () => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
			if (!dragging) return;
			node?.classList.remove('is-dragging');
			this.#store.endTrim(clipId);
			this.#store.endHistoryGroup();
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
		event.preventDefault();
	}

	#clipOf(clipId: string): Clip | null {
		for (const track of this.#store.project.tracks) {
			const clip = track.clips.find((item) => item.id === clipId);
			if (clip) return clip;
		}
		return null;
	}

	#trackIdOfClip(clipId: string): string | null {
		return this.#store.project.tracks.find((track) => track.clips.some((clip) => clip.id === clipId))?.id ?? null;
	}

	#trackIdAtPoint(clientX: number, clientY: number): string | null {
		const node = document.elementFromPoint(clientX, clientY);
		return node?.closest<HTMLElement>('.timeline-track')?.dataset.trackId ?? null;
	}

	// The track a dragged clip lands on. A pointer over a track that cannot hold
	// the clip leaves it on the one it came from, which keeps it following the
	// pointer instead of freezing where it was.
	#trackIdForDrag(clipId: string, clientX: number, clientY: number): string | null {
		const hovered = this.#trackIdAtPoint(clientX, clientY);
		if (hovered !== null && this.#trackHolds(hovered, clipId)) return hovered;
		return this.#trackIdOfClip(clipId);
	}

	#trackHolds(trackId: string, clipId: string): boolean {
		const source = this.#store.project.tracks.find((track) => track.clips.some((clip) => clip.id === clipId));
		const target = this.#store.project.tracks.find((track) => track.id === trackId);
		if (!source || !target) return false;
		// A hidden track is skipped by the preview and by the export, so a clip
		// cannot land on a different one. The track it already belongs to is
		// still a valid destination for a move along that track.
		return target.kind === source.kind && !target.locked && (target.enabled || target.id === source.id);
	}

	#startTrim(event: PointerEvent, clipId: string, edge: 'start' | 'end'): void {
		if (this.#store.isClipLocked(clipId)) return;
		const track = this.#store.project.tracks.find((item) => item.clips.some((clip) => clip.id === clipId));
		const clip = track?.clips.find((item) => item.id === clipId);
		if (!clip) return;
		// The handle sits inside the clip, so the edge follows the pointer delta
		// instead of jumping to the pointer position on the first move. Times are
		// not clamped to the project duration here so clips can grow.
		const initial = edge === 'start' ? clip.sourceStart : clip.sourceEnd;
		const origin = this.#gestureOrigin();
		const startTime = this.#rawTimeFromClientX(event.clientX, origin);
		let dragging = false;
		const onMove = (moveEvent: PointerEvent) => {
			if (!dragging) {
				const moved = Math.abs(moveEvent.clientX - event.clientX) >= DRAG_THRESHOLD || Math.abs(moveEvent.clientY - event.clientY) >= DRAG_THRESHOLD;
				if (!moved) return;
				dragging = true;
				this.#store.beginHistoryGroup();
			}
			const projectTime = this.#rawTimeFromClientX(moveEvent.clientX, origin);
			this.#store.trim(clipId, edge, initial + (projectTime - startTime), SNAP_PIXELS / this.#store.zoom);
		};
		const onUp = () => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onUp);
			if (!dragging) return;
			this.#store.endTrim(clipId);
			this.#store.endHistoryGroup();
		};
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onUp);
		event.preventDefault();
	}
}

// Inserts or moves a node without touching it when it is already in place, so
// re-renders never disturb focus or scroll anchoring.
function insertNodeAt(container: HTMLElement, node: HTMLElement, index: number): void {
	if (container.children[index] === node) return;
	container.insertBefore(node, container.children[index] ?? null);
}

/** Picks the smallest ruler interval that keeps labels readable at a zoom level. */
export function chooseTickInterval(zoom: number): number {
	for (const interval of TICK_INTERVALS) {
		if (interval * zoom >= TICK_MIN_SPACING) return interval;
	}
	return TICK_INTERVALS[TICK_INTERVALS.length - 1];
}

// Ruler times are exact multiples of the interval, and a multiple that lands a
// hair past the duration is the end tick rather than a time beyond the project.
const TICK_TOLERANCE = 1e-9;

/**
 * Lists the ruler tick times for a duration, ending with the last whole
 * interval at or before it. Ticks never go past the project end, so they
 * cannot widen the scrollable timeline area.
 */
export function rulerTickTimes(duration: number, interval: number): number[] {
	const times: number[] = [];
	for (let index = 0; ; index += 1) {
		const time = index * interval;
		if (time > duration + TICK_TOLERANCE) break;
		times.push(time < duration ? time : duration);
	}
	return times;
}
