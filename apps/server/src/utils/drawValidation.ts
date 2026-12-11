import type { DrawPoint, DrawStroke, DrawTool } from '@karalama/shared';

/**
 * Server-side validation for drawing payloads.
 *
 * Clients are untrusted: anything they send on `draw:*` is relayed to every
 * other player and stored in the room's history (which late joiners receive).
 * A malformed stroke would therefore break every spectator's canvas, and an
 * oversized one would bloat memory and bandwidth for the whole room.
 *
 * These functions never throw. They return a fresh, cleaned object (only known
 * fields, numbers clamped into range) or `null` when the input is unusable.
 */

/** Strokes longer than this are evenly thinned out to this many points. */
export const MAX_POINTS_PER_STROKE = 2000;
/** Strokes with more raw points than this are dropped outright. */
export const MAX_RAW_POINTS_PER_STROKE = 10_000;
/** Per-turn history caps; past these, new strokes are dropped. */
export const MAX_HISTORY_STROKES = 1000;
export const MAX_HISTORY_POINTS = 100_000;
/** Largest brush the server will relay (the UI tops out at 30). */
export const MAX_BRUSH_SIZE = 64;
/** Hard cap on a single socket.io message, in bytes (socket.io's default). */
export const MAX_SOCKET_MESSAGE_BYTES = 1_000_000;

const STROKE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Tools a client may send. `eyedropper` is local-only and never relayed. */
const RELAYED_TOOLS: ReadonlySet<DrawTool> = new Set<DrawTool>([
  'pen',
  'eraser',
  'fill',
  'rect',
  'circle',
  'line',
  'filledRect',
  'filledCircle',
]);

const SHAPE_TOOLS: ReadonlySet<DrawTool> = new Set<DrawTool>([
  'rect',
  'circle',
  'line',
  'filledRect',
  'filledCircle',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function isValidColor(v: unknown): v is string {
  return typeof v === 'string' && COLOR_RE.test(v);
}

function sanitizePoint(raw: unknown): DrawPoint | null {
  if (!isRecord(raw)) return null;
  const { x, y, pressure } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
  // Shape snapping can land a hair outside the canvas; clamp instead of reject.
  const point: DrawPoint = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
  if (isFiniteNumber(pressure)) point.pressure = clamp(pressure, 0, 1);
  return point;
}

/** Evenly picks `max` points, always keeping the first and last one. */
export function downsamplePoints(points: DrawPoint[], max: number): DrawPoint[] {
  if (points.length <= max) return points;
  if (max <= 1) return points.slice(0, max);
  const out: DrawPoint[] = [];
  const step = (points.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

/** Returns a cleaned copy of a client stroke, or `null` if it must be dropped. */
export function sanitizeStroke(raw: unknown): DrawStroke | null {
  if (!isRecord(raw)) return null;
  const { id, tool, color, size, points } = raw;

  if (typeof id !== 'string' || !STROKE_ID_RE.test(id)) return null;
  if (typeof tool !== 'string' || !RELAYED_TOOLS.has(tool as DrawTool)) return null;
  if (!isValidColor(color)) return null;
  if (!isFiniteNumber(size)) return null;
  if (!Array.isArray(points) || points.length === 0) return null;
  if (points.length > MAX_RAW_POINTS_PER_STROKE) return null;

  const drawTool = tool as DrawTool;
  let clean: DrawPoint[] = [];
  for (const p of points) {
    const point = sanitizePoint(p);
    if (!point) return null;
    clean.push(point);
  }

  if (drawTool === 'fill') {
    // A fill is a single click: only the first point matters.
    clean = clean.slice(0, 1);
  } else if (SHAPE_TOOLS.has(drawTool)) {
    // Shapes are drawn from their first to their last point.
    if (clean.length < 2) return null;
    clean = [clean[0], clean[clean.length - 1]];
  } else {
    clean = downsamplePoints(clean, MAX_POINTS_PER_STROKE);
  }

  return {
    id,
    tool: drawTool,
    color,
    size: clamp(size, 0, MAX_BRUSH_SIZE),
    points: clean,
  };
}

/** Returns a cleaned `draw:fill` payload, or `null` if it must be dropped. */
export function sanitizeFill(raw: unknown): { color: string } | null {
  if (!isRecord(raw) || !isValidColor(raw.color)) return null;
  return { color: raw.color };
}

/** True when the room's history still has room for a stroke of this size. */
export function historyHasRoom(history: readonly DrawStroke[], incomingPoints: number): boolean {
  if (history.length >= MAX_HISTORY_STROKES) return false;
  let total = incomingPoints;
  for (const s of history) {
    total += Array.isArray(s.points) ? s.points.length : 0;
    if (total > MAX_HISTORY_POINTS) return false;
  }
  return total <= MAX_HISTORY_POINTS;
}
