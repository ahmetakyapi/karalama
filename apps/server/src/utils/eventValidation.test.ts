import { describe, it, expect } from 'vitest';
import { MAX_DRAW_TIME, MAX_PLAYERS, MIN_DRAW_TIME, MIN_PLAYERS, REACTION_EMOJIS } from '@karalama/shared';
import {
  sanitizeId,
  sanitizeReaction,
  sanitizeRoomCode,
  sanitizeSettingsPatch,
  sanitizeWordChoice,
  MAX_CUSTOM_WORDS,
  MAX_ID_LENGTH,
} from './eventValidation';

const junk = [null, undefined, 42, 'text', [], true];
const nonStrings = [null, undefined, 42, {}, [], true];

describe('sanitizeReaction', () => {
  it('accepts every emoji the client offers', () => {
    for (const emoji of REACTION_EMOJIS) expect(sanitizeReaction({ emoji })).toBe(emoji);
  });

  it('drops anything else', () => {
    for (const raw of junk) expect(sanitizeReaction(raw)).toBeNull();
    expect(sanitizeReaction({ emoji: '<img src=x onerror=alert(1)>' })).toBeNull();
    expect(sanitizeReaction({ emoji: '🍕' })).toBeNull();
    expect(sanitizeReaction({ emoji: '👏'.repeat(500) })).toBeNull();
    expect(sanitizeReaction({ emoji: 1 })).toBeNull();
  });
});

describe('sanitizeRoomCode', () => {
  it('accepts short alphanumeric codes and trims them', () => {
    expect(sanitizeRoomCode('ABC123')).toBe('ABC123');
    expect(sanitizeRoomCode(' abc123 ')).toBe('abc123');
  });

  it('drops non-strings, empty, long or odd codes', () => {
    for (const raw of nonStrings) expect(sanitizeRoomCode(raw)).toBeNull();
    expect(sanitizeRoomCode('')).toBeNull();
    expect(sanitizeRoomCode('A'.repeat(17))).toBeNull();
    expect(sanitizeRoomCode('../ABC')).toBeNull();
  });
});

describe('sanitizeId', () => {
  it('accepts short strings only', () => {
    expect(sanitizeId('bot_abc')).toBe('bot_abc');
    expect(sanitizeId('')).toBeNull();
    expect(sanitizeId('x'.repeat(MAX_ID_LENGTH + 1))).toBeNull();
    for (const raw of nonStrings) expect(sanitizeId(raw)).toBeNull();
  });
});

describe('sanitizeWordChoice', () => {
  it('returns a bounded string word or null', () => {
    expect(sanitizeWordChoice({ word: 'kedi' })).toBe('kedi');
    expect(sanitizeWordChoice({ word: '' })).toBeNull();
    expect(sanitizeWordChoice({ word: 'x'.repeat(41) })).toBeNull();
    expect(sanitizeWordChoice({ word: ['kedi'] })).toBeNull();
    for (const raw of junk) expect(sanitizeWordChoice(raw)).toBeNull();
  });
});

describe('sanitizeSettingsPatch', () => {
  it('drops non-object payloads', () => {
    for (const raw of junk) expect(sanitizeSettingsPatch(raw)).toBeNull();
  });

  it('keeps a normal client settings object as it is', () => {
    const settings = {
      maxPlayers: 8,
      totalRounds: 3,
      drawTime: 80,
      wordCount: 3,
      categories: ['hayvanlar', 'yiyecekler'],
      hintsEnabled: true,
      customWords: ['simit', 'vapur'],
    };
    expect(sanitizeSettingsPatch(settings)).toEqual(settings);
  });

  it('drops unknown keys, including prototype tricks', () => {
    const raw = JSON.parse('{"__proto__": {"polluted": true}, "isAdmin": true, "drawTime": 60}');
    const out = sanitizeSettingsPatch(raw)!;
    expect(out).toEqual({ drawTime: 60 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores wrongly typed fields and clamps numbers', () => {
    expect(sanitizeSettingsPatch({ maxPlayers: '99', drawTime: NaN, hintsEnabled: 'yes' })).toEqual({});
    expect(sanitizeSettingsPatch({ maxPlayers: 999, drawTime: 1, wordCount: 3.9 })).toEqual({
      maxPlayers: MAX_PLAYERS,
      drawTime: MIN_DRAW_TIME,
      wordCount: 3,
    });
    expect(sanitizeSettingsPatch({ maxPlayers: -5, drawTime: 1e9 })).toEqual({
      maxPlayers: MIN_PLAYERS,
      drawTime: MAX_DRAW_TIME,
    });
  });

  it('keeps only known categories, once each', () => {
    expect(
      sanitizeSettingsPatch({ categories: ['hayvanlar', 'hayvanlar', 'yok-boyle', 7, 'constructor'] }),
    ).toEqual({ categories: ['hayvanlar'] });
  });

  it('cleans, dedupes and caps custom words', () => {
    const out = sanitizeSettingsPatch({
      customWords: ['  simit ', 'Simit', '', 42, null, 'x'.repeat(41), 'ça\u0000y', 'iki   kelime'],
    });
    expect(out).toEqual({ customWords: ['simit', 'çay', 'iki kelime'] });

    const many = Array.from({ length: 500 }, (_, i) => `kelime${i}`);
    expect(sanitizeSettingsPatch({ customWords: many })!.customWords).toHaveLength(MAX_CUSTOM_WORDS);
  });
});
