import { formatTime } from '../core/time';
import type { Asset } from '../core/types';
import { element, requireElement } from './dom';
import { createIcon } from './icons';
import { requestFrameResize } from './resolution';
import type { ChangeType, EditorStore } from './store';

export interface MediaPanelOptions {
	onRequestAdd: () => void;
}

export function describeAsset(asset: Asset): string[] {
	if (asset.kind === 'audio') return [formatTime(asset.duration)];
	// A generated effect draws at the project resolution, so it has no size of
	// its own to show next to its name.
	if (asset.effect) return [formatTime(asset.duration)];
	const parts = [`${asset.width}x${asset.height}`];
	// A still image's duration is a synthetic default rather than a length, so
	// only an animation has one worth showing next to its size. Effects use the
	// same default when they are added to the timeline.
	if (asset.kind === 'video' || asset.animated) parts.push(formatTime(asset.duration));
	return parts;
}

/** Shows the media library in the left panel. */
export class MediaPanelView {
	#store: EditorStore;
	#list: HTMLElement;
	#onRequestAdd: () => void;
	// One row per asset, reused across renders so a selection change does not
	// rebuild the cards and lose the focus or thumbnails of the one in use.
	#rows = new Map<string, HTMLElement>();

	constructor(store: EditorStore, root: HTMLElement, options: MediaPanelOptions) {
		this.#store = store;
		this.#onRequestAdd = options.onRequestAdd;
		root.innerHTML = `
			<div class="media-header">
				<h2>Media</h2>
				<button type="button" data-action="add-media">Add Media</button>
			</div>
			<div class="media-list"></div>`;
		this.#list = requireElement(root, '.media-list');
		root.addEventListener('click', this.#onClick);
		store.subscribe((changes) => this.#render(changes));
		this.#render(new Set<ChangeType>(['assets']));
	}

	#render(changes: ReadonlySet<ChangeType>): void {
		if (!changes.has('assets') && !changes.has('selection')) return;
		// Effects are added straight to the timeline, so the library only lists
		// media the user brought in.
		const assets = this.#store.assets.filter((asset) => !asset.effect);
		if (assets.length === 0) {
			this.#rows.clear();
			this.#list.replaceChildren(element('p', 'hint', 'No media yet. Add a file, or use the Add menu for a generated visual.'));
			return;
		}
		const nodes = assets.map((asset) => this.#rowFor(asset));
		const current = [...this.#list.children];
		// Adding a clip to the timeline changes only the selection, not the
		// cards. Keeping the same nodes lets the highlighted card stay put, so a
		// keyboard user does not lose focus every time they add an asset.
		if (current.length === nodes.length && current.every((node, index) => node === nodes[index])) {
			this.#highlight(assets);
			return;
		}
		for (const id of [...this.#rows.keys()]) {
			if (!assets.some((asset) => asset.id === id)) this.#rows.delete(id);
		}
		this.#highlight(assets);
		this.#list.replaceChildren(...nodes);
	}

	#rowFor(asset: Asset): HTMLElement {
		let row = this.#rows.get(asset.id);
		if (!row) {
			row = this.#mediaRow(asset);
			this.#rows.set(asset.id, row);
		}
		return row;
	}

	#highlight(assets: Asset[]): void {
		for (const asset of assets) {
			this.#rows.get(asset.id)?.classList.toggle('is-selected', asset.id === this.#store.selectedAssetId);
		}
	}

	#mediaRow(asset: Asset): HTMLElement {
		const row = element('div', 'media-row');
		row.dataset.action = 'select-asset';
		row.dataset.assetId = asset.id;
		row.title = asset.name;
		row.classList.toggle('is-selected', asset.id === this.#store.selectedAssetId);
		// The size and the length are separate parts rather than one string, so the
		// card can lay them out instead of joining them and forcing a wrap.
		const meta = element('div', 'media-meta');
		for (const part of describeAsset(asset)) meta.append(element('span', 'media-meta-part', part));
		const add = element('button', 'icon media-add', '+');
		add.type = 'button';
		add.title = 'Add to timeline';
		add.dataset.action = 'add-asset';
		add.dataset.assetId = asset.id;
		row.append(this.#thumbnail(asset), element('span', 'media-name', asset.name), meta, add);
		return row;
	}

	#thumbnail(asset: Asset): HTMLElement {
		const thumb = element('div', 'media-thumb');
		// The captured still keeps animated images from playing in the list.
		const url = asset.thumbnail ?? (asset.kind === 'image' ? asset.url : null);
		if (url) {
			const image = document.createElement('img');
			image.src = url;
			image.alt = '';
			image.draggable = false;
			thumb.append(image);
			return thumb;
		}
		// A file without a still falls back to a mark of its own kind, so a
		// video whose capture failed is not shown as audio.
		if (asset.kind === 'audio') {
			thumb.classList.add('is-audio');
			thumb.append(createIcon('music'));
		} else {
			thumb.append(createIcon('film'));
		}
		return thumb;
	}

	async #addToTimeline(assetId: string): Promise<void> {
		const asset = this.#store.asset(assetId);
		if (!asset) return;
		const resize = await requestFrameResize(this.#store, [asset]);
		// Cancelling the resolution prompt aborts adding the media entirely.
		if (resize === 'cancel') return;
		// Adding the media and raising the resolution are one action, so they
		// share one undo step.
		this.#store.beginHistoryGroup();
		this.#store.appendAssetClip(assetId);
		if (typeof resize === 'object') this.#store.setProjectFrame(resize.width, resize.height);
		this.#store.endHistoryGroup();
	}

	#onClick = (event: MouseEvent): void => {
		const action = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
		if (!action) return;
		if (action.dataset.action === 'add-media') {
			this.#onRequestAdd();
			return;
		}
		if (action.dataset.action === 'add-asset' && action.dataset.assetId) {
			void this.#addToTimeline(action.dataset.assetId);
			return;
		}
		if (action.dataset.action === 'select-asset' && action.dataset.assetId) {
			this.#store.selectAsset(action.dataset.assetId);
		}
	};
}
