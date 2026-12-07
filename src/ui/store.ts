import { MIN_CLIP_DURATION } from '../core/constants';
import { roundCrop, toEvenOutput } from '../core/crop';
import { type Size } from '../core/geometry';
import { createId } from '../core/ids';
import { clamp, toEven } from '../core/math';
import {
	addClipToTrack,
	addTrack as addTrackToProject,
	availableTrackTime,
	clipEnd,
	createClip,
	createProject,
	createTrack,
	findTrack,
	findTrackOfClip,
	GAP_EPSILON,
	moveClip,
	projectDuration,
	projectFrameSize,
	removeClip,
	removeTrack,
	scaleClipOffsets,
	setClipCrop,
	setClipPair,
	setClipTransform,
	setClipVolume,
	setPairDetached,
	setProjectCrop,
	setProjectFrame,
	setTrackEnabled,
	setTrackLocked,
	setTrackVolume,
	splitClip,
	trackDuration,
	trimClip
} from '../core/project';
import { findPlacement, projectTimeToSource, videoPlacementAt, type ClipPlacement } from '../core/selectors';
import type { Asset, Clip, CropRect, Project, Track, TrackKind, VisualEffectKind } from '../core/types';
import { animatedFrameIndex } from '../media/animated-image';
import { createEffectAsset } from '../media/effects';
import { DEFAULT_ZOOM, EDGE_PREVIEW_EPSILON, HISTORY_LIMIT, MAX_ZOOM, MIN_ZOOM, PAIR_MATCH_EPSILON } from './constants';

export type ChangeType =
	| 'assets'
	| 'project'
	| 'selection'
	| 'playhead'
	| 'playing'
	| 'editMode'
	| 'zoom'
	| 'history';
export type EditMode = 'none' | 'resize' | 'crop' | 'transform';
export type StoreListener = (changes: ReadonlySet<ChangeType>) => void;

/** One undo step: the project as it was before the action, and the action's name. */
interface HistoryEntry {
	project: Project;
	label: string;
	/** Identifier of the edit session that recorded the entry, or null outside one. */
	session: number | null;
}

/** A named point in the edit history, as shown in the history list. */
export interface HistoryState {
	label: string;
	/** True for states that were undone and can be redone. */
	undone: boolean;
}

const HISTORY_START_LABEL = 'New project';
const HISTORY_OLDEST_LABEL = 'Oldest kept edit';
const HISTORY_SESSION_LABEL = 'Current edit';

export class EditorStore {
	#assets = new Map<string, Asset>();
	#project: Project = createProject();
	// Once the capped stack drops its oldest entry, the first state is no
	// longer the initial project and is named for what it now is.
	#historyTrimmed = false;
	#selectedClipId: string | null = null;
	#selectedTrackId: string | null = this.#project.tracks[0]?.id ?? null;
	#selectedAssetId: string | null = null;
	#playhead = 0;
	#playing = false;
	#editMode: EditMode = 'none';
	#zoom = DEFAULT_ZOOM;
	#listeners = new Set<StoreListener>();
	#undoStack: HistoryEntry[] = [];
	#redoStack: HistoryEntry[] = [];
	#historyDepth = 0;
	#groupPushed = false;
	#sessionId = 0;
	#sessionActive = false;
	#lastAction: 'commit' | 'undo' | 'redo' | 'jump' = 'commit';
	// The stacks and the project as they stood before the last history jump. A
	// jump rearranges the stacks rather than making one change, so only the
	// whole arrangement can be reverted to where it started.
	#lastJump: { project: Project; undoStack: HistoryEntry[]; redoStack: HistoryEntry[] } | null = null;

	get project(): Project {
		return this.#project;
	}

	get assets(): Asset[] {
		return [...this.#assets.values()];
	}

	get assetMap(): ReadonlyMap<string, Asset> {
		return this.#assets;
	}

	get selectedClipId(): string | null {
		return this.#selectedClipId;
	}

	get selectedTrackId(): string | null {
		return this.#selectedTrackId;
	}

	get selectedAssetId(): string | null {
		return this.#selectedAssetId;
	}

	get playhead(): number {
		return this.#playhead;
	}

	get playing(): boolean {
		return this.#playing;
	}

	get editMode(): EditMode {
		return this.#editMode;
	}

	get zoom(): number {
		return this.#zoom;
	}

	get canUndo(): boolean {
		return this.#undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.#redoStack.length > 0;
	}

	/** Named history states, oldest first, with undone states after the current one. */
	get historyStates(): HistoryState[] {
		const states: HistoryState[] = [{ label: this.#historyTrimmed ? HISTORY_OLDEST_LABEL : HISTORY_START_LABEL, undone: false }];
		// An open session is one pending step, so its internal entries are not
		// offered as separate states until the session closes.
		const sessionId = this.#sessionActive ? this.#sessionId : null;
		for (const entry of this.#undoStack) {
			if (sessionId === null || entry.session !== sessionId) states.push({ label: entry.label, undone: false });
		}
		if (sessionId !== null) {
			states.push({ label: HISTORY_SESSION_LABEL, undone: false });
			return states;
		}
		for (let index = this.#redoStack.length - 1; index >= 0; index -= 1) {
			states.push({ label: this.#redoStack[index].label, undone: true });
		}
		return states;
	}

	/** Index of the current state inside historyStates. */
	get historyIndex(): number {
		if (!this.#sessionActive) return this.#undoStack.length;
		return this.#visibleSessionUndoEntries() + 1;
	}

	// Undo entries that predate the open session, which are the states the
	// history list can still jump to while the session is pending.
	#visibleSessionUndoEntries(): number {
		let count = 0;
		for (const entry of this.#undoStack) {
			if (entry.session !== this.#sessionId) count += 1;
		}
		return count;
	}

	get totalDuration(): number {
		return projectDuration(this.#project);
	}

	get frameSize(): Size {
		return projectFrameSize(this.#project, this.#assets);
	}

	/** True once a project frame is defined or a clip of visual media is on a video track. */
	get hasFrame(): boolean {
		if (this.#project.width > 0 && this.#project.height > 0) return true;
		for (const track of this.#project.tracks) {
			if (track.kind !== 'video') continue;
			for (const clip of track.clips) {
				const asset = this.#assets.get(clip.assetId);
				// Effects draw at the project resolution, so they cannot define
				// one on their own.
				if (asset && asset.kind !== 'audio' && !asset.effect) return true;
			}
		}
		return false;
	}

	/**
	 * True when the project has a resolution of its own. A generated effect
	 * draws at the project resolution, so it needs one that is set rather than
	 * one the project could take from the media on its timeline.
	 */
	get hasProjectResolution(): boolean {
		return this.#project.width > 0 && this.#project.height > 0;
	}

	get outputSize(): Size {
		const crop = this.#project.crop;
		if (!crop) return this.frameSize;
		// The export rounds the crop to even pixels, so the reported size has to
		// match the file rather than the crop that was asked for.
		const output = toEvenOutput(crop);
		return { width: output.width, height: output.height };
	}

	asset(assetId: string): Asset | undefined {
		return this.#assets.get(assetId);
	}

	selectedClip(): Clip | null {
		if (!this.#selectedClipId) return null;
		for (const track of this.#project.tracks) {
			const clip = track.clips.find((item) => item.id === this.#selectedClipId);
			if (clip) return clip;
		}
		return null;
	}

	/** The media asset shown in the preview, if any. */
	selectedAsset(): Asset | null {
		return this.#selectedAssetId ? this.#assets.get(this.#selectedAssetId) ?? null : null;
	}

	subscribe(listener: StoreListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/**
	 * Starts a change group so everything until the matching endHistoryGroup
	 * collapses into one undo step. Groups may nest, which lets a drag sit
	 * inside a longer edit session without adding undo steps.
	 */
	beginHistoryGroup(): void {
		this.#historyDepth += 1;
		if (this.#historyDepth === 1) this.#groupPushed = false;
	}

	endHistoryGroup(): void {
		this.#historyDepth = Math.max(0, this.#historyDepth - 1);
		if (this.#historyDepth === 0) this.#groupPushed = false;
	}

	/**
	 * Leaves the current edit session, restoring the project as it was on entry.
	 * Every entry the session recorded is undone, so a removal that needed its
	 * own entry for a cancelled prompt still goes with the session.
	 */
	cancelEditSession(): void {
		if (this.#editMode === 'none') return;
		const sessionId = this.#sessionId;
		this.#sessionActive = false;
		this.#editMode = 'none';
		this.endHistoryGroup();
		let undone = false;
		while (this.#undoStack.length > 0 && this.#undoStack[this.#undoStack.length - 1].session === sessionId) {
			this.undo();
			undone = true;
		}
		// Undoing fills the redo stack with the session's own states, and a redo
		// would bring back the edit the user just threw away, so the undone
		// states are dropped exactly as a new change drops them.
		if (undone) {
			this.#redoStack = [];
		} else {
			// An entry the user undid inside the session is already on the redo
			// stack, and a redo of it would bring the edit back just the same.
			this.#redoStack = this.#redoStack.filter((entry) => entry.session !== sessionId);
		}
		// The states the session left behind are gone from the history, so the
		// history has to be reported again.
		this.#emit('editMode', 'history');
	}

	// Ends the session and merges the entries it recorded, so closing a session
	// that needed separate entries inside it still leaves one undo step.
	#endEditSession(): void {
		if (!this.#sessionActive) return;
		const sessionId = this.#sessionId;
		this.#sessionActive = false;
		this.#editMode = 'none';
		this.endHistoryGroup();
		// A group around the session keeps running after it closes, and its
		// next change is a new step rather than part of the merged session.
		this.#groupPushed = false;
		// Closing the session removes its pending state from the history list,
		// even when every entry it recorded was undone and there is nothing to
		// merge, so the history has to be reported again.
		this.#collapseSessionEntries(sessionId);
		this.#emit('history');
	}

	#collapseSessionEntries(sessionId: number): boolean {
		let first = this.#undoStack.length;
		while (first > 0 && this.#undoStack[first - 1].session === sessionId) first -= 1;
		if (first === this.#undoStack.length) return false;
		const entries = this.#undoStack.slice(first);
		this.#undoStack = [...this.#undoStack.slice(0, first), { project: entries[0].project, label: entries[0].label, session: null }];
		return true;
	}

	undo(): void {
		const previous = this.#undoStack.pop();
		if (!previous) return;
		this.#lastJump = null;
		this.#redoStack.push({ project: this.#project, label: previous.label, session: previous.session });
		this.#lastAction = 'undo';
		// A group may have recorded the entry being undone, so the next change
		// in it records a fresh entry instead of joining the removed one.
		this.#groupPushed = false;
		this.#restore(previous.project);
	}

	redo(): void {
		const next = this.#redoStack.pop();
		if (!next) return;
		this.#lastJump = null;
		this.#undoStack.push({ project: this.#project, label: next.label, session: next.session });
		this.#lastAction = 'redo';
		this.#groupPushed = false;
		this.#restore(next.project);
	}

	/**
	 * Reverts the last history action and drops it from the stacks, so it
	 * leaves no trace. Used when a prompt cancels the action that opened it.
	 */
	revertLastAction(): void {
		const jump = this.#lastJump;
		if (jump !== null) {
			this.#lastJump = null;
			this.#undoStack = jump.undoStack;
			this.#redoStack = jump.redoStack;
			this.#lastAction = 'commit';
			this.#restore(jump.project);
			return;
		}
		if (this.#lastAction === 'undo') {
			this.redo();
			return;
		}
		if (this.#lastAction === 'redo') {
			this.undo();
			return;
		}
		const previous = this.#undoStack.pop();
		if (!previous) return;
		this.#redoStack = [];
		// The reverted entry may have been the one the group recorded, so the
		// next change in the group records a fresh entry instead of joining a
		// state that is no longer on the stack.
		this.#groupPushed = false;
		this.#restore(previous.project);
	}

	/** Undoes or redoes until the given historyStates index is the current state. */
	jumpToHistory(index: number): void {
		if (this.#sessionActive) {
			const visible = this.#visibleSessionUndoEntries();
			const target = clamp(Math.round(index), 0, visible + 1);
			// The pending session step is the current state, so it is not a jump.
			if (target > visible) return;
			// Leaving a session keeps its changes, like the Apply button. The
			// session's entries merge when it closes, and the pre-session states
			// keep the indexes the list showed.
			this.setEditMode('none');
			this.#jumpToHistoryTarget(target);
			return;
		}
		if (this.#editMode !== 'none') this.setEditMode('none');
		const target = clamp(Math.round(index), 0, this.#undoStack.length + this.#redoStack.length);
		if (target === this.#undoStack.length) return;
		this.#jumpToHistoryTarget(target);
	}

	#jumpToHistoryTarget(target: number): void {
		// The jump is remembered as the arrangement it started from, so a revert
		// of it puts every entry back instead of rolling one more step off.
		this.#lastJump = { project: this.#project, undoStack: [...this.#undoStack], redoStack: [...this.#redoStack] };
		this.#lastAction = 'jump';
		if (target < this.#undoStack.length) {
			let project = this.#project;
			for (const entry of this.#undoStack.slice(target).reverse()) {
				this.#redoStack.push({ project, label: entry.label, session: entry.session });
				project = entry.project;
			}
			this.#undoStack = this.#undoStack.slice(0, target);
			this.#restore(project);
			return;
		}
		let project = this.#project;
		while (this.#undoStack.length < target) {
			const entry = this.#redoStack.pop();
			if (!entry) break;
			this.#undoStack.push({ project, label: entry.label, session: entry.session });
			project = entry.project;
		}
		this.#restore(project);
	}

	/** Registers assets in the library. Clips are created when media is added to a track. */
	addAssets(assets: Asset[]): void {
		if (assets.length === 0) return;
		for (const asset of assets) this.#assets.set(asset.id, asset);
		const firstVideo = assets.find((asset) => asset.kind === 'video');
		this.#selectedAssetId = (firstVideo ?? assets[0]).id;
		const changes: ChangeType[] = ['assets', 'selection'];
		// The new asset takes over the preview just like a selected one does, so
		// a session that edits the timeline cannot stay open behind it.
		if (this.#editMode !== 'none') {
			this.#endEditSession();
			changes.push('editMode');
		}
		// The new asset takes over the preview, so the timeline cannot keep
		// playing behind it.
		if (this.#playing) {
			this.#playing = false;
			changes.push('playing');
		}
		this.#emit(...changes);
	}

	/**
	 * Adds a clip for an asset, pairing video clips with an audio clip. The
	 * clips go at the playhead when the target tracks have room there, and
	 * after the existing clips otherwise.
	 */
	appendAssetClip(assetId: string): void {
		const asset = this.#assets.get(assetId);
		// Effects are added directly to the timeline, where their resolution
		// can follow the project frame.
		if (!asset || asset.effect) return;
		const changes: ChangeType[] = ['selection', 'playhead'];
		// Adding a clip takes the selection away from the session's clip, so
		// the session ends first instead of absorbing the new clip.
		if (this.#editMode !== 'none') {
			this.#endEditSession();
			changes.push('editMode');
		}
		let project = this.#project;
		if (project.width === 0 && asset.kind !== 'audio') {
			project = setProjectFrame(project, toEven(asset.width), toEven(asset.height));
			project = setProjectCrop(project, null);
		}
		const result = this.#addAssetClips(project, asset);
		if (!result.clipId) return;
		this.#selectedClipId = result.clipId;
		this.#selectedTrackId = findTrackOfClip(result.project, result.clipId)?.id ?? null;
		this.#selectedAssetId = null;
		this.#playhead = result.start;
		this.#commit(result.project, `Add ${asset.kind} clip`, ...changes);
	}

	/**
	 * Adds a generated effect directly to a video track at the playhead. When
	 * the project has no resolution of its own, the supplied size becomes the
	 * project's resolution. Returns false when nothing was added, so the caller
	 * can report it.
	 */
	addEffectClip(kind: VisualEffectKind, frame?: Size, color?: string): boolean {
		const hasFrame = this.hasProjectResolution;
		if (!hasFrame && (!frame || frame.width <= 0 || frame.height <= 0)) return false;
		const changes: ChangeType[] = ['assets', 'selection', 'playhead'];
		if (this.#editMode !== 'none') {
			this.#endEditSession();
			changes.push('editMode');
		}
		let project = this.#project;
		if (!hasFrame && frame) {
			project = setProjectFrame(project, toEven(frame.width), toEven(frame.height));
			project = setProjectCrop(project, null);
		}
		const asset = createEffectAsset(kind, color);
		this.#assets.set(asset.id, asset);
		const result = this.#addAssetClips(project, asset);
		if (!result.clipId) {
			this.#assets.delete(asset.id);
			return false;
		}
		this.#selectedClipId = result.clipId;
		this.#selectedTrackId = findTrackOfClip(result.project, result.clipId)?.id ?? null;
		this.#selectedAssetId = null;
		this.#playhead = result.start;
		this.#commit(result.project, 'Add effect clip', ...changes);
		return true;
	}

	addTrack(kind: TrackKind): void {
		const track = createTrack(kind);
		const project = addTrackToProject(this.#project, track);
		this.#selectedTrackId = track.id;
		this.#commit(project, `Add ${kind} track`, 'selection');
	}

	removeTrack(trackId: string): void {
		if (findTrack(this.#project, trackId)?.locked) return;
		const project = removeTrack(this.#project, trackId);
		if (project === this.#project) return;
		const changes: ChangeType[] = ['selection', 'playhead'];
		// Only a removal that took the edited clip with it ends the session. A
		// session that was already editing nothing, like a project resize, has
		// nothing to do with the track that went.
		const clipLost = this.#selectedClipId !== null && !findTrackOfClip(project, this.#selectedClipId);
		if (clipLost) this.#selectedClipId = null;
		if (this.#selectedTrackId === trackId) this.#selectedTrackId = project.tracks[0]?.id ?? null;
		if (this.#isClipEditMode() && clipLost) {
			this.#endEditSession();
			changes.push('editMode');
		}
		this.#playhead = clamp(this.#playhead, 0, projectDuration(project));
		this.#commitSeparately(project, 'Delete track', ...changes);
	}

	/** Hides or shows a video track, or mutes or unmutes an audio track. */
	setTrackEnabled(trackId: string, enabled: boolean): void {
		const kind = findTrack(this.#project, trackId)?.kind;
		const label = kind === 'audio' ? (enabled ? 'Unmute track' : 'Mute track') : enabled ? 'Show track' : 'Hide track';
		const changes: ChangeType[] = [];
		// A hidden clip is not shown in the preview, so the editor cannot draw a
		// box for it. A session that was editing one ends here, exactly as it
		// does when the clip's track locks.
		if (!enabled && this.#editedClipTrackId() === trackId) {
			this.#endEditSession();
			changes.push('editMode');
		}
		this.#commit(setTrackEnabled(this.#project, trackId, enabled), label, ...changes);
	}

	/** Sets an audio track gain, clamped between silence and full volume. */
	setTrackVolume(trackId: string, volume: number): void {
		this.#commit(setTrackVolume(this.#project, trackId, volume), 'Adjust track volume');
	}

	/** Locked tracks take no edits at all, not even the synced ones from an attached pair. */
	setTrackLocked(trackId: string, locked: boolean): void {
		// A locked clip cannot be edited, so a session that was editing one ends
		// here, exactly as it does when the clip itself is removed. The lock is
		// then a step of its own instead of part of the session it closed.
		const changes: ChangeType[] = [];
		if (locked && this.#editedClipTrackId() === trackId) {
			this.#endEditSession();
			changes.push('editMode');
		}
		this.#commit(setTrackLocked(this.#project, trackId, locked), locked ? 'Lock track' : 'Unlock track', ...changes);
	}

	setClipVolume(clipId: string, volume: number): void {
		if (this.isClipLocked(clipId)) return;
		this.#commit(setClipVolume(this.#project, clipId, volume), 'Adjust volume');
	}

	/** Scales and moves a clip. Offsets may place it outside the frame. */
	setClipTransform(
		clipId: string,
		transform: { scale: number; offsetX: number; offsetY: number },
		label = 'Transform clip'
	): void {
		const clip = this.#findClip(clipId);
		const asset = clip ? this.#assets.get(clip.assetId) : undefined;
		if (!clip || !asset || this.isClipLocked(clipId)) return;
		const offsetX = Math.round(transform.offsetX);
		const offsetY = Math.round(transform.offsetY);
		this.#commit(setClipTransform(this.#project, clipId, { scale: transform.scale, offsetX, offsetY }), label);
	}

	/** Returns true when the clip is on a locked track and cannot be edited. */
	isClipLocked(clipId: string): boolean {
		return findTrackOfClip(this.#project, clipId)?.locked ?? false;
	}

	/**
	 * Returns true when the clip can be edited in the preview. A hidden track
	 * is skipped by the preview, so the editor has no box to draw for a clip
	 * on one, and a locked track takes the clip out of reach as well.
	 */
	canEditClip(clipId: string): boolean {
		const track = findTrackOfClip(this.#project, clipId);
		return track !== undefined && track.enabled && !track.locked;
	}

	/**
	 * Returns true when the clip tools can work on the clip. They are video
	 * only, and the editor draws their box over the preview of the clip they
	 * edit, so a clip that is not shown cannot be edited by them.
	 */
	canEditClipWithTools(clipId: string): boolean {
		return this.clipTrackKind(clipId) === 'video' && this.canEditClip(clipId);
	}

	// A session that edits a clip has no box to draw once that clip is gone.
	// The resize session edits the project output instead, so it stays open.
	#isClipEditMode(): boolean {
		return this.#editMode === 'crop' || this.#editMode === 'transform';
	}

	// The track of the clip an edit session works on, when it edits a clip.
	#editedClipTrackId(): string | undefined {
		if (!this.#isClipEditMode()) return undefined;
		return this.#trackOfClip(this.#selectedClipId ?? '')?.id;
	}

	canDeleteSelected(): boolean {
		return this.#selectedClipId !== null && !this.isClipLocked(this.#selectedClipId);
	}

	/** Deletes a clip and its attached counterparts, skipping any on locked tracks. */
	removeClip(clipId: string): void {
		const clip = this.#findClip(clipId);
		if (!clip || this.isClipLocked(clipId)) return;
		let project = this.#project;
		if (clip.pairId && !clip.detached) {
			let blocked = false;
			for (const track of project.tracks) {
				for (const counterpart of track.clips) {
					if (counterpart.pairId !== clip.pairId || counterpart.id === clipId) continue;
					if (track.locked) {
						blocked = true;
						continue;
					}
					project = removeClip(project, counterpart.id);
				}
			}
			if (blocked) project = setPairDetached(project, clip.pairId, true);
		}
		project = removeClip(project, clipId);
		if (project === this.#project) return;
		const changes: ChangeType[] = ['selection', 'playhead'];
		// The selected clip can be one of the removed counterparts, so the
		// selection is cleared whenever it no longer exists.
		if (this.#selectedClipId !== null && !findTrackOfClip(project, this.#selectedClipId)) {
			this.#selectedClipId = null;
			if (this.#isClipEditMode()) {
				this.#endEditSession();
				changes.push('editMode');
			}
		}
		this.#playhead = clamp(this.#playhead, 0, projectDuration(project));
		this.#commitSeparately(project, 'Delete clip', ...changes);
	}

	deleteSelected(): boolean {
		if (!this.#selectedClipId) return false;
		this.removeClip(this.#selectedClipId);
		return true;
	}

	canDuplicateSelected(): boolean {
		return this.#selectedClipId !== null && !this.isClipLocked(this.#selectedClipId);
	}

	/** Copies the selected clip and its attached counterparts into the first gap after them that fits on every track. */
	duplicateSelected(): boolean {
		const clip = this.selectedClip();
		const placement = this.#selectedPlacement();
		if (!clip || !placement || this.isClipLocked(clip.id)) return false;

		const sources = [placement];
		if (clip.pairId && !clip.detached) {
			for (const track of this.#project.tracks) {
				for (const item of track.clips) {
					if (item.id === clip.id || item.pairId !== clip.pairId) continue;
					const counterpart = findPlacement(this.#project, item.id);
					if (counterpart) sources.push(counterpart);
				}
			}
		}

		const copies = sources.filter((source) => {
			const track = findTrack(this.#project, source.trackId);
			return track !== undefined && !track.locked;
		});
		if (copies.length === 0) return false;

		// An attached pair has to keep its edges matched, so every copy lands at
		// the one start that fits all of their tracks.
		const start = this.#copyStart(copies);
		// A copy only takes a pair when every member of the source pair was
		// copied; on its own it stays single instead of claiming a pair.
		const newPairId = clip.pairId !== null && !clip.detached && copies.length === sources.length ? createId('pair') : null;
		let project = this.#project;
		let firstClipId: string | null = null;
		for (const source of copies) {
			const copy: Clip = {
				...source.clip,
				id: createId('clip'),
				start,
				pairId: newPairId,
				detached: false
			};
			project = addClipToTrack(project, source.trackId, copy);
			if (!firstClipId) firstClipId = copy.id;
		}
		if (!firstClipId) return false;

		this.#selectedClipId = firstClipId;
		this.#selectedTrackId = findTrackOfClip(project, firstClipId)?.id ?? null;
		this.#selectedAssetId = null;
		this.#playhead = this.#findClip(firstClipId, project)?.start ?? this.#playhead;
		this.#commit(project, 'Duplicate clip', 'selection', 'playhead');
		return true;
	}

	// The shared start of the copies: the earliest place every track leaves free
	// at or after the source's end, which the free-start walk finds.
	#copyStart(sources: ClipPlacement[]): number {
		let start = 0;
		for (const source of sources) start = Math.max(start, source.end);
		for (;;) {
			let next = start;
			for (const source of sources) {
				const track = findTrack(this.#project, source.trackId);
				if (!track) continue;
				next = Math.max(next, freeStart(track, next, source.end - source.start));
			}
			if (next === start) return start;
			start = next;
		}
	}

	canDeleteLeft(): boolean {
		return this.#deleteCut('start') !== null;
	}

	/** Removes the part of the selected clip before the playhead. */
	deleteSelectedLeft(): boolean {
		const cut = this.#deleteCut('start');
		if (!cut) return false;
		this.trim(cut.clip.id, 'start', cut.sourceTime, 0, 'Delete left');
		return true;
	}

	canDeleteRight(): boolean {
		return this.#deleteCut('end') !== null;
	}

	/** Removes the part of the selected clip after the playhead. */
	deleteSelectedRight(): boolean {
		const cut = this.#deleteCut('end');
		if (!cut) return false;
		this.trim(cut.clip.id, 'end', cut.sourceTime, 0, 'Delete right');
		return true;
	}

	// Both deletes cut at the playhead, but an animated image keeps the frame
	// under it whole, so the cut moves to that frame's near edge.
	#deleteCut(edge: 'start' | 'end'): { clip: Clip; sourceTime: number } | null {
		if (!this.#canDeleteAtPlayhead(edge)) return null;
		const placement = this.#selectedPlacement();
		if (!placement) return null;
		const clip = placement.clip;
		const asset = this.#assets.get(clip.assetId);
		let sourceTime = projectTimeToSource(placement, this.#playhead);
		const frames = asset?.frameStarts;
		if (asset?.animated && frames && frames.length > 0) {
			const frame = this.#frameBounds(frames, asset.duration, sourceTime);
			sourceTime = edge === 'start' ? frame.start : frame.end;
		}
		// The cut never moves an edge outside the clip's own source range. When
		// the frame snap or that bound leaves the edge where it already is,
		// there is no cut to make and the action is not offered.
		sourceTime = edge === 'start' ? Math.max(sourceTime, clip.sourceStart) : Math.min(sourceTime, clip.sourceEnd);
		if (edge === 'start' ? sourceTime === clip.sourceStart : sourceTime === clip.sourceEnd) return null;
		return { clip, sourceTime };
	}

	// The start and end of the animation frame shown at a source time.
	#frameBounds(frames: readonly number[], duration: number, sourceTime: number): { start: number; end: number } {
		const index = animatedFrameIndex(frames, duration, sourceTime);
		const start = frames[index] ?? 0;
		const end = index + 1 < frames.length ? frames[index + 1] : duration;
		return { start, end };
	}

	// Both delete sides need the playhead strictly inside the selected clip,
	// and far enough from the edge the cut leaves for the rest of the clip to
	// keep the minimum duration. A cut that would leave less than that cannot
	// be made, so it is not offered rather than landing somewhere else.
	#canDeleteAtPlayhead(edge: 'start' | 'end'): boolean {
		const placement = this.#selectedPlacement();
		if (!placement || this.isClipLocked(placement.clip.id)) return false;
		if (this.#playhead <= placement.start || this.#playhead >= placement.end) return false;
		const kept = edge === 'start' ? placement.end - this.#playhead : this.#playhead - placement.start;
		return kept >= MIN_CLIP_DURATION;
	}

	#selectedPlacement(): ClipPlacement | null {
		return this.#selectedClipId ? findPlacement(this.#project, this.#selectedClipId) : null;
	}

	canSplitAtPlayhead(): boolean {
		const placement = this.#splitPlacement();
		if (!placement) return false;
		return this.#playhead > placement.start + MIN_CLIP_DURATION && this.#playhead < placement.end - MIN_CLIP_DURATION;
	}

	splitAtPlayhead(): boolean {
		const placement = this.#splitPlacement();
		if (!placement) return false;
		const primaryTrack = this.#trackOfClip(placement.clip.id);
		if (!primaryTrack) return false;
		const sourceTime = projectTimeToSource(placement, this.#playhead);
		const primaryKnown = this.#clipIds(primaryTrack.id);
		let project = splitClip(this.#project, placement.clip.id, sourceTime);
		if (project === this.#project) return false;

		const pairId = placement.clip.pairId;
		if (pairId && !placement.clip.detached) {
			// Split attached counterparts at the same timeline time and pair the
			// new pieces among themselves so every piece pairs one to one.
			const secondHalves: { trackId: string; known: Set<string> }[] = [];
			let blocked = false;
			for (const track of this.#project.tracks) {
				const known = this.#clipIds(track.id);
				for (const clip of track.clips) {
					if (clip.pairId !== pairId || clip.id === placement.clip.id) continue;
					if (track.locked) {
						blocked = true;
						continue;
					}
					// A pair can be reattached with matching timeline edges but a
					// different source window, so each member maps the playhead
					// through its own source range.
					const counterpartSourceTime = projectTimeToSource({ clip, trackId: track.id, start: clip.start, end: clipEnd(clip) }, this.#playhead);
					project = splitClip(project, clip.id, counterpartSourceTime);
					secondHalves.push({ trackId: track.id, known });
					if (this.#findClip(clip.id, project)?.sourceEnd !== counterpartSourceTime) blocked = true;
				}
			}
			const pieces: Clip[] = [];
			const primarySecond = this.#newClipOf(project, primaryTrack.id, primaryKnown);
			if (primarySecond) pieces.push(primarySecond);
			for (const half of secondHalves) {
				const second = this.#newClipOf(project, half.trackId, half.known);
				if (second) pieces.push(second);
			}
			// A new piece only joins a pair when another new piece can pair with
			// it; a piece whose counterpart could not be split stays on its own.
			const newPairId = pieces.length > 1 ? createId('pair') : null;
			for (const piece of pieces) project = setClipPair(project, piece.id, newPairId);
			if (blocked) project = setPairDetached(project, pairId, true);
		} else if (pairId && placement.clip.detached) {
			// The first half keeps the pair so it can still reattach to its
			// counterpart, while the second half has none to pair with.
			const second = this.#newClipOf(project, primaryTrack.id, primaryKnown);
			if (second) project = setClipPair(project, second.id, null);
		}

		this.#selectedClipId = placement.clip.id;
		this.#commit(project, 'Split clip', 'selection');
		return true;
	}

	#clipIds(trackId: string): Set<string> {
		return new Set(findTrack(this.#project, trackId)?.clips.map((clip) => clip.id) ?? []);
	}

	#newClipOf(project: Project, trackId: string, known: ReadonlySet<string>): Clip | null {
		return findTrack(project, trackId)?.clips.find((clip) => !known.has(clip.id)) ?? null;
	}

	clipTrackKind(clipId: string): TrackKind | null {
		return findTrackOfClip(this.#project, clipId)?.kind ?? null;
	}

	/**
	 * Moves one edge of a clip within its source asset, or freely for a still
	 * image. The playhead stays where it is unless the project becomes shorter
	 * than it. Attached clips follow the edit, and the dragged edge snaps to
	 * the edges of the other clips. A detached pair re-attaches when the drag
	 * ends, through endTrim.
	 */
	trim(clipId: string, edge: 'start' | 'end', sourceTime: number, snapSeconds = 0, label = edge === 'start' ? 'Trim start' : 'Trim end'): void {
		const clip = this.#findClip(clipId);
		if (!clip || this.isClipLocked(clipId)) return;
		const asset = this.#assets.get(clip.assetId);
		if (!asset) return;

		let requested = sourceTime;
		if (snapSeconds > 0) {
			const snapped = this.#snapSourceTime(clip, requested, snapSeconds);
			if (snapped !== null) requested = snapped;
		}

		// Still images have no source to run out of, so their edges move freely
		// and their source region may extend before zero. Animated images keep
		// the length of their animation, like timed media.
		const freeform = asset.kind === 'image' && !asset.animated;
		let project = trimClip(this.#project, clipId, edge, requested, freeform ? Number.POSITIVE_INFINITY : asset.duration, freeform);
		if (project === this.#project) return;

		if (clip.pairId && !clip.detached) {
			const trimmed = this.#findClip(clipId, project);
			if (trimmed) {
				const delta = edge === 'start' ? trimmed.sourceStart - clip.sourceStart : trimmed.sourceEnd - clip.sourceEnd;
				let blocked = false;
				for (const track of project.tracks) {
					for (const counterpart of track.clips) {
						if (counterpart.pairId !== clip.pairId || counterpart.id === clipId) continue;
						if (track.locked) {
							blocked = true;
							continue;
						}
						const counterpartAsset = this.#assets.get(counterpart.assetId);
						if (!counterpartAsset) continue;
						const source = edge === 'start' ? counterpart.sourceStart + delta : counterpart.sourceEnd + delta;
						project = trimClip(project, counterpart.id, edge, source, counterpartAsset.duration);
						const synced = this.#findClip(counterpart.id, project);
						const landed = edge === 'start' ? synced?.sourceStart : synced?.sourceEnd;
						// A counterpart that cannot follow the edit leaves the pair
						// edges mismatched and comes apart like a locked one, while
						// an edge that landed within rounding did follow.
						if (landed === undefined || Math.abs(landed - source) > GAP_EPSILON) blocked = true;
					}
				}
				if (blocked) project = setPairDetached(project, clip.pairId, true);
			}
		}

		const changes: ChangeType[] = [];
		const playhead = clamp(this.#playhead, 0, projectDuration(project));
		if (playhead !== this.#playhead) {
			this.#playhead = playhead;
			changes.push('playhead');
		}
		this.#commit(project, label, ...changes);
	}

	/**
	 * Called when a trim or move drag ends. A detached clip whose edges line up
	 * with its attached clip's edges re-attaches; otherwise the pair stays
	 * detached.
	 */
	endTrim(clipId: string): void {
		const clip = this.#findClip(clipId);
		if (!clip || this.#trackOfClip(clipId)?.locked || !clip.pairId || !clip.detached) return;
		// Reattaching writes to every member of the pair, so a counterpart on a
		// locked track would be edited by a drag on another track.
		for (const track of this.#project.tracks) {
			if (!track.locked) continue;
			if (track.clips.some((item) => item.pairId === clip.pairId && item.id !== clipId)) return;
		}
		if (!this.#matchesPair(this.#project, clip)) return;
		this.#commit(setPairDetached(this.#project, clip.pairId, false), 'Reattach clip');
	}

	/**
	 * Moves a clip to another start time and, when asked, to another track of
	 * the same kind. Attached clips follow the move, and the clip snaps to the
	 * edges of the other clips when dragged close enough.
	 */
	moveClip(clipId: string, targetTrackId: string, start: number, snapSeconds = 0, label = 'Move clip'): void {
		const clip = this.#findClip(clipId);
		const source = this.#trackOfClip(clipId);
		if (!clip || !source || source.locked) return;
		const target = findTrack(this.#project, targetTrackId);
		// A clip cannot move onto a different hidden track, which the preview
		// and the export skip. Its own track is still a valid destination, since
		// the clip is no more hidden after such a move than it was before.
		if (!target || target.kind !== source.kind || target.locked || (target.id !== source.id && !target.enabled)) return;

		let requested = Math.max(0, start);
		if (snapSeconds > 0) {
			const snapped = this.#snapStartTime(clip, requested, snapSeconds);
			if (snapped !== null) requested = snapped;
		}

		let project = moveClip(this.#project, clipId, targetTrackId, requested);
		if (project === this.#project) return;

		if (clip.pairId && !clip.detached) {
			const moved = this.#findClip(clipId, project);
			if (moved) {
				const delta = moved.start - clip.start;
				let blocked = false;
				for (const track of project.tracks) {
					for (const counterpart of track.clips) {
						if (counterpart.pairId !== clip.pairId || counterpart.id === clipId) continue;
						if (track.locked) {
							blocked = true;
							continue;
						}
						const target = counterpart.start + delta;
						project = moveClip(project, counterpart.id, track.id, target);
						const landed = this.#findClip(counterpart.id, project)?.start;
						// A move that lands within rounding still followed the edit.
						if (landed === undefined || Math.abs(landed - target) > GAP_EPSILON) blocked = true;
					}
				}
				if (blocked) project = setPairDetached(project, clip.pairId, true);
			}
		}

		const changes: ChangeType[] = [];
		const playhead = clamp(this.#playhead, 0, projectDuration(project));
		if (playhead !== this.#playhead) {
			this.#playhead = playhead;
			changes.push('playhead');
		}
		this.#commit(project, label, ...changes);
	}

	/** Sets the source region a clip shows, in source pixels. */
	setClipCrop(clipId: string, crop: CropRect | null, label = 'Crop clip'): void {
		if (this.isClipLocked(clipId)) return;
		this.#commit(setClipCrop(this.#project, clipId, crop), label);
	}

	/** Sets the output crop in project frame pixels, possibly outside the frame. */
	setProjectCrop(crop: CropRect | null): void {
		this.#commit(setProjectCrop(this.#project, crop ? roundCrop(crop) : null), 'Resize project');
	}

	/** Sets the project frame resolution, scaling the output crop, clip offsets, and effect crops with it. */
	setProjectFrame(width: number, height: number): void {
		const current = this.#project;
		if (current.width === width && current.height === height) return;
		const crop =
			current.crop && current.width > 0 && current.height > 0
				? roundCrop({
						x: (current.crop.x * width) / current.width,
						y: (current.crop.y * height) / current.height,
						width: (current.crop.width * width) / current.width,
						height: (current.crop.height * height) / current.height
					})
				: current.crop;
		let project = setProjectFrame(this.#project, width, height);
		project = setProjectCrop(project, crop);
		if (current.width > 0 && current.height > 0) {
			const scaleX = width / current.width;
			const scaleY = height / current.height;
			project = scaleClipOffsets(project, scaleX, scaleY);
			project = this.#scaleEffectCrops(project, scaleX, scaleY);
		}
		this.#commit(project, 'Change resolution');
	}

	// Effects draw at the project frame, so their crops are frame pixels and
	// have to follow a resolution change like the clip offsets do.
	#scaleEffectCrops(project: Project, scaleX: number, scaleY: number): Project {
		if (scaleX === 1 && scaleY === 1) return project;
		const effectIds = new Set<string>();
		for (const asset of this.#assets.values()) {
			if (asset.effect) effectIds.add(asset.id);
		}
		if (effectIds.size === 0) return project;
		let changed = false;
		const tracks = project.tracks.map((track) => {
			let trackChanged = false;
			const clips = track.clips.map((clip) => {
				if (!effectIds.has(clip.assetId) || !clip.crop) return clip;
				trackChanged = true;
				changed = true;
				return {
					...clip,
					crop: roundCrop({
						x: clip.crop.x * scaleX,
						y: clip.crop.y * scaleY,
						width: clip.crop.width * scaleX,
						height: clip.crop.height * scaleY
					})
				};
			});
			return trackChanged ? { ...track, clips } : track;
		});
		return changed ? { ...project, tracks } : project;
	}

	/**
	 * Clears the project frame and crop when the last visual clip is gone. The
	 * change rides along with the removal instead of adding a history step.
	 */
	resetProjectFrame(): void {
		const current = this.#project;
		if (current.width === 0 && current.height === 0 && current.crop === null) return;
		this.#project = setProjectCrop(setProjectFrame(current, 0, 0), null);
		this.#emit('project', 'history');
	}

	setEditMode(mode: EditMode): void {
		let next = mode;
		const needsClip = next === 'crop' || next === 'transform';
		// The editor draws its box over the preview of the clip, so a clip that
		// is not shown cannot be edited and the session is not opened for it.
		if (needsClip && (this.#selectedClipId === null || !this.canEditClipWithTools(this.#selectedClipId))) next = 'none';
		if (this.#editMode === next) return;
		// An editing session is one undo step, however many drags it contains.
		if (this.#editMode !== 'none') this.#endEditSession();
		this.#editMode = next;
		if (next !== 'none') {
			this.#sessionId += 1;
			this.#sessionActive = true;
			this.beginHistoryGroup();
		}
		const changes: ChangeType[] = ['editMode'];
		// Opening a session adds its pending step to the history list, so the
		// history has to be reported before the first edit inside it. Closing one
		// already reports the history as its entries are merged or dropped.
		if (next !== 'none') changes.push('history');
		// A session is edited and applied on the timeline, so the preview has to
		// return to it: the source asset it was showing would otherwise hide the
		// pill the session ends through, together with the boxes it edits.
		if (next !== 'none' && this.#selectedAssetId !== null) {
			this.#selectedAssetId = null;
			changes.push('selection');
		}
		if (needsClip && next !== 'none' && this.#stepPlayheadIntoClip(this.#selectedClipId)) {
			changes.push('playhead');
		}
		this.#emit(...changes);
	}

	/**
	 * Moves the playhead just inside the nearest edge of the given clip, so the
	 * edited frame is the one it was showing. Returns true when it moved.
	 */
	#stepPlayheadIntoClip(clipId: string | null): boolean {
		if (clipId === null) return false;
		const placement = findPlacement(this.#project, clipId);
		if (!placement) return false;
		if (this.#playhead >= placement.start && this.#playhead < placement.end) return false;
		this.#playhead =
			this.#playhead < placement.start ? placement.start + EDGE_PREVIEW_EPSILON : placement.end - EDGE_PREVIEW_EPSILON;
		return true;
	}

	/**
	 * Selects a media asset for source preview, or clears it when the same one
	 * is selected again so the preview returns to the timeline.
	 */
	selectAsset(assetId: string | null): void {
		if (assetId !== null && !this.#assets.has(assetId)) return;
		const next = assetId !== null && assetId === this.#selectedAssetId ? null : assetId;
		if (next === this.#selectedAssetId) return;
		this.#selectedAssetId = next;
		const changes: ChangeType[] = ['selection'];
		// The source preview shows an asset instead of the timeline, so a session
		// that edits the timeline cannot stay open behind it: only switching back
		// to the timeline, not selecting an asset, has to keep it.
		if (next !== null && this.#editMode !== 'none') {
			this.#endEditSession();
			changes.push('editMode');
		}
		if (this.#playing) {
			this.#playing = false;
			changes.push('playing');
		}
		this.#emit(...changes);
	}

	selectClip(clipId: string | null): void {
		const leavingSource = clipId !== null && this.#selectedAssetId !== null;
		if (this.#selectedClipId === clipId && !leavingSource) return;
		this.#selectedClipId = clipId;
		const changes: ChangeType[] = ['selection'];
		if (clipId !== null) {
			const track = findTrackOfClip(this.#project, clipId);
			if (track) this.#selectedTrackId = track.id;
			this.#selectedAssetId = null;
			if (this.#isClipEditMode() && this.canEditClipWithTools(clipId) && this.#stepPlayheadIntoClip(clipId)) {
				// The editor works on the selected clip, so the playhead steps
				// inside it for the box to be drawn on. The session itself stays
				// open, so the button that finishes it stays usable.
				changes.push('playhead');
			}
		} else if (this.#editMode !== 'none') {
			this.#endEditSession();
			changes.push('editMode');
		}
		this.#emit(...changes);
	}

	selectTrack(trackId: string | null): void {
		if (this.#selectedTrackId === trackId) return;
		this.#selectedTrackId = trackId;
		this.#emit('selection');
	}

	setPlayhead(time: number): void {
		const next = clamp(time, 0, this.totalDuration);
		if (next === this.#playhead) return;
		this.#playhead = next;
		this.#emit('playhead');
	}

	setPlaying(playing: boolean): void {
		if (this.#refusesPlay()) return;
		if (this.#playing === playing || (playing && this.totalDuration <= 0 && this.#selectedAssetId === null)) return;
		this.#playing = playing;
		this.#emit('playing');
	}

	// An image source has no transport of its own to run along, so a play
	// request for one is ignored however much the timeline itself holds.
	#refusesPlay(): boolean {
		return this.selectedAsset()?.kind === 'image';
	}

	togglePlay(): void {
		if (this.#playing) {
			this.setPlaying(false);
			return;
		}
		if (this.totalDuration <= 0 && this.#selectedAssetId === null) return;
		const wraps = this.totalDuration > 0 && this.#playhead >= this.totalDuration - EDGE_PREVIEW_EPSILON;
		if (!wraps) {
			this.setPlaying(true);
			return;
		}
		this.#playhead = 0;
		if (this.#refusesPlay()) {
			this.#emit('playhead');
			return;
		}
		// The wrap and the play request come from one press, so they are reported
		// as a single change: the preview loads the clip the playhead lands on as
		// part of starting playback, and a listener that saw the wrap first made
		// that load while playback was still off.
		this.#playing = true;
		this.#emit('playhead', 'playing');
	}

	setZoom(zoom: number): void {
		const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
		if (next === this.#zoom) return;
		this.#zoom = next;
		this.#emit('zoom');
	}

	#findClip(clipId: string, project: Project = this.#project): Clip | null {
		for (const track of project.tracks) {
			const clip = track.clips.find((item) => item.id === clipId);
			if (clip) return clip;
		}
		return null;
	}

	#trackOfClip(clipId: string): Track | undefined {
		return findTrackOfClip(this.#project, clipId);
	}

	#splitPlacement(): ClipPlacement | null {
		const selected = this.selectedClip();
		let placement = selected ? findPlacement(this.#project, selected.id) : null;
		if (!placement || this.#playhead < placement.start || this.#playhead >= placement.end) {
			placement = videoPlacementAt(this.#project, this.#playhead);
		}
		if (placement && this.isClipLocked(placement.clip.id)) return null;
		return placement;
	}

	// Returns the source time that would make the dragged edge meet an edge of
	// another clip, when that edge is within the snap threshold.
	#snapSourceTime(clip: Clip, source: number, threshold: number): number | null {
		let best: number | null = null;
		let bestDistance = threshold;
		for (const track of this.#project.tracks) {
			for (const item of track.clips) {
				if (this.#movesTogether(clip, item)) continue;
				for (const edge of [item.start, clipEnd(item)]) {
					const candidate = clip.sourceStart + (edge - clip.start);
					const distance = Math.abs(candidate - source);
					if (distance <= bestDistance) {
						bestDistance = distance;
						best = candidate;
					}
				}
			}
		}
		return best;
	}

	// Returns the start time that lines the dragged clip up with an edge of
	// another clip, when one lies within the snap threshold.
	#snapStartTime(clip: Clip, start: number, threshold: number): number | null {
		const duration = Math.max(0, clip.sourceEnd - clip.sourceStart);
		let best: number | null = null;
		let bestDistance = threshold;
		for (const track of this.#project.tracks) {
			for (const item of track.clips) {
				if (this.#movesTogether(clip, item)) continue;
				for (const edge of [item.start, clipEnd(item)]) {
					for (const candidate of [edge, edge - duration]) {
						if (candidate < 0) continue;
						const distance = Math.abs(candidate - start);
						if (distance <= bestDistance) {
							bestDistance = distance;
							best = candidate;
						}
					}
				}
			}
		}
		return best;
	}

	// Attached pairs move as one, so their own edges must not attract the drag.
	#movesTogether(clip: Clip, other: Clip): boolean {
		if (other.id === clip.id) return true;
		return clip.pairId !== null && !clip.detached && other.pairId === clip.pairId;
	}

	#matchesPair(project: Project, clip: Clip): boolean {
		for (const track of project.tracks) {
			for (const counterpart of track.clips) {
				if (counterpart.pairId !== clip.pairId || counterpart.id === clip.id) continue;
				const sameStart = Math.abs(counterpart.start - clip.start) <= PAIR_MATCH_EPSILON;
				const sameEnd = Math.abs(clipEnd(counterpart) - clipEnd(clip)) <= PAIR_MATCH_EPSILON;
				if (sameStart && sameEnd) return true;
			}
		}
		return false;
	}

	#addAssetClips(project: Project, asset: Asset): { project: Project; clipId: string | null; start: number } {
		const playhead = this.#playhead;
		let clipId: string | null = null;
		let start = 0;
		if (asset.kind === 'video') {
			const pairId = createId('pair');
			const video = this.#resolveTrack(project, 'video');
			project = video.project;
			const audio = this.#resolveTrack(project, 'audio');
			project = audio.project;
			const videoTrack = findTrack(project, video.trackId);
			const audioTrack = findTrack(project, audio.trackId);
			// A video needs its full length free on both tracks, otherwise the
			// pair lands after the end of the longer one. The gaps only have to
			// measure the length within rounding.
			const fits =
				videoTrack !== undefined &&
				audioTrack !== undefined &&
				availableTrackTime(videoTrack, playhead) + GAP_EPSILON >= asset.duration &&
				availableTrackTime(audioTrack, playhead) + GAP_EPSILON >= asset.duration;
			start = fits
				? playhead
				: Math.max(videoTrack ? trackDuration(videoTrack) : 0, audioTrack ? trackDuration(audioTrack) : 0);
			const clip = createClip(asset.id, start, 0, asset.duration, null, pairId);
			project = addClipToTrack(project, video.trackId, clip);
			clipId = clip.id;
			project = addClipToTrack(project, audio.trackId, createClip(asset.id, start, 0, asset.duration, null, pairId));
		} else if (asset.kind === 'image') {
			const video = this.#resolveTrack(project, 'video');
			project = video.project;
			const videoTrack = findTrack(project, video.trackId);
			const available = videoTrack ? availableTrackTime(videoTrack, playhead) : 0;
			let duration = asset.duration;
			if (available >= MIN_CLIP_DURATION) {
				// An image clip can shorten itself to fill the gap at the playhead.
				start = playhead;
				duration = Math.min(asset.duration, available);
			} else {
				start = videoTrack ? trackDuration(videoTrack) : 0;
			}
			const clip = createClip(asset.id, start, 0, duration);
			project = addClipToTrack(project, video.trackId, clip);
			clipId = clip.id;
		} else {
			const audio = this.#resolveTrack(project, 'audio');
			project = audio.project;
			const audioTrack = findTrack(project, audio.trackId);
			const available = audioTrack ? availableTrackTime(audioTrack, playhead) : 0;
			// The gap only has to measure the length within rounding.
			start = audioTrack && available + GAP_EPSILON >= asset.duration ? playhead : audioTrack ? trackDuration(audioTrack) : 0;
			const clip = createClip(asset.id, start, 0, asset.duration);
			project = addClipToTrack(project, audio.trackId, clip);
			clipId = clip.id;
		}
		return { project, clipId, start };
	}

	#resolveTrack(project: Project, kind: TrackKind): { project: Project; trackId: string } {
		const selected = this.#selectedTrackId ? findTrack(project, this.#selectedTrackId) : undefined;
		// A hidden track is skipped by the preview and the export, so a clip
		// on it would be neither previewed nor exported.
		if (selected && selected.kind === kind && !selected.locked && selected.enabled) return { project, trackId: selected.id };
		const sameKind = project.tracks.filter((track) => track.kind === kind && !track.locked && track.enabled);
		if (sameKind.length > 0) return { project, trackId: sameKind[0].id };
		const track = createTrack(kind);
		return { project: addTrackToProject(project, track), trackId: track.id };
	}

	#commit(project: Project, label: string, ...changes: ChangeType[]): void {
		this.#record(project, label, changes, false);
	}

	// Records the change as its own undo step even inside a history group, so a
	// prompt that cancels just this change can revert it without reverting the
	// group it was made in.
	#commitSeparately(project: Project, label: string, ...changes: ChangeType[]): void {
		this.#record(project, label, changes, true);
	}

	#record(project: Project, label: string, changes: ChangeType[], separate: boolean): void {
		if (project === this.#project) return;
		this.#lastAction = 'commit';
		// A new change discards the undone states, so the arrangement a jump
		// left behind is no longer something a revert could put back.
		this.#lastJump = null;
		if (this.#historyDepth === 0 || !this.#groupPushed || separate) {
			this.#undoStack.push({ project: this.#project, label, session: this.#sessionActive ? this.#sessionId : null });
			if (this.#undoStack.length > HISTORY_LIMIT) {
				this.#undoStack.shift();
				this.#historyTrimmed = true;
			}
			// A separate entry ends the group's current step, so an edit after it
			// records a new entry instead of joining the removed state.
			if (this.#historyDepth > 0) this.#groupPushed = !separate;
		}
		// Any change invalidates the states that were undone, even while a
		// group keeps the change out of the undo stack.
		this.#redoStack = [];
		this.#project = project;
		this.#emit('project', ...changes, 'history');
	}

	#restore(project: Project): void {
		this.#project = project;
		const changes: ChangeType[] = ['project', 'selection', 'playhead', 'history'];
		// The restored project can be one the edited clip never existed in, so the
		// session closes here exactly as it does when a removal takes the clip.
		if (this.#selectedClipId !== null && !findTrackOfClip(project, this.#selectedClipId)) {
			this.#selectedClipId = null;
			if (this.#isClipEditMode()) {
				this.#endEditSession();
				changes.push('editMode');
			}
		}
		// A restored state can also hide or lock the edited clip's track, which
		// the direct track actions already close the session for.
		if (
			this.#selectedClipId !== null &&
			(this.#editMode === 'crop' || this.#editMode === 'transform') &&
			!this.canEditClip(this.#selectedClipId)
		) {
			this.#endEditSession();
			changes.push('editMode');
		}
		if (!this.#selectedTrackId || !findTrack(project, this.#selectedTrackId)) {
			this.#selectedTrackId = project.tracks[0]?.id ?? null;
		}
		this.#playhead = clamp(this.#playhead, 0, projectDuration(project));
		this.#emit(...changes);
	}

	#emit(...changes: ChangeType[]): void {
		const set = new Set(changes);
		for (const listener of this.#listeners) listener(set);
	}
}

// The earliest time at or after start where a clip of the given length fits
// between a track's clips.
function freeStart(track: Track, start: number, duration: number): number {
	let candidate = start;
	for (const clip of track.clips) {
		if (clipEnd(clip) <= candidate) continue;
		// A gap and a length that describe the same amount can round apart, so
		// an exactly fitting gap only has to match within the same tolerance
		// the other placement paths use.
		if (clip.start + GAP_EPSILON >= candidate + duration) break;
		candidate = clipEnd(clip);
	}
	return candidate;
}
