import type { VisualEffectKind } from '../core/types';
import { requireElement } from './dom';
import type { ChangeType, EditorStore } from './store';

export interface MenuBarOptions {
	onAddVideoTrack: () => void;
	onAddAudioTrack: () => void;
	onAddEffect: (kind: VisualEffectKind) => void;
	onExport: () => void;
}

/** Renders the File, Edit, and Add dropdown menus in the top panel. */
export class MenuBarView {
	#store: EditorStore;
	#root: HTMLElement;
	#menus: HTMLElement[];
	#options: MenuBarOptions;

	constructor(store: EditorStore, root: HTMLElement, options: MenuBarOptions) {
		this.#store = store;
		this.#root = root;
		this.#options = options;
		root.innerHTML = `
			<div class="menu" data-menu="file">
				<button type="button" class="menu-button" aria-expanded="false">File</button>
				<div class="menu-dropdown" hidden>
					<button type="button" data-action="add-video-track">Add video track</button>
					<button type="button" data-action="add-audio-track">Add audio track</button>
					<button type="button" data-action="export">Export</button>
				</div>
			</div>
			<div class="menu" data-menu="edit">
				<button type="button" class="menu-button" aria-expanded="false">Edit</button>
				<div class="menu-dropdown" hidden>
					<button type="button" data-action="undo">Undo</button>
					<button type="button" data-action="redo">Redo</button>
					<div class="menu-separator"></div>
					<button type="button" data-action="edit-resize" title="Hold Shift while resizing to keep the current aspect ratio.">Resize project</button>
					<div class="menu-separator"></div>
					<button type="button" data-action="edit-crop">Crop selected</button>
					<button type="button" data-action="edit-transform">Transform selected</button>
				</div>
			</div>
			<div class="menu" data-menu="add">
				<button type="button" class="menu-button" aria-expanded="false">Add</button>
				<div class="menu-dropdown" hidden>
					<button type="button" data-action="add-solid-effect">Solid color</button>
					<button type="button" data-action="add-waveform-effect">Audio waveform</button>
				</div>
			</div>`;
		this.#menus = [...root.querySelectorAll<HTMLElement>('.menu')];
		root.addEventListener('click', this.#onClick);
		document.addEventListener('pointerdown', this.#onDocumentPointerDown);
		window.addEventListener('keydown', this.#onKeyDown);
		store.subscribe((changes) => this.#render(changes));
		this.#render(new Set<ChangeType>(['history']));
	}

	/** True while one of the dropdown menus is open. */
	get isOpen(): boolean {
		return this.#menus.some((menu) => menu.querySelector<HTMLElement>('.menu-dropdown')?.hidden === false);
	}

	#render(_changes: ReadonlySet<ChangeType>): void {
		requireElement<HTMLButtonElement>(this.#root, '[data-action="undo"]').disabled = !this.#store.canUndo;
		requireElement<HTMLButtonElement>(this.#root, '[data-action="redo"]').disabled = !this.#store.canRedo;
		const mode = this.#store.editMode;
		// A session that is open can always be ended, so the button that finishes
		// it stays usable even when the selection has moved to a clip the
		// session cannot edit.
		const resizing = mode === 'resize';
		const resize = requireElement<HTMLButtonElement>(this.#root, '[data-action="edit-resize"]');
		// The tool resizes the output, so it needs a project that has a
		// resolution to resize. A project with audio alone has a length but no
		// frame, and its size would only be the placeholder the frame size falls
		// back to.
		resize.disabled = !resizing && (this.#store.totalDuration <= 0 || !this.#store.hasFrame);
		resize.textContent = resizing ? 'Finish resize' : 'Resize project';
		const clipId = this.#store.selectedClipId;
		// The clip tools draw their box over the preview of the clip, so they
		// are only offered for a clip that is shown and not locked.
		const editable = clipId !== null && this.#store.canEditClipWithTools(clipId);
		const crop = requireElement<HTMLButtonElement>(this.#root, '[data-action="edit-crop"]');
		crop.disabled = mode !== 'crop' && !editable;
		crop.textContent = mode === 'crop' ? 'Finish crop' : 'Crop selected';
		const transform = requireElement<HTMLButtonElement>(this.#root, '[data-action="edit-transform"]');
		transform.disabled = mode !== 'transform' && !editable;
		transform.textContent = mode === 'transform' ? 'Finish transform' : 'Transform selected';
	}

	#closeAll(): void {
		for (const menu of this.#menus) {
			menu.querySelector<HTMLElement>('.menu-dropdown')?.setAttribute('hidden', '');
			menu.querySelector<HTMLElement>('.menu-button')?.setAttribute('aria-expanded', 'false');
		}
	}

	#toggle(menu: HTMLElement): void {
		const dropdown = menu.querySelector<HTMLElement>('.menu-dropdown');
		const button = menu.querySelector<HTMLElement>('.menu-button');
		if (!dropdown || !button) return;
		const wasHidden = dropdown.hidden;
		this.#closeAll();
		dropdown.hidden = !wasHidden;
		button.setAttribute('aria-expanded', String(wasHidden));
	}

	#run(action: string): void {
		switch (action) {
			case 'add-video-track':
				this.#options.onAddVideoTrack();
				break;
			case 'add-audio-track':
				this.#options.onAddAudioTrack();
				break;
			case 'add-solid-effect':
				this.#options.onAddEffect('solid');
				break;
			case 'add-waveform-effect':
				this.#options.onAddEffect('waveform');
				break;
			case 'export':
				this.#options.onExport();
				break;
			case 'undo':
				this.#store.undo();
				break;
			case 'redo':
				this.#store.redo();
				break;
			case 'edit-resize':
				this.#store.setEditMode(this.#store.editMode === 'resize' ? 'none' : 'resize');
				break;
			case 'edit-crop':
				this.#store.setEditMode(this.#store.editMode === 'crop' ? 'none' : 'crop');
				break;
			case 'edit-transform':
				this.#store.setEditMode(this.#store.editMode === 'transform' ? 'none' : 'transform');
				break;
		}
	}

	#onClick = (event: MouseEvent): void => {
		const target = event.target as HTMLElement;
		const action = target.closest<HTMLElement>('[data-action]');
		if (action?.dataset.action) {
			this.#run(action.dataset.action);
			this.#closeAll();
			return;
		}
		const button = target.closest<HTMLElement>('.menu-button');
		const menu = button?.closest<HTMLElement>('.menu');
		if (menu) this.#toggle(menu);
	};

	#onDocumentPointerDown = (event: PointerEvent): void => {
		if (this.#root.contains(event.target as Node)) return;
		this.#closeAll();
	};

	#onKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape' || !this.isOpen) return;
		this.#closeAll();
		// The editor also listens on the window for Escape to finish an edit.
		// Consume the key here so closing the menu is the only action.
		event.stopImmediatePropagation();
	};
}
