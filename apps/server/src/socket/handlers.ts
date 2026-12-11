import type { Server, Socket } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from '@karalama/shared';
import { CHAT_RATE_LIMIT_MS, DEFAULT_ROOM_SETTINGS, MAX_BOTS } from '@karalama/shared';
import { GameManager } from '../game/GameManager';
import { nanoid } from 'nanoid';
import { sanitizePlayerName, sanitizeAvatarColor, sanitizeChatMessage } from '../utils/nameFilter';
import { RateLimiter, TokenBucketLimiter } from '../utils/rateLimit';
import { sanitizeStroke, sanitizeFill, historyHasRoom } from '../utils/drawValidation';
import {
  isRecord,
  sanitizeId,
  sanitizeReaction,
  sanitizeRoomCode,
  sanitizeSettingsPatch,
  sanitizeWordChoice,
} from '../utils/eventValidation';

const NAME_ERROR_MESSAGES: Record<string, string> = {
  INVALID: 'Geçersiz isim',
  TOO_SHORT: 'İsim boş olamaz',
  TOO_LONG: 'İsim çok uzun (maks 20)',
  INVALID_CHARS: 'İsimde sadece harf, rakam, boşluk ve - _ olabilir',
  PROFANITY: 'Bu isim kullanılamaz',
};

// Per-socket rate limiters with automatic idle-slot GC.
const chatLimiter = new RateLimiter({ intervalMs: CHAT_RATE_LIMIT_MS });
// One bucket for every draw:* event: bursts of 60 (fast redo/undo), ~30/s sustained.
const drawLimiter = new TokenBucketLimiter({ burst: 60, perSecond: 30 });
// Room and game controls (create, join, settings, ready, kick, bots...).
const roomLimiter = new TokenBucketLimiter({ burst: 10, perSecond: 2 });
// Emoji reactions are broadcast to the whole room.
const reactionLimiter = new TokenBucketLimiter({ burst: 6, perSecond: 2 });

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
type GameServer = Server<ClientToServerEvents, ServerToClientEvents>;

export function registerHandlers(io: GameServer, manager: GameManager): void {
  io.on('connection', (socket: GameSocket) => {
    console.log(`[connect] ${socket.id}`);

    /**
     * Registers a handler that can never take the process down. socket.io
     * runs listeners inside process.nextTick, so a throw there (e.g. from a
     * `null` payload) is an uncaught exception that kills every room.
     */
    const on = (event: string, fn: (...args: unknown[]) => void): void => {
      (socket as unknown as { on(e: string, l: (...a: unknown[]) => void): void }).on(event, (...args) => {
        try {
          fn(...args);
        } catch (err) {
          console.error(`[handler error] ${event} from ${socket.id}`, err);
        }
      });
    };

    /** One socket sits in one room: leave the old one (with a goodbye). */
    const leaveCurrentRoom = () => {
      const prev = manager.getSocketRoom(socket.id);
      if (!prev) return;
      const player = prev.players.get(socket.id);
      socket.leave(prev.code);
      manager.removeSocket(socket.id);
      if (player) {
        io.to(prev.code).emit('chat:message', {
          id: nanoid(10),
          type: 'system',
          text: `${player.name} ayrıldı`,
          timestamp: Date.now(),
        });
      }
    };

    // --- Room: Create ---
    on('room:create', (raw) => {
      if (!isRecord(raw)) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const { playerName, avatarColor } = raw;
      const settings = { ...DEFAULT_ROOM_SETTINGS, ...sanitizeSettingsPatch(raw.settings) };
      const nameCheck = sanitizePlayerName(playerName);
      if (!nameCheck.ok) {
        socket.emit('room:error', {
          code: 'INVALID_NAME',
          message: NAME_ERROR_MESSAGES[nameCheck.reason ?? 'INVALID'] ?? 'Geçersiz isim',
        });
        return;
      }
      const color = sanitizeAvatarColor(avatarColor);

      leaveCurrentRoom();
      const room = manager.createRoom(settings);
      const player = room.addPlayer(socket, nameCheck.name, color);
      manager.setSocketRoom(socket.id, room.code);

      socket.emit('room:created', {
        roomCode: room.code,
        room: room.toState(),
      });
    });

    // --- Room: Join ---
    on('room:join', (raw) => {
      if (!isRecord(raw)) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const { playerName, avatarColor } = raw;
      const roomCode = sanitizeRoomCode(raw.roomCode);
      if (!roomCode) {
        socket.emit('room:error', { code: 'ROOM_NOT_FOUND', message: 'Oda bulunamadı' });
        return;
      }
      const nameCheck = sanitizePlayerName(playerName);
      if (!nameCheck.ok) {
        socket.emit('room:error', {
          code: 'INVALID_NAME',
          message: NAME_ERROR_MESSAGES[nameCheck.reason ?? 'INVALID'] ?? 'Geçersiz isim',
        });
        return;
      }
      const cleanName = nameCheck.name;
      const cleanColor = sanitizeAvatarColor(avatarColor);
      const room = manager.getRoom(roomCode);
      if (!room) {
        socket.emit('room:error', {
          code: 'ROOM_NOT_FOUND',
          message: 'Oda bulunamadı',
        });
        return;
      }

      // Asked twice for the room it's already in: just resend the state
      if (manager.getSocketRoom(socket.id) === room && room.players.has(socket.id)) {
        socket.emit('room:joined', { room: room.toState(), playerId: socket.id });
        return;
      }
      leaveCurrentRoom();

      if (room.playerCount >= room.settings.maxPlayers) {
        socket.emit('room:error', {
          code: 'ROOM_FULL',
          message: 'Oda dolu',
        });
        return;
      }

      const player = room.addPlayer(socket, cleanName, cleanColor);
      manager.setSocketRoom(socket.id, room.code);

      socket.emit('room:joined', {
        room: room.toState(),
        playerId: player.id,
      });

      socket.to(room.code).emit('room:playerJoined', {
        player: player.toPublic(),
      });

      // System message
      io.to(room.code).emit('chat:message', {
        id: nanoid(10),
        type: 'system',
        text: `${cleanName} odaya katıldı`,
        timestamp: Date.now(),
      });
    });

    // --- Room: Leave ---
    on('room:leave', () => {
      leaveCurrentRoom();
    });

    // --- Room: Kick ---
    on('room:kick', (raw) => {
      const playerId = isRecord(raw) ? sanitizeId(raw.playerId) : null;
      if (!playerId) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;

      const target = room.players.get(playerId);
      if (!target) return;

      const targetSocket = io.sockets.sockets.get(target.socketId);
      if (targetSocket) {
        targetSocket.emit('room:error', {
          code: 'KICKED',
          message: 'Odadan atıldınız',
        });
        targetSocket.leave(room.code);
        manager.removeSocket(target.socketId);
      }
    });

    // --- Room: Update Settings ---
    on('room:updateSettings', (raw) => {
      const partial = sanitizeSettingsPatch(raw);
      if (!partial) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;
      if (room.phase !== 'WAITING') return;
      if (!roomLimiter.tryConsume(socket.id)) return;

      room.updateSettings(partial);
      io.to(room.code).emit('room:settingsUpdated', room.settings);
    });

    // --- Player: Ready ---
    on('player:ready', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const player = room.players.get(socket.id);
      if (!player) return;

      player.isReady = !player.isReady;
      io.to(room.code).emit('player:readyChanged', {
        playerId: player.id,
        ready: player.isReady,
      });
    });

    // --- Game: Start ---
    on('game:start', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      room.startGame();
    });

    // --- Bots: Add ---
    on('room:addBot', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;
      if (room.phase !== 'WAITING') return;
      if (!roomLimiter.tryConsume(socket.id)) return;

      const existingBots = [...room.players.values()].filter((p) => p.isBot);
      if (existingBots.length >= MAX_BOTS) return;
      if (room.playerCount >= room.settings.maxPlayers) return;

      const bot = room.botController.createBot();
      if (!bot) return;

      io.to(room.code).emit('room:playerJoined', {
        player: bot.toPublic(),
      });

      io.to(room.code).emit('chat:message', {
        id: nanoid(10),
        type: 'system',
        text: `${bot.name} (Bot) odaya katıldı`,
        timestamp: Date.now(),
      });
    });

    // --- Bots: Remove ---
    on('room:removeBot', (raw) => {
      const botId = isRecord(raw) ? sanitizeId(raw.botId) : null;
      if (!botId) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;
      if (room.phase !== 'WAITING') return;

      const bot = room.players.get(botId);
      if (!bot || !bot.isBot) return;

      room.botController.removeBot(botId);
      io.to(room.code).emit('room:playerLeft', { playerId: botId });
    });

    // --- Vote Kick ---
    on('room:voteKick', (raw) => {
      const targetId = isRecord(raw) ? sanitizeId(raw.targetId) : null;
      if (!targetId) return;
      if (!roomLimiter.tryConsume(socket.id)) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      room.handleVoteKick(socket.id, targetId);
    });

    // --- Game: Word Selected ---
    on('game:wordSelected', (raw) => {
      const word = sanitizeWordChoice(raw);
      if (!word) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.currentDrawerId !== socket.id) return;

      // Only a word that was actually offered can be picked; its difficulty
      // comes from the offer (custom words included).
      const offered = room.wordOptions.find((o) => o.word === word);
      if (!offered) return;

      room.selectWord(offered.word, offered.difficulty);
    });

    // --- Drawing Events ---
    // Payloads are validated and rebuilt before they are stored or relayed:
    // a bad stroke would otherwise reach every spectator and late joiner.
    on('draw:stroke', (data) => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.currentDrawerId !== socket.id) return;

      if (!drawLimiter.tryConsume(socket.id)) return;

      const stroke = sanitizeStroke(data);
      if (!stroke) return;
      if (!historyHasRoom(room.drawHistory, stroke.points.length)) return;

      room.addStroke(stroke);
      socket.to(room.code).emit('draw:stroke', stroke);
    });

    on('draw:fill', (data) => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.currentDrawerId !== socket.id) return;
      if (!drawLimiter.tryConsume(socket.id)) return;

      const fill = sanitizeFill(data);
      if (!fill) return;
      socket.to(room.code).emit('draw:fill', fill);
    });

    on('draw:undo', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.currentDrawerId !== socket.id) return;
      if (!drawLimiter.tryConsume(socket.id)) return;
      room.undoStroke();
      socket.to(room.code).emit('draw:undo');
    });

    on('draw:clear', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.currentDrawerId !== socket.id) return;
      if (!drawLimiter.tryConsume(socket.id)) return;
      room.clearDrawing();
      socket.to(room.code).emit('draw:clear');
    });

    // --- Reactions ---
    on('chat:reaction', (raw) => {
      const emoji = sanitizeReaction(raw);
      if (!emoji) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      const player = room.players.get(socket.id);
      if (!player) return;
      if (!reactionLimiter.tryConsume(socket.id)) return;
      socket.to(room.code).emit('chat:reaction', {
        emoji,
        playerId: player.id,
        playerName: player.name,
      });
    });

    // --- Game: Back to Lobby ---
    on('game:backToLobby', () => {
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;
      if (room.hostId !== socket.id) return;
      if (room.phase !== 'GAME_OVER') return;
      room.backToLobby();
    });

    // --- Chat ---
    on('chat:message', (raw) => {
      if (!isRecord(raw)) return;
      const room = manager.getSocketRoom(socket.id);
      if (!room) return;

      const trimmed = sanitizeChatMessage(raw.text);
      if (!trimmed) return;

      if (!chatLimiter.tryConsume(socket.id)) return;

      // If game is active, check for guess
      if (room.phase === 'DRAWING') {
        const msg = room.handleGuess(socket.id, trimmed);
        if (msg) {
          // Correct guess: broadcast to everyone
          if (msg.type === 'correct') {
            io.to(room.code).emit('chat:message', msg);
          } else if ((msg as any)._guessedChat) {
            // Already-guessed player chatting: only visible to other guessed players
            const { _guessedChat, ...cleanMsg } = msg as any;
            for (const gId of room.guessedPlayerIds) {
              const sock = io.sockets.sockets.get(gId);
              if (sock) sock.emit('chat:message', cleanMsg);
            }
          } else {
            // Normal guess: send to everyone EXCEPT the drawer
            // (Gartic.io behavior — drawer shouldn't see guesses)
            const drawerId = room.currentDrawerId;
            if (drawerId) {
              io.to(room.code).except(drawerId).emit('chat:message', msg);
            } else {
              io.to(room.code).emit('chat:message', msg);
            }
          }
        }
        return;
      }

      // Normal chat
      const player = room.players.get(socket.id);
      if (!player) return;

      io.to(room.code).emit('chat:message', {
        id: nanoid(10),
        type: 'user',
        playerId: player.id,
        playerName: player.name,
        playerColor: player.avatarColor,
        text: trimmed,
        timestamp: Date.now(),
      });
    });

    // --- Disconnect ---
    on('disconnect', () => {
      console.log(`[disconnect] ${socket.id}`);
      const room = manager.getSocketRoom(socket.id);
      if (room) {
        const player = room.players.get(socket.id);
        if (player) {
          io.to(room.code).emit('chat:message', {
            id: nanoid(10),
            type: 'system',
            text: `${player.name} ayrıldı`,
            timestamp: Date.now(),
          });
        }
      }
      manager.removeSocket(socket.id);
      chatLimiter.forget(socket.id);
      drawLimiter.forget(socket.id);
      roomLimiter.forget(socket.id);
      reactionLimiter.forget(socket.id);
    });
  });
}
