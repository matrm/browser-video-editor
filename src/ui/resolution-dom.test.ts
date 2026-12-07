// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testAsset } from '../test-helpers';
import { watchResolutionShrink } from './resolution';
import { EditorStore } from './store';

beforeEach(() => {
	HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
		this.open = true;
	};
	HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, returnValue?: string) {
		if (returnValue !== undefined) this.returnValue = returnValue;
		this.open = false;
		this.dispatchEvent(new Event('close'));
	};
});

afterEach(() => {
	document.querySelectorAll('dialog').forEach((node) => node.remove());
});

function currentDialog(): HTMLDialogElement {
	const dialog = document.querySelector<HTMLDialogElement>('dialog.confirm-dialog');
	if (!dialog) throw new Error('missing dialog');
	return dialog;
}

function setup() {
	const store = new EditorStore();
	const big = testAsset({ id: 'asset-big', name: 'big.mp4', width: 3840, height: 2160 });
	const small = testAsset({ id: 'asset-small', name: 'small.mp4', width: 640, height: 360 });
	store.addAssets([big, small]);
	store.appendAssetClip('asset-big');
	store.appendAssetClip('asset-small');
	watchResolutionShrink(store);
	const bigClip = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-big');
	if (!bigClip) throw new Error('missing big clip');
	return { store, bigClip };
}

describe('resolution shrink prompts', () => {
	it('asks to lower the resolution and lowers it on confirm', async () => {
		const { store, bigClip } = setup();
		store.removeClip(bigClip.id);

		const dialog = currentDialog();
		expect(dialog.querySelector('.confirm-message')?.textContent).toContain('small.mp4');
		dialog.returnValue = 'confirm';
		dialog.close();

		await Promise.resolve();
		expect(store.frameSize).toEqual({ width: 640, height: 360 });
	});

	it('keeps the resolution when the prompt is declined', async () => {
		const { store, bigClip } = setup();
		store.removeClip(bigClip.id);
		currentDialog().returnValue = 'decline';
		currentDialog().close();

		await Promise.resolve();
		expect(store.frameSize).toEqual({ width: 3840, height: 2160 });
	});

	it('restores the removed clip when the prompt is cancelled', async () => {
		const { store, bigClip } = setup();
		store.removeClip(bigClip.id);
		currentDialog().returnValue = 'cancel';
		currentDialog().close();

		await Promise.resolve();
		expect(store.project.tracks[0].clips.some((clip) => clip.id === bigClip.id)).toBe(true);
	});

	it('does not prompt while the largest media still fills the frame', () => {
		const store = new EditorStore();
		const medium = testAsset({ id: 'asset-medium', width: 1920, height: 1080 });
		const small = testAsset({ id: 'asset-small', width: 640, height: 360 });
		store.addAssets([medium, small]);
		store.appendAssetClip('asset-medium');
		store.appendAssetClip('asset-small');
		watchResolutionShrink(store);

		// The medium clip still fills the frame after the small one is removed,
		// so the largest media left does not suggest a lower resolution.
		const smallClip = store.project.tracks[0].clips.find((clip) => clip.assetId === 'asset-small');
		if (!smallClip) throw new Error('missing small clip');
		store.removeClip(smallClip.id);
		expect(document.querySelector('dialog.confirm-dialog')).toBeNull();
	});
});
