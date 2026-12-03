# Requirements Document

## Introduction

Seance is a new anonymous random text chat web application with a Halloween theme. Two visitors are matched at random into a temporary text-only conversation where each participant appears only as "You" and "Spirit". Messages disappear after 30 seconds, chats can be skipped or left at any time, and a reporting mechanism prevents two participants from being matched again while both remain connected. There are no accounts, no database, and no video; the server keeps state only in memory. The scope is intentionally small: Node.js with Express and Socket.IO serving plain HTML, CSS, and JavaScript.

## Glossary

- **Seance**: The web application as a whole.
- **Server**: The Node.js/Express/Socket.IO backend process that maintains in-memory state.
- **Client**: A visitor's browser tab running the Seance front end.
- **Chat**: A temporary pairing of exactly two Clients exchanging text messages.
- **Match**: The act of pairing two waiting Clients into a Chat.
- **Waiting Pool**: The in-memory set of Clients that have pressed "Summon a spirit" and are waiting to be matched.
- **Spirit**: The display name shown to each participant for the other participant in a Chat.
- **Ghosting**: The removal of each participant's copy of a message from that participant's screen 30 seconds after that copy was displayed.
- **Report**: An action by a participant that ends the Chat, records a block between the two participants for as long as both remain connected, and returns the reporting participant to the landing page without notifying the other participant of the Report.
- **Blocked Pair**: An in-memory record that two connected Clients must not be matched with each other again.
- **Summon Consent**: The state of a Client that has confirmed being 18 or older on the landing page.

## Requirements

### Requirement 1: Landing Page with Age Confirmation

**User Story:** As a visitor, I want a landing page that states the rules and confirms I am 18 or older, so that I enter the chat only after acknowledging the rules.

#### Acceptance Criteria

1. THE Seance SHALL display a landing page containing a short list of rules and a checkbox confirming the visitor is 18 or older.
2. WHEN the age confirmation checkbox is unchecked, THE Seance SHALL disable the "Summon a spirit" button on the landing page.
3. WHEN the age confirmation checkbox is checked, THE Seance SHALL enable the "Summon a spirit" button.
4. WHEN a Client that has not sent the 18+ age confirmation attempts to enter the Waiting Pool, THE Server SHALL refuse to match that Client and SHALL reject that Client from the Waiting Pool.

### Requirement 2: Random Matching

**User Story:** As a visitor who wants to talk, I want the "Summon a spirit" button to match me with another waiting visitor at random, so that I can start a conversation.

#### Acceptance Criteria

1. WHEN the Waiting Pool contains at least two Summoned Clients, THE Server SHALL pair two Clients from the Waiting Pool into a Chat.
2. WHEN the Server pairs two Clients, THE Server SHALL select the pair such that the two Clients are distinct, neither Client is already in a Chat, and the pair is not a Blocked Pair.
3. WHEN a Client is added to the Waiting Pool and another eligible Client is already waiting, THE Server SHALL attempt a Match within 1 second.
4. WHILE a Client waits in the Waiting Pool, THE Server SHALL show the waiting Client a "Waiting for a spirit" indicator.
5. WHEN a waiting Client presses "Cancel" while waiting for a Match, THE Seance SHALL remove that Client from the Waiting Pool and return that Client to the landing page.
6. WHEN a Client joins a Chat, THE Seance SHALL display the other participant only as "Spirit" and the local participant only as "You".
7. FOR ALL Matches formed from a Waiting Pool of N distinct Clients, THE Server SHALL produce pairs in which each Client appears in at most one Chat (pairing property).

### Requirement 3: Ghosting Messages

**User Story:** As a participant, I want messages to fade away after 30 seconds, so that conversations feel ephemeral like ghosts.

#### Acceptance Criteria

1. WHEN a participant sends a message, THE Server SHALL relay the message to the other participant in the same Chat and to the sending participant.
2. WHEN a message copy has been displayed for 30 seconds, THE Seance SHALL remove that copy from the screen on which it was displayed.
3. IF a message would render while the participant has reduced-motion enabled, THEN THE Seance SHALL remove the message after 30 seconds without the fade animation.
4. IF a Client sends a message that is empty, is not text, is longer than 500 characters, or is sent by a Client that is not in a Chat, THEN THE Server SHALL reject that message and SHALL not relay the message to any participant.

### Requirement 4: Message Safety

**User Story:** As a participant, I want my text rendered safely, so that no other participant can inject HTML or scripts into my screen.

#### Acceptance Criteria

1. WHEN a message is displayed, THE Seance SHALL render the message text as plain text, not as HTML.
2. IF a message contains HTML or script markup, THEN THE Seance SHALL display that markup as literal text.
3. WHEN a Client sends more than 5 messages within 10 seconds, THE Server SHALL reject additional messages from that Client until the 10-second window has elapsed.
4. THE Server SHALL NOT write message contents to any log or persistent store.
5. FOR ALL message texts, displaying the text SHALL produce the same visible characters as the sender typed (safe-rendering round trip).

### Requirement 5: Next Spirit and Leave

**User Story:** As a participant, I want to skip to another spirit or leave entirely, so that I control who I talk to and when.

#### Acceptance Criteria

1. WHEN a participant presses the "Next spirit" button, THE Server SHALL end the current Chat and place that participant back into the Waiting Pool.
2. WHEN a participant presses "Leave", THE Server SHALL end the current Chat and return that participant to the landing page, leaving that participant's socket free to summon again.
3. WHEN a Chat ends because the other participant pressed "Next spirit", pressed "Leave", pressed "Report and leave", or disconnected unexpectedly, THE Seance SHALL show the remaining participant the same neutral notice "The spirit has departed" without revealing which action caused the Chat to end.
4. WHEN a remaining participant is shown the "The spirit has departed" notice, THE Seance SHALL return that participant to a state where the "Summon a spirit" action is available.

### Requirement 6: Report and Block

**User Story:** As a participant, I want a "Report and leave" button, so that I can end an unpleasant chat and not be matched with that person again.

#### Acceptance Criteria

1. WHEN a participant presses "Report and leave", THE Server SHALL end the Chat, keep the reporting participant's socket connected, record a Blocked Pair between the two participants, and return the reporting participant to the landing page where the "Summon a spirit" action is available.
2. WHEN a Chat ends because of a Report, THE Seance SHALL show the other participant the same neutral "The spirit has departed" notice shown for any other Chat ending, and SHALL NOT tell the other participant that a Report occurred.
3. WHILE both participants of a Blocked Pair remain connected, THE Server SHALL NOT match those two Clients together again.
4. WHEN either participant of a Blocked Pair disconnects, THE Server SHALL remove the Blocked Pair from memory.

### Requirement 7: Connection Lifecycle

**User Story:** As a participant, I want unexpected disconnects handled cleanly, so that I am not left waiting on a dead chat.

#### Acceptance Criteria

1. WHEN a participant disconnects unexpectedly (closes the tab or loses connection), THE Server SHALL end the Chat and cause the Seance to show the remaining participant the neutral "The spirit has departed" notice, after which the "Summon a spirit" action is available.
2. WHEN a Client disconnects while in the Waiting Pool, THE Server SHALL remove that Client from the Waiting Pool.
3. WHEN a Client disconnects, THE Server SHALL clear all in-memory state related to that Client, including its Waiting Pool entry and any Blocked Pairs involving that Client.
4. THE Server SHALL NOT persist any Client state after the Client disconnects (full cleanup property: after cleanup, no structure references the disconnected Client).

### Requirement 8: Halloween-Themed Accessible Design

**User Story:** As a visitor, I want a polished dark haunted interface that works on my phone and my desktop, so that the experience is usable and atmospheric.

#### Acceptance Criteria

1. THE Seance SHALL display a dark visual theme consistent with a haunted Halloween aesthetic.
2. WHEN the viewport is 320 CSS pixels wide or wider, THE Seance SHALL lay out all interactive controls without horizontal scrolling.
3. THE Seance SHALL present text with contrast of at least 4.5:1 against its background.
4. THE Seance SHALL make all interactive controls reachable and operable using only the keyboard.
5. WHILE the user agent signals reduced motion, THE Seance SHALL disable non-essential animations, including the message fade animation.

### Requirement 9: Automated Tests

**User Story:** As a developer, I want automated tests for matching and disconnecting, so that regressions in the core pairing logic are caught before release.

#### Acceptance Criteria

1. THE project SHALL include automated tests that verify matching behavior, including pairing distinct eligible Clients and excluding Blocked Pairs.
2. THE project SHALL include automated tests that verify disconnect behavior, including Chat termination, partner notification, and in-memory cleanup.
3. WHEN the automated tests run, THE test runner SHALL execute all tests once and report a pass or fail result without entering watch mode.

### Requirement 10: Server Hosting Configuration

**User Story:** As an operator, I want the Server to listen on a configurable port, so that I can host Seance on a hosting provider or locally.

#### Acceptance Criteria

1. THE Server SHALL listen on the port given by the PORT environment variable.
2. IF the PORT environment variable is not set, THEN THE Server SHALL listen on a local default port of 3000.
