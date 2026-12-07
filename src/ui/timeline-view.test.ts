// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { testAsset } from '../test-helpers';
import { EditorStore } from './store';
import { TimelineView } from './timeline';

function setup() {
	const store = new EditorStore();
	store.addAssets([testAsset()]);
	store.appendAssetClip('asset-1');
	const root = document.createElement('div');
	document.body.append(root);
	new TimelineView(store, root);
	const scroll = root.querySelector<HTMLElement>('.timeline-scroll');
	if (!scroll) throw new Error('missing scroll element');
	// The viewport is something a real layout would give the element.
	Object.defineProperty(scroll, 'clientWidth', { value: 400, configurable: true });
	return { store, scroll, root };
}

describe('timeline playhead scrolling', () => {
	it('scrolls the view to keep a moving playhead visible', () => {
		const { store, scroll } = setup();
		scroll.scrollLeft = 0;
		store.setPlayhead(10);
		expect(scroll.scrollLeft).toBeGreaterThan(0);
	});

	it('leaves the view alone when a project edit does not move the playhead', () => {
		const { store, scroll } = setup();
		store.setPlayhead(10);
		// The user scrolled the playhead out of view to edit a clip elsewhere.
		scroll.scrollLeft = 0;
		store.setTrackLocked(store.project.tracks[0].id, true);
		expect(scroll.scrollLeft).toBe(0);
	});
});

describe('timeline ruler labels', () => {
	it('re-measures the labels when the timeline changes width', () => {
		// A label is drawn to the left of its tick when it would run past the
		// scrollable area, and that area is the content or the viewport, whichever
		// is wider. The viewport changes with the layout rather than with the
		// timeline, so it has to be part of what makes the ruler worth rebuilding.
		const { store, scroll, root } = setup();
		const ruler = root.querySelector<HTMLElement>('.timeline-ruler');
		if (!ruler) throw new Error('missing ruler');
		// Zoom out past the viewport, so the viewport decides the scrollable width.
		store.setZoom(20);
		// A rendered label has a width and a position jsdom does not measure.
		Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 50, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
			get(this: HTMLElement) {
				return Number.parseFloat(this.style.left) || 0;
			},
			configurable: true
		});
		const lastLabel = () => ruler.children[ruler.children.length - 1] as HTMLElement;
		expect(lastLabel().offsetLeft + lastLabel().offsetWidth).toBeLessThan(400);
		expect(lastLabel().classList.contains('is-end')).toBe(false);

		// The timeline gets narrower with no zoom change, so the last label now
		// runs past the scrollable area and has to flip to the other side.
		Object.defineProperty(scroll, 'clientWidth', { value: 100, configurable: true });
		store.setTrackLocked(store.project.tracks[0].id, true);
		expect(lastLabel().classList.contains('is-end')).toBe(true);

		// It flips back when the viewport is wide again.
		Object.defineProperty(scroll, 'clientWidth', { value: 9000, configurable: true });
		store.setTrackLocked(store.project.tracks[1].id, true);
		expect(lastLabel().classList.contains('is-end')).toBe(false);
	});

	it('keeps a label on the right of its tick when the timeline is narrower than its minimum width', () => {
		// The content keeps a minimum width wider than the viewport, so the
		// label is measured against that width and stays right of its tick.
		const { store, scroll, root } = setup();
		const ruler = root.querySelector<HTMLElement>('.timeline-ruler');
		if (!ruler) throw new Error('missing ruler');
		Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 50, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
			get(this: HTMLElement) {
				return Number.parseFloat(this.style.left) || 0;
			},
			configurable: true
		});
		Object.defineProperty(scroll, 'clientWidth', { value: 100, configurable: true });
		store.setZoom(12);
		const lastLabel = () => ruler.children[ruler.children.length - 1] as HTMLElement;
		expect(lastLabel().classList.contains('is-end')).toBe(false);
	});

	it('re-measures the labels when the window changes size', () => {
		const { store, scroll, root } = setup();
		const ruler = root.querySelector<HTMLElement>('.timeline-ruler');
		if (!ruler) throw new Error('missing ruler');
		store.setZoom(20);
		Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { get: () => 50, configurable: true });
		Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
			get(this: HTMLElement) {
				return Number.parseFloat(this.style.left) || 0;
			},
			configurable: true
		});
		const lastLabel = () => ruler.children[ruler.children.length - 1] as HTMLElement;
		Object.defineProperty(scroll, 'clientWidth', { value: 100, configurable: true });
		store.setTrackLocked(store.project.tracks[0].id, true);
		expect(lastLabel().classList.contains('is-end')).toBe(true);

		// The window grows the viewport without a store change, so the resize
		// has to re-measure the labels on its own.
		Object.defineProperty(scroll, 'clientWidth', { value: 9000, configurable: true });
		window.dispatchEvent(new Event('resize'));
		expect(lastLabel().classList.contains('is-end')).toBe(false);
	});
});
