import { describe, it, expect, vi } from 'vitest';
import type { DrawStroke } from '@karalama/shared';
import { registerHandlers } from './handlers';

type Handler = (...args: unknown[]) => void;

/**
 * Minimal stand-ins for socket.io and the game manager: one connected socket
 * that is the current drawer of a room, with every relay captured.
 */
function setup(socketId = 'drawer') {
  const relayed: Array<{ event: string; data: unknown }> = [];
  const handlers = new Map<string, Handler>();
  const socket = {
    id: socketId,
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    emit: vi.fn(),
    to: () => ({ emit: (event: string, data?: unknown) => relayed.push({ event, data }) }),
    leave: vi.fn(),
  };

  const room = {
    code: 'ROOM01',
    players: new Map(),
    currentDrawerId: 'drawer',
    drawHistory: [] as DrawStroke[],
    addStroke(s: DrawStroke) {
      this.drawHistory.push(s);
    },
    undoStroke() {
      this.drawHistory.pop();
    },
    clearDrawing() {
      this.drawHistory = [];
    },
  };

  const manager = { getSocketRoom: () => room, removeSocket: vi.fn() };
  const io = {
    on: (_event: string, cb: (s: unknown) => void) => cb(socket),
  };

  registerHandlers(io as never, manager as never);
  const fire = (event: string, data?: unknown) => handlers.get(event)!(data);
  const disconnect = () => handlers.get('disconnect')!();
  return { room, relayed, fire, disconnect };
}

const goodStroke = {
  id: 'abc12345',
  tool: 'pen',
  color: '#3b82f6',
  size: 4,
  points: [
    { x: 0.1, y: 0.1 },
    { x: 0.2, y: 0.2 },
  ],
};

describe('draw:stroke handler', () => {
  it('stores and relays a valid stroke', () => {
    const { room, relayed, fire, disconnect } = setup('drawer-ok');
    room.currentDrawerId = 'drawer-ok';
    fire('draw:stroke', goodStroke);
    expect(room.drawHistory).toEqual([goodStroke]);
    expect(relayed).toEqual([{ event: 'draw:stroke', data: goodStroke }]);
    disconnect();
  });

  it.each([null, undefined, 'x', { ...goodStroke, color: 'javascript:alert(1)' }, { ...goodStroke, points: null }])(
    'drops %p without throwing, storing or relaying',
    (bad) => {
      const { room, relayed, fire, disconnect } = setup('drawer-bad');
      room.currentDrawerId = 'drawer-bad';
      expect(() => fire('draw:stroke', bad)).not.toThrow();
      expect(room.drawHistory).toHaveLength(0);
      expect(relayed).toHaveLength(0);
      disconnect();
    },
  );

  it('relays the cleaned stroke, not the raw payload', () => {
    const { relayed, room, fire, disconnect } = setup('drawer-clean');
    room.currentDrawerId = 'drawer-clean';
    fire('draw:stroke', { ...goodStroke, size: 999, extra: 'x'.repeat(1000) });
    const sent = relayed[0].data as Record<string, unknown>;
    expect(sent).not.toHaveProperty('extra');
    expect(sent.size).toBe(64);
    disconnect();
  });

  it('ignores strokes from players who are not drawing', () => {
    const { room, relayed, fire, disconnect } = setup('guesser');
    room.currentDrawerId = 'someone-else';
    fire('draw:stroke', goodStroke);
    expect(room.drawHistory).toHaveLength(0);
    expect(relayed).toHaveLength(0);
    disconnect();
  });

  it('stops relaying when a drawer floods events', () => {
    const { relayed, room, fire, disconnect } = setup('drawer-flood');
    room.currentDrawerId = 'drawer-flood';
    for (let i = 0; i < 500; i++) fire('draw:undo');
    expect(relayed.length).toBeGreaterThan(0);
    expect(relayed.length).toBeLessThan(500);
    disconnect();
  });
});

describe('draw:fill handler', () => {
  it('relays only a clean hex color', () => {
    const { relayed, room, fire, disconnect } = setup('drawer-fill');
    room.currentDrawerId = 'drawer-fill';
    fire('draw:fill', { color: '#ffffff', junk: true });
    fire('draw:fill', { color: 'expression(alert(1))' });
    fire('draw:fill', null);
    expect(relayed).toEqual([{ event: 'draw:fill', data: { color: '#ffffff' } }]);
    disconnect();
  });
});
