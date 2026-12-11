import type { ReactionEmoji, RoomSettings } from '@karalama/shared';
import {
  categories,
  MAX_DRAW_TIME,
  MAX_PLAYERS,
  MAX_ROUNDS,
  MIN_DRAW_TIME,
  MIN_PLAYERS,
  MIN_ROUNDS,
  REACTION_EMOJIS,
} from '@karalama/shared';

/**
 * Server-side validation for the non-drawing socket payloads.
 *
 * Every client payload is untrusted: a `null` where an object was expected
 * used to throw inside socket.io's dispatch and take the whole process down.
 * These helpers never throw; each returns a fresh, cleaned value built from
 * known fields only, or `null` when the payload must be dropped.
 */

export const MAX_ID_LENGTH = 64;
export const MAX_CUSTOM_WORDS = 50;
export const MAX_CUSTOM_WORD_LENGTH = 40;
export const MIN_WORD_COUNT = 2;
export const MAX_WORD_COUNT = 5;

const ROOM_CODE_RE = /^[A-Za-z0-9]{1,16}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F​-‍﻿]/g;
const REACTIONS: ReadonlySet<string> = new Set(REACTION_EMOJIS);

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampInt(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** A player / bot / socket id: a short non-empty string. */
export function sanitizeId(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > MAX_ID_LENGTH) return null;
  return v;
}

/** A room code as typed or taken from a link (case is normalised later). */
export function sanitizeRoomCode(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const code = v.trim();
  return ROOM_CODE_RE.test(code) ? code : null;
}

/** One of the reaction emojis the client offers, or null. */
export function sanitizeReaction(raw: unknown): ReactionEmoji | null {
  if (!isRecord(raw) || typeof raw.emoji !== 'string') return null;
  return REACTIONS.has(raw.emoji) ? (raw.emoji as ReactionEmoji) : null;
}

/** The word the drawer picked, as a bounded string (membership checked by the caller). */
export function sanitizeWordChoice(raw: unknown): string | null {
  if (!isRecord(raw) || typeof raw.word !== 'string') return null;
  const word = raw.word;
  if (word.length === 0 || word.length > MAX_CUSTOM_WORD_LENGTH) return null;
  return word;
}

function sanitizeCustomWords(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of v) {
    if (typeof w !== 'string') continue;
    const clean = w.normalize('NFC').replace(CONTROL_CHARS_RE, '').replace(/\s+/g, ' ').trim();
    if (clean.length === 0 || clean.length > MAX_CUSTOM_WORD_LENGTH) continue;
    const key = clean.toLocaleLowerCase('tr');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_CUSTOM_WORDS) break;
  }
  return out;
}

function sanitizeCategories(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const c of v) {
    if (typeof c !== 'string') continue;
    if (!Object.prototype.hasOwnProperty.call(categories, c)) continue;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * Cleans a (partial) settings object. Unknown keys are dropped; a known key
 * with a wrong type is ignored; numbers are floored and clamped into range.
 * Returns null only when the payload is not an object at all.
 */
export function sanitizeSettingsPatch(raw: unknown): Partial<RoomSettings> | null {
  if (!isRecord(raw)) return null;
  const out: Partial<RoomSettings> = {};

  if (isFiniteNumber(raw.maxPlayers)) out.maxPlayers = clampInt(raw.maxPlayers, MIN_PLAYERS, MAX_PLAYERS);
  if (isFiniteNumber(raw.totalRounds)) out.totalRounds = clampInt(raw.totalRounds, MIN_ROUNDS, MAX_ROUNDS);
  if (isFiniteNumber(raw.drawTime)) out.drawTime = clampInt(raw.drawTime, MIN_DRAW_TIME, MAX_DRAW_TIME);
  if (isFiniteNumber(raw.wordCount)) out.wordCount = clampInt(raw.wordCount, MIN_WORD_COUNT, MAX_WORD_COUNT);
  if (typeof raw.hintsEnabled === 'boolean') out.hintsEnabled = raw.hintsEnabled;

  const cats = sanitizeCategories(raw.categories);
  if (cats) out.categories = cats;
  const words = sanitizeCustomWords(raw.customWords);
  if (words) out.customWords = words;

  return out;
}
