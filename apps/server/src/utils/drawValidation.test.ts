import { describe, it, expect } from 'vitest';
import type { DrawStroke } from '@karalama/shared';
import {
  sanitizeStroke,
  sanitizeFill,
  downsamplePoints,
  historyHasRoom,
  MAX_POINTS_PER_STROKE,
  MAX_RAW_POINTS_PER_STROKE,
  MAX_HISTORY_STROKES,
  MAX_HISTORY_POINTS,
  MAX_BRUSH_SIZE,
} from './drawValidation';

function pen(overrides: Record<string, unknown> = {}) {
  return {
    id: 'aB3_x-9z',
    tool: 'pen',
    color: '#ef4444',
    size: 8,
    points: [
      { x: 0.1, y: 0.2, pressure: 0.5 },
      { x: 0.3, y: 0.4, pressure: 0.6 },
    ],
    ...overrides,
  };
}

function line(n: number) {
  return Array.from({ length: n }, (_, i) => ({ x: i / n, y: 0.5 }));
}

describe('sanitizeStroke', () => {
  it('passes a normal client stroke through unchanged', () => {
    expect(sanitizeStroke(pen())).toEqual(pen());
  });

  it('accepts every tool the client really sends', () => {
    for (const tool of ['pen', 'eraser', 'rect', 'circle', 'line', 'filledRect', 'filledCircle']) {
      expect(sanitizeStroke(pen({ tool }))?.tool).toBe(tool);
    }
    expect(sanitizeStroke(pen({ tool: 'fill', size: 0 }))?.tool).toBe('fill');
  });

  it.each([null, undefined, 42, 'stroke', [], true])('drops non-object payload %p', (raw) => {
    expect(sanitizeStroke(raw)).toBeNull();
  });

  it('drops unknown or local-only tools', () => {
    expect(sanitizeStroke(pen({ tool: 'eyedropper' }))).toBeNull();
    expect(sanitizeStroke(pen({ tool: 'laser' }))).toBeNull();
    expect(sanitizeStroke(pen({ tool: 7 }))).toBeNull();
  });

  it('drops bad ids', () => {
    expect(sanitizeStroke(pen({ id: '' }))).toBeNull();
    expect(sanitizeStroke(pen({ id: 'x'.repeat(33) }))).toBeNull();
    expect(sanitizeStroke(pen({ id: '<script>' }))).toBeNull();
    expect(sanitizeStroke(pen({ id: 123 }))).toBeNull();
  });

  it('drops colors that are not plain hex', () => {
    for (const color of ['red', '#12345', '#gggggg', 'url(javascript:x)', '#ff0000; x', 0, null]) {
      expect(sanitizeStroke(pen({ color }))).toBeNull();
    }
    expect(sanitizeStroke(pen({ color: '#fff' }))?.color).toBe('#fff');
    expect(sanitizeStroke(pen({ color: '#A1B2C3' }))?.color).toBe('#A1B2C3');
  });

  it('drops non-numeric sizes and clamps out-of-range ones', () => {
    expect(sanitizeStroke(pen({ size: '8' }))).toBeNull();
    expect(sanitizeStroke(pen({ size: NaN }))).toBeNull();
    expect(sanitizeStroke(pen({ size: Infinity }))).toBeNull();
    expect(sanitizeStroke(pen({ size: 10_000 }))?.size).toBe(MAX_BRUSH_SIZE);
    expect(sanitizeStroke(pen({ size: -5 }))?.size).toBe(0);
  });

  it('drops strokes with missing, empty or malformed points', () => {
    expect(sanitizeStroke(pen({ points: undefined }))).toBeNull();
    expect(sanitizeStroke(pen({ points: [] }))).toBeNull();
    expect(sanitizeStroke(pen({ points: 'xy' }))).toBeNull();
    expect(sanitizeStroke(pen({ points: [{ x: 0.1, y: 0.1 }, null] }))).toBeNull();
    expect(sanitizeStroke(pen({ points: [{ x: 0.1 }] }))).toBeNull();
    expect(sanitizeStroke(pen({ points: [{ x: '0.1', y: 0.1 }] }))).toBeNull();
    expect(sanitizeStroke(pen({ points: [{ x: NaN, y: 0.1 }] }))).toBeNull();
  });

  it('clamps coordinates and pressure into 0..1 and drops junk pressure', () => {
    const out = sanitizeStroke(
      pen({ points: [{ x: -3, y: 9, pressure: 4 }, { x: 0.5, y: 0.5, pressure: 'hard' }] }),
    );
    expect(out?.points).toEqual([{ x: 0, y: 1, pressure: 1 }, { x: 0.5, y: 0.5 }]);
  });

  it('strips unknown fields from the stroke and its points', () => {
    const out = sanitizeStroke(
      pen({ evil: '<img onerror>', points: [{ x: 0.1, y: 0.1, extra: 'x' }, { x: 0.2, y: 0.2 }] }),
    );
    expect(out).not.toHaveProperty('evil');
    expect(out?.points[0]).toEqual({ x: 0.1, y: 0.1 });
  });

  it('keeps only the first point of a fill', () => {
    const out = sanitizeStroke(pen({ tool: 'fill', size: 0, points: line(50) }));
    expect(out?.points).toHaveLength(1);
  });

  it('reduces shapes to their start and end point', () => {
    const out = sanitizeStroke(pen({ tool: 'rect', points: line(10) }));
    expect(out?.points).toEqual([line(10)[0], line(10)[9]]);
    expect(sanitizeStroke(pen({ tool: 'circle', points: line(1) }))).toBeNull();
  });

  it('thins very long strokes but keeps both ends', () => {
    const pts = line(MAX_POINTS_PER_STROKE * 3);
    const out = sanitizeStroke(pen({ points: pts }));
    expect(out?.points).toHaveLength(MAX_POINTS_PER_STROKE);
    expect(out?.points[0]).toEqual(pts[0]);
    expect(out?.points[MAX_POINTS_PER_STROKE - 1]).toEqual(pts[pts.length - 1]);
  });

  it('drops absurdly long strokes outright', () => {
    expect(sanitizeStroke(pen({ points: line(MAX_RAW_POINTS_PER_STROKE + 1) }))).toBeNull();
  });
});

describe('downsamplePoints', () => {
  it('returns short lists as they are', () => {
    const pts = line(5);
    expect(downsamplePoints(pts, 10)).toBe(pts);
  });
});

describe('sanitizeFill', () => {
  it('accepts a hex color and nothing else', () => {
    expect(sanitizeFill({ color: '#00ff00', junk: 1 })).toEqual({ color: '#00ff00' });
    expect(sanitizeFill({ color: 'blue' })).toBeNull();
    expect(sanitizeFill(null)).toBeNull();
    expect(sanitizeFill('#00ff00')).toBeNull();
  });
});

describe('historyHasRoom', () => {
  const stroke = (n: number): DrawStroke => ({
    id: 'a',
    tool: 'pen',
    color: '#000000',
    size: 4,
    points: line(n),
  });

  it('allows strokes while under both caps', () => {
    expect(historyHasRoom([], 10)).toBe(true);
    expect(historyHasRoom([stroke(100)], 100)).toBe(true);
  });

  it('refuses once the stroke count is full', () => {
    const history = Array.from({ length: MAX_HISTORY_STROKES }, () => stroke(2));
    expect(historyHasRoom(history, 2)).toBe(false);
  });

  it('refuses once the total point count would go over', () => {
    const history = [stroke(MAX_HISTORY_POINTS - 5)];
    expect(historyHasRoom(history, 5)).toBe(true);
    expect(historyHasRoom(history, 6)).toBe(false);
  });
});
