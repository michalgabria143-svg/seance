'use strict';

// Subtask 4.2: connection lifecycle and full disconnect cleanup.
// Matching arrives in subtask 4.3, so chats/pool/blocks are seeded
// directly into the exposed in-memory state, then a client disconnects
// and we assert the partner was notified and no structure still
// references the disconnected id.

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

function disconnected(socket) {
  return new Promise((resolve) => socket.once('disconnect', () => resolve()));
}

// The client-side disconnect event fires before the server has
// processed the disconnection; wait (bounded) for a server-state
// condition to hold.
async function waitFor(cond, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!cond()) throw new Error('condition not reached in time');
}

function referencesId(state, id) {
  const hits = [];
  if (state.clients.has(id)) hits.push('clients');
  if (state.waitingPool.includes(id)) hits.push('waitingPool');
  if (state.chats.has(id)) hits.push('chats');
  for (const [k, v] of state.chats) if (v === id) hits.push(`chats->${k}`);
  for (const key of state.blockedPairs) {
    const [a, b] = key.split('|');
    if (a === id || b === id) hits.push(`blocked:${key}`);
  }
  for (const [cid, rec] of state.clients) if (rec.partner === id) hits.push(`partner->${cid}`);
  return hits;
}

describe('connection lifecycle and disconnect cleanup (7.2, 7.3, 7.4, 6.4)', () => {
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

  it('creates a client record on connect (default state)', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    sockets.push(a);
    const rec = server.state.clients.get(a.id);
    expect(rec).toBeTruthy();
    expect(rec).toEqual({
      consented: false,
      state: 'landing',
      partner: null,
      rateCount: 0,
      rateWindowStart: 0,
    });
  });

  it('mid-chat disconnect: partner notified, all state removed', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    const b = await connect(port);
    sockets.push(b); // a disconnects itself below
    const aId = a.id;

    // Seed a chat between a and b directly (matching is subtask 4.3).
    const recA = server.state.clients.get(aId);
    const recB = server.state.clients.get(b.id);
    recA.state = 'chat'; recA.partner = b.id;
    recB.state = 'chat'; recB.partner = aId;
    server.state.chats.set(aId, b.id);
    server.state.chats.set(b.id, aId);
    // a is also in the waiting pool (stale entry) and blocked vs a
    // phantom third id, to prove all cleanup paths fire.
    server.state.waitingPool.push(aId);
    const thirdId = 'zzz-phantom';
    server.state.blockedPairs.add(keyForPair(aId, thirdId));

    const endedArgs = once(b, 'chat:ended');
    const gone = disconnected(a);
    a.disconnect();
    await gone;

    // Partner receives chat:ended with no cause payload.
    const args = await Promise.race([
      endedArgs,
      new Promise((_, rej) => setTimeout(() => rej(new Error('chat:ended not received')), 3000)),
    ]);
    expect(args.length).toBe(0);

    // Partner record reset to a summonable state.
    expect(recB.state).toBe('landing');
    expect(recB.partner).toBeNull();

    // No structure references the disconnected id.
    await waitFor(() => referencesId(server.state, aId).length === 0);
    expect(referencesId(server.state, aId)).toEqual([]);
    expect(server.state.chats.size).toBe(0);
    expect(server.state.blockedPairs.size).toBe(0);
  });

  it('disconnect while waiting: pool entry removed, others unaffected', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    const b = await connect(port);
    sockets.push(b);
    const aId = a.id;

    server.state.waitingPool.push(aId, b.id);

    const gone = disconnected(a);
    a.disconnect();
    await gone;
    await waitFor(() => server.state.waitingPool.length === 1);

    expect(server.state.waitingPool).toEqual([b.id]);
    expect(referencesId(server.state, aId)).toEqual([]);
    expect(server.state.clients.has(b.id)).toBe(true);
  });

  it('disconnect with no chat, pool entry, or blocks is a clean no-op', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    const aId = a.id;
    const gone = disconnected(a);
    a.disconnect();
    await gone;
    await waitFor(() => server.state.clients.size === 0);
    expect(referencesId(server.state, aId)).toEqual([]);
  });

  it('blocked pair is removed only for the disconnecting id', async () => {
    server = start(0);
    const { port } = await server.ready;
    const a = await connect(port);
    const b = await connect(port);
    const c = await connect(port);
    sockets.push(b, c);
    const aId = a.id;

    server.state.blockedPairs.add(keyForPair(aId, b.id));
    server.state.blockedPairs.add(keyForPair(b.id, c.id));

    const gone = disconnected(a);
    a.disconnect();
    await gone;
    await waitFor(() => !server.state.blockedPairs.has(keyForPair(aId, b.id)));

    const remaining = [...server.state.blockedPairs];
    expect(remaining).toEqual([keyForPair(b.id, c.id)]);
  });
});
