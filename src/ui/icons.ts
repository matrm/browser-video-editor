export type IconName =
	| 'eye'
	| 'eye-off'
	| 'volume'
	| 'volume-high'
	| 'volume-off'
	| 'trash'
	| 'lock'
	| 'unlock'
	| 'music'
	| 'film'
	| 'skip-back'
	| 'skip-forward'
	| 'chevrons-left'
	| 'chevrons-right';

type IconShape =
	| { kind: 'path'; d: string }
	| { kind: 'circle'; cx: number; cy: number; r: number }
	| { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
	| { kind: 'polygon'; points: string }
	| { kind: 'rect'; x: number; y: number; width: number; height: number; rx: number };

const ICONS: Record<IconName, IconShape[]> = {
	eye: [
		{ kind: 'path', d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' },
		{ kind: 'circle', cx: 12, cy: 12, r: 3 }
	],
	'eye-off': [
		{ kind: 'path', d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' },
		{ kind: 'path', d: 'M14.12 14.12a3 3 0 1 1-4.24-4.24' },
		{ kind: 'line', x1: 1, y1: 1, x2: 23, y2: 23 }
	],
	volume: [
		{ kind: 'polygon', points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' },
		{ kind: 'path', d: 'M15.54 8.46a5 5 0 0 1 0 7.07' }
	],
	'volume-high': [
		{ kind: 'polygon', points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' },
		{ kind: 'path', d: 'M15.54 8.46a5 5 0 0 1 0 7.07' },
		{ kind: 'path', d: 'M19.07 4.93a10 10 0 0 1 0 14.14' }
	],
	'volume-off': [
		{ kind: 'polygon', points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' },
		{ kind: 'line', x1: 23, y1: 9, x2: 17, y2: 15 },
		{ kind: 'line', x1: 17, y1: 9, x2: 23, y2: 15 }
	],
	trash: [
		{ kind: 'path', d: 'M3 6h18' },
		{ kind: 'path', d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' },
		{ kind: 'line', x1: 10, y1: 11, x2: 10, y2: 17 },
		{ kind: 'line', x1: 14, y1: 11, x2: 14, y2: 17 }
	],
	lock: [
		{ kind: 'rect', x: 3, y: 11, width: 18, height: 11, rx: 2 },
		{ kind: 'path', d: 'M7 11V7a5 5 0 0 1 10 0v4' }
	],
	unlock: [
		{ kind: 'rect', x: 3, y: 11, width: 18, height: 11, rx: 2 },
		{ kind: 'path', d: 'M7 11V7a5 5 0 0 1 9.9-1' }
	],
	music: [
		{ kind: 'path', d: 'M9 18V5l12-2v13' },
		{ kind: 'circle', cx: 6, cy: 18, r: 3 },
		{ kind: 'circle', cx: 18, cy: 16, r: 3 }
	],
	film: [
		{ kind: 'rect', x: 2, y: 4, width: 20, height: 16, rx: 2 },
		{ kind: 'line', x1: 7, y1: 4, x2: 7, y2: 20 },
		{ kind: 'line', x1: 17, y1: 4, x2: 17, y2: 20 },
		{ kind: 'line', x1: 2, y1: 9, x2: 22, y2: 9 },
		{ kind: 'line', x1: 2, y1: 15, x2: 22, y2: 15 }
	],
	'skip-back': [
		{ kind: 'polygon', points: '19 20 9 12 19 4 19 20' },
		{ kind: 'line', x1: 5, y1: 19, x2: 5, y2: 5 }
	],
	'skip-forward': [
		{ kind: 'polygon', points: '5 4 15 12 5 20 5 4' },
		{ kind: 'line', x1: 19, y1: 5, x2: 19, y2: 19 }
	],
	'chevrons-left': [
		{ kind: 'path', d: 'm11 17-5-5 5-5' },
		{ kind: 'path', d: 'm18 17-5-5 5-5' }
	],
	'chevrons-right': [
		{ kind: 'path', d: 'm13 17 5-5-5-5' },
		{ kind: 'path', d: 'm6 17 5-5-5-5' }
	]
};

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** Creates a small stroked SVG icon element. */
export function createIcon(name: IconName): SVGSVGElement {
	const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '14');
	svg.setAttribute('height', '14');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	svg.classList.add('icon-svg');
	for (const shape of ICONS[name]) svg.append(createShape(shape));
	return svg;
}

function createShape(shape: IconShape): SVGElement {
	let node: SVGElement;
	switch (shape.kind) {
		case 'path':
			node = document.createElementNS(SVG_NAMESPACE, 'path');
			node.setAttribute('d', shape.d);
			break;
		case 'circle':
			node = document.createElementNS(SVG_NAMESPACE, 'circle');
			node.setAttribute('cx', String(shape.cx));
			node.setAttribute('cy', String(shape.cy));
			node.setAttribute('r', String(shape.r));
			break;
		case 'line':
			node = document.createElementNS(SVG_NAMESPACE, 'line');
			node.setAttribute('x1', String(shape.x1));
			node.setAttribute('y1', String(shape.y1));
			node.setAttribute('x2', String(shape.x2));
			node.setAttribute('y2', String(shape.y2));
			break;
		case 'polygon':
			node = document.createElementNS(SVG_NAMESPACE, 'polygon');
			node.setAttribute('points', shape.points);
			break;
		case 'rect':
			node = document.createElementNS(SVG_NAMESPACE, 'rect');
			node.setAttribute('x', String(shape.x));
			node.setAttribute('y', String(shape.y));
			node.setAttribute('width', String(shape.width));
			node.setAttribute('height', String(shape.height));
			node.setAttribute('rx', String(shape.rx));
			break;
	}
	return node;
}
