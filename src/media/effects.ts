import { DEFAULT_SOLID_COLOR, DEFAULT_WAVEFORM_COLOR, normalizeHexColor } from '../core/color';
import { DEFAULT_IMAGE_DURATION } from '../core/constants';
import { createId } from '../core/ids';
import type { Asset, VisualEffectKind } from '../core/types';

const effectNames: Record<VisualEffectKind, string> = {
	solid: 'Solid color',
	waveform: 'Audio waveform'
};

/**
 * Creates a generated visual asset. The asset behaves like an image on the
 * timeline and draws at the project resolution when it is added, so it has no
 * frame size or media bytes of its own. It carries a poster for the timeline.
 */
export function createEffectAsset(kind: VisualEffectKind, color?: string): Asset {
	const effectColor = normalizeHexColor(color, kind === 'solid' ? DEFAULT_SOLID_COLOR : DEFAULT_WAVEFORM_COLOR);
	const poster = effectPoster(kind, effectColor);
	return {
		id: createId('asset'),
		name: effectNames[kind],
		file: new File([], `${kind}-effect.png`, { type: 'image/png' }),
		url: poster,
		kind: 'image',
		duration: DEFAULT_IMAGE_DURATION,
		width: 0,
		height: 0,
		thumbnail: poster,
		effect: kind,
		effectColor
	};
}

/** Creates the small image shown for an effect on the timeline. */
export function effectPoster(kind: VisualEffectKind, color?: string): string {
	if (kind === 'solid') {
		const fill = normalizeHexColor(color, DEFAULT_SOLID_COLOR);
		return svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90"><rect width="160" height="90" fill="${fill}"/></svg>`);
	}
	const stroke = normalizeHexColor(color, DEFAULT_WAVEFORM_COLOR);
	const bars = waveformPosterBars();
	return svgDataUrl(
		`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90">${bars
			.map((height, index) => {
				const x = 4 + (index * 152) / bars.length;
				const barHeight = Math.max(1, height * 76);
				return `<line x1="${x.toFixed(2)}" y1="${(45 - barHeight / 2).toFixed(2)}" x2="${x.toFixed(2)}" y2="${(45 + barHeight / 2).toFixed(2)}" stroke="${stroke}" stroke-width="3" stroke-linecap="round"/>`;
			})
			.join('')}</svg>`
	);
}

// A fixed, easy to recognize shape for the timeline poster. The live effect
// draws the project audio instead.
function waveformPosterBars(): number[] {
	const bars: number[] = [];
	for (let index = 0; index < 32; index += 1) {
		const wave = Math.sin(index * 0.9) * Math.sin(index * 0.31 + 0.4);
		bars.push(Math.min(1, 0.18 + Math.abs(wave) * 0.82));
	}
	return bars;
}

function svgDataUrl(svg: string): string {
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
