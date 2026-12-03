'use strict';

// Subtask 4.3 integration tests: consent gate and event-driven
// matching, using socket.io-client against a real server started
// with start(0). Validating: Requirements 1.4, 2.1, 2.3, 2.5.

import { describe, it, expect, afterEach } from 'vitest';
import { io as Client } from 'socket.io-client';
import { start, keyForPair } from '../server.js';

let server = null;
let sockets = [];

function boot() {
  server = start(0);
  return server.ready;
}

function connect() {
  const socket = Client(`http://127.0.0.1:${server.address().port}`);
  sockets.push(socket);
  return socket;
}

// Connect n clients and resolve once all handshakes are complete, so
// summons never race the connection.
async function connectAll(n) {
  const list = [];
  for (let i = 0; i < n; i++) list.push(connect());
  await Promise.all(list.map(whenConnected));
  return list;
}

afterEach(async () => {
  await Promise.all(
    sockets.map(
      (s) =>
        new Promise((r) => {
          s.disconnect();
          r();
        })
    )
  );
  sockets.forEach((s) => s.close());
  sockets = [];
  if (server) {
    await new Promise((r) => server.close(r));
    server = null;
  }
});

// Bounded wait for an event; rejects on timeout so a missing sweep
// (interval-based matching) would fail fast.
function once(socket, event, ms = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`timeout waiting for "${event}"`));
    }, ms);
    function onEvent(payload) {
      clearTimeout(t);
      resolve(payload);
    }
    socket.on(event, onEvent);
  });
}

// Resolves once the client socket has connected and has an id.
function whenConnected(socket) {
  return socket.connected
    ? Promise.resolve()
    : new Promise((r) => socket.once('connect', r));
}

// Records whether an event fired on a socket (for assertions after
// the state settles).
function trackEvent(socket, event) {
  const seen = { fired: false };
  socket.on(event, () => {
    seen.fired = true;
  });
  return seen;
}

// Poll a predicate until it holds or the timeout passes.
function pollUntil(pred, ms = 3000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    (function tick() {
      if (pred()) return resolve(true);
      if (Date.now() - started > ms) {
        return reject(new Error('pollUntil timeout'));
      }
      setTimeout(tick, 10);
    })();
  });
}

function consentAndSummon(socket) {
  socket.emit('age:confirm');
  socket.emit('summon');
}

describe('consent gate (1.4)', () => {
  it('rejects a summon without consent and never matches', async () => {
    await boot();
    const [a, b] = await connectAll(2);
    a.emit('summon');
    await once(a, 'summon:rejected');
    expect(server.state.waitingPool).toEqual([]);
    // A consenting partner must stay unmatched (waiting), proving a
    // was never pooled.
    consentAndSummon(b);
    await once(b, 'waiting');
  });

  it('consent is idempotent and enables summon', async () => {
    await boot();
    const [a, b] = await connectAll(2);
    a.emit('age:confirm');
    a.emit('age:confirm');
    consentAndSummon(a);
    consentAndSummon(b);
    await once(a, 'matched');
    await once(b, 'matched');
    expect(server.state.waitingPool).toEqual([]);
  });
});

describe('event-driven matching (2.1, 2.3)', () => {
  it('matches two clients as soon as both are in the pool', async () => {
    await boot();
    const [a, b] = await connectAll(2);
    consentAndSummon(a);
    await once(a, 'waiting'); // no sweep: still alone in the pool
    consentAndSummon(b);
    await once(a, 'matched');
    await once(b, 'matched');
    expect(server.state.chats.size).toBe(2);
    expect(server.state.chats.get(a.id)).toBe(b.id);
    expect(server.state.chats.get(b.id)).toBe(a.id);
    expect(server.state.waitingPool).toEqual([]);
  });

  it('ignores a repeated summon while waiting (no duplicate entries)', async () => {
    await boot();
    const [a, b] = await connectAll(2);
    consentAndSummon(a);
    await once(a, 'waiting');
    a.emit('summon'); // duplicate while waiting: ignored
    await new Promise((r) => setTimeout(r, 50));
    expect(server.state.waitingPool).toEqual([a.id]);
    consentAndSummon(b);
    await once(a, 'matched');
    await once(b, 'matched');
    // If the duplicate had pooled a second entry, a stale 'a' copy
    // would survive the match here.
    expect(server.state.waitingPool).toEqual([]);
  });

  it('single client summons and receives waiting', async () => {
    await boot();
    const [a] = await connectAll(1);
    consentAndSummon(a);
    await once(a, 'waiting');
    expect(server.state.waitingPool).toEqual([a.id]);
  });

  it('drains the pool: three clients -> one pair, one waiting; fourth matches the third', async () => {
    await boot();
    const [a, b, c] = await connectAll(3);
    const seen = [trackEvent(a, 'matched'), trackEvent(b, 'matched'), trackEvent(c, 'matched')];
    consentAndSummon(a);
    consentAndSummon(b);
    consentAndSummon(c);

    // Poll until the server settles: exactly one pair, one waiter.
    await pollUntil(() => server.state.chats.size === 2);
    expect(server.state.waitingPool.length).toBe(1);
    expect(seen.filter((s) => s.fired).length).toBe(2);

    const all = [a, b, c];
    const waitingSocket = all.find((s) => server.state.waitingPool.includes(s.id));
    const matchedSockets = all.filter((s) => server.state.chats.has(s.id));
    expect(matchedSockets.length).toBe(2);
    expect(server.state.chats.get(matchedSockets[0].id)).toBe(matchedSockets[1].id);

    const [d] = await connectAll(1);
    trackEvent(waitingSocket, 'matched');
    const dSeen = trackEvent(d, 'matched');
    consentAndSummon(d);
    await pollUntil(() => server.state.chats.size === 4);
    expect(server.state.waitingPool).toEqual([]);
    expect(dSeen.fired).toBe(true);
    expect(server.state.chats.get(waitingSocket.id)).toBe(d.id);
    expect(server.state.chats.get(d.id)).toBe(waitingSocket.id);
  });

  it('a blocked pair never matches while both are connected', async () => {
    await boot();
    const [a, b, c] = await connectAll(3);
    // Seed the blocked pair directly using normalized keys.
    server.state.blockedPairs.add(keyForPair(a.id, b.id));
    trackEvent(a, 'matched');
    trackEvent(b, 'matched');
    trackEvent(c, 'matched');
    consentAndSummon(a);
    consentAndSummon(b);
    consentAndSummon(c);

    // One match happens, and it is NOT {a, b}: c pairs with a or b.
    await pollUntil(() => server.state.chats.size === 2);
    const pair = [...server.state.chats.keys()];
    expect(pair).toContain(c.id);
    expect(pair.includes(a.id) && pair.includes(b.id)).toBe(false);
    // Exactly one of a/b is matched (with c); the other is waiting.
    expect(server.state.chats.has(a.id) && server.state.chats.has(b.id)).toBe(false);
    expect(server.state.chats.has(a.id) || server.state.chats.has(b.id)).toBe(true);
    expect(server.state.waitingPool.length).toBe(1);
  });
});

describe('cancel (2.5)', () => {
  it('removes a waiting client from the pool and returns it to landing', async () => {
    await boot();
    const [a] = await connectAll(1);
    consentAndSummon(a);
    await once(a, 'waiting');
    a.emit('cancel');
    await once(a, 'returned');
    expect(server.state.waitingPool).toEqual([]);
    expect(server.state.clients.get(a.id).state).toBe('landing');

    // A later summoner finds no partner because a was removed.
    const [b] = await connectAll(1);
    consentAndSummon(b);
    await once(b, 'waiting');
    expect(server.state.waitingPool).toEqual([b.id]);
  });

  it('a cancelled client is not matched by a later summoner', async () => {
    await boot();
    const [a, b] = await connectAll(2);
    consentAndSummon(a);
    await once(a, 'waiting');
    a.emit('cancel');
    await once(a, 'returned');
    consentAndSummon(b);
    await once(b, 'waiting');
    // b stays waiting: no match occurred with the cancelled a.
    expect(server.state.chats.size).toBe(0);
    expect(server.state.waitingPool).toEqual([b.id]);
  });
});
