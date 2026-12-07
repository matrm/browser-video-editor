import type { Asset } from '../core/types';

const REVOKE_DELAY_MS = 60_000;

export function downloadBlob(blob: Blob, fileName: string): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = fileName;
	anchor.click();
	setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

/** Builds a download name from the first asset name. */
export function suggestFileName(assets: Asset[], extension: string): string {
	const first = assets[0];
	const base = first ? first.name.replace(/\.[^.]+$/, '') : 'video';
	return `${base}-edited.${extension}`;
}
