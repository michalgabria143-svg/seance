'use strict';

// Séance client. Socket wiring + screen switching (task 6.2).
// Message rendering / ghosting / chat-end clearing land in task 6.3
// via renderMessage() and the chat-end hooks below.

(function () {
  // ------------------------------------------------------------------
  // DOM references
  // ------------------------------------------------------------------
  const app = document.getElementById('app');
  const ageCheckbox = document.getElementById('age-checkbox');
  const summonBtn = document.getElementById('summon-btn');
  const summonError = document.getElementById('summon-error');
  const cancelBtn = document.getElementById('cancel-btn');
  const chatForm = document.getElementById('chat-form');
  const messageInput = document.getElementById('message-input');
  const sendBtn = document.getElementById('send-btn');
  const messageError = document.getElementById('message-error');
  const nextBtn = document.getElementById('next-btn');
  const leaveBtn = document.getElementById('leave-btn');
  const reportBtn = document.getElementById('report-btn');
  const summonAgainBtn = document.getElementById('summon-again-btn');
  const liveRegion = document.getElementById('live-region');

  const SCREENS = ['landing', 'waiting', 'chat', 'departed'];

  // ------------------------------------------------------------------
  // Screen switching
  //
  // index.html puts data-screen on #app; styles.css also targets
  // body[data-screen=...]. We set the attribute on BOTH so either
  // selector strategy keeps working, and keep the `hidden` attribute
  // on non-active sections in sync.
  // ------------------------------------------------------------------
  function setScreen(name) {
    if (!SCREENS.includes(name)) return;

    if (app) app.setAttribute('data-screen', name);
    document.body.setAttribute('data-screen', name);

    SCREENS.forEach((screen) => {
      const section = document.getElementById('screen-' + screen);
      if (section) section.hidden = screen !== name;
    });

    // Per-screen side effects
    if (name === 'landing') {
      refreshSummonButton();
      clearError(summonError);
    }
    if (name === 'chat') {
      clearError(messageError);
      // Task 6.3 hook: clear the message list when entering a new chat.
      if (typeof clearMessageList === 'function') clearMessageList();
      if (messageInput) messageInput.focus();
    }
  }

  // ------------------------------------------------------------------
  // Small helpers
  // ------------------------------------------------------------------
  function announce(text) {
    if (liveRegion) liveRegion.textContent = text;
  }

  function clearError(el) {
    if (el) el.textContent = '';
  }

  function showError(el, text) {
    if (el) el.textContent = text;
    announce(text);
  }

  // Requirement 1.2/1.3: Summon is enabled only while the age
  // checkbox is checked.
  function refreshSummonButton() {
    if (summonBtn) {
      summonBtn.disabled = !(ageCheckbox && ageCheckbox.checked);
    }
  }

  // ------------------------------------------------------------------
  // Task 6.3: message rendering + 30s ghosting
  // ------------------------------------------------------------------
  const GHOST_DELAY_MS = 30000; // requirement 3.2
  let ghostTimers = [];         // timer ids of pending ghosting removals

  function messageList() {
    return document.getElementById('message-list');
  }

  // Requirement 4.1/4.2/4.5: render user text as literal text only.
  // We never touch innerHTML for message content; every piece of
  // message text is inserted via textContent, so markup typed by a
  // sender displays as literal characters.
  function renderMessage(payload) {
    const list = messageList();
    if (!list || !payload || typeof payload !== 'object') return;

    const from = payload.from; // 'you' | 'spirit'
    const text = payload.text;

    const li = document.createElement('li');
    li.className = from === 'you' ? 'from-you' : 'from-spirit';

    const sender = document.createElement('span');
    sender.className = 'sender';
    sender.textContent = from === 'you' ? 'You' : 'Spirit';

    const body = document.createElement('span');
    body.className = 'text';
    body.textContent = typeof text === 'string' ? text : String(text);

    li.appendChild(sender);
    li.appendChild(body);
    list.appendChild(li);
    list.scrollTop = list.scrollHeight;

    // Per-copy 30s ghosting (requirement 3.2). The removal always
    // runs; the .ghosting fade is purely visual and is disabled by
    // the CSS prefers-reduced-motion rule (3.3, 8.5).
    const timerId = setTimeout(() => {
      li.classList.add('ghosting');
      // Remove shortly after the fade begins; the node is gone
      // either way at ~30s. Reduced-motion makes the fade instant.
      setTimeout(() => {
        if (li.parentNode) li.parentNode.removeChild(li);
      }, 450);
    }, GHOST_DELAY_MS);
    ghostTimers.push(timerId);
  }

  function clearMessageList() {
    // Chat boundary: no message copy survives (requirement 3.2).
    ghostTimers.forEach((id) => clearTimeout(id));
    ghostTimers = [];
    const list = messageList();
    if (list) {
      while (list.firstChild) list.removeChild(list.firstChild);
    }
  }

  function handleChatEnded() {
    // Neutral handling for every server-side end cause: clear all
    // copies, then show the departed screen (from which Summon is
    // available again via #summon-again-btn).
    clearMessageList();
    setScreen('departed');
  }

  // ------------------------------------------------------------------
  // Socket wiring
  // ------------------------------------------------------------------
  const socket = io();

  // Design's age-gate flow: every summon attempt re-sends the
  // (idempotent) consent event first, so a reconnect with a new
  // socket id re-establishes consent (requirement 1.4).
  function requestSummon() {
    clearError(summonError);
    socket.emit('age:confirm');
    socket.emit('summon');
  }

  socket.on('summon:rejected', () => {
    setScreen('landing');
    showError(summonError, 'You must confirm you are 18 or older to enter.');
  });

  socket.on('waiting', () => {
    setScreen('waiting');
  });

  socket.on('matched', () => {
    // Fresh chat starts empty (task 6.3 / design chat-end handling).
    clearMessageList();
    setScreen('chat');
  });

  // Own relayed message copy (also from partner) → render it.
  socket.on('message:relay', (payload) => {
    renderMessage(payload);
  });

  // Connection loss: treat like a chat end — copies cleared, neutral
  // departed notice shown, Summon available after reconnect.
  socket.on('disconnect', () => {
    handleChatEnded();
  });

  socket.on('connect_error', () => {
    handleChatEnded();
  });

  socket.on('returned', () => {
    setScreen('landing');
  });

  socket.on('message:rejected', (payload) => {
    const reason =
      payload && typeof payload === 'object' && payload.reason
        ? payload.reason
        : 'Your message could not be delivered.';
    showError(messageError, 'Spirit rejects: ' + reason);
  });

  // `chat:ended` is the neutral notice: switch to the departed
  // screen, from which Summon is available again (design, 6.2).
  socket.on('chat:ended', () => {
    handleChatEnded();
    setScreen('departed');
  });

  // ------------------------------------------------------------------
  // Control wiring
  // ------------------------------------------------------------------
  if (ageCheckbox) {
    ageCheckbox.addEventListener('change', refreshSummonButton);
  }

  if (summonBtn) {
    summonBtn.addEventListener('click', requestSummon);
  }

  if (summonAgainBtn) {
    summonAgainBtn.addEventListener('click', () => {
      if (ageCheckbox) ageCheckbox.checked = false;
      refreshSummonButton();
      // Return to the landing gate, then the user re-confirms 18+.
      setScreen('landing');
    });
  }

  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      socket.emit('cancel');
      // Local transition; the server's `returned` event is handled
      // idempotently by the same setScreen('landing') call.
      setScreen('landing');
    });
  }

  function sendMessage() {
    if (!messageInput) return;
    const text = messageInput.value;
    if (typeof text !== 'string' || text.trim() === '') return;
    socket.emit('message:send', text);
    messageInput.value = '';
    clearError(messageError);
    messageInput.focus();
  }

  if (sendBtn) {
    sendBtn.addEventListener('click', sendMessage);
  }

  if (chatForm) {
    chatForm.addEventListener('submit', (event) => {
      event.preventDefault();
      sendMessage();
    });
  }

  if (messageInput) {
    // Enter submits via the form; keep autocomplete off and ensure
    // no stray newline handling (input is type=text, so this is a
    // no-op safety net).
    messageInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        sendMessage();
      }
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', () => {
      clearMessageList();
      socket.emit('next');
      // Per task 6.3: waiting after Next. The server emits `waiting`
      // (and possibly `matched`) — setScreen is idempotent.
      setScreen('waiting');
    });
  }

  if (leaveBtn) {
    leaveBtn.addEventListener('click', () => {
      clearMessageList();
      socket.emit('leave');
      setScreen('landing');
    });
  }

  if (reportBtn) {
    reportBtn.addEventListener('click', () => {
      clearMessageList();
      socket.emit('report');
      setScreen('landing');
    });
  }

  // ------------------------------------------------------------------
  // Boot: start on the landing screen with the gate applied.
  // ------------------------------------------------------------------
  refreshSummonButton();
  setScreen('landing');
})();
