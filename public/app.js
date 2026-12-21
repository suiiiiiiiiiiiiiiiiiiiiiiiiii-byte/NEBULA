const navItems = document.querySelectorAll('.nav-item');
const views = document.querySelectorAll('.view');
const viewTitle = document.getElementById('viewTitle');
const modelSelect = document.getElementById('modelSelect');
const dbStatus = document.getElementById('dbStatus');

const authModal = document.getElementById('authModal');
const tabLogin = document.getElementById('tabLogin');
const tabRegister = document.getElementById('tabRegister');
const authForm = document.getElementById('authForm');
const authUsername = document.getElementById('authUsername');
const authPassword = document.getElementById('authPassword');
const authError = document.getElementById('authError');
const authSubmitBtn = document.getElementById('authSubmitBtn');
const accountUser = document.getElementById('accountUser');
const logoutBtn = document.getElementById('logoutBtn');

const newChatBtn = document.getElementById('newChatBtn');
const chatListEl = document.getElementById('chatList');
const messagesEl = document.getElementById('messages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const activePluginsBar = document.getElementById('activePluginsBar');

const imageForm = document.getElementById('imageForm');
const imageInput = document.getElementById('imageInput');
const imageSearchBtn = document.getElementById('imageSearchBtn');
const imageStatus = document.getElementById('imageStatus');
const imageGrid = document.getElementById('imageGrid');

const libraryGrid = document.getElementById('libraryGrid');

const newNoteBtn = document.getElementById('newNoteBtn');
const notesListEl = document.getElementById('notesList');
const noteTitleEl = document.getElementById('noteTitle');
const noteContentEl = document.getElementById('noteContent');
const saveNoteBtn = document.getElementById('saveNoteBtn');
const deleteNoteBtn = document.getElementById('deleteNoteBtn');
const noteStatus = document.getElementById('noteStatus');

const pluginsGrid = document.getElementById('pluginsGrid');

let currentChatId = null;
let currentNoteId = null;
let chatHistory = [];
let isSending = false;
let authMode = 'login';

const PLUGIN_DEFS = [
  { id: 'concise', name: 'CONCISE_MODE', desc: 'Forces ultra-short, direct terminal responses.' },
  { id: 'coder', name: 'SENIOR_CODER', desc: 'Optimizes output for clean code & technical depth.' },
  { id: 'tutor', name: 'STEP_TUTOR', desc: 'Breaks down concepts step-by-step with examples.' }
];

let plugins = JSON.parse(localStorage.getItem('nebula_plugins') || '{}');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMarkdown(text) {
  let html = escapeHtml(text);
  html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\n/g, '<br>');
  return html;
}

// Auth Modal Logic
tabLogin.addEventListener('click', () => {
  authMode = 'login';
  tabLogin.classList.add('active');
  tabRegister.classList.remove('active');
  authSubmitBtn.textContent = 'INITIATE SESSION';
  authError.textContent = '';
});

tabRegister.addEventListener('click', () => {
  authMode = 'register';
  tabRegister.classList.add('active');
  tabLogin.classList.remove('active');
  authSubmitBtn.textContent = 'CREATE IDENTITY';
  authError.textContent = '';
});

authForm.addEventListener('submit', async e => {
  e.preventDefault();
  authError.textContent = '';
  const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: authUsername.value.trim(),
        password: authPassword.value
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Authentication failed.');
    accountUser.textContent = data.user.username.toUpperCase();
    authModal.classList.add('hidden');
    authForm.reset();
    loadChats();
  } catch (err) {
    authError.textContent = err.message;
  }
});

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  accountUser.textContent = 'UNVERIFIED';
  chatListEl.innerHTML = '';
  startNewChat();
  authModal.classList.remove('hidden');
});

// Navigation
navItems.forEach(btn => {
  btn.addEventListener('click', () => {
    navItems.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const target = btn.dataset.view;
    views.forEach(v => v.classList.toggle('active', v.id === target));
    viewTitle.textContent = btn.textContent;
    if (target === 'libraryView') loadLibrary();
    if (target === 'notebookView') loadNotes();
  });
});

// Plugins UI
function renderPlugins() {
  pluginsGrid.innerHTML = '';
  activePluginsBar.innerHTML = '';

  PLUGIN_DEFS.forEach(p => {
    const enabled = Boolean(plugins[p.id]);
    if (enabled) {
      const pill = document.createElement('span');
      pill.className = 'plugin-pill';
      pill.textContent = `${p.name}: ON`;
      activePluginsBar.appendChild(pill);
    }

    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <strong style="color:var(--accent);">${p.name}</strong>
      <p class="muted" style="margin:0">${p.desc}</p>
      <button class="${enabled ? 'primary-btn' : 'ghost-btn'}">
        ${enabled ? 'ACTIVE' : 'ENGAGE'}
      </button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      plugins[p.id] = !plugins[p.id];
      localStorage.setItem('nebula_plugins', JSON.stringify(plugins));
      renderPlugins();
    });
    pluginsGrid.appendChild(card);
  });
}

// Init
async function init() {
  renderPlugins();
  try {
    const h = await fetch('/api/health').then(r => r.json());
    dbStatus.textContent = h.neonConfigured ? 'NEON NODE: ONLINE' : 'NEON NODE: OFFLINE';
  } catch {
    dbStatus.textContent = 'NODE WAKING UP...';
  }

  try {
    const data = await fetch('/api/models').then(r => r.json());
    if (Array.isArray(data.models) && data.models.length > 0) {
      modelSelect.innerHTML = '';
      data.models.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.name;
        modelSelect.appendChild(opt);
      });
    }
  } catch {}

  try {
    const me = await fetch('/api/auth/me').then(r => r.json());
    if (me.user) {
      accountUser.textContent = me.user.username.toUpperCase();
      authModal.classList.add('hidden');
      loadChats();
    } else {
      authModal.classList.remove('hidden');
    }
  } catch {
    authModal.classList.remove('hidden');
  }
}

async function loadChats() {
  try {
    const res = await fetch('/api/chats');
    if (res.status === 401) {
      authModal.classList.remove('hidden');
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    chatListEl.innerHTML = '';
    (data.chats || []).forEach(c => {
      const row = document.createElement('div');
      row.className = `chat-item${c.id === currentChatId ? ' active' : ''}`;
      const title = document.createElement('span');
      title.textContent = c.title;
      title.addEventListener('click', () => openChat(c.id));

      const del = document.createElement('button');
      del.className = 'del-x';
      del.textContent = '×';
      del.addEventListener('click', async e => {
        e.stopPropagation();
        await fetch(`/api/chats/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
        if (currentChatId === c.id) startNewChat();
        loadChats();
      });

      row.appendChild(title);
      row.appendChild(del);
      chatListEl.appendChild(row);
    });
  } catch {}
}

function startNewChat() {
  currentChatId = null;
  chatHistory = [];
  messagesEl.innerHTML = '';
  addMessage('assistant', 'NEW SESSION READY // Awaiting transmission.');
  loadChats();
}

async function openChat(chatId) {
  currentChatId = chatId;
  const data = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`).then(r => r.json());
  messagesEl.innerHTML = '';
  chatHistory = [];
  (data.messages || []).forEach(m => {
    addMessage(m.role, m.content);
    chatHistory.push({ role: m.role, content: m.content });
  });
  loadChats();
}

function addMessage(role, text, options = {}) {
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}${options.isError ? ' error' : ''}`;

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  if (role === 'assistant' && !options.isError) {
    bubble.innerHTML = renderMarkdown(text);
  } else {
    bubble.textContent = text;
  }
  wrap.appendChild(bubble);

  if (role === 'assistant' && !options.isError && text !== 'PROCESSING...') {
    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = 'COPY';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(text);
      copyBtn.textContent = 'COPIED';
      setTimeout(() => (copyBtn.textContent = 'COPY'), 1200);
    });

    const saveBtn = document.createElement('button');
    saveBtn.className = 'mini-btn';
    saveBtn.textContent = 'SAVE TO VAULT';
    saveBtn.addEventListener('click', async () => {
      const r = await fetch('/api/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'text',
          title: text.slice(0, 40) + (text.length > 40 ? '...' : ''),
          content: text
        })
      });
      saveBtn.textContent = r.ok ? 'SAVED' : 'ERR';
    });

    actions.appendChild(copyBtn);
    actions.appendChild(saveBtn);
    wrap.appendChild(actions);
  }

  if (options.onRetry) {
    const retryBtn = document.createElement('button');
    retryBtn.className = 'mini-btn';
    retryBtn.style.marginTop = '6px';
    retryBtn.style.alignSelf = 'flex-start';
    retryBtn.textContent = 'RETRY';
    retryBtn.addEventListener('click', () => {
      wrap.remove();
      options.onRetry();
    });
    wrap.appendChild(retryBtn);
  }

  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return wrap;
}

async function sendMessage(text) {
  if (isSending || !text.trim()) return;
  isSending = true;
  sendBtn.disabled = true;

  const loadingEl = addMessage('assistant', 'PROCESSING...');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: text,
        model: modelSelect.value,
        chatId: currentChatId,
        history: chatHistory,
        plugins
      }),
      signal: controller.signal
    });

    if (res.status === 401) {
      loadingEl.remove();
      authModal.classList.remove('hidden');
      return;
    }

    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('Node waking up or returned invalid payload. Retry.');
    }

    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

    loadingEl.remove();
    currentChatId = data.chatId || currentChatId;
    addMessage('assistant', data.reply);
    chatHistory.push({ role: 'user', content: text });
    chatHistory.push({ role: 'assistant', content: data.reply });
    loadChats();
  } catch (err) {
    loadingEl.remove();
    const errMsg =
      err.name === 'AbortError'
        ? 'TRANSMISSION TIMEOUT // Please retry.'
        : err.message || 'SYSTEM ERROR.';
    addMessage('assistant', errMsg, {
      isError: true,
      onRetry: () => sendMessage(text)
    });
  } finally {
    clearTimeout(timeoutId);
    isSending = false;
    sendBtn.disabled = false;
  }
}

chatForm.addEventListener('submit', e => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text || isSending) return;
  chatInput.value = '';
  addMessage('user', text);
  sendMessage(text);
});

newChatBtn.addEventListener('click', startNewChat);

// Image Search
imageForm.addEventListener('submit', async e => {
  e.preventDefault();
  const query = imageInput.value.trim();
  if (!query) return;

  imageSearchBtn.disabled = true;
  imageStatus.textContent = `SCANNING OPTICS FOR "${query.toUpperCase()}"...`;
  imageGrid.innerHTML = '';

  try {
    const res = await fetch(`/api/images?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Optics scan failed.');

    const images = data.images || [];
    if (images.length === 0) {
      imageStatus.textContent = `NO VISUAL MATCHES FOR "${query.toUpperCase()}".`;
      return;
    }

    imageStatus.textContent = `${images.length} MATCHES ACQUIRED VIA ${data.provider.toUpperCase()}`;
    images.forEach(img => {
      const card = document.createElement('div');
      card.className = 'image-card';

      const el = document.createElement('img');
      el.src = img.thumbnail || img.url;
      el.alt = img.title;
      el.loading = 'lazy';

      const meta = document.createElement('div');
      meta.className = 'meta';

      const link = document.createElement('a');
      link.href = img.source || img.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = img.title;

      const saveBtn = document.createElement('button');
      saveBtn.className = 'mini-btn';
      saveBtn.textContent = 'SAVE';
      saveBtn.addEventListener('click', async () => {
        const r = await fetch('/api/library', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'image',
            title: img.title,
            content: img.source || '',
            url: img.url
          })
        });
        saveBtn.textContent = r.ok ? 'SAVED' : 'ERR';
      });

      meta.appendChild(link);
      meta.appendChild(saveBtn);
      card.appendChild(el);
      card.appendChild(meta);
      imageGrid.appendChild(card);
    });
  } catch (err) {
    imageStatus.textContent = `ERROR: ${err.message}`;
  } finally {
    imageSearchBtn.disabled = false;
  }
});

// Library
async function loadLibrary() {
  libraryGrid.innerHTML = '<p class="muted">DECRYPTING VAULT...</p>';
  try {
    const res = await fetch('/api/library');
    if (res.status === 401) {
      authModal.classList.remove('hidden');
      return;
    }
    const data = await res.json();
    libraryGrid.innerHTML = '';
    const items = data.items || [];
    if (items.length === 0) {
      libraryGrid.innerHTML = '<p class="muted">VAULT EMPTY // Save a reply or image capture.</p>';
      return;
    }
    items.forEach(item => {
      const card = document.createElement('div');
      card.className = 'card';
      if (item.type === 'image' && item.url) {
        const im = document.createElement('img');
        im.src = item.url;
        im.style.width = '100%';
        im.style.height = '130px';
        im.style.objectFit = 'cover';
        im.style.border = '1px solid var(--border)';
        card.appendChild(im);
      }
      const title = document.createElement('strong');
      title.style.color = 'var(--accent)';
      title.textContent = item.title;
      card.appendChild(title);
      if (item.type !== 'image') {
        const body = document.createElement('div');
        body.style.fontSize = '0.8rem';
        body.style.color = 'var(--text)';
        body.innerHTML = renderMarkdown(item.content.slice(0, 220) + (item.content.length > 220 ? '...' : ''));
        card.appendChild(body);
      }
      const del = document.createElement('button');
      del.className = 'mini-btn';
      del.style.alignSelf = 'flex-start';
      del.textContent = 'PURGE';
      del.addEventListener('click', async () => {
        await fetch(`/api/library/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        loadLibrary();
      });
      card.appendChild(del);
      libraryGrid.appendChild(card);
    });
  } catch {
    libraryGrid.innerHTML = '<p class="muted">FAILED TO ACCESS VAULT.</p>';
  }
}

// Notebook
async function loadNotes() {
  try {
    const res = await fetch('/api/notes');
    if (res.status === 401) {
      authModal.classList.remove('hidden');
      return;
    }
    const data = await res.json();
    notesListEl.innerHTML = '';
    (data.notes || []).forEach(n => {
      const row = document.createElement('div');
      row.className = `chat-item${n.id === currentNoteId ? ' active' : ''}`;
      const span = document.createElement('span');
      span.textContent = n.title;
      row.appendChild(span);
      row.addEventListener('click', () => {
        currentNoteId = n.id;
        noteTitleEl.value = n.title;
        noteContentEl.value = n.content;
        noteStatus.textContent = '';
        loadNotes();
      });
      notesListEl.appendChild(row);
    });
  } catch {}
}

newNoteBtn.addEventListener('click', () => {
  currentNoteId = null;
  noteTitleEl.value = '';
  noteContentEl.value = '';
  noteStatus.textContent = 'NEW UNSAVED LOG';
});

saveNoteBtn.addEventListener('click', async () => {
  const title = noteTitleEl.value.trim() || 'UNTITLED_LOG';
  const content = noteContentEl.value;
  noteStatus.textContent = 'COMMITTING...';
  try {
    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: currentNoteId, title, content })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    currentNoteId = data.note.id;
    noteStatus.textContent = 'COMMITTED TO NEON';
    loadNotes();
  } catch (err) {
    noteStatus.textContent = err.message;
  }
});

deleteNoteBtn.addEventListener('click', async () => {
  if (!currentNoteId) return;
  await fetch(`/api/notes/${encodeURIComponent(currentNoteId)}`, { method: 'DELETE' });
  currentNoteId = null;
  noteTitleEl.value = '';
  noteContentEl.value = '';
  noteStatus.textContent = 'LOG PURGED';
  loadNotes();
});

init();