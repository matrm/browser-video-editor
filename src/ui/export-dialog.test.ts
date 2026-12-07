// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIF_SCALE_OPTIONS, VIDEO_FORMATS } from '../export/constants';
import { testAsset, waitFor } from '../test-helpers';
import { ExportDialog } from './export-dialog';
import { EditorStore } from './store';

interface VideoOptions {
	format?: string;
	videoBitrateKbps?: number | null;
	audioBitrateKbps?: number | null;
	outputScale?: number;
	fps?: number | null;
	onProgress?: (ratio: number, stage: string) => void;
	onNotice?: (message: string) => void;
	signal?: AbortSignal;
}

interface AudioOptions {
	format?: string;
	audioBitrateKbps?: number | null;
	onProgress?: (ratio: number, stage: string) => void;
	signal?: AbortSignal;
}

interface GifOptions {
	fps?: number;
	scale?: number;
	colors?: number;
	dither?: boolean;
	transparentBackground?: boolean;
	onProgress?: (ratio: number, stage: string) => void;
	signal?: AbortSignal;
}

const mocks = vi.hoisted(() => ({
	exportVideo: vi.fn(async (_project: unknown, _assets: unknown, _options: VideoOptions) => new Blob()),
	exportAudio: vi.fn(async (_project: unknown, _assets: unknown, _options: AudioOptions) => new Blob()),
	exportGif: vi.fn(async (_project: unknown, _assets: unknown, _options: GifOptions) => new Blob()),
	downloadBlob: vi.fn(),
	detectFormatSupport: vi.fn(async (_spec: { id: string }, _probe: unknown) => ({ enabled: true, engine: 'webcodecs' as const })),
	showToast: vi.fn()
}));

vi.mock('../export/video-export', () => ({ exportVideo: mocks.exportVideo }));
vi.mock('../export/audio-export', () => ({ exportAudio: mocks.exportAudio }));
vi.mock('../export/gif/gif-export', () => ({ exportGif: mocks.exportGif }));
vi.mock('../export/download', () => ({ downloadBlob: mocks.downloadBlob, suggestFileName: () => 'movie.mp4' }));
vi.mock('../export/source-fps', () => ({ resolveExportFps: vi.fn(async () => 30) }));
vi.mock('../export/webcodecs/support', () => ({ detectFormatSupport: mocks.detectFormatSupport }));
vi.mock('./toast', () => ({ showToast: mocks.showToast }));

beforeEach(() => {
	for (const value of Object.values(mocks)) value.mockClear();
	mocks.exportVideo.mockResolvedValue(new Blob());
	mocks.exportAudio.mockResolvedValue(new Blob());
	mocks.exportGif.mockResolvedValue(new Blob());
	mocks.detectFormatSupport.mockResolvedValue({ enabled: true, engine: 'webcodecs' });
	HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
		this.open = false;
		this.dispatchEvent(new Event('close'));
	};
});

afterEach(() => {
	document.querySelectorAll('dialog').forEach((node) => node.remove());
	vi.restoreAllMocks();
});

function timelineStore(): EditorStore {
	const store = new EditorStore();
	store.addAssets([testAsset()]);
	store.appendAssetClip('asset-1');
	return store;
}

function setup(store = timelineStore()) {
	return { store, dialog: new ExportDialog(store) };
}

function dialogElement(): HTMLDialogElement {
	const dialog = document.querySelector<HTMLDialogElement>('dialog.export-dialog');
	if (!dialog) throw new Error('missing export dialog');
	return dialog;
}

function part<T extends Element = HTMLElement>(selector: string): T {
	const found = dialogElement().querySelector<T>(selector);
	if (!found) throw new Error(`missing ${selector}`);
	return found;
}

function setInput(selector: string, value: string): void {
	const input = part<HTMLInputElement>(selector);
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setSelect(selector: string, value: string): void {
	const select = part<HTMLSelectElement>(selector);
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
}

function startButton(): HTMLButtonElement {
	return part<HTMLButtonElement>('[data-action="start"]');
}

describe('export dialog open state', () => {
	it('refuses to open for a project without clips', () => {
		const { dialog } = setup(new EditorStore());
		dialog.open();
		expect(mocks.showToast).toHaveBeenCalledWith('Add media and clips before exporting.', 'error');
		expect(dialogElement().hasAttribute('open')).toBe(false);
	});

	it('opens on the video tab with the output sizes filled in', () => {
		const { dialog } = setup();
		dialog.open();
		const root = dialogElement();
		expect(root.hasAttribute('open')).toBe(true);
		expect(part<HTMLElement>('[data-panel="video"]').hidden).toBe(false);
		expect(part<HTMLElement>('[data-panel="audio"]').hidden).toBe(true);
		expect(part<HTMLElement>('[data-panel="gif"]').hidden).toBe(true);

		const resolution = [...part<HTMLSelectElement>('.video-resolution').options].map((option) => option.textContent);
		expect(resolution[3]).toBe('Source (1920x1080)');
		expect(part<HTMLInputElement>('.video-bitrate').placeholder).toContain('Auto (');
	});

	it('switches panels from the tabs', () => {
		const { dialog } = setup();
		dialog.open();
		part<HTMLElement>('[data-format="audio"]').click();
		expect(part<HTMLElement>('[data-panel="audio"]').hidden).toBe(false);
		expect(part<HTMLElement>('[data-panel="video"]').hidden).toBe(true);
		part<HTMLElement>('[data-format="gif"]').click();
		expect(part<HTMLElement>('[data-panel="gif"]').hidden).toBe(false);
		expect(part<HTMLElement>('[data-panel="audio"]').hidden).toBe(true);
	});

	it('closes from the close button when idle', () => {
		const { dialog } = setup();
		dialog.open();
		part<HTMLElement>('[data-action="close"]').click();
		expect(dialogElement().hasAttribute('open')).toBe(false);
	});

	it('marks unsupported formats as unavailable', async () => {
		mocks.detectFormatSupport.mockImplementation(async (spec) => ({
			enabled: spec.id !== 'webm-vp8',
			engine: 'webcodecs' as const
		}));
		const { dialog } = setup();
		dialog.open();
		const unsupported = part<HTMLOptionElement>('.video-format option[value="webm-vp8"]');
		const supported = part<HTMLOptionElement>('.video-format option[value="mp4-h264"]');
		await waitFor(() => expect(unsupported.disabled).toBe(true));
		expect(unsupported.textContent).toContain('not supported');
		expect(supported.disabled).toBe(false);
	});

	it('falls back to the default format when the selected one is unavailable', async () => {
		mocks.detectFormatSupport.mockImplementation(async (spec) => ({
			enabled: spec.id !== 'webm-vp8',
			engine: 'webcodecs' as const
		}));
		const { dialog } = setup();
		dialog.open();
		part<HTMLSelectElement>('.video-format').value = 'webm-vp8';
		setSelect('.video-resolution', '1');
		await waitFor(() => expect(part<HTMLSelectElement>('.video-format').value).toBe('mp4-h264'));
	});

	it('probes support at the bitrates the export uses', async () => {
		const { dialog } = setup();
		part<HTMLInputElement>('.video-bitrate').value = '25000';
		part<HTMLInputElement>('.audio-bitrate').value = '192';
		dialog.open();

		await waitFor(() => expect(mocks.detectFormatSupport).toHaveBeenCalledTimes(VIDEO_FORMATS.length));
		for (const call of mocks.detectFormatSupport.mock.calls) {
			expect(call[1]).toMatchObject({ bitrateKbps: 25000, audioBitrateKbps: 192 });
		}
	});

	it('probes support again when a custom bitrate changes', async () => {
		const { dialog } = setup();
		dialog.open();
		await waitFor(() => expect(mocks.detectFormatSupport).toHaveBeenCalledTimes(VIDEO_FORMATS.length));
		mocks.detectFormatSupport.mockClear();

		setInput('.video-bitrate', '25000');
		part<HTMLInputElement>('.audio-bitrate').value = '192';
		part<HTMLInputElement>('.audio-bitrate').dispatchEvent(new Event('change', { bubbles: true }));

		await waitFor(() => expect(mocks.detectFormatSupport).toHaveBeenCalledTimes(VIDEO_FORMATS.length));
		expect(mocks.detectFormatSupport.mock.calls.at(-1)?.[1]).toMatchObject({
			bitrateKbps: 25000,
			audioBitrateKbps: 192
		});
	});
});

describe('export dialog validation', () => {
	it('disables the export on an invalid video bitrate until it is cleared', () => {
		const { dialog } = setup();
		dialog.open();
		expect(startButton().disabled).toBe(false);
		setInput('.video-bitrate', '0');
		expect(startButton().disabled).toBe(true);
		expect(part<HTMLInputElement>('.video-bitrate').classList.contains('is-invalid')).toBe(true);
		setInput('.video-bitrate', '');
		expect(startButton().disabled).toBe(false);
	});

	it('judges the bitrate fields of the tab that is on screen', () => {
		const { dialog } = setup();
		dialog.open();
		setInput('.video-bitrate', '0');
		expect(startButton().disabled).toBe(true);

		part<HTMLElement>('[data-format="audio"]').click();
		// The invalid value belongs to the hidden video tab.
		expect(startButton().disabled).toBe(false);
		setInput('.audio-export-bitrate', '0');
		expect(startButton().disabled).toBe(true);
	});

	it('turns the bitrate field off for a lossless audio format', () => {
		const { dialog } = setup();
		dialog.open();
		part<HTMLElement>('[data-format="audio"]').click();
		expect(part<HTMLInputElement>('.audio-export-bitrate').disabled).toBe(false);
		setSelect('.audio-format', 'wav');
		expect(part<HTMLInputElement>('.audio-export-bitrate').disabled).toBe(true);
	});
});

describe('export dialog runs', () => {
	it('runs a video export with the chosen settings', async () => {
		const { dialog } = setup();
		dialog.open();
		setInput('.video-bitrate', '3500');
		setSelect('.video-fps', '50');
		setSelect('.video-resolution', '0.5');
		startButton().click();

		await waitFor(() => expect(mocks.exportVideo).toHaveBeenCalledOnce());
		const options = mocks.exportVideo.mock.calls[0][2];
		expect(options.format).toBe('mp4-h264');
		expect(options.videoBitrateKbps).toBe(3500);
		expect(options.audioBitrateKbps).toBeNull();
		expect(options.outputScale).toBe(0.5);
		expect(options.fps).toBe(50);
		expect(options.signal).toBeInstanceOf(AbortSignal);

		await waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledOnce());
		expect(mocks.showToast).toHaveBeenCalledWith('Exported movie.mp4');
		expect(dialogElement().hasAttribute('open')).toBe(false);
	});

	it('reports progress while a video export runs', async () => {
		mocks.exportVideo.mockImplementationOnce(async (_project, _assets, options) => {
			options.onProgress?.(0.5, 'Encoding video');
			return new Blob();
		});
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		await waitFor(() => expect(part<HTMLElement>('.progress-fill').style.width).toBe('50%'));
		expect(part<HTMLElement>('.progress-label').textContent).toBe('Encoding video 50%');
	});

	it('resets progress when a new export starts', async () => {
		mocks.exportVideo.mockImplementationOnce(async (_project, _assets, options) => {
			options.onProgress?.(0.5, 'Encoding video');
			throw new Error('The encoder refused the settings.');
		});
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		await waitFor(() => expect(part<HTMLElement>('.progress-fill').style.width).toBe('50%'));
		await waitFor(() => expect(part<HTMLElement>('.export-status').textContent).toBe('The encoder refused the settings.'));

		let finish = (_blob: Blob): void => {
			throw new Error('The export has not started yet.');
		};
		mocks.exportVideo.mockImplementationOnce(() => new Promise<Blob>((resolve) => (finish = resolve)));
		startButton().click();
		await waitFor(() => expect(startButton().disabled).toBe(true));
		expect(part<HTMLElement>('.progress-fill').style.width).toBe('0%');
		expect(part<HTMLElement>('.progress-label').textContent).toBe('');

		finish(new Blob());
		await waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalled());
	});

	it('reports a clip that is played instead of decoded', async () => {
		mocks.exportVideo.mockImplementationOnce(async (_project, _assets, options) => {
			options.onNotice?.('clip.webm is played instead of decoded, so its part of the export runs at its playback speed.');
			return new Blob();
		});
		const { dialog } = setup();
		dialog.open();
		startButton().click();

		const status = part<HTMLElement>('.export-status');
		await waitFor(() =>
			expect(status.textContent).toBe('clip.webm is played instead of decoded, so its part of the export runs at its playback speed.')
		);
		// It is a note about the export, not a failure.
		expect(status.classList.contains('is-error')).toBe(false);
	});

	it('shows an export failure and re-enables the button', async () => {
		mocks.exportVideo.mockRejectedValueOnce(new Error('The encoder refused the settings.'));
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		const status = part<HTMLElement>('.export-status');
		await waitFor(() => expect(status.textContent).toBe('The encoder refused the settings.'));
		expect(status.classList.contains('is-error')).toBe(true);
		expect(startButton().disabled).toBe(false);
	});

	it('cancels a running export through the cancel button', async () => {
		mocks.exportVideo.mockImplementationOnce(
			(_project, _assets, options) =>
				new Promise<Blob>((_resolve, reject) => {
					options.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
				})
		);
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		await waitFor(() => expect(startButton().disabled).toBe(true));
		const cancel = part<HTMLButtonElement>('[data-action="cancel"]');
		expect(cancel.textContent).toBe('Cancel export');
		cancel.click();
		const status = part<HTMLElement>('.export-status');
		await waitFor(() => expect(status.textContent).toBe('Export cancelled.'));
		expect(startButton().disabled).toBe(false);
	});

	it('runs an audio export without a bitrate for the auto setting', async () => {
		const { dialog } = setup();
		dialog.open('audio');
		startButton().click();
		await waitFor(() => expect(mocks.exportAudio).toHaveBeenCalledOnce());
		const options = mocks.exportAudio.mock.calls[0][2];
		expect(options.format).toBe('mp3');
		expect(options.audioBitrateKbps).toBeNull();
	});

	it('selects the gif size option a scale outside the list falls back to', async () => {
		// A default scale the option list does not name has to fall back to the
		// first option instead of leaving the select without a selection.
		vi.resetModules();
		vi.doMock('../export/constants', async () => {
			const actual = await vi.importActual<typeof import('../export/constants')>('../export/constants');
			return { ...actual, DEFAULT_GIF_SCALE: 0.3 };
		});
		const { ExportDialog: DefaultedDialog } = await import('./export-dialog');
		new DefaultedDialog(timelineStore());
		expect(part<HTMLSelectElement>('.gif-size').value).toBe(GIF_SCALE_OPTIONS[0].id);
	});

	it('runs a gif export with the selected options', async () => {
		const { dialog } = setup();
		dialog.open('gif');
		setSelect('.gif-fps', '15');
		setSelect('.gif-colors', '64');
		part<HTMLInputElement>('.gif-transparent').checked = true;
		startButton().click();
		await waitFor(() => expect(mocks.exportGif).toHaveBeenCalledOnce());
		const options = mocks.exportGif.mock.calls[0][2];
		expect(options.fps).toBe(15);
		expect(options.colors).toBe(64);
		expect(options.dither).toBe(true);
		expect(options.transparentBackground).toBe(true);
	});

	it('refuses to close while an export runs', async () => {
		mocks.exportVideo.mockImplementationOnce(
			(_project, _assets, options) =>
				new Promise<Blob>((_resolve, reject) => {
					options.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
				})
		);
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		await waitFor(() => expect(startButton().disabled).toBe(true));

		part<HTMLElement>('[data-action="close"]').click();
		expect(dialogElement().hasAttribute('open')).toBe(true);

		part<HTMLElement>('[data-action="cancel"]').click();
		await waitFor(() => expect(part<HTMLElement>('.export-status').textContent).toBe('Export cancelled.'));
	});

	it('cancels a running export when escape is pressed', async () => {
		mocks.exportVideo.mockImplementationOnce(
			(_project, _assets, options) =>
				new Promise<Blob>((_resolve, reject) => {
					options.signal?.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
				})
		);
		const { dialog } = setup();
		dialog.open();
		startButton().click();
		await waitFor(() => expect(startButton().disabled).toBe(true));

		const escape = new Event('cancel', { cancelable: true });
		dialogElement().dispatchEvent(escape);
		expect(escape.defaultPrevented).toBe(true);
		await waitFor(() => expect(part<HTMLElement>('.export-status').textContent).toBe('Export cancelled.'));
	});
});
