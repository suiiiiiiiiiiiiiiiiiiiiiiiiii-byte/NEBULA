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

const attachBtn = document.getElementById('attachBtn');
const fileInput = document.getElementById('fileInput');
const attachmentPreviewBar = document.getElementById('attachmentPreviewBar');

const imageForm = document.getElementById('imageForm');
const imageInput = document.getElementById('imageInput');
const imageSearchBtn = document.getElementById('imageSearchBtn');
const imageStatus = document.getElementById('imageStatus');
const imageGrid = document.getElementById('imageGrid');

const genForm = document.getElementById('genForm');
const genInput = document.getElementById('genInput');
const genBtn = document.getElementById('genBtn');
const genStatus = document.getElementById('genStatus');
const genOutput = document.getElementById('genOutput');

const libraryGrid = document.getElementById('libraryGrid');
const newNoteBtn = document.getElementById('newNoteBtn');
const notesListEl = document.getElementById('notesList');
const noteTitleEl = document.getElementById('noteTitle');
const noteContentEl = document.getElementById('noteContent');
const saveNoteBtn = document.getElementById('saveNoteBtn');
const deleteNoteBtn = document.getElementById('deleteNoteBtn');
const noteStatus = document.getElementById('noteStatus');
const pluginsGrid = document.getElementById('pluginsGrid');

let currentChatId = localStorage.getItem('nebula_last_chat_id') || null;
let currentNoteId = null;
let chatHistory = [];
let pendingAttachments = [];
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
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMarkdown(text) {
  let html = escapeHtml(text);
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s)"'<>])+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
  );
  html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\n/g, '<br>');
  return html;
}

// --- Attachments ---
attachBtn.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', async () => {
  const files = Array.from(fileInput.files || []);
  for (const file of files) {
    const isBinary = file.type.startsWith('image/') || file.type === 'application/pdf';
    if (isBinary) {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      pendingAttachments.push({ name: file.name, mimeType: file.type, isBinary: true, base64 });
    } else {
      const textContent = await file.text();
      pendingAttachments.push({ name: file.name, mimeType: file.type || 'text/plain', isBinary: false, textContent });
    }
  }
  fileInput.value = '';
  renderAttachments();
});

function renderAttachments() {
  attachmentPreviewBar.innerHTML = '';
  pendingAttachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.className = 'att-chip';
    chip.innerHTML = `<span>${escapeHtml(att.name)}</span><button type="button">×</button>`;
    chip.querySelector('button').addEventListener('click', () => {
      pendingAttachments.splice(idx, 1);
      renderAttachments();
    });
    attachmentPreviewBar.appendChild(chip);
  });
}

// --- Auth ---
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
      body: JSON.stringify({ username: authUsername.value.trim(), password: authPassword.value })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Authentication failed.');
    accountUser.textContent = data.user.username.toUpperCase();
    authModal.classList.add('hidden');
    authForm.reset();
    await loadChats(true);
  } catch (err) {
    authError.textContent = err.message;
  }
});

logoutBtn.addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  localStorage.removeItem('nebula_last_chat_id');
  accountUser.textContent = 'UNVERIFIED';
  chatListEl.innerHTML = '';
  startNewChat();
  authModal.classList.remove('hidden');
});

// --- Navigation ---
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
      <button class="${enabled ? 'primary-btn' : 'ghost-btn'}">${enabled ? 'ACTIVE' : 'ENGAGE'}</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      plugins[p.id] = !plugins[p.id];
      localStorage.setItem('nebula_plugins', JSON.stringify(plugins));
      renderPlugins();
    });
    pluginsGrid.appendChild(card);
  });
}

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
    if (Array.isArray(data.models) && data.models.length > 0 && modelSelect) {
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
      await loadChats(true);
    } else {
      authModal.classList.remove('hidden');
    }
  } catch {
    authModal.classList.remove('hidden');
  }
}

async function loadChats(autoOpenLast = false) {
  try {
    const res = await fetch('/api/chats');
    if (res.status === 401) return authModal.classList.remove('hidden');
    if (!res.ok) return;
    const data = await res.json();
    const chats = data.chats || [];
    chatListEl.innerHTML = '';

    chats.forEach(c => {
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

    // Auto-restore the last active session on page load/login
    if (autoOpenLast && chats.length > 0) {
      const targetId = chats.some(c => c.id === currentChatId) ? currentChatId : chats[0].id;
      await openChat(targetId);
    }
  } catch {}
}

function startNewChat() {
  currentChatId = null;
  localStorage.removeItem('nebula_last_chat_id');
  chatHistory = [];
  messagesEl.innerHTML = '';
  addMessage('assistant', 'NEW SESSION READY // Awaiting transmission.');
  loadChats();
}

async function openChat(chatId) {
  currentChatId = chatId;
  localStorage.setItem('nebula_last_chat_id', chatId);
  const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}/messages`);
  if (!res.ok) return;
  const data = await res.json();
  messagesEl.innerHTML = '';
  chatHistory = [];
  (data.messages || []).forEach(m => {
    addMessage(m.role, m.content);
    chatHistory.push({ role: m.role, content: m.content });
  });
  // Switch back to chat view automatically on one-click session load
  navItems.forEach(b => b.classList.toggle('active', b.dataset.view === 'chatView'));
  views.forEach(v => v.classList.toggle('active', v.id === 'chatView'));
  viewTitle.textContent = '> COMMS // CHAT';
  loadChats(false);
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

  if (Array.isArray(options.images) && options.images.length > 0) {
    const grid = document.createElement('div');
    grid.className = 'chat-img-grid';
    options.images.forEach(img => {
      const card = document.createElement('div');
      card.className = 'chat-img-card';
      const el = document.createElement('img');
      el.src = img.thumbnail || img.url;
      el.alt = img.title;
      el.loading = 'lazy';
      const link = document.createElement('a');
      link.href = img.source || img.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = img.title || 'Source Link';
      card.appendChild(el);
      card.appendChild(link);
      grid.appendChild(card);
    });
    bubble.appendChild(grid);
  }

  if (options.generatedImage?.dataUrl) {
    const im = document.createElement('img');
    im.src = options.generatedImage.dataUrl;
    im.alt = options.generatedImage.prompt;
    im.className = 'gen-img-preview';
    bubble.appendChild(im);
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
    actions.appendChild(copyBtn);
    wrap.appendChild(actions);
  }

  messagesEl.appendChild(wrap);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return wrap;
}

async function sendMessage(text) {
  if (isSending) return;
  const atts = [...pendingAttachments];
  if (!text.trim() && atts.length === 0) return;

  isSending = true;
  sendBtn.disabled = true;
  pendingAttachments = [];
  renderAttachments();

  const loadingEl = addMessage('assistant', 'PROCESSING...');
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: text,
        model: modelSelect?.value || undefined,
        chatId: currentChatId,
        history: chatHistory,
        plugins,
        attachments: atts
      })
    });
    if (res.status === 401) {
      loadingEl.remove();
      return authModal.classList.remove('hidden');
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

    loadingEl.remove();
    currentChatId = data.chatId || currentChatId;
    if (currentChatId) localStorage.setItem('nebula_last_chat_id', currentChatId);
    addMessage('assistant', data.reply, {
      images: data.images,
      generatedImage: data.generatedImage
    });
    chatHistory.push({ role: 'user', content: text || '[Attached files]' });
    chatHistory.push({ role: 'assistant', content: data.reply });
    loadChats(false);
  } catch (err) {
    loadingEl.remove();
    addMessage('assistant', err.message || 'SYSTEM ERROR.', { isError: true });
  } finally {
    isSending = false;
    sendBtn.disabled = false;
  }
}

chatForm.addEventListener('submit', e => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if ((!text && pendingAttachments.length === 0) || isSending) return;
  chatInput.value = '';
  const display = text + (pendingAttachments.length ? ` [${pendingAttachments.map(a => a.name).join(', ')}]` : '');
  addMessage('user', display.trim());
  sendMessage(text);
});

newChatBtn.addEventListener('click', startNewChat);

// --- Dedicated Image Search Tab ---
imageForm.addEventListener('submit', async e => {
  e.preventDefault();
  const query = imageInput.value.trim();
  if (!query) return;
  imageSearchBtn.disabled = true;
  imageStatus.textContent = `SCANNING OPTICS FOR "${query.toUpperCase()}"...`;
  imageGrid.innerHTML = '';
  try {
    const res = await fetch(`/api/images?q=${encodeURIComponent(query)}`);
    if (res.status === 401) {
      authModal.classList.remove('hidden');
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Optics scan failed.');
    const images = data.images || [];
    imageStatus.textContent = `${images.length} MATCHES ACQUIRED VIA ${data.provider.toUpperCase()}`;
    images.forEach(img => {
      const card = document.createElement('div');
      card.className = 'image-card';
      const el = document.createElement('img');
      el.src = img.thumbnail || img.url;
      el.alt = img.title;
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
          body: JSON.stringify({ type: 'image', title: img.title, content: img.source || '', url: img.url })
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

// --- Dedicated Image Generation Tab ---
genForm.addEventListener('submit', async e => {
  e.preventDefault();
  const prompt = genInput.value.trim();
  if (!prompt) return;
  genBtn.disabled = true;
  genStatus.textContent = 'FORGING IMAGE WITH GEMINI_IMAGE_MODEL...';
  genOutput.innerHTML = '';
  try {
    const res = await fetch('/api/generate-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt })
    });
    if (res.status === 401) {
      authModal.classList.remove('hidden');
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Image generation failed.');
    genStatus.textContent = `GENERATED VIA ${data.model.toUpperCase()}`;
    const img = document.createElement('img');
    img.src = data.dataUrl;
    img.className = 'gen-img-preview';
    genOutput.appendChild(img);
    const saveBtn = document.createElement('button');
    saveBtn.className = 'primary-btn';
    saveBtn.style.marginTop = '12px';
    saveBtn.textContent = 'SAVE TO VAULT';
    saveBtn.addEventListener('click', async () => {
      const r = await fetch('/api/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'image', title: prompt.slice(0, 40), content: data.model, url: data.dataUrl })
      });
      saveBtn.textContent = r.ok ? 'SAVED' : 'ERR';
    });
    genOutput.appendChild(saveBtn);
  } catch (err) {
    genStatus.textContent = `ERROR: ${err.message}`;
  } finally {
    genBtn.disabled = false;
  }
});

// --- Library & Notebook ---
async function loadLibrary() {
  libraryGrid.innerHTML = '<p class="muted">DECRYPTING VAULT...</p>';
  try {
    const res = await fetch('/api/library');
    if (res.status === 401) return authModal.classList.remove('hidden');
    const data = await res.json();
    libraryGrid.innerHTML = '';
    (data.items || []).forEach(item => {
      const card = document.createElement('div');
      card.className = 'card';
      if (item.type === 'image' && item.url) {
        const im = document.createElement('img');
        im.src = item.url;
        im.style.width = '100%';
        im.style.height = '130px';
        im.style.objectFit = 'cover';
        card.appendChild(im);
      }
      const title = document.createElement('strong');
      title.style.color = 'var(--accent)';
      title.textContent = item.title;
      card.appendChild(title);
      if (item.type !== 'image') {
        const body = document.createElement('div');
        body.style.fontSize = '0.8rem';
        body.innerHTML = renderMarkdown(item.content.slice(0, 220));
        card.appendChild(body);
      }
      const del = document.createElement('button');
      del.className = 'mini-btn';
      del.textContent = 'PURGE';
      del.addEventListener('click', async () => {
        await fetch(`/api/library/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        loadLibrary();
      });
      card.appendChild(del);
      libraryGrid.appendChild(card);
    });
  } catch {}
}

async function loadNotes() {
  try {
    const res = await fetch('/api/notes');
    if (res.status === 401) return authModal.classList.remove('hidden');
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
});

saveNoteBtn.addEventListener('click', async () => {
  const res = await fetch('/api/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: currentNoteId,
      title: noteTitleEl.value.trim() || 'UNTITLED_LOG',
      content: noteContentEl.value
    })
  });
  const data = await res.json();
  if (res.ok) {
    currentNoteId = data.note.id;
    noteStatus.textContent = 'COMMITTED TO NEON';
    loadNotes();
  }
});

deleteNoteBtn.addEventListener('click', async () => {
  if (!currentNoteId) return;
  await fetch(`/api/notes/${encodeURIComponent(currentNoteId)}`, { method: 'DELETE' });
  currentNoteId = null;
  noteTitleEl.value = '';
  noteContentEl.value = '';
  loadNotes();
});

init();