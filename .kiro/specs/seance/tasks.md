# Implementation Plan: Seance

## Overview

Build Seance as a Node.js + Express + Socket.IO app: a pure `matchmaking.js` logic module, an importable `server.js` exposing `start(port)` with all socket event handlers, a static front end in `public/` (landing/waiting/chat screens, 30-second ghosting, safe text rendering), and a test suite (fast-check property tests for matchmaking/validation, socket.io-client integration tests). The design is written in concrete JavaScript, so all tasks use JavaScript/Node.js. Implementation proceeds bottom-up: project scaffold → pure logic → server wiring → client UI → integration wiring → tests.

## Tasks

- [x] 1. Scaffold project structure and configuration
  - Initialize `package.json` with dependencies `express`, `socket.io` and dev dependencies `socket.io-client`, `fast-check`, `vitest` (or another one-shot test runner; must run once and exit, no watch mode by default)
  - Configure `npm test` script to run the suite once (e.g. `vitest run`)
  - Create directory layout: `server.js`, `matchmaking.js`, `public/index.html`, `public/styles.css`, `public/client.js`, `test/`
  - Add `.gitignore` for `node_modules`
  - _Requirements: 9.3_

- [x] 2. Implement pure matchmaking module (matchmaking.js)
  - [x] 2.1 Implement `keyForPair(a, b)` and `isBlockedPair(a, b, blockedPairs)`
    - Normalized `"min|max"` string keys; boolean check against the Set
    - _Requirements: 6.3_
  - [x] 2.2 Implement `isEligiblePair(a, b, blockedPairs, inChat)`
    - Distinct ids, neither in a chat, pair not blocked
    - _Requirements: 2.2_
  - [x] 2.3 Implement `pickPair(pool, blockedPairs, inChat)`
    - Scan candidates in order; for each candidate `a`, find earliest subsequent candidate `b` forming an eligible pair; if candidate `a` has no eligible partner, continue to next candidate (try-next-candidate); return `[idA, idB]` or `null`
    - _Requirements: 2.1, 2.2, 2.7_
  - [x] 2.4 Implement `validateMessage(msg)`
    - Reject non-string, empty/whitespace-only, >500 chars; accept 1–500 char non-whitespace strings; return `{ok, reason}` shape
    - _Requirements: 3.4_
  - [ ]* 2.5 Write property tests for pickPair (valid pairing, pool drain)
    - **Property 1: Valid pairing / Property 7: idempotent match attempts**
    - **Validates: Requirements 2.1, 2.2, 2.7**
    - fast-check: any pool/blocked/inChat inputs yield pairs that are distinct, unblocked, not in chat; after draining, each id is in at most one chat
  - [ ]* 2.6 Write property test for blocked pairs never re-matched
    - **Property 2: Blocked pairs are never re-matched**
    - **Validates: Requirements 6.3, 2.2**
    - Include try-next-candidate generator: first candidate blocked with all others still allows a pair among the rest
  - [ ]* 2.7 Write property tests for validateMessage boundaries
    - **Property 3: Message validation rejects invalid input**
    - **Validates: Requirements 3.4**
    - fast-check arbitrary strings plus edge examples: empty, whitespace, 500/501 chars, non-string

- [x] 3. Checkpoint - Pure logic verified
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 4. Implement server (server.js)
  - [x] 4.1 Implement module skeleton and start(port)
    - Export `start(port)` that creates the Express app, serves `public/` statically, attaches Socket.IO, listens on the given port, and returns the server; auto-listen only under `require.main === module`, reading `PORT` env with default 3000
    - _Requirements: 10.1, 10.2_
  - [x] 4.2 Implement in-memory state and connection lifecycle
    - Maps for clients, waiting pool, chats, blocked pairs as per design; `disconnect` handler removes pool entry, ends chat with `chat:ended` to partner, deletes blocked pairs containing the id, deletes the client record
    - _Requirements: 7.2, 7.3, 7.4, 6.4_
  - [ ] 4.3 Implement consent gate and event-driven matching
    - `age:confirm` sets consented (idempotent); `summon` rejected with `summon:rejected` if no consent, ignored if already waiting/in chat, else adds to pool; on pool entry, shuffle candidate order, call `pickPair`, loop while eligible pairs exist (drain, no sweep); on match, update both client records, remove both from pool, emit `waiting` when unmatched, `matched` on match; emit `waiting` indicator to the waiting client
    - _Requirements: 1.4, 2.1, 2.3, 2.4_
  - [ ] 4.4 Implement chat events: message, next, leave, report
    - `message:send`: validate (type/empty/length, sender in chat), rate limit 5 per 10s window with window reset, reject with `message:rejected` (distinct reasons), otherwise relay `message:relay {from: 'you'|'spirit', text}` to both sockets; never log or store message text
    - `next`: end chat, notify partner with `chat:ended`, re-add to pool, attempt match
    - `leave`: end chat, notify partner, emit `returned`
    - `report`: end chat, record normalized blocked pair, emit `returned` to reporter; partner gets only `chat:ended`
    - _Requirements: 3.1, 3.4, 4.3, 4.4, 5.1, 5.2, 6.1, 6.2_
- [ ] 5. Checkpoint - Server logic complete
    - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement client front end (public/)
  - [x] 6.1 Build index.html with three screens
    - Landing (rules list, 18+ checkbox, Summon button disabled while unchecked), waiting (indicator + Cancel), chat (message list, input, Send, Next spirit, Leave, Report and leave); toggle via `data-screen`
    - _Requirements: 1.1, 1.2, 1.3, 2.4, 5.1, 5.2, 6.1_
  - [x] 6.2 Implement client.js socket wiring and screen switching
    - On every Summon press emit `age:confirm` then `summon`; handle `summon:rejected`, `waiting`, `matched`, `returned`, `message:rejected`; Cancel emits `cancel` and returns to landing; all controls keyboard operable
    - _Requirements: 1.4, 2.5, 8.4_
  - [x] 6.3 Implement message rendering and ghosting
    - Render each relayed copy via `document.createElement` + `textContent` (never `innerHTML` for user text), label own copies "You" and partner's "Spirit"; per-copy `setTimeout(…, 30000)` removal; on any chat end (own Next/Leave/Report, server `chat:ended`, socket disconnect) clear the message list, cancel pending timers, and show the correct screen (waiting after Next, landing after Leave/Report, "The spirit has departed" notice screen after `chat:ended`/disconnect, from which Summon is available)
    - _Requirements: 3.1, 3.2, 4.1, 4.2, 4.5, 5.3, 5.4, 6.2, 7.1_
  - [x] 6.4 Implement styles.css theme, responsiveness, accessibility
    - Dark haunted theme, contrast tokens ≥4.5:1, fluid layout with no horizontal scroll at ≥320px width, keyboard focus styles, `@media (prefers-reduced-motion: reduce)` disabling the fade and other non-essential animations (messages still removed at 30s, just without fade)
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 3.3_

- [ ] 7. Checkpoint - Client wired to server
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Integration tests
  - [ ] 8.1 Test matching flow
    - Start server via `start(0)`, connect two socket.io-client clients, both consent+summon, both receive `matched`; verify event-driven (no sweep) matching within a short window
    - _Requirements: 2.1, 2.3, 9.1, 10.1_
  - [ ] 8.2 Test consent gate
    - Client summons without `age:confirm`: receives `summon:rejected`, never matched; after consent, summon works
    - _Requirements: 1.4_
  - [ ] 8.3 Test neutral ending notice for all four causes
    - For each cause (partner Next, Leave, Report, disconnect), the remaining participant receives an identical `chat:ended` payload with no cause field, and can summon again
    - **Property 9: Neutral-ending confluence**
    - **Validates: Requirements 5.3, 5.4, 6.2, 7.1**
  - [ ] 8.4 Test report and blocked pair
    - After a report, the two clients (both re-summoning while connected) are never matched together again; after one disconnects and both re-summon with a third client, the block is gone
    - **Property 2 integration corroboration / Property 6 partial**
    - **Validates: Requirements 6.3, 6.4**
  - [ ] 8.5 Test disconnect cleanup
    - Disconnect mid-chat: partner notified; server state (pool, chats, blocked pairs, client map) contains no reference to the disconnected id — exposed via a test helper or state accessor
    - **Property 6: Full cleanup on disconnect**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 9.2**
  - [ ] 8.6 Test message relay and rejection
    - Valid message relayed to both participants; empty, non-string, >500-char messages rejected (no relay); verify sender sees own copy
    - _Requirements: 3.1, 3.4_
  - [ ] 8.7 Verify one-shot test runner
    - `npm test` runs all tests once and exits 0 on success, no watch mode
    - _Requirements: 9.3_

- [ ] 9. Final checkpoint - Full suite green
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests (2.5–2.7) validate the pure matchmaking/validation logic; integration tests (8.x) cover socket flows
- Per the design, safe rendering (Property 4), ghosting timing (Property 10), and rate-limit window (Property 5) are enforced by construction and reviewed rather than automated; visual/accessibility requirements (8.1–8.5) are manual checks
- No user text is ever stored or logged; only server-side enforcement of validation and rate limits

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "2.4"] },
    { "id": 2, "tasks": ["2.5", "2.6", "2.7"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.1", "4.2", "4.3", "4.4"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1", "6.2", "6.3", "6.4"] },
    { "id": 7, "tasks": ["7"] },
    { "id": 8, "tasks": ["8.1", "8.2", "8.3", "8.4", "8.5", "8.6", "8.7"] },
    { "id": 9, "tasks": ["9"] }
  ]
}
```
