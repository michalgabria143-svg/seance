'use strict';

// Seance server. Exports start(port) so tests can boot the app on an
// ephemeral port; listening only happens automatically when this file
// is run as the main module (require.main === module).

const http = require('http');
const path = require('path');
const express = require('express');
const { Server } = require('socket.io');

const matchmaking = require('./matchmaking');

// Re-exported for convenience in later subtasks / tests.
const { pickPair, keyForPair, isEligiblePair, validateMessage } = matchmaking;

// 5.2: at most 5 accepted messages per client per rolling 10s window.
const RATE_WINDOW_MS = 10_000;
const MAX_MESSAGES_PER_WINDOW = 5;

// Creates the in-memory state for one server instance. Kept as a
// factory so later subtasks (and tests) can inspect/reset state.
function createState() {
  return {
    clients: new Map(),   // socketId -> ClientRecord
    waitingPool: [],      // socket ids, insertion order
    chats: new Map(),     // socketId -> partner socketId (both directions)
    blockedPairs: new Set(), // "minId|maxId"
  };
}

// Fresh ClientRecord for a newly connected socket.
function createClientRecord() {
  return {
    consented: false,
    state: 'landing', // 'landing' | 'waiting' | 'chat'
    partner: null,
    rateCount: 0,
    rateWindowStart: 0,
  };
}

// End a chat from the perspective of socketId: removes both sides of
// the chats map, resets the partner's record to a summonable state,
// and notifies the partner with a cause-free `chat:ended` (7.1, 6.2).
// Reused later by next/leave/report handlers.
function endChat(state, io, socketId) {
  const partnerId = state.chats.get(socketId);
  if (partnerId === undefined) return null;

  state.chats.delete(socketId);
  state.chats.delete(partnerId);

  const partner = state.clients.get(partnerId);
  if (partner) {
    partner.state = 'landing';
    partner.partner = null;
  }
  const self = state.clients.get(socketId);
  if (self) {
    self.state = 'landing';
    self.partner = null;
  }

  // Neutral notice: no cause field, identical for every ending cause.
  const partnerSocket = io.sockets.sockets.get(partnerId);
  if (partnerSocket) partnerSocket.emit('chat:ended');
  return partnerId;
}

// Remove every blocked-pair key that references the given id (6.4).
// Keys are normalized "minId|maxId" via keyForPair.
function removeBlockedPairsContaining(state, socketId) {
  for (const key of state.blockedPairs) {
    const [a, b] = key.split('|');
    if (a === socketId || b === socketId) state.blockedPairs.delete(key);
  }
}

// Fisher-Yates shuffle, used to randomize candidate order before
// pickPair runs (randomness at the call site, determinism in the
// pure function).
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Event-driven matching: drains the pool of every eligible pair.
// Called only when a client enters the pool (and later on `next`),
// never on an interval. When no pair remains, every client still in
// the pool is told it is waiting (2.4).
function attemptMatch(state, io) {
  // Loop while pickPair finds pairs: each match removes two clients
  // from the pool and adds them to the chats map, so the next pass
  // re-scans a smaller pool (2.7 idempotence).
  for (;;) {
    const inChat = new Set(state.chats.keys());
    const candidates = shuffle(state.waitingPool.slice());
    const pair = pickPair(candidates, state.blockedPairs, inChat);
    if (!pair) break;

    const [a, b] = pair;
    const poolIndexA = state.waitingPool.indexOf(a);
    if (poolIndexA !== -1) state.waitingPool.splice(poolIndexA, 1);
    const poolIndexB = state.waitingPool.indexOf(b);
    if (poolIndexB !== -1) state.waitingPool.splice(poolIndexB, 1);

    state.chats.set(a, b);
    state.chats.set(b, a);

    const recordA = state.clients.get(a);
    const recordB = state.clients.get(b);
    if (recordA) {
      recordA.state = 'chat';
      recordA.partner = b;
    }
    if (recordB) {
      recordB.state = 'chat';
      recordB.partner = a;
    }

    const socketA = io.sockets.sockets.get(a);
    if (socketA) socketA.emit('matched');
    const socketB = io.sockets.sockets.get(b);
    if (socketB) socketB.emit('matched');
  }

  // Everyone left over is still waiting.
  for (const id of state.waitingPool) {
    const socket = io.sockets.sockets.get(id);
    if (socket) socket.emit('waiting');
  }
}

// Register all Socket.IO event handlers. The connection lifecycle
// (record on connect, full cleanup on disconnect: 7.2, 7.3, 7.4, 6.4)
// plus the consent gate and event-driven matching (1.4, 2.1, 2.3,
// 2.4, 2.5) live here. Chat events arrive in a later subtask.
function registerHandlers(io, state) {
  io.on('connection', (socket) => {
    state.clients.set(socket.id, createClientRecord());

    // 1.4 / 1.5: consent flag, idempotent. Clients re-send this
    // before every summon so reconnects re-establish consent.
    socket.on('age:confirm', () => {
      const record = state.clients.get(socket.id);
      if (record) record.consented = true;
    });

    socket.on('summon', () => {
      const record = state.clients.get(socket.id);
      if (!record) return;

      // 1.4: no consent, no entry. The client stays on landing.
      if (!record.consented) {
        socket.emit('summon:rejected');
        return;
      }

      // 2.3: already waiting or in a chat — ignore silently.
      if (record.state === 'waiting' || record.state === 'chat') return;

      record.state = 'waiting';
      state.waitingPool.push(socket.id);
      attemptMatch(state, io);
    });

    // 3.1, 3.4: send a chat message. Validation first (distinct
    // reasons), then the in-chat guard, then the rate limit (5
    // accepted messages per rolling 10s window). Message text is
    // never logged or stored — it is only relayed to the two
    // sockets in the chat.
    socket.on('message:send', (text) => {
      const record = state.clients.get(socket.id);
      if (!record) return;

      const partnerId = state.chats.get(socket.id);
      if (partnerId === undefined) {
        socket.emit('message:rejected', { reason: 'not-in-chat' });
        return;
      }

      const result = validateMessage(text);
      if (!result.ok) {
        socket.emit('message:rejected', { reason: result.reason });
        return;
      }

      // 5.2: rolling window. Reset when the window has elapsed;
      // the 6th message inside a 10s window is rejected.
      const now = Date.now();
      if (now - record.rateWindowStart >= RATE_WINDOW_MS) {
        record.rateWindowStart = now;
        record.rateCount = 0;
      }
      if (record.rateCount >= MAX_MESSAGES_PER_WINDOW) {
        socket.emit('message:rejected', { reason: 'rate' });
        return;
      }
      record.rateCount += 1;

      // Relay: sender sees their own copy labelled 'you', the
      // partner sees it labelled 'spirit' (3.1).
      socket.emit('message:relay', { from: 'you', text });
      const partnerSocket = io.sockets.sockets.get(partnerId);
      if (partnerSocket) partnerSocket.emit('message:relay', { from: 'spirit', text });
    });

    // 4.3: skip to the next spirit. The partner gets the neutral
    // chat:ended from endChat; the requester re-enters the pool and
    // matching runs immediately (2.1).
    socket.on('next', () => {
      const record = state.clients.get(socket.id);
      if (!record) return;
      if (!state.chats.has(socket.id)) return;

      endChat(state, io, socket.id);

      record.state = 'waiting';
      state.waitingPool.push(socket.id);
      attemptMatch(state, io);
    });

    // 4.4: leave the session. Partner gets the neutral notice; the
    // requester returns to the landing screen.
    socket.on('leave', () => {
      const record = state.clients.get(socket.id);
      if (!record) return;
      if (!state.chats.has(socket.id)) return;

      endChat(state, io, socket.id);
      socket.emit('returned');
    });

    // 6.1, 6.2: report the partner and never be matched with them
    // again while either stays connected. Partner receives only the
    // neutral chat:ended (no cause, no notification of the report).
    socket.on('report', () => {
      const record = state.clients.get(socket.id);
      if (!record) return;
      const partnerId = state.chats.get(socket.id);
      if (partnerId === undefined) return;

      endChat(state, io, socket.id);

      state.blockedPairs.add(keyForPair(socket.id, partnerId));

      socket.emit('returned');
    });

    // 2.5: a waiting client cancels and returns to landing.
    socket.on('cancel', () => {
      const record = state.clients.get(socket.id);
      if (!record) return;
      const poolIndex = state.waitingPool.indexOf(socket.id);
      if (poolIndex === -1) return;
      state.waitingPool.splice(poolIndex, 1);
      record.state = 'landing';
      socket.emit('returned');
    });

    socket.on('disconnect', () => {
      // Remove from the waiting pool if present (7.3).
      const poolIndex = state.waitingPool.indexOf(socket.id);
      if (poolIndex !== -1) state.waitingPool.splice(poolIndex, 1);

      // End any active chat; partner gets the neutral notice (7.2).
      endChat(state, io, socket.id);

      // Drop blocks involving this id (6.4).
      removeBlockedPairsContaining(state, socket.id);

      // Delete the client record itself (7.4).
      state.clients.delete(socket.id);
    });
  });
}

// Build and start the server. Returns the HTTP server (with .io attached
// for test access). start(0) binds an ephemeral port for tests.
function start(port) {
  const app = express();
  app.use(express.static(path.join(__dirname, 'public')));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    // No cross-origin browser clients expected in this scope.
    cors: { origin: false },
  });

  const state = createState();
  registerHandlers(io, state);

  httpServer.io = io;
  httpServer.state = state;

  const ready = new Promise((resolve, reject) => {
    httpServer.once('listening', () => resolve(httpServer.address()));
    httpServer.once('error', reject);
  });
  httpServer.ready = ready;

  httpServer.listen(typeof port === 'number' ? port : 3000);

  return httpServer;
}

module.exports = { start, createState, createClientRecord, endChat, removeBlockedPairsContaining, attemptMatch };
module.exports.pickPair = pickPair;
module.exports.keyForPair = keyForPair;
module.exports.isEligiblePair = isEligiblePair;
module.exports.validateMessage = validateMessage;

// Auto-listen only when run directly as the main module (10.2).
if (require.main === module) {
  const PORT = parseInt(process.env.PORT, 10) || 3000;
  start(PORT);
}
