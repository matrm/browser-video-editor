import type { Size } from '../core/geometry';
import { toEven } from '../core/math';
import type { Asset, Project } from '../core/types';
import { choiceDialog } from './confirm-dialog';
import type { EditorStore } from './store';

/** How a media item larger than the frame should affect the project. */
export type FrameResizeChoice = Size | 'keep' | 'cancel';

/** Picks the visual media asset with the most pixels when its evenized size is larger than the frame. */
export function largerVisualAsset(assets: Asset[], frame: Size): Asset | null {
	let best: Asset | null = null;
	for (const asset of assets) {
		if (asset.kind === 'audio' || asset.effect || asset.width <= 0 || asset.height <= 0) continue;
		if (evenPixels(asset) <= frame.width * frame.height) continue;
		if (!best || evenPixels(asset) > evenPixels(best)) best = asset;
	}
	return best;
}

/** True when a video track holds a clip, including an effect that follows the frame. */
export function hasTimelineVisual(project: Project, assets: ReadonlyMap<string, Asset>): boolean {
	for (const track of project.tracks) {
		if (track.kind !== 'video') continue;
		for (const clip of track.clips) {
			const asset = assets.get(clip.assetId);
			if (asset && asset.kind !== 'audio') return true;
		}
	}
	return false;
}

/** Returns the visual media asset with the most pixels among the clips on video tracks. */
export function largestTimelineVisual(project: Project, assets: ReadonlyMap<string, Asset>): Asset | null {
	let best: Asset | null = null;
	for (const track of project.tracks) {
		if (track.kind !== 'video') continue;
		for (const clip of track.clips) {
			const asset = assets.get(clip.assetId);
			if (!asset || asset.kind === 'audio' || asset.effect || asset.width <= 0 || asset.height <= 0) continue;
			if (!best || evenPixels(asset) > evenPixels(best)) best = asset;
		}
	}
	return best;
}

/** Asks how a larger media item should affect the project resolution. */
export async function requestFrameResize(store: EditorStore, assets: Asset[]): Promise<FrameResizeChoice> {
	if (!store.hasFrame) return 'keep';
	const frame = store.frameSize;
	const candidate = largerVisualAsset(assets, frame);
	if (!candidate) return 'keep';
	const size = evenSize(candidate);
	const choice = await choiceDialog(
		`${candidate.name} is ${candidate.width}x${candidate.height}, larger than the project resolution ${frame.width}x${frame.height}. Raise the project resolution to ${size.width}x${size.height}?`,
		{ confirmLabel: 'Raise resolution', declineLabel: 'Keep resolution', declineTone: 'primary', tone: 'primary' }
	);
	if (choice === 'confirm') return { width: size.width, height: size.height };
	return choice === 'decline' ? 'keep' : 'cancel';
}

/**
 * Watches timeline removals and asks to lower the project resolution when the
 * largest visual media left is smaller than it. Returns the unsubscribe function.
 */
export function watchResolutionShrink(store: EditorStore): () => void {
	let largest = largestTimelineVisual(store.project, store.assetMap);
	let prompting = false;
	return store.subscribe((changes) => {
		if (!changes.has('project') || prompting) return;
		const next = largestTimelineVisual(store.project, store.assetMap);
		const previous = largest;
		largest = next;
		// With no visual clip left the frame returns to its unset state. An
		// effect still needs the frame even though it cannot size it.
		if (!next) {
			if (!hasTimelineVisual(store.project, store.assetMap)) store.resetProjectFrame();
			return;
		}
		if (!previous || evenPixels(next) >= evenPixels(previous)) return;
		const frame = store.frameSize;
		if (evenPixels(next) >= frame.width * frame.height) return;
		prompting = true;
		void promptLowerResolution(store, next).finally(() => {
			prompting = false;
			// A cancelled prompt restores the removed clips, so the largest
			// visual is read again from the project as it now stands.
			largest = largestTimelineVisual(store.project, store.assetMap);
		});
	});
}

async function promptLowerResolution(store: EditorStore, asset: Asset): Promise<void> {
	const frame = store.frameSize;
	const size = evenSize(asset);
	const choice = await choiceDialog(
		`${asset.name} is now the largest item at ${asset.width}x${asset.height}, smaller than the project resolution ${frame.width}x${frame.height}. Lower the project resolution to ${size.width}x${size.height}?`,
		{ confirmLabel: 'Lower resolution', declineLabel: 'Keep resolution', tone: 'primary' }
	);
	if (choice === 'confirm') store.setProjectFrame(size.width, size.height);
	else if (choice === 'cancel') store.revertLastAction();
}

// The pixel count of the even size the prompt would offer, since the export
// frame is even.
function evenPixels(asset: Asset): number {
	return toEven(asset.width) * toEven(asset.height);
}

function evenSize(asset: Asset): Size {
	return { width: toEven(asset.width), height: toEven(asset.height) };
}
