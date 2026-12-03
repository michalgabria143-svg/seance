'use strict';

// Pure matchmaking and validation logic. No I/O, no side effects.
// All functions operate on plain data (strings, arrays, Sets).

const MAX_MESSAGE_LENGTH = 500;

// 2.1 Normalized pair key: lexicographically sorted ids joined by "|".
function keyForPair(a, b) {
  return a < b ? a + '|' + b : b + '|' + a;
}

// 2.1 Check whether the pair {a, b} is blocked. blockedPairs is a Set of
// normalized keys; null/undefined is treated as an empty set.
function isBlockedPair(a, b, blockedPairs) {
  if (!blockedPairs) return false;
  return blockedPairs.has(keyForPair(a, b));
}

// 2.2 A pair is eligible iff ids are distinct, neither is in a chat,
// and the pair is not blocked. inChat is a Set/array of ids currently
// in chats; null/undefined is treated as empty.
function isEligiblePair(a, b, blockedPairs, inChat) {
  if (a === b) return false;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (inChat && (inChat.has ? inChat.has(a) : inChat.indexOf(a) !== -1)) return false;
  if (inChat && (inChat.has ? inChat.has(b) : inChat.indexOf(b) !== -1)) return false;
  return !isBlockedPair(a, b, blockedPairs);
}

// 2.3 Scan the pool in order; for each candidate a (index i), find the
// earliest subsequent candidate b (index j > i) forming an eligible pair.
// If a has no eligible partner, try the next candidate (try-next-candidate).
// Returns [idA, idB] or null. Deterministic; the server shuffles the pool
// before calling.
function pickPair(pool, blockedPairs, inChat) {
  if (!Array.isArray(pool)) return null;
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i];
    for (let j = i + 1; j < pool.length; j++) {
      const b = pool[j];
      if (isEligiblePair(a, b, blockedPairs, inChat)) {
        return [a, b];
      }
    }
  }
  return null;
}

// 2.4 Validate a chat message. Returns {ok: true} or {ok: false, reason}
// with a distinct reason per failure mode.
function validateMessage(msg) {
  if (typeof msg !== 'string') {
    return { ok: false, reason: 'type' };
  }
  if (msg.trim().length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (msg.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, reason: 'length' };
  }
  return { ok: true };
}

module.exports = {
  keyForPair,
  isBlockedPair,
  isEligiblePair,
  pickPair,
  validateMessage,
  MAX_MESSAGE_LENGTH,
};
