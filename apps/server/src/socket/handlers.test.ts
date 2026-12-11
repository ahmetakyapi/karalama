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

/** A fuller room stub, for the room / game / chat handlers. */
function setupRoom(socketId: string) {
  const handlers = new Map<string, Handler>();
  const socketEmit = vi.fn();
  const relayed: Array<{ event: string; data: unknown }> = [];
  const broadcast = vi.fn();
  const socket = {
    id: socketId,
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    emit: socketEmit,
    to: () => ({ emit: (event: string, data?: unknown) => relayed.push({ event, data }) }),
    join: vi.fn(),
    leave: vi.fn(),
  };
  const room = {
    code: 'ROOM01',
    hostId: socketId,
    phase: 'WAITING',
    currentDrawerId: socketId,
    playerCount: 1,
    settings: { maxPlayers: 8 },
    players: new Map([[socketId, { id: socketId, name: 'Ahmet', avatarColor: '#6366f1', isBot: false }]]),
    drawHistory: [] as DrawStroke[],
    guessedPlayerIds: new Set<string>(),
    wordOptions: [
      { word: 'kedi', difficulty: 1 as const, category: 'hayvanlar' },
      { word: 'simit', difficulty: 2 as const, category: 'custom' },
    ],
    selectWord: vi.fn(),
    updateSettings: vi.fn(),
    startGame: vi.fn(),
    backToLobby: vi.fn(),
    handleVoteKick: vi.fn(),
    handleGuess: vi.fn(() => null),
    addPlayer: vi.fn(),
    toState: vi.fn(() => ({})),
    addStroke: vi.fn(),
    undoStroke: vi.fn(),
    clearDrawing: vi.fn(),
    botController: { createBot: vi.fn(() => null), removeBot: vi.fn() },
  };
  const manager = {
    getSocketRoom: () => room,
    getRoom: vi.fn(() => undefined),
    createRoom: vi.fn(() => room),
    setSocketRoom: vi.fn(),
    removeSocket: vi.fn(),
  };
  const io = {
    on: (_event: string, cb: (s: unknown) => void) => cb(socket),
    to: () => ({ emit: broadcast, except: () => ({ emit: broadcast }) }),
    sockets: { sockets: new Map() },
  };
  registerHandlers(io as never, manager as never);
  const fire = (event: string, ...args: unknown[]) => handlers.get(event)!(...args);
  return { room, manager, relayed, socketEmit, broadcast, fire, handlers };
}

describe('every client event', () => {
  it('survives garbage payloads without throwing or hitting the error fallback', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const junk = [null, undefined, 0, 'x', [], {}, { text: { nested: true } }, { emoji: null }];
    let n = 0;
    const { handlers } = setupRoom('fuzz');
    for (const event of handlers.keys()) {
      if (event === 'disconnect') continue;
      for (const payload of junk) {
        // A fresh socket each time so rate limits never hide a crash
        const { fire } = setupRoom(`fuzz-${n++}`);
        expect(() => fire(event, payload)).not.toThrow();
      }
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('turns a throwing handler into a logged error instead of a crash', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { room, fire } = setupRoom('boom');
    room.startGame.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => fire('game:start')).not.toThrow();
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
  });
});

describe('chat:reaction handler', () => {
  it('relays only offered emojis, rebuilt without extra fields', () => {
    const { relayed, fire } = setupRoom('reactor');
    fire('chat:reaction', { emoji: '🔥', extra: 'x' });
    fire('chat:reaction', { emoji: '<b>hi</b>' });
    fire('chat:reaction', { emoji: '🍕' });
    expect(relayed).toEqual([
      { event: 'chat:reaction', data: { emoji: '🔥', playerId: 'reactor', playerName: 'Ahmet' } },
    ]);
  });

  it('stops relaying a reaction flood', () => {
    const { relayed, fire } = setupRoom('reaction-flood');
    for (let i = 0; i < 100; i++) fire('chat:reaction', { emoji: '😂' });
    expect(relayed.length).toBeGreaterThan(0);
    expect(relayed.length).toBeLessThan(20);
  });
});

describe('game:wordSelected handler', () => {
  it('accepts only a word that was offered, with the offered difficulty', () => {
    const { room, fire } = setupRoom('picker');
    fire('game:wordSelected', { word: 'uydurma' });
    fire('game:wordSelected', { word: 42 });
    expect(room.selectWord).not.toHaveBeenCalled();
    fire('game:wordSelected', { word: 'simit' });
    expect(room.selectWord).toHaveBeenCalledWith('simit', 2);
  });
});

describe('room:updateSettings handler', () => {
  it('passes only the cleaned settings to the room', () => {
    const { room, fire } = setupRoom('host');
    fire('room:updateSettings', { drawTime: 9999, isAdmin: true, customWords: [1, ' kalem '] });
    expect(room.updateSettings).toHaveBeenCalledWith({ drawTime: 120, customWords: ['kalem'] });
  });
});

describe('room:create handler', () => {
  it('creates the room with cleaned settings over the defaults', () => {
    const { manager, fire } = setupRoom('creator');
    fire('room:create', {
      playerName: 'Ahmet',
      avatarColor: '#6366f1',
      settings: { maxPlayers: 500, customWords: Array.from({ length: 200 }, (_, i) => `k${i}`), junk: 1 },
    });
    const settings = (manager.createRoom.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(settings.maxPlayers).toBe(12);
    expect(settings.customWords).toHaveLength(50);
    expect(settings).not.toHaveProperty('junk');
    expect(settings.drawTime).toBe(80);
  });
});

describe('room:join handler', () => {
  it('answers a malformed room code with not-found instead of throwing', () => {
    const { socketEmit, fire } = setupRoom('joiner');
    fire('room:join', { roomCode: { $ne: '' }, playerName: 'Ahmet', avatarColor: '#6366f1' });
    expect(socketEmit).toHaveBeenCalledWith('room:error', expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
  });
});
