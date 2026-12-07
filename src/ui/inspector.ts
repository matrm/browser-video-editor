import { type Size } from '../core/geometry';
import { clipDisplayScale, clipDuration } from '../core/selectors';
import { formatTime } from '../core/time';
import type { Asset, Clip } from '../core/types';
import { element, requireElement } from './dom';
import type { ChangeType, EditorStore } from './store';

/** Shows the project output settings, the selected clip, and the edit history. */
export class InspectorView {
	#store: EditorStore;
	#projectBody: HTMLElement;
	#selectionBody: HTMLElement;
	#selectionHeading: HTMLElement;
	#historyBody: HTMLElement;
	#sliderDragging = false;
	#sliderRelease: (() => void) | null = null;
	#sliderPointerWatch: (() => void) | null = null;

	constructor(store: EditorStore, root: HTMLElement) {
		this.#store = store;
		root.innerHTML = `
			<section class="inspector-section">
				<h2>Project</h2>
				<div class="project-body"></div>
			</section>
			<section class="inspector-section">
				<h2 class="selection-heading">Selected clip</h2>
				<div class="selection-body"></div>
			</section>
			<section class="inspector-section">
				<h2>History</h2>
				<div class="history-body"></div>
			</section>`;
		this.#projectBody = requireElement(root, '.project-body');
		this.#selectionBody = requireElement(root, '.selection-body');
		this.#selectionHeading = requireElement(root, '.selection-heading');
		this.#historyBody = requireElement(root, '.history-body');
		this.#historyBody.addEventListener('click', this.#onHistoryClick);
		store.subscribe((changes) => this.#render(changes));
		this.#render(new Set<ChangeType>(['project', 'selection', 'editMode', 'history']));
	}

	#render(changes: ReadonlySet<ChangeType>): void {
		if (changes.has('project') || changes.has('editMode')) this.#renderProject();
		if (changes.has('project') || changes.has('selection') || changes.has('editMode')) this.#renderSelection();
		if (changes.has('history')) this.#renderHistory();
	}

	#renderProject(): void {
		const hasFrame = this.#store.hasFrame;
		const nodes: Node[] = [this.#detail('Resolution', hasFrame ? formatSize(this.#store.outputSize) : 'Not set')];
		this.#projectBody.replaceChildren(...nodes);
	}

	#renderSelection(): void {
		// While a slider is dragged, leave the DOM alone so the drag is not
		// interrupted by re-renders.
		if (this.#sliderDragging) return;
		const clip = this.#store.selectedClip();
		if (!clip) {
			this.#selectionHeading.textContent = 'Selected clip';
			this.#selectionBody.replaceChildren(element('p', 'hint', 'Select a clip in the timeline to trim, crop, or transform it.'));
			return;
		}
		const asset = this.#store.asset(clip.assetId);
		const trackKind = this.#store.clipTrackKind(clip.id);
		const locked = this.#store.isClipLocked(clip.id);
		const heading =
			trackKind === 'audio' ? 'Selected audio' : asset?.effect ? 'Selected effect' : asset?.kind === 'image' ? 'Selected image' : 'Selected video';
		this.#selectionHeading.textContent = heading;
		const nodes: Node[] = [];
		const name = element('p', 'selection-name', asset ? asset.name : 'Missing media');
		name.title = asset ? asset.name : 'Missing media';
		nodes.push(name);
		nodes.push(this.#detail('Start', formatTime(clip.start)));
		nodes.push(this.#detail('End', formatTime(clip.start + clipDuration(clip))));
		nodes.push(this.#detail('Clip length', formatTime(clipDuration(clip))));
		// Still images resize freely, so only timed media has a source to trim from.
		if (asset && (asset.kind !== 'image' || asset.animated)) {
			nodes.push(this.#detail('Start trim', formatTime(clip.sourceStart)));
			nodes.push(this.#detail('End trim', formatTime(Math.max(0, asset.duration - clip.sourceEnd))));
		}
		if (locked) nodes.push(element('p', 'hint', 'The track is locked. Unlock it to make edits.'));

		if (trackKind === 'audio') {
			nodes.push(this.#sliderRow('Volume', 0, Math.round(clip.volume * 100), locked, (value) => this.#store.setClipVolume(clip.id, value / 100)));
		}

		if (trackKind === 'video') {
			const cropSection = element('div', 'selection-section');
			cropSection.append(element('h3', '', 'Crop'));
			cropSection.append(this.#detail('Source region', describeCrop(clip)));
			nodes.push(cropSection);

			const transformSection = element('div', 'selection-section');
			transformSection.append(element('h3', '', 'Transform'));
			transformSection.append(this.#detail('Scale', describeScale(clip, asset, this.#store.frameSize)));
			transformSection.append(this.#detail('Position', `${clip.offsetX}, ${clip.offsetY}`));
			nodes.push(transformSection);
		}

		this.#selectionBody.replaceChildren(...nodes);
	}

	#renderHistory(): void {
		const states = this.#store.historyStates;
		const current = this.#store.historyIndex;
		const nodes = states.map((state, index) => {
			const item = element('button', 'history-item', state.label);
			item.type = 'button';
			item.dataset.index = String(index);
			item.disabled = index === current;
			item.classList.toggle('is-current', index === current);
			item.classList.toggle('is-undone', state.undone);
			return item;
		});
		this.#historyBody.replaceChildren(...nodes);
		// A new action appends at the bottom and a jump moves the current state
		// along the list, so scroll the list itself to keep it in view.
		const currentItem = this.#historyBody.querySelector<HTMLElement>('.history-item.is-current');
		if (currentItem) {
			const list = this.#historyBody.getBoundingClientRect();
			const item = currentItem.getBoundingClientRect();
			if (item.bottom > list.bottom) this.#historyBody.scrollTop += item.bottom - list.bottom;
			else if (item.top < list.top) this.#historyBody.scrollTop -= list.top - item.top;
		}
	}

	#onHistoryClick = (event: MouseEvent): void => {
		const item = (event.target as HTMLElement).closest<HTMLElement>('.history-item[data-index]');
		if (!item) return;
		this.#store.jumpToHistory(Number(item.dataset.index));
	};

	#sliderRow(label: string, min: number, value: number, disabled: boolean, onInput: (value: number) => void): HTMLElement {
		const row = element('label', 'slider-row');
		const input = document.createElement('input');
		input.type = 'range';
		input.min = String(min);
		input.max = '100';
		input.step = '1';
		input.disabled = disabled;
		input.value = String(value);
		const output = element('span', 'detail-value', `${input.value}%`);
		input.addEventListener('pointerdown', () => this.#beginSliderDrag());
		input.addEventListener('input', () => {
			// A keyboard step fires input without any pointer event, so the
			// interaction starts here as well or the re-render would replace
			// the focused element after the first step.
			this.#beginSliderDrag();
			output.textContent = `${input.value}%`;
			onInput(Number(input.value));
		});
		// The interaction ends when the pointer is released or the slider is
		// left behind; a change event fires on every keyboard step, so it
		// cannot end it.
		input.addEventListener('blur', () => this.#endSliderDrag());
		row.append(element('span', 'detail-label', label), input, output);
		return row;
	}

	// The drag is one undo step. The release is watched on the window because a
	// range input fires no change event when the pointer leaves it without
	// moving the value, and the release can then land outside the input.
	#beginSliderDrag(): void {
		if (this.#sliderDragging) return;
		this.#sliderDragging = true;
		this.#store.beginHistoryGroup();
		this.#sliderRelease = () => this.#endSliderDrag();
		window.addEventListener('pointerup', this.#sliderRelease);
		window.addEventListener('pointercancel', this.#sliderRelease);
		// A keyboard adjustment stays open until focus leaves, so a press that
		// starts the next edit has to close it first. The press can also start a
		// new drag on this slider, so the slider must stay in the document.
		this.#sliderPointerWatch = () => this.#endSliderDrag(false);
		window.addEventListener('pointerdown', this.#sliderPointerWatch, true);
	}

	#endSliderDrag(renderSelection = true): void {
		const release = this.#sliderRelease;
		this.#sliderRelease = null;
		if (release) {
			window.removeEventListener('pointerup', release);
			window.removeEventListener('pointercancel', release);
		}
		const pointerWatch = this.#sliderPointerWatch;
		this.#sliderPointerWatch = null;
		if (pointerWatch) window.removeEventListener('pointerdown', pointerWatch, true);
		if (!this.#sliderDragging) return;
		this.#sliderDragging = false;
		this.#store.endHistoryGroup();
		if (renderSelection) this.#renderSelection();
	}

	#detail(label: string, value: string): HTMLElement {
		const row = element('div', 'detail-row');
		row.append(element('span', 'detail-label', label), element('span', 'detail-value', value));
		return row;
	}
}

function formatSize(size: Size): string {
	return `${size.width}x${size.height}`;
}

function describeCrop(clip: Clip): string {
	if (!clip.crop) return 'Full source';
	return `${clip.crop.width}x${clip.crop.height} at ${clip.crop.x},${clip.crop.y}`;
}

// The transform scale is relative to the fitted source, so the shown value
// also accounts for how much the frame itself shrinks or grows the source.
function describeScale(clip: Clip, asset: Asset | undefined, frame: Size): string {
	const scale = asset ? clipDisplayScale(clip, asset, frame) : clip.scale;
	return `${Math.round(scale * 100)}%`;
}
