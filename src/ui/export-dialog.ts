import { DEFAULT_EXPORT_FPS } from '../core/constants';
import { scaleSize } from '../core/geometry';
import type { Asset } from '../core/types';
import { exportAudio } from '../export/audio-export';
import { autoVideoBitrateKbps } from '../export/bitrate';
import {
	AUDIO_FORMAT_SPECS,
	AUDIO_FORMATS,
	AUTO_AUDIO_BITRATE_KBPS,
	AUTO_VIDEO_FPS_ID,
	DEFAULT_AUDIO_FORMAT,
	DEFAULT_GIF_COLORS,
	DEFAULT_GIF_FPS,
	DEFAULT_GIF_SCALE,
	DEFAULT_RESOLUTION_ID,
	DEFAULT_VIDEO_FORMAT,
	GIF_COLOR_OPTIONS,
	GIF_FPS_OPTIONS,
	GIF_SCALE_OPTIONS,
	RESOLUTION_PRESETS,
	VIDEO_FORMAT_SPECS,
	VIDEO_FORMATS,
	VIDEO_FPS_OPTIONS,
	type AudioFormat,
	type VideoFormat
} from '../export/constants';
import { downloadBlob, suggestFileName } from '../export/download';
import { buildExportPlan } from '../export/export-plan';
import { resolveExportFps } from '../export/source-fps';
import { exportVideo } from '../export/video-export';
import { exportGif } from '../export/gif/gif-export';
import { detectFormatSupport, type FormatSupport } from '../export/webcodecs/support';
import { requireElement } from './dom';
import type { EditorStore } from './store';
import { showToast } from './toast';

type ExportFormat = 'video' | 'audio' | 'gif';

/** Modal dialog that runs video, audio, or GIF exports and reports progress. */
export class ExportDialog {
	#store: EditorStore;
	#dialog: HTMLDialogElement;
	#format: ExportFormat = 'video';
	#controller: AbortController | null = null;
	#busy = false;
	#bitratesValid = true;
	#supportToken = 0;
	#startButton: HTMLButtonElement;
	#cancelButton: HTMLButtonElement;
	#progress: HTMLElement;
	#progressFill: HTMLElement;
	#progressLabel: HTMLElement;
	#status: HTMLElement;
	#formatSelect: HTMLSelectElement;
	#resolutionSelect: HTMLSelectElement;
	#videoFpsSelect: HTMLSelectElement;
	#videoBitrate: HTMLInputElement;
	#audioBitrate: HTMLInputElement;
	#audioFormatSelect: HTMLSelectElement;
	#audioExportBitrate: HTMLInputElement;
	#gifFpsSelect: HTMLSelectElement;
	#gifScaleSelect: HTMLSelectElement;
	#gifColorsSelect: HTMLSelectElement;
	#gifDither: HTMLInputElement;
	#gifTransparent: HTMLInputElement;

	constructor(store: EditorStore) {
		this.#store = store;
		const dialog = document.createElement('dialog');
		dialog.className = 'export-dialog';
		dialog.innerHTML = `
			<form class="export-form" method="dialog">
				<header class="export-header">
					<h2>Export</h2>
					<button type="button" class="icon" data-action="close" title="Close">x</button>
				</header>
				<div class="export-tabs">
					<button type="button" data-format="video">Video</button>
					<button type="button" data-format="audio">Audio</button>
					<button type="button" data-format="gif">GIF</button>
				</div>
				<div class="export-panel" data-panel="video">
					<p class="hint panel-hint">Video export runs entirely in your browser and uses the GPU encoder when the browser has one. WebM (VP8) takes longer to encode than MP4.</p>
					<label class="field">
						<span>Format</span>
						<select class="video-format"></select>
					</label>
					<label class="field">
						<span>Resolution</span>
						<select class="video-resolution"></select>
					</label>
					<label class="field">
						<span>Frame rate</span>
						<select class="video-fps"></select>
					</label>
					<label class="field">
						<span>Bitrate (kbps)</span>
						<input class="video-bitrate" type="number" min="100" step="100" placeholder="Auto" aria-label="Video bitrate in kbps, empty for auto">
					</label>
					<label class="field">
						<span>Audio bitrate (kbps)</span>
						<input class="audio-bitrate" type="number" min="8" step="1" placeholder="Auto" aria-label="Audio bitrate in kbps, empty for auto">
					</label>
				</div>
				<div class="export-panel" data-panel="audio" hidden>
					<p class="hint panel-hint">Audio export mixes the timeline into one file. MP3, M4A and OGG Vorbis are lossy; WAV and FLAC are lossless.</p>
					<label class="field">
						<span>Format</span>
						<select class="audio-format"></select>
					</label>
					<label class="field">
						<span>Bitrate (kbps)</span>
						<input class="audio-export-bitrate" type="number" min="8" step="1" placeholder="Auto" aria-label="Audio export bitrate in kbps, empty for auto">
					</label>
				</div>
				<div class="export-panel" data-panel="gif" hidden>
					<p class="hint panel-hint">GIF export renders each frame in the browser and encodes it locally.</p>
					<label class="field">
						<span>Frame rate</span>
						<select class="gif-fps"></select>
					</label>
					<label class="field">
						<span>Size</span>
						<select class="gif-size"></select>
					</label>
					<label class="field">
						<span>Colors</span>
						<select class="gif-colors"></select>
					</label>
					<label class="field has-note">
						<span>Dither</span>
						<input class="gif-dither" type="checkbox" aria-label="Dither gradients">
						<small class="field-note">Smooths gradients and can enlarge the file.</small>
					</label>
					<label class="field">
						<span>Transparent background</span>
						<input class="gif-transparent" type="checkbox" aria-label="Keep the background transparent">
					</label>
				</div>
				<div class="export-progress" hidden>
					<div class="progress-track"><div class="progress-fill"></div></div>
					<span class="progress-label"></span>
				</div>
				<p class="export-status" hidden></p>
				<footer class="export-actions">
					<button type="button" class="secondary" data-action="cancel">Cancel</button>
					<button type="button" class="primary" data-action="start">Export</button>
				</footer>
			</form>`;
		document.body.append(dialog);
		this.#dialog = dialog;

		this.#startButton = requireElement(dialog, '[data-action="start"]');
		this.#cancelButton = requireElement(dialog, '[data-action="cancel"]');
		this.#progress = requireElement(dialog, '.export-progress');
		this.#progressFill = requireElement(dialog, '.progress-fill');
		this.#progressLabel = requireElement(dialog, '.progress-label');
		this.#status = requireElement(dialog, '.export-status');
		this.#formatSelect = requireElement(dialog, '.video-format');
		this.#resolutionSelect = requireElement(dialog, '.video-resolution');
		this.#videoFpsSelect = requireElement(dialog, '.video-fps');
		this.#videoBitrate = requireElement(dialog, '.video-bitrate');
		this.#audioBitrate = requireElement(dialog, '.audio-bitrate');
		this.#audioFormatSelect = requireElement(dialog, '.audio-format');
		this.#audioExportBitrate = requireElement(dialog, '.audio-export-bitrate');
		this.#gifFpsSelect = requireElement(dialog, '.gif-fps');
		this.#gifScaleSelect = requireElement(dialog, '.gif-size');
		this.#gifColorsSelect = requireElement(dialog, '.gif-colors');
		this.#gifDither = requireElement(dialog, '.gif-dither');
		this.#gifTransparent = requireElement(dialog, '.gif-transparent');

		appendOptions(
			this.#formatSelect,
			VIDEO_FORMATS.map((spec) => ({ value: spec.id, label: spec.label }))
		);
		this.#formatSelect.value = DEFAULT_VIDEO_FORMAT;
		appendOptions(
			this.#resolutionSelect,
			RESOLUTION_PRESETS.map((preset) => ({ value: preset.id, label: scaleLabel(preset.scale) }))
		);
		this.#resolutionSelect.value = DEFAULT_RESOLUTION_ID;
		appendOptions(this.#videoFpsSelect, [
			{ value: AUTO_VIDEO_FPS_ID, label: 'Auto' },
			...VIDEO_FPS_OPTIONS.map((fps) => ({ value: String(fps), label: `${fps} fps` }))
		]);
		this.#videoFpsSelect.value = AUTO_VIDEO_FPS_ID;
		appendOptions(
			this.#audioFormatSelect,
			AUDIO_FORMATS.map((spec) => ({ value: spec.id, label: spec.label }))
		);
		this.#audioFormatSelect.value = DEFAULT_AUDIO_FORMAT;
		appendOptions(
			this.#gifFpsSelect,
			GIF_FPS_OPTIONS.map((fps) => ({ value: String(fps), label: `${fps} fps` }))
		);
		this.#gifFpsSelect.value = String(DEFAULT_GIF_FPS);
		appendOptions(
			this.#gifScaleSelect,
			GIF_SCALE_OPTIONS.map((option) => ({ value: option.id, label: scaleLabel(option.scale) }))
		);
		// The default is a scale, so the option it names is looked up rather
		// than stringified onto the select, which only matches while every
		// option id happens to spell its own scale.
		const defaultGifScale = GIF_SCALE_OPTIONS.find((option) => option.scale === DEFAULT_GIF_SCALE) ?? GIF_SCALE_OPTIONS[0];
		this.#gifScaleSelect.value = defaultGifScale.id;
		appendOptions(
			this.#gifColorsSelect,
			GIF_COLOR_OPTIONS.map((count) => ({ value: String(count), label: `${count} colors` }))
		);
		this.#gifColorsSelect.value = String(DEFAULT_GIF_COLORS);
		this.#gifDither.checked = true;
		this.#renderOutputControls();

		this.#formatSelect.addEventListener('change', () => this.#renderOutputControls());
		this.#resolutionSelect.addEventListener('change', () => {
			this.#renderOutputControls();
			void this.#refreshFormatSupport();
		});
		this.#videoFpsSelect.addEventListener('change', () => {
			this.#renderOutputControls();
			// The frame rate the probe checked is part of the answer, so a new rate
			// needs a new probe.
			void this.#refreshFormatSupport();
		});
		this.#videoBitrate.addEventListener('input', () => this.#syncBitrateInputs());
		this.#audioBitrate.addEventListener('input', () => this.#syncBitrateInputs());
		// The probe checks the rates the encoder will be given, so a custom
		// rate needs a new answer instead of the one measured for auto.
		this.#videoBitrate.addEventListener('change', () => void this.#refreshFormatSupport());
		this.#audioBitrate.addEventListener('change', () => void this.#refreshFormatSupport());
		this.#audioFormatSelect.addEventListener('change', () => this.#renderAudioControls());
		this.#audioExportBitrate.addEventListener('input', () => this.#syncBitrateInputs());

		dialog.addEventListener('click', this.#onClick);
		dialog.addEventListener('cancel', (event) => {
			if (this.#busy) {
				event.preventDefault();
				this.#controller?.abort();
			}
		});
		dialog.addEventListener('close', () => {
			this.#controller?.abort();
			this.#controller = null;
			this.#setBusy(false);
		});
	}

	open(format: ExportFormat = 'video'): void {
		if (this.#store.totalDuration <= 0) {
			showToast('Add media and clips before exporting.', 'error');
			return;
		}
		this.#setFormat(format);
		this.#renderOutputControls();
		void this.#refreshFormatSupport();
		this.#setStatus('');
		this.#setProgress(0, '');
		this.#dialog.showModal();
	}

	// Each format is probed for the current machine, so a format is disabled
	// where the browser cannot encode it instead of failing after the export
	// starts. The probe runs at the rate the export encodes at, since a rate it
	// never checked is the one the encoder can refuse. It cannot say which
	// processor the encoder will use: a probe that asks for hardware is answered
	// by the software encoder as well when the machine has no hardware one.
	async #refreshFormatSupport(): Promise<void> {
		// A newer probe makes an older one stale, so answers are dropped rather
		// than written over the settings the user has moved on to.
		const token = (this.#supportToken += 1);
		const assets = new Map<string, Asset>(this.#store.assets.map((asset) => [asset.id, asset]));
		const plan = buildExportPlan(this.#store.project, assets);
		const preset = RESOLUTION_PRESETS.find((item) => item.id === this.#resolutionSelect.value) ?? RESOLUTION_PRESETS[0];
		const size = scaleSize({ width: plan.outputWidth, height: plan.outputHeight }, preset.scale);
		const requested = this.#videoFpsSelect.value === AUTO_VIDEO_FPS_ID ? null : Number(this.#videoFpsSelect.value);
		const fps = await resolveExportFps(plan, assets, requested);
		if (token !== this.#supportToken) return;
		const needsAudio = plan.audio.length > 0;
		// A custom rate replaces the auto one in the export, so the probe has
		// to check it instead of the rate the export will not use.
		const customVideoBitrate = Number(this.#videoBitrate.value);
		const customAudioBitrate = Number(this.#audioBitrate.value);
		for (const spec of VIDEO_FORMATS) {
			const option = [...this.#formatSelect.options].find((item) => item.value === spec.id);
			if (!option) continue;
			const support = await detectFormatSupport(spec, {
				width: size.width,
				height: size.height,
				fps,
				bitrateKbps: isPositiveNumber(this.#videoBitrate.value)
					? customVideoBitrate
					: autoVideoBitrateKbps(size, fps, spec.id),
				audioBitrateKbps: isPositiveNumber(this.#audioBitrate.value) ? customAudioBitrate : AUTO_AUDIO_BITRATE_KBPS,
				needsAudio
			});
			if (token !== this.#supportToken) return;
			option.disabled = !support.enabled;
			option.textContent = formatOptionLabel(spec.label, support);
		}
		const selected = this.#formatSelect.selectedOptions[0];
		if (selected?.disabled) {
			this.#formatSelect.value = DEFAULT_VIDEO_FORMAT;
			this.#renderOutputControls();
		}
	}

	// The output scale options and the auto bitrate both follow the project's
	// output size, so an empty bitrate field shows the rate the export would
	// use at the frame rate the estimate assumes.
	#renderOutputControls(): void {
		const spec = VIDEO_FORMAT_SPECS[this.#formatSelect.value as VideoFormat] ?? VIDEO_FORMAT_SPECS[DEFAULT_VIDEO_FORMAT];
		const preset = RESOLUTION_PRESETS.find((item) => item.id === this.#resolutionSelect.value) ?? RESOLUTION_PRESETS[0];
		const assets = new Map<string, Asset>(this.#store.assets.map((asset) => [asset.id, asset]));
		const plan = buildExportPlan(this.#store.project, assets);
		const base = { width: plan.outputWidth, height: plan.outputHeight };
		RESOLUTION_PRESETS.forEach((item, index) => {
			const size = scaleSize(base, item.scale);
			this.#resolutionSelect.options[index].textContent = `${scaleLabel(item.scale)} (${size.width}x${size.height})`;
		});
		GIF_SCALE_OPTIONS.forEach((item, index) => {
			const size = scaleSize(base, item.scale);
			this.#gifScaleSelect.options[index].textContent = `${scaleLabel(item.scale)} (${size.width}x${size.height})`;
		});
		// An auto frame rate follows the source, which is not known here, so the
		// estimate assumes the default rate.
		const selectedFps = Number(this.#videoFpsSelect.value) || DEFAULT_EXPORT_FPS;
		const autoBitrateKbps = autoVideoBitrateKbps(scaleSize(base, preset.scale), selectedFps, spec.id);
		this.#videoBitrate.placeholder = `Auto (${autoBitrateKbps})`;
		this.#audioBitrate.placeholder = `Auto (${AUTO_AUDIO_BITRATE_KBPS})`;
		this.#audioExportBitrate.placeholder = `Auto (${AUTO_AUDIO_BITRATE_KBPS})`;
		this.#renderAudioControls();
	}

	// Lossless audio formats encode without a target bitrate, so their field is
	// disabled and its value is not part of the export.
	#renderAudioControls(): void {
		const spec = AUDIO_FORMAT_SPECS[this.#audioFormatSelect.value as AudioFormat] ?? AUDIO_FORMAT_SPECS[DEFAULT_AUDIO_FORMAT];
		this.#audioExportBitrate.disabled = this.#busy || spec.lossless;
		this.#syncBitrateInputs();
	}

	#syncBitrateInputs(): void {
		// Each tab uses only its own fields, so a value typed on another tab
		// cannot block the export that is on screen.
		const videoTab = this.#format === 'video';
		const audioTab = this.#format === 'audio';
		const videoInvalid = videoTab && this.#videoBitrate.value.trim() !== '' && !isPositiveNumber(this.#videoBitrate.value);
		const audioInvalid = videoTab && this.#audioBitrate.value.trim() !== '' && !isPositiveNumber(this.#audioBitrate.value);
		const audioExportInvalid =
			audioTab && !this.#audioExportBitrate.disabled && this.#audioExportBitrate.value.trim() !== '' && !isPositiveNumber(this.#audioExportBitrate.value);
		this.#videoBitrate.classList.toggle('is-invalid', videoInvalid);
		this.#audioBitrate.classList.toggle('is-invalid', audioInvalid);
		this.#audioExportBitrate.classList.toggle('is-invalid', audioExportInvalid);
		this.#bitratesValid = !videoInvalid && !audioInvalid && !audioExportInvalid;
		this.#startButton.disabled = this.#busy || !this.#bitratesValid;
	}

	#setFormat(format: ExportFormat): void {
		this.#format = format;
		for (const panel of this.#dialog.querySelectorAll<HTMLElement>('[data-panel]')) {
			panel.hidden = panel.dataset.panel !== format;
		}
		for (const tab of this.#dialog.querySelectorAll<HTMLElement>('[data-format]')) {
			tab.classList.toggle('is-active', tab.dataset.format === format);
		}
		this.#syncBitrateInputs();
	}

	#setBusy(busy: boolean): void {
		this.#busy = busy;
		this.#startButton.disabled = busy || !this.#bitratesValid;
		for (const control of this.#dialog.querySelectorAll<HTMLSelectElement | HTMLInputElement | HTMLButtonElement>('select, input, [data-format]')) {
			control.disabled = busy;
		}
		this.#renderAudioControls();
		this.#cancelButton.textContent = busy ? 'Cancel export' : 'Cancel';
		this.#progress.hidden = !busy;
	}

	#setProgress(ratio: number, stage: string): void {
		const percent = Math.round(Math.min(Math.max(ratio, 0), 1) * 100);
		this.#progressFill.style.width = `${percent}%`;
		this.#progressLabel.textContent = stage ? `${stage} ${percent}%` : '';
	}

	#setStatus(message: string, isError = false): void {
		this.#status.textContent = message;
		this.#status.hidden = message.length === 0;
		this.#status.classList.toggle('is-error', isError);
	}

	async #start(): Promise<void> {
		if (this.#busy) return;
		const assets = new Map<string, Asset>(this.#store.assets.map((asset) => [asset.id, asset]));
		const controller = new AbortController();
		this.#controller = controller;
		this.#setStatus('');
		this.#setProgress(0, '');
		this.#setBusy(true);
		try {
			if (this.#format === 'video') {
				const spec = VIDEO_FORMAT_SPECS[this.#formatSelect.value as VideoFormat] ?? VIDEO_FORMAT_SPECS[DEFAULT_VIDEO_FORMAT];
				const preset = RESOLUTION_PRESETS.find((item) => item.id === this.#resolutionSelect.value) ?? RESOLUTION_PRESETS[0];
				const videoBitrateKbps = parseBitrate(this.#videoBitrate.value);
				const audioBitrateKbps = parseBitrate(this.#audioBitrate.value);
				const fps = this.#videoFpsSelect.value === AUTO_VIDEO_FPS_ID ? null : Number(this.#videoFpsSelect.value);
				const blob = await exportVideo(this.#store.project, assets, {
					format: spec.id,
					videoBitrateKbps,
					audioBitrateKbps,
					outputScale: preset.scale,
					fps,
					onProgress: (ratio, stage) => this.#setProgress(ratio, stage),
					// A clip the export has to play instead of decode is worth
					// knowing about, since it holds the whole export back.
					onNotice: (message) => this.#setStatus(message),
					signal: controller.signal
				});
				const fileName = suggestFileName(this.#store.assets, spec.extension);
				downloadBlob(blob, fileName);
				showToast(`Exported ${fileName}`);
				this.#dialog.close();
			} else if (this.#format === 'audio') {
				const spec = AUDIO_FORMAT_SPECS[this.#audioFormatSelect.value as AudioFormat] ?? AUDIO_FORMAT_SPECS[DEFAULT_AUDIO_FORMAT];
				const audioBitrateKbps = spec.lossless ? null : parseBitrate(this.#audioExportBitrate.value);
				const blob = await exportAudio(this.#store.project, assets, {
					format: spec.id,
					audioBitrateKbps,
					onProgress: (ratio, stage) => this.#setProgress(ratio, stage),
					signal: controller.signal
				});
				const fileName = suggestFileName(this.#store.assets, spec.extension);
				downloadBlob(blob, fileName);
				showToast(`Exported ${fileName}`);
				this.#dialog.close();
			} else {
				const fps = Number(this.#gifFpsSelect.value) || DEFAULT_GIF_FPS;
				const scaleOption = GIF_SCALE_OPTIONS.find((item) => item.id === this.#gifScaleSelect.value) ?? GIF_SCALE_OPTIONS[0];
				const colors = Number(this.#gifColorsSelect.value) || DEFAULT_GIF_COLORS;
				const blob = await exportGif(this.#store.project, assets, {
					fps,
					scale: scaleOption.scale,
					colors,
					dither: this.#gifDither.checked,
					transparentBackground: this.#gifTransparent.checked,
					onProgress: (ratio, stage) => this.#setProgress(ratio, stage),
					signal: controller.signal
				});
				const fileName = suggestFileName(this.#store.assets, 'gif');
				downloadBlob(blob, fileName);
				showToast(`Exported ${fileName}`);
				this.#dialog.close();
			}
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') {
				this.#setStatus('Export cancelled.');
			} else {
				this.#setStatus(error instanceof Error ? error.message : 'The export failed.', true);
			}
		} finally {
			this.#controller = null;
			this.#setBusy(false);
		}
	}

	#onClick = (event: MouseEvent): void => {
		const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action], [data-format]');
		if (!target) return;
		if (target.dataset.format) {
			this.#setFormat(target.dataset.format as ExportFormat);
			return;
		}
		switch (target.dataset.action) {
			case 'start':
				void this.#start();
				break;
			case 'cancel':
				if (this.#busy) this.#controller?.abort();
				else this.#dialog.close();
				break;
			case 'close':
				if (!this.#busy) this.#dialog.close();
				break;
		}
	};
}

function appendOptions(select: HTMLSelectElement, options: { value: string; label: string }[]): void {
	for (const option of options) {
		const node = document.createElement('option');
		node.value = option.value;
		node.textContent = option.label;
		select.append(node);
	}
}

function isPositiveNumber(value: string): boolean {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0;
}

/** An empty field means auto, which the export resolves from the format. */
function parseBitrate(value: string): number | null {
	return value.trim() === '' ? null : Number(value);
}

function scaleLabel(scale: number): string {
	return scale === 1 ? 'Source' : `${Math.round(scale * 100)}%`;
}

function formatOptionLabel(label: string, support: FormatSupport): string {
	return support.enabled ? label : `${label} (not supported in this browser)`;
}
