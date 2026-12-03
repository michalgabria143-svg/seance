'use strict';

// Subtask 4.4: chat events — message:send (validation, rate limit,
// relay), next, leave, report. Integration tests via start(0) and
// socket.io-client. Requirements 3.1, 3.4, 4.3, 4.4, 5.1, 5.2, 6.1, 6.2.

import { describe, it, expect, afterEach } from 'vitest';
import { io as Client } from 'socket.io-client';
import { start } from '../server.js';
import { keyForPair } from '../matchmaking.js';

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function once(socket, event) {
  return new Promise((resolve) => socket.once(event, (...args) => resolve(args)));
}

// Consent + summon, then wait for the given event.
async function summon(socket) {
  socket.emit('age:confirm');
  socket.emit('summon');
}

async function waitFor(cond, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!cond()) throw new Error('condition not reached in time');
}

// Connect two clients and match them. Returns { a, b }.
async function matchedPair(port) {
  const [a, b] = await Promise.all([connect(port), connect(port)]);
  const aMatched = once(a, 'matched');
  const bMatched = once(b, 'matched');
  await summon(a);
  await summon(b);
  await aMatched;
  await bMatched;
  return { a, b };
}

describe('chat events (3.1, 3.4, 4.3, 4.4, 5.1, 5.2, 6.1, 6.2)', () => {
  let server;
  let sockets = [];

  afterEach(async () => {
    for (const s of sockets) {
      try { s.disconnect(); } catch (_) { /* already gone */ }
    }
    sockets = [];
    if (server) {
      await new Promise((r) => server.close(r));
      server.io.close();
      server = null;
    }
  });

  it('relays a valid message to both participants with correct labels (3.1)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    const aOwn = once(a, 'message:relay');
    const bGot = once(b, 'message:relay');
    a.emit('message:send', 'hello spirit');
    expect((await aOwn)[0]).toEqual({ from: 'you', text: 'hello spirit' });
    expect((await bGot)[0]).toEqual({ from: 'spirit', text: 'hello spirit' });
  });

  it('rejects invalid messages with distinct reasons, no relay (3.4)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    let relays = 0;
    b.on('message:relay', () => { relays += 1; });

    const cases = [
      [123, 'type'],
      ['', 'empty'],
      ['   ', 'empty'],
      ['x'.repeat(501), 'length'],
    ];
    for (const [text, reason] of cases) {
      const rejected = once(a, 'message:rejected');
      a.emit('message:send', text);
      const args = await rejected;
      expect(args[0]).toEqual({ reason });
    }
    // Give any (wrongful) relay a moment to arrive.
    await new Promise((r) => setTimeout(r, 100));
    expect(relays).toBe(0);
  });

  it('rejects messages from a socket not in a chat with reason not-in-chat (3.4)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    sockets.push(a);

    const rejected = once(a, 'message:rejected');
    a.emit('message:send', 'anyone there?');
    const args = await rejected;
    expect(args[0]).toEqual({ reason: 'not-in-chat' });
  });

  it('rate limits: 6th message in a 10s window rejected with reason rate (5.1, 5.2)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    for (let i = 0; i < 5; i++) {
      const relay = once(a, 'message:relay');
      a.emit('message:send', `msg ${i}`);
      await relay;
    }
    const rejected = once(a, 'message:rejected');
    a.emit('message:send', 'msg 5');
    const args = await rejected;
    expect(args[0]).toEqual({ reason: 'rate' });
  });

  it('rate window resets after 10 seconds (5.2)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    for (let i = 0; i < 5; i++) {
      const relay = once(a, 'message:relay');
      a.emit('message:send', `msg ${i}`);
      await relay;
    }
    const rejected = once(a, 'message:rejected');
    a.emit('message:send', 'blocked');
    expect((await rejected)[0]).toEqual({ reason: 'rate' });

    // Simulate window elapse without waiting real 10s.
    const rec = server.state.clients.get(a.id);
    rec.rateWindowStart -= 10_001;

    const relay = once(a, 'message:relay');
    a.emit('message:send', 'fresh window');
    await relay;
  });

  it('next: partner gets cause-free chat:ended, requester waits again (4.3)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    const ended = once(b, 'chat:ended');
    const waiting = once(a, 'waiting');
    a.emit('next');
    const endedArgs = await ended;
    expect(endedArgs.length).toBe(0);
    await waiting;

    const recA = server.state.clients.get(a.id);
    expect(recA.state).toBe('waiting');
    expect(server.state.waitingPool).toContain(a.id);
    expect(server.state.chats.size).toBe(0);
  });

  it('next: requester is matched with a new spirit when available (4.3)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const pair = await matchedPair(port);
    sockets.push(pair.a, pair.b);
    // c waits alone; when a presses next, a should match with c.
    const c = await connect(port);
    sockets.push(c);
    const cWaiting = once(c, 'waiting');
    await summon(c);
    await cWaiting;

    const aMatched = once(pair.a, 'matched');
    const cMatched = once(c, 'matched');
    const ended = once(pair.b, 'chat:ended');
    pair.a.emit('next');
    await Promise.all([aMatched, cMatched, ended]);
    expect(server.state.chats.get(pair.a.id)).toBe(c.id);
  });

  it('next/leave/report outside a chat are ignored (no events, no state change)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    sockets.push(a);

    let unexpected = 0;
    a.on('returned', () => { unexpected += 1; });
    a.on('chat:ended', () => { unexpected += 1; });

    a.emit('next');
    a.emit('leave');
    a.emit('report');
    await new Promise((r) => setTimeout(r, 150));

    expect(unexpected).toBe(0);
    expect(server.state.waitingPool).toEqual([]);
    expect(server.state.blockedPairs.size).toBe(0);
    const rec = server.state.clients.get(a.id);
    expect(rec.state).toBe('landing');
  });

  it('leave: partner gets chat:ended, requester gets returned (4.4)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    const ended = once(b, 'chat:ended');
    const returned = once(a, 'returned');
    a.emit('leave');
    const endedArgs = await ended;
    expect(endedArgs.length).toBe(0);
    await returned;

    expect(server.state.chats.size).toBe(0);
    const recA = server.state.clients.get(a.id);
    const recB = server.state.clients.get(b.id);
    expect(recA.state).toBe('landing');
    expect(recB.state).toBe('landing');
  });

  it('report: blocks the pair, reporter returned, partner only chat:ended (6.1, 6.2)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);

    const ended = once(b, 'chat:ended');
    const returned = once(a, 'returned');
    a.emit('report');
    const endedArgs = await ended;
    expect(endedArgs.length).toBe(0);
    await returned;

    expect(server.state.blockedPairs.has(keyForPair(a.id, b.id))).toBe(true);
    expect(server.state.chats.size).toBe(0);
  });

  it('reported pair never rematches while both stay connected (6.1, 6.3)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const { a, b } = await matchedPair(port);
    sockets.push(a, b);
    a.emit('report');
    await once(a, 'returned');

    // Both re-summon: they must not be paired with each other again;
    // with only the two of them, both stay waiting.
    const aWaiting = once(a, 'waiting');
    const bWaiting = once(b, 'waiting');
    await summon(a);
    await summon(b);
    await aWaiting;
    await bWaiting;
    expect(server.state.chats.size).toBe(0);
    expect(server.state.waitingPool).toContain(a.id);
    expect(server.state.waitingPool).toContain(b.id);
  });
});
