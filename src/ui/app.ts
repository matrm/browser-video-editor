import type { Size } from '../core/geometry';
import type { Asset, VisualEffectKind } from '../core/types';
import { createAsset, assetKindForFile } from '../media/media';
import { requestEffectColor } from './color-dialog';
import { requireElement } from './dom';
import { ExportDialog } from './export-dialog';
import { InspectorView } from './inspector';
import { MediaPanelView } from './media-panel';
import { MenuBarView } from './menu-bar';
import { PreviewView } from './preview';
import { watchResolutionShrink } from './resolution';
import { requestProjectResolution } from './resolution-dialog';
import { EditorStore } from './store';
import { TimelineView } from './timeline';
import { showToast } from './toast';

export function startApp(root: HTMLElement): void {
	root.innerHTML = `
		<header class="app-header"></header>
		<main class="app-main">
			<aside class="media-panel"></aside>
			<section class="preview-panel"></section>
			<aside class="inspector"></aside>
		</main>
		<section class="timeline"></section>
		<input class="file-input" type="file" accept="video/*,audio/*,image/*" multiple hidden />`;

	const fileInput = requireElement<HTMLInputElement>(root, '.file-input');
	const store = new EditorStore();
	watchResolutionShrink(store);
	const exportDialog = new ExportDialog(store);
	const requestAdd = () => fileInput.click();
	const menuBar = new MenuBarView(store, requireElement(root, '.app-header'), {
		onAddVideoTrack: () => store.addTrack('video'),
		onAddAudioTrack: () => store.addTrack('audio'),
		onAddEffect: (kind) => void addEffect(store, kind),
		onExport: () => exportDialog.open()
	});
	new MediaPanelView(store, requireElement(root, '.media-panel'), { onRequestAdd: requestAdd });
	new PreviewView(store, requireElement(root, '.preview-panel'), { onRequestAdd: requestAdd });
	new TimelineView(store, requireElement(root, '.timeline'));
	new InspectorView(store, requireElement(root, '.inspector'));

	fileInput.addEventListener('change', () => {
		const files = [...(fileInput.files ?? [])];
		fileInput.value = '';
		void importFiles(store, files);
	});

	// Dialogs and toasts are body children, outside the app root, so a drop on
	// one still has to reach the editor instead of navigating to the file.
	const acceptsDrops = () => root.isConnected;
	document.addEventListener(
		'dragover',
		(event) => {
			if (!acceptsDrops()) return;
			event.preventDefault();
			root.classList.add('is-dragging');
		},
		true
	);
	document.addEventListener(
		'dragleave',
		() => {
			if (!acceptsDrops()) return;
			root.classList.remove('is-dragging');
		},
		true
	);
	document.addEventListener(
		'drop',
		(event) => {
			if (!acceptsDrops()) return;
			event.preventDefault();
			root.classList.remove('is-dragging');
			void importFiles(store, [...(event.dataTransfer?.files ?? [])]);
		},
		true
	);

	window.addEventListener('keydown', (event) => {
		const target = event.target as HTMLElement | null;
		if (target?.closest('input, select, textarea, dialog')) return;
		// An open dropdown owns the keyboard until it closes, so a shortcut
		// must not act on the editor behind it.
		if (menuBar.isOpen) return;
		// A focused button owns Space so it activates itself, but the editor
		// still handles its other shortcuts.
		if (event.key === ' ' && target?.closest('button')) return;
		if (event.ctrlKey || event.metaKey) {
			const key = event.key.toLowerCase();
			if (key === 'z') {
				event.preventDefault();
				if (event.shiftKey) store.redo();
				else store.undo();
			} else if (key === 'y') {
				event.preventDefault();
				store.redo();
			}
			return;
		}
		if (event.altKey) return;
		switch (event.key) {
			case ' ':
				event.preventDefault();
				// Holding the key repeats this event; a toggle pressed once must
				// not flip the playback state again on every repeat.
				if (!event.repeat) store.togglePlay();
				break;
			case 's':
			case 'S':
				event.preventDefault();
				if (!event.repeat) store.splitAtPlayhead();
				break;
			case 'Delete':
			case 'Backspace':
				event.preventDefault();
				if (!event.repeat) store.deleteSelected();
				break;
			case 'Escape':
				store.setEditMode('none');
				break;
		}
	});
}

async function addEffect(store: EditorStore, kind: VisualEffectKind): Promise<void> {
	const color = await requestEffectColor(kind);
	if (color === null) return;
	let frame: Size | undefined;
	// An effect draws at the project resolution, so the project needs one of
	// its own before the clip can be added.
	if (!store.hasProjectResolution) {
		const size = await requestProjectResolution();
		if (!size) return;
		frame = size;
	}
	if (!store.addEffectClip(kind, frame, color)) {
		showToast('The project needs a resolution to draw the clip in.', 'error');
	}
}

async function importFiles(store: EditorStore, files: File[]): Promise<void> {
	if (files.length === 0) return;
	const assets: Asset[] = [];
	const errors: string[] = [];
	for (const file of files) {
		if (!assetKindForFile(file)) {
			errors.push(`${file.name} is not a supported video, audio, or image file.`);
			continue;
		}
		try {
			assets.push(await createAsset(file));
		} catch (error) {
			errors.push(`${file.name}: ${error instanceof Error ? error.message : 'there was a problem loading the file.'}`);
		}
	}
	if (assets.length > 0) store.addAssets(assets);
	if (errors.length > 0) showToast(errors.join(' '), 'error');
}
