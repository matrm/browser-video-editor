export const MAX_ZOOM = 600;
export const DEFAULT_ZOOM = 80;
export const HISTORY_LIMIT = 50;
export const SNAP_PIXELS = 8;
export const DRAG_THRESHOLD = 3;
export const SEEK_EPSILON = 0.15;
// How far the paused preview may sit from the playhead before it re-seeks.
// Playback only corrects a large drift, since the element advances itself.
export const PAUSED_SEEK_EPSILON = 0.01;
export const EDGE_PREVIEW_EPSILON = 0.001;
// How far a detached clip's edges may sit from its pair's and still re-attach,
// which covers the rounding of an edited edge.
export const PAIR_MATCH_EPSILON = 0.001;
export const TICK_MIN_SPACING = 70;
export const TICK_INTERVALS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
// The minimum zoom keeps the longest ruler interval at least TICK_MIN_SPACING
// apart, so labels never collide. Long projects need to zoom out at least this
// far for the fit action to show the whole timeline.
export const MIN_ZOOM = TICK_MIN_SPACING / TICK_INTERVALS[TICK_INTERVALS.length - 1];
export const MIN_TIMELINE_WIDTH = 240;
// The timeline keeps the playhead away from the scroll edges by this many
// pixels, and the fit and scroll actions leave room for the scrollbar and the
// right edge of the ruler.
export const PLAYHEAD_EDGE_MARGIN = 24;
// Where the playhead lands after a scroll that was needed to keep it in view,
// as a share of the visible width.
export const PLAYHEAD_SCROLL_ANCHOR = 0.3;
