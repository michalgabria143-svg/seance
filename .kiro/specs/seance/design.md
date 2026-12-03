# Design Document

## Introduction

This design translates the Seance requirements into a concrete architecture for a Node.js + Express + Socket.IO application serving plain HTML/CSS/JS. All state lives in memory on the server. There is no database, no accounts, no video. Scope is deliberately small: one server process, one static front end, and a test suite.

## Overview

The system has two parts:

1. **Server** (`server.js` plus a small `matchmaking.js` module): holds in-memory maps for connected clients, the waiting pool, active chats, and blocked pairs. All game rules (18+ gate, matching, message validation, rate limiting, ghosting handoff, report/block, cleanup on disconnect) are enforced server-side. The client UI is untrusted.
2. **Client** (`public/` folder with `index.html`, `styles.css`, `client.js`): renders the landing page, waiting screen, and chat screen. It displays participants only as "You" and "Spirit", renders all message text as plain text via `textContent`, runs the 30-second ghosting timers per displayed copy, and disables animations under `prefers-reduced-motion`.

Communication uses a handful of Socket.IO events:

| Event (client → server) | Purpose |
|---|---|
| `age:confirm` | Client (re)confirms 18+; idempotent; sent before every summon |
| `summon` | Client requests entry into the waiting pool |
| `cancel` | Client cancels waiting |
| `message:send` | Client sends a chat message (string, ≤500 chars) |
| `next` | End chat, re-enter waiting pool |
| `leave` | End chat, return to landing (socket stays connected) |
| `report` | End chat, record blocked pair, return reporter to landing |

| Event (server → client) | Purpose |
|---|---|
| `matched` | Chat started; client switches to chat screen |
| `message:relay` | A message copy for this client (own or partner's) |
| `waiting` | Client is in the pool; show waiting screen |
| `chat:ended` | Chat over; show neutral "The spirit has departed" notice |
| `returned` | Client is back on the landing page (post leave/report/notice) |
| `message:rejected` | A message was rejected (validation/rate limit) |

## Architecture

Single Node.js process. Express serves the static `public/` directory; Socket.IO attaches to the same HTTP server. There is no persistence layer.

```mermaid
flowchart LR
  subgraph Client A
    UIA[Browser UI]
  end
  subgraph Client B
    UIB[Browser UI]
  end
  subgraph Server
    WS[Socket.IO]
    MM[matchmaking.js pure logic]
    ST[server.js in-memory state]
  end
  UIA <-->|socket.io events| WS
  UIB <-->|socket.io events| WS
  WS --> ST
  ST --> MM
```

### Key architectural decisions

- **Pure matchmaking module**: the pairing decision (`pickPair(clients, blockedPairs)`) is a pure function over plain data, separated from socket plumbing. This is what the property-based tests exercise.
- **Server-side ghosting trigger**: the server does not delete messages; each client removes its own copy 30 seconds after display. The server only relays. This keeps the server free of per-message timers (simpler, no state to clean up). The 30-second clock is per displayed copy on the receiving screen, as required.
- **Neutral endings**: `chat:ended` is emitted for every chat-ending cause (next, leave, report, disconnect) with no reason attached, so the remaining participant cannot distinguish them.
- **No message persistence or logging**: messages are validated, relayed, and discarded. No `console.log` of message bodies.
- **Importable server**: `server.js` exports its setup (a `start(port)` function that creates the app, HTTP server, Socket.IO wiring, and calls `listen`, returning the server), and only auto-starts listening when run directly as the main module, reading `PORT` from the environment with a default of 3000. Tests import the module and call `start(0)` (ephemeral port) without colliding with a fixed port.
- **Blocked pairs keyed by socket ids**: stored as a normalized pair of ids (sorted tuple). Removed when either member disconnects.

## Components and Interfaces

### server.js

Exports `start(port)` (and, when useful, factory helpers for the in-memory state). Listening is guarded behind a `require.main === module` check so importing the module in tests never starts a listener on a fixed port; the `PORT` environment variable (default 3000) is only consulted in the main-module path. All event handlers are registered inside `start`.

Maintains:
- `clients: Map<socketId, {consented, state: 'landing'|'waiting'|'chat', partner: socketId|null, rate: {count, windowStart}}>`
- `waitingPool: Array<socketId>` (insertion order)
- `chats: Map<socketId, socketId>` (bidirectional pairing, both keys present)
- `blockedPairs: Set<"idA|idB">` with `idA < idB` lexicographically

Event handlers:
- `age:confirm` → set `consented = true` (idempotent; re-sent before every summon so reconnects re-establish consent).
- `summon` → if not `consented`, reject (emit `summon:rejected`); if already waiting/chat, ignore. Otherwise add to pool and attempt match.
- `cancel` → remove from pool, emit `returned`.
- `message:send` → run validation pipeline (see Error Handling): must be a string, non-empty after trim, ≤500 chars, sender in a chat, under rate limit (5 per 10s). Relay to both participants via `message:relay` with `{from: 'you'|'spirit', text}`.
- `next` → end chat (notify partner with `chat:ended`), re-add to pool, attempt match.
- `leave` → end chat (notify partner), emit `returned`.
- `report` → end chat, record blocked pair, emit `returned`. Partner gets only `chat:ended`.
- `disconnect` → remove from pool, end chat with partner notified, delete blocked pairs containing this id, delete client record.

A match attempt runs whenever a client enters the waiting pool, and the attempt loops (re-scanning the pool) while eligible pairs exist, so all currently matchable clients are drained. There is no interval sweep; matching is purely event-driven. `pickPair` scans the whole pool: it tries the first waiting client, and if that client has no eligible partner (e.g., every other candidate is blocked or in a chat), it moves on to the next candidate, so a single blocked client never prevents other clients from matching.

### matchmaking.js (pure logic)

- `pickPair(pool, blockedPairs, inChat)` → returns `[idA, idB]` or `null`. Selection: scan candidates in order; for each candidate `a`, find the earliest subsequent candidate `b` such that the pair is not blocked and neither is in a chat; if candidate `a` has no eligible partner, continue to the next candidate (try-next-candidate behavior), so one blocked or unpairable client never stops others from matching. Distinctness is guaranteed because ids in the pool are unique and selection takes different indices. Randomness comes from shuffling the pool candidate order on the server side before selection so pairs are random, while the pure function stays deterministic for testing.
- `isEligiblePair(a, b, blockedPairs)` → boolean.
- `isBlockedPair(a, b, blockedPairs)` → boolean.
- `validateMessage(msg)` → `{ok: true} | {ok: false, reason}` for type/empty/length checks.
- `keyForPair(a, b)` → normalized `"min|max"` string.

### Client (public/)

- `index.html`: three screens as sections toggled by a `data-screen` attribute: landing (rules, 18+ checkbox, Summon button), waiting (indicator + Cancel), chat (message list, input, Send, Next spirit, Leave, Report and leave).
- `client.js`: socket wiring, screen switching, message rendering with `document.createElement` + `textContent` (never `innerHTML` for user text), per-copy `setTimeout(…, 30000)` removal, reduced-motion handling via CSS `@media (prefers-reduced-motion: reduce)`.
- **Chat end handling**: whenever a chat ends for either person — the client itself pressed Next/Leave/Report, the server sent `chat:ended`, or the socket disconnected — the client clears the message list entirely (all ghosting timers for old copies are cancelled) and shows the correct screen: waiting screen after Next, landing after Leave/Report, and the "The spirit has departed" notice screen after a server-sent `chat:ended` or `io.disconnect`/`connect_error`, from which Summon is available. No message copies survive a chat boundary.
- `styles.css`: dark theme, 4.5:1 contrast tokens, responsive layout (min 320px, no horizontal scroll), keyboard focus styles.

### Age gate flow

Client checks the checkbox → enables the local button (requirements 1.2/1.3). Pressing Summon emits `age:confirm` followed by `summon` on every summon attempt, not just the first, so the gate still holds after a Socket.IO reconnect assigns a new socket id and the server forgets the previous consent. The server independently refuses `summon` from any socket without consent (requirement 1.4), and `age:confirm` is idempotent so re-sending it is harmless. The client cannot bypass the gate because the server never trusts the client flag.

## Data Models

All server state is in-memory and dies with the process.

```ts
// server.js state shapes (plain JS objects at runtime)
ClientRecord {
  consented: boolean;        // 18+ confirmed via age:confirm
  state: 'landing' | 'waiting' | 'chat';
  partner: string | null;   // socket id of chat partner
  rateCount: number;        // messages sent in current window
  rateWindowStart: number;  // ms timestamp
}

chats: Map<socketId, socketId>            // both directions
waitingPool: string[]                     // socket ids
blockedPairs: Set<string>                 // "minId|maxId"

// Wire payloads
MessageRelay { from: 'you' | 'spirit'; text: string }
```

No data model is persisted anywhere: messages are never stored, and all structures are deleted on disconnect (requirement 7.4).

## Correctness Properties

*(This section is written after prework analysis of the acceptance criteria; see the Testing Strategy for how properties map to tests.)*

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Valid pairing

*For any* waiting pool of distinct client ids, any set of blocked pairs, and any set of clients currently in chats, the pair returned by the matchmaker (when non-null) consists of two distinct ids, neither of which is already in a chat, and which is not a blocked pair; and each client id appears in at most one chat after any sequence of match attempts drains the pool.

**Validates: Requirements 2.1, 2.2, 2.7**

### Property 2: Blocked pairs are never re-matched

*For any* blocked pair `{a, b}` and any sequence of match attempts while both `a` and `b` remain connected, the matchmaker never returns the pair `{a, b}`.

**Validates: Requirements 6.3, 2.2**

### Property 3: Message validation rejects invalid input

*For any* message value, if it is not a string, is empty or whitespace-only, or longer than 500 characters, then `validateMessage` rejects it; and *for any* string of 1–500 non-whitespace-only characters, it is accepted.

**Validates: Requirements 3.4**

### Property 4: Safe-rendering round trip

*For any* message text accepted by the server, the visible characters rendered on the receiving client equal the characters the sender typed, and the text is inserted as a text node so HTML/script markup displays as literal text.

**Validates: Requirements 4.1, 4.2, 4.5**

### Property 5: Rate limiter window invariant

*For any* 10-second window, a client that has sent 5 accepted messages has every further message within the window rejected, and after the window elapses the client can send again.

**Validates: Requirements 4.3**

### Property 6: Full cleanup on disconnect

*For any* connected client, after that client disconnects, no server structure (waiting pool, chats, blocked pairs, client map) references that client's id.

**Validates: Requirements 6.4, 7.2, 7.3, 7.4**

### Property 7: Repeated match attempts are idempotent per client

*For any* state, attempting to match clients in the pool never places a client into two chats; a client removed from the pool by a match is absent from the pool.

**Validates: Requirements 2.7, 2.2**

### Property 8: Consent gate

*For any* connected client, a summon request from a client without recorded 18+ consent is rejected, and the client is never added to the waiting pool.

**Validates: Requirements 1.4**

### Property 9: Neutral-ending confluence

*For any* chat and *for all* of the four ending causes (partner pressed Next, Leave, Report, or disconnected), the event delivered to the remaining participant is identical in shape and payload, carries no cause, and leaves the client in a state where summoning is available.

**Validates: Requirements 5.3, 5.4, 6.2, 7.1**

### Property 10: Ghosting removal

*For any* displayed message copy, 30 seconds after it was displayed the copy is removed from the DOM, with or without the fade animation depending on the reduced-motion setting.

**Validates: Requirements 3.2, 3.3**

## Property Consolidation Notes

The following consolidations were made during property reflection: 2.1, 2.2 and 2.7 became Property 1; 4.1, 4.2 and 4.5 became Property 4; 5.3, 6.2 and 7.1 became Property 9 (confluence over ending causes, tested as integration equality across the four causes); 6.4, 7.2, 7.3 and 7.4 became Property 6; the pool-drain at-most-one-chat invariant became Property 7. Requirement 3.1 (relay to both participants) is enforced by construction (the server relays to both sockets) and spot-checked inside the matching integration test. Requirement 3.2's client-side clearing on chat end is covered by the message-list-clearing integration test. Properties 4, 5 and 10 are not automated in this reduced test cycle (see Testing Strategy). Visual requirements 8.1, 8.2 and 8.5 are not automatically testable and are handled by manual checks.

## Error Handling

- **Unconsented summon**: server emits `summon:rejected`; client stays on landing.
- **Invalid message** (non-string, empty/whitespace, >500 chars, sender not in chat): server drops it and emits `message:rejected` to the sender only. Nothing is relayed.
- **Rate limit exceeded** (more than 5 messages in 10 seconds): server rejects with `message:rejected` (distinct reason) until the window elapses. Counter resets on window expiry.
- **Invalid event payload** (e.g., `message:send` with an object): treated as an invalid message; never relayed.
- **Disconnect mid-chat**: partner gets `chat:ended`; all state for the disconnected socket is removed.
- **Disconnect while waiting**: pool entry removed; no other client is affected.
- **Client-side network drop and reconnect**: treated as a new session (Socket.IO reconnect yields a new id); old state was already cleaned up on disconnect. The client re-sends `age:confirm` before its next summon, so consent is re-established on the new socket without user action.
- **Server failure**: all state is lost by design (ephemeral by requirement); clients show the neutral departed notice or reconnect to the landing page.
- **No message content in logs**: no `console.log` or similar call may include message text; enforced by code review (no automated grep test in the reduced scope).

## Testing Strategy

### Dual approach (reduced scope)

- **Property-based tests**, using the `fast-check` library, only for the pure matchmaking and validation logic: `pickPair` (including try-next-candidate behavior) and `validateMessage`. 100 iterations minimum per property, each tagged `**Feature: seance, Property {number}: {property text}**`. These cover Properties 1, 2, 3, 7 and 8's server-side logic.
- **Socket.IO integration tests** using `socket.io-client` against a real server started via the exported `start()` on an ephemeral port, covering exactly: matching two clients, disconnect cleanup (chat termination, partner notification, in-memory state removed), the neutral "The spirit has departed" notice for the ending causes, and report (blocked pair prevents re-match). These cover Properties 6 and 9 and requirements 9.1/9.2.
- `npm test` runs the suite once and exits (no watch mode), satisfying requirement 9.3.

### Test inventory

| Test | Type | Covers |
|---|---|---|
| `pickPair` produces valid, distinct, unblocked, non-in-chat pairs; pool drain leaves each client in ≤1 chat | PBT (fast-check) | Property 1, Property 7 |
| `pickPair` never returns a blocked pair while both connected | PBT | Property 2 |
| Try-next-candidate: when the first pool candidate is blocked or unpairable with every other candidate, `pickPair` still returns a pair among the remaining candidates, and other clients are matched | PBT | Property 1, 2 (blocked-pair isolation) |
| `validateMessage` boundary behavior (empty, whitespace, 500/501 chars, non-string; accepts all valid 1–500 char strings) | PBT + edge examples | Property 3 |
| Two clients match once both are in the pool (event-driven, no sweep) | Integration | 2.1, 2.3 |
| Unconsented client cannot enter pool; consent re-established after reconnect (age:confirm re-sent per summon) | Integration | 1.4, Property 8 |
| All four ending causes yield identical neutral notice; Summon available after | Integration (4 cases) | 5.3, 5.4, 6.2, 7.1, Property 9 |
| Report records blocked pair; pair not re-matched while both connected; block removed on disconnect | Integration | 6.3, 6.4, 2.2 |
| Disconnect mid-chat: partner notified, all in-memory state for the socket removed | Integration | 7.1, 7.2, 7.3, Property 6 |
| Client clears message list and shows the correct screen on every chat-ending cause and on disconnect | Integration | 5.3, 3.2 |
| Server startable on ephemeral port via exported `start()`; auto-listen only as main module | Example | 10.1, 10.2 |

### What is not automated in this cycle

Safe rendering (Property 4), the 30-second ghosting removal (Property 10), rate-limiting window behavior (Property 5), and the "no message text in logs" rule are not covered by automated tests in this reduced scope; rendering safety is enforced by construction (`textContent` only, reviewed in implementation), ghosting by the fixed `setTimeout(…, 30000)` per-copy removal, and rate limiting by the fixed 5-in-10s counter. Visual theme, contrast, responsive layout, and keyboard accessibility (requirement 8) remain manual checks.
