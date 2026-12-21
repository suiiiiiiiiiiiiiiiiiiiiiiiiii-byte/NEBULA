const navItems = document.querySelectorAll('.nav-item');
const views = document.querySelectorAll('.view');
const viewTitle = document.getElementById('viewTitle');
const modelSelect = document.getElementById('modelSelect');
const dbStatus = document.getElementById('dbStatus');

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

const PLUGIN_DEFS = [
  { id: 'concise', name: 'Concise Mode', desc: 'Forces short, direct answers with zero fluff.' },
  { id: 'coder', name: 'Senior Coder', desc: 'Optimizes answers for clean code & technical depth.' },
  { id: 'tutor', name: 'Step-by-Step Tutor', desc: 'Breaks down explanations with examples like a teacher.' }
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
  // Code blocks
  html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Newlines
  html = html.replace(/\n/g, '<br>');
  return html;
}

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
      pill.textContent = `${p.name} ON`;
      activePluginsBar.appendChild(pill);
    }

    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = `
      <strong>${p.name}</strong>
      <p class="muted" style="margin:0">${p.desc}</p>
      <button class="${enabled ? 'primary-btn' : 'ghost-btn'}">
        ${enabled ? 'Enabled' : 'Enable'}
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

// Health + Models + Chats
async function init() {
  renderPlugins();
  try {
    const h = await fetch('/api/health').then(r => r.json());
    dbStatus.textContent = h.neonConfigured
      ? 'Neon DB: Connected'
      : 'Neon DB: Not connected';
  } catch {
    dbStatus.textContent = 'Server waking up...';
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

  loadChats();
}

async function loadChats() {
  try {
    const data = await fetch('/api/chats').then(r => r.json());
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
  addMessage('assistant', 'New chat started. What are we working on?');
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

  if (role === 'assistant' && !options.isError && text !== 'Thinking...') {
    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const copyBtn = document.createElement('button');
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1200);
    });

    const saveBtn = document.createElement('button');
    saveBtn.className = 'mini-btn';
    saveBtn.textContent = 'Save to Library';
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
      saveBtn.textContent = r.ok ? 'Saved!' : 'DB Error';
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
    retryBtn.textContent = 'Retry';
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

  const loadingEl = addMessage('assistant', 'Thinking...');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 32000);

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

    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('Server is waking up or returned an invalid response. Please retry.');
    }

    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }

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
        ? 'Request timed out. Please retry.'
        : err.message || 'Something went wrong.';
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
  imageStatus.textContent = `Searching images for "${query}"...`;
  imageGrid.innerHTML = '';

  try {
    const res = await fetch(`/api/images?q=${encodeURIComponent(query)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Image search failed.');

    const images = data.images || [];
    if (images.length === 0) {
      imageStatus.textContent = `No images found for "${query}".`;
      return;
    }

    imageStatus.textContent = `Showing ${images.length} results via ${data.provider}`;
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
      saveBtn.textContent = 'Save';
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
        saveBtn.textContent = r.ok ? 'Saved!' : 'Error';
      });

      meta.appendChild(link);
      meta.appendChild(saveBtn);
      card.appendChild(el);
      card.appendChild(meta);
      imageGrid.appendChild(card);
    });
  } catch (err) {
    imageStatus.textContent = `Error: ${err.message}`;
  } finally {
    imageSearchBtn.disabled = false;
  }
});

// Library
async function loadLibrary() {
  libraryGrid.innerHTML = '<p class="muted">Loading library...</p>';
  try {
    const data = await fetch('/api/library').then(r => r.json());
    libraryGrid.innerHTML = '';
    const items = data.items || [];
    if (items.length === 0) {
      libraryGrid.innerHTML = '<p class="muted">Your library is empty. Save a chat reply or image!</p>';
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
        im.style.borderRadius = '7px';
        card.appendChild(im);
      }
      const title = document.createElement('strong');
      title.textContent = item.title;
      card.appendChild(title);
      if (item.type !== 'image') {
        const body = document.createElement('div');
        body.style.fontSize = '0.84rem';
        body.style.color = '#b8c0e0';
        body.innerHTML = renderMarkdown(item.content.slice(0, 220) + (item.content.length > 220 ? '...' : ''));
        card.appendChild(body);
      }
      const del = document.createElement('button');
      del.className = 'mini-btn';
      del.style.alignSelf = 'flex-start';
      del.textContent = 'Remove';
      del.addEventListener('click', async () => {
        await fetch(`/api/library/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        loadLibrary();
      });
      card.appendChild(del);
      libraryGrid.appendChild(card);
    });
  } catch {
    libraryGrid.innerHTML = '<p class="muted">Failed to load library.</p>';
  }
}

// Notebook
async function loadNotes() {
  try {
    const data = await fetch('/api/notes').then(r => r.json());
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
  noteStatus.textContent = 'New unsaved note';
});

saveNoteBtn.addEventListener('click', async () => {
  const title = noteTitleEl.value.trim() || 'Untitled Note';
  const content = noteContentEl.value;
  noteStatus.textContent = 'Saving...';
  try {
    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: currentNoteId, title, content })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    currentNoteId = data.note.id;
    noteStatus.textContent = 'Saved to Neon!';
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
  noteStatus.textContent = 'Note deleted.';
  loadNotes();
});

init();