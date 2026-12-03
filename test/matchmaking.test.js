'use strict';

import { describe, it, expect } from 'vitest';
import {
  keyForPair,
  isBlockedPair,
  isEligiblePair,
  pickPair,
  validateMessage,
  MAX_MESSAGE_LENGTH,
} from '../matchmaking.js';

describe('keyForPair', () => {
  it('produces the same key regardless of argument order', () => {
    expect(keyForPair('a', 'b')).toBe(keyForPair('b', 'a'));
    expect(keyForPair('a', 'b')).toBe('a|b');
  });

  it('sorts ids lexicographically', () => {
    expect(keyForPair('zeta', 'alpha')).toBe('alpha|zeta');
  });
});

describe('isBlockedPair', () => {
  it('returns true when the pair key is blocked', () => {
    const blocked = new Set([keyForPair('a', 'b')]);
    expect(isBlockedPair('a', 'b', blocked)).toBe(true);
    expect(isBlockedPair('b', 'a', blocked)).toBe(true);
  });

  it('returns false for unblocked pairs and null set', () => {
    expect(isBlockedPair('a', 'c', new Set())).toBe(false);
    expect(isBlockedPair('a', 'c', null)).toBe(false);
  });
});

describe('isEligiblePair', () => {
  it('rejects identical ids, ids in chat, and blocked pairs', () => {
    expect(isEligiblePair('a', 'a', null, null)).toBe(false);
    expect(isEligiblePair('a', 'b', null, new Set(['a']))).toBe(false);
    expect(isEligiblePair('a', 'b', new Set([keyForPair('a', 'b')]), null)).toBe(false);
  });

  it('accepts a fresh unblocked pair', () => {
    expect(isEligiblePair('a', 'b', null, null)).toBe(true);
  });
});

describe('pickPair', () => {
  it('picks the first eligible pair in pool order', () => {
    expect(pickPair(['a', 'b', 'c'], null, null)).toEqual(['a', 'b']);
  });

  it('skips busy candidates and pairs later ones', () => {
    expect(pickPair(['a', 'b', 'c'], null, new Set(['a']))).toEqual(['b', 'c']);
  });

  it('respects blocked pairs', () => {
    const blocked = new Set([keyForPair('a', 'b')]);
    expect(pickPair(['a', 'b'], blocked, null)).toBeNull();
    expect(pickPair(['a', 'b', 'c'], blocked, null)).toEqual(['a', 'c']);
  });

  it('returns null for empty or too-small pools', () => {
    expect(pickPair([], null, null)).toBeNull();
    expect(pickPair(['a'], null, null)).toBeNull();
    expect(pickPair('not-array', null, null)).toBeNull();
  });
});

describe('validateMessage', () => {
  it('accepts a normal message', () => {
    expect(validateMessage('hello').ok).toBe(true);
  });

  it('rejects non-strings with reason "type"', () => {
    expect(validateMessage(42)).toEqual({ ok: false, reason: 'type' });
  });

  it('rejects blank messages with reason "empty"', () => {
    expect(validateMessage('   ')).toEqual({ ok: false, reason: 'empty' });
  });

  it('rejects over-long messages with reason "length"', () => {
    expect(validateMessage('x'.repeat(MAX_MESSAGE_LENGTH + 1))).toEqual({
      ok: false,
      reason: 'length',
    });
  });

  it('accepts a message exactly at the max length', () => {
    expect(validateMessage('x'.repeat(MAX_MESSAGE_LENGTH)).ok).toBe(true);
  });
});
