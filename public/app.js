
const $ = id => document.getElementById(id);

const state = {
  user: null,
  page: "projects",
  projects: [],
  projectId: null,
  chats: [],
  chatId: null,
  messages: [],
  sending: false
};

const pageContent = $("pageContent");

function escapeHTML(value = "") {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  })[char]);
}

function safeUrl(value) {
  try {
    const url = new URL(value, location.origin);
    if (["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)) {
      if (url.pathname === "/api/images/proxy") {
        return `${location.origin}${url.pathname}${url.search}`;
      }
      return null;
    }
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function renderMessageContent(content = "") {
  let text = String(content);
  const galleries = [];
  text = text.replace(/\[\[NEBULA_GALLERY:([^\]]+)\]\]/g, (_, payload) => {
    const token = `NEBULA_GALLERY_PLACEHOLDER_${galleries.length}_END`;
    galleries.push(renderImageGallery(payload));
    return token;
  });
  const pattern = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+|\/api\/images\/proxy\?[^)\s]+)\)|(https?:\/\/[^\s<>"']+)/gi;
  let result = "";
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(text)) !== null) {
    result += escapeHTML(text.slice(lastIndex, match.index));

    const markdownImage = match[1] !== undefined;
    const rawUrl = markdownImage ? match[2] : match[3];
    const url = safeUrl(rawUrl);

    if (!url) {
      result += escapeHTML(match[0]);
    } else {
      const cleanUrl = markdownImage
        ? url
        : url.replace(/[.,!?;:]$/, "");

      const isImage = markdownImage ||
        /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(cleanUrl);

      if (isImage) {
        result += `
          <figure class="nebula-image">
            <a href="${escapeHTML(cleanUrl)}"
               target="_blank" rel="noopener noreferrer">
              <img src="${escapeHTML(cleanUrl)}"
                   alt="${escapeHTML(match[1] || "Image")}"
                   loading="lazy"
                   referrerpolicy="strict-origin-when-cross-origin"
                   onerror="const f=this.closest('figure');if(f){f.classList.add('image-error');this.removeAttribute('src');this.alt='Image unavailable';}">
            </a>
            ${markdownImage && match[1]
              ? `<figcaption>${escapeHTML(match[1])}</figcaption>` : ""}
            <span class="image-error-label">IMAGE UNAVAILABLE</span>
          </figure>
        `;
      } else {
        result += `<a href="${escapeHTML(cleanUrl)}"
          target="_blank" rel="noopener noreferrer">${escapeHTML(cleanUrl)}</a>`;
      }

      if (!markdownImage && cleanUrl !== rawUrl) {
        result += escapeHTML(rawUrl.slice(cleanUrl.length));
      }
    }

    lastIndex = pattern.lastIndex;
  }

  result += escapeHTML(text.slice(lastIndex));
  result = result.replace(/\n/g, "<br>");
  galleries.forEach((gallery, index) => {
    result = result.replace(`NEBULA_GALLERY_PLACEHOLDER_${index}_END`, gallery);
  });
  return result;
}

function dateLabel(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown date"
    : date.toLocaleString();
}

function emptyState(icon, title, description) {
  return `<div class="empty-panel">
    <div class="empty-symbol">${icon}</div>
    <h3>${title}</h3><p>${description}</p>
  </div>`;
}

function sectionHeader(code, eyebrow, title, description = "") {
  return `<div class="panel-heading"><div>
    <span class="eyebrow">${eyebrow}</span>
    <h3>${title}</h3>
    ${description ? `<p>${description}</p>` : ""}
  </div><span class="panel-code">${code}</span></div>`;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (response.status === 401) showAuth();
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function showStatus(message, isError = false) {
  const status = $("authStatus");
  if (!status) return;
  status.textContent = message;
  status.style.color = isError ? "#ff557d" : "#00eaff";
}

function showAuth() {
  state.user = null;
  $("authScreen").classList.remove("hidden");
  $("appScreen").classList.add("hidden");
}

function showApp() {
  $("authScreen").classList.add("hidden");
  $("appScreen").classList.remove("hidden");
  $("usernameDisplay").textContent =
    `OPERATOR // ${state.user?.username || "USER"}`;
}

let registerMode = false;

function setAuthMode(register) {
  registerMode = register;
  $("authTitle").textContent = register ? "Create account" : "NEBULA";
  $("authSubmit").textContent = register
    ? "INITIALIZE ACCOUNT" : "INITIALIZE SESSION";
  $("switchText").textContent = register
    ? "Already registered?" : "New operator?";
  $("switchAuth").textContent = register ? "Log in" : "Register";
  $("password").setAttribute("autocomplete",
    register ? "new-password" : "current-password");
  showStatus("");
}

$("switchAuth").addEventListener("click", () =>
  setAuthMode(!registerMode)
);

$("authForm").addEventListener("submit", async event => {
  event.preventDefault();

  const username = $("username").value.trim();
  const password = $("password").value;

  $("authSubmit").disabled = true;
  showStatus("AUTHENTICATING OPERATOR...");

  try {
    const data = await api(
      registerMode ? "/api/register" : "/api/login",
      {
        method: "POST",
        body: JSON.stringify({ username, password })
      }
    );

    state.user = data.user;
    await startApp();
  } catch (error) {
    showStatus(error.message, true);
  } finally {
    $("authSubmit").disabled = false;
  }
});

async function checkLogin() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
    await startApp();
  } catch {
    showAuth();
  }
}

async function startApp() {
  showApp();
  await loadProjects();

  if (state.projects.length) {
    state.projectId = state.projects[0].id;
    await loadChats();

    if (state.chats.length) {
      await openChat(state.chats[0].id);
      return;
    }
  }

  state.page = "projects";
  updateNavigation();
  await renderPage();
}

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
  } catch (error) {
    console.error(error);
  }

  state.user = null;
  state.projectId = null;
  state.chatId = null;
  state.messages = [];
  state.projects = [];
  state.chats = [];
  showAuth();
});

$("mobileMenu").addEventListener("click", () =>
  $("sidebar").classList.toggle("open")
);

function updateNavigation() {
  document.querySelectorAll(".nav-btn").forEach(button => {
    button.classList.toggle("active",
      button.dataset.page === state.page);
  });
}

document.querySelectorAll(".nav-btn").forEach(button => {
  button.addEventListener("click", async () => {
    state.page = button.dataset.page;
    updateNavigation();
    $("sidebar").classList.remove("open");
    await renderPage();
  });
});

// PROJECTS

async function loadProjects() {
  const data = await api("/api/projects");
  state.projects = data.projects || [];

  if (!state.projects.some(p =>
    String(p.id) === String(state.projectId))) {
    state.projectId = state.projects[0]?.id || null;
  }
}

async function createProject(name, description = "") {
  const data = await api("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name, description })
  });

  state.projects.unshift(data.project);
  state.projectId = data.project.id;
  state.chatId = null;
  state.chats = [];
  state.messages = [];
  await renderPage();
}

async function renderProjects() {
  await loadProjects();

  pageContent.innerHTML = `
    <section class="command-dashboard">
      <div class="dashboard-intro">
        <div>
          <div class="eyebrow">NEBULA // CENTRAL CONTROL</div>
          <h2>Welcome back, Operator.</h2>
          <p>Your personal intelligence workspace is ready.</p>
        </div>
        <div class="dashboard-clock">
          <span class="pulse-dot"></span> ALL SYSTEMS OPERATIONAL
        </div>
      </div>

      <div class="dashboard-stats">
        <article class="stat-panel">
          <span class="stat-icon">◈</span>
          <span class="stat-label">ACTIVE PROJECTS</span>
          <strong>${state.projects.length.toString().padStart(2, "0")}</strong>
          <small>PROJECT DATABASE</small>
        </article>
        <article class="stat-panel">
          <span class="stat-icon">⌘</span>
          <span class="stat-label">AI ENGINE</span>
          <strong>READY</strong>
          <small>NEBULA CORE</small>
        </article>
        <article class="stat-panel">
          <span class="stat-icon">▤</span>
          <span class="stat-label">OPERATOR</span>
          <strong>${escapeHTML(state.user?.username || "USER")}</strong>
          <small>AUTHENTICATED SESSION</small>
        </article>
      </div>

      <div class="dashboard-columns">
        <section class="dashboard-main-panel">
          ${sectionHeader("DB // 001", "WORKSPACE DATABASE",
            "PROJECT DIRECTORY",
            "Select a workspace to access its conversations.")}

          <div class="project-grid">
            ${state.projects.map((p, i) => `
              <article class="project-tile">
                <div class="tile-top">
                  <span class="tile-symbol">◈</span>
                  <span class="tile-index">PRJ-${String(i + 1).padStart(3, "0")}</span>
                </div>
                <h3>${escapeHTML(p.name)}</h3>
                <p>${escapeHTML(p.description || "No description available.")}</p>
                <button class="tile-action" data-open-project="${p.id}">
                  ACCESS WORKSPACE <span>↗</span>
                </button>
              </article>
            `).join("") || emptyState("◇", "NO PROJECTS DETECTED",
              "Create a workspace to initialize your operations.")}
          </div>
        </section>

        <aside class="dashboard-side-panel">
          ${sectionHeader("NEW // 002", "NEW WORKSPACE", "INITIALIZE PROJECT")}
          <form id="projectForm" class="command-form">
            <label for="projectName">PROJECT DESIGNATION</label>
            <input id="projectName" placeholder="Enter project name"
              maxlength="120" required>
            <label for="projectDescription">DESCRIPTION</label>
            <textarea id="projectDescription"
              placeholder="Define your workspace..."></textarea>
            <button class="command-submit" type="submit">+ CREATE PROJECT</button>
          </form>
          <div class="system-readout"><span class="pulse-dot"></span>
            DATABASE CONNECTION ACTIVE</div>
        </aside>
      </div>
    </section>`;

  $("projectForm").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await createProject($("projectName").value,
        $("projectDescription").value);
    } catch (error) { alert(error.message); }
  });

  pageContent.querySelectorAll("[data-open-project]").forEach(button => {
    button.addEventListener("click", async () => {
      state.projectId = button.dataset.openProject;
      state.chatId = null;
      try {
        await loadChats();
        state.page = "chats";
        updateNavigation();
        await renderPage();
      } catch (error) { alert(error.message); }
    });
  });
}

// CHAT DATA

async function loadChats() {
  if (!state.projectId) {
    state.chats = [];
    return;
  }

  const data = await api(`/api/projects/${state.projectId}/chats`);
  state.chats = data.chats || [];
}

async function createChat() {
  if (!state.projectId) {
    alert("Create a project first.");
    return;
  }

  const data = await api(`/api/projects/${state.projectId}/chats`, {
    method: "POST",
    body: JSON.stringify({ title: "New Chat" })
  });

  state.chatId = data.chat.id;
  await loadChats();
  await openChat(state.chatId);
}

async function openChat(chatId) {
  state.chatId = chatId;
  const data = await api(`/api/chats/${chatId}/messages`);
  state.messages = data.messages || [];
  state.page = "chats";
  updateNavigation();
  await renderPage();
}

async function saveMessage(role, content) {
  return api(`/api/chats/${state.chatId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role, content })
  });
}


function isImageSearchRequest(message) {
  const text = String(message || "").toLowerCase();
  return /\b(images?|pics?|pictures?|photos?|photographs?|wallpapers?|illustrations?|visuals?)\b/.test(text) &&
    /\b(show|find|get|display|search|see|want|need|give|send)\b/.test(text);
}

function imageSearchQuery(message) {
  return String(message || "")
    .replace(/^\s*(?:please\s+)?(?:can you\s+)?(?:show|find|get|display|search for|look up|give me|send me)\s+(?:me\s+)?(?:some\s+)?/i, "")
    .replace(/\b(?:images?|pics?|pictures?|photos?|photographs?|wallpapers?|illustrations?|visuals?)\b/ig, " ")
    .replace(/\b(?:of|for|about)\b/ig, " ")
    .replace(/[?.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function imageResultsAsMarkdown(images, query) {
  const usable = (images || []).slice(0, 8).filter(item =>
    safeUrl(item.imageUrl) && safeUrl(item.sourceUrl)
  );
  if (!usable.length) {
    return `## Image search: ${escapeHTML(query)}\n\nNo usable images were returned this time. Try a more specific subject or retry in a moment.`;
  }
  // Persist a compact structured marker; renderMessageContent turns it into a responsive gallery.
  return `## Image results for ${query}\n\n[[NEBULA_GALLERY:${encodeURIComponent(JSON.stringify(usable))}]]`;
}

function renderImageGallery(encoded) {
  try {
    const items = JSON.parse(decodeURIComponent(encoded));
    if (!Array.isArray(items)) return "";
    const cards = items.slice(0, 8).map((item, index) => {
      const imageUrl = safeUrl(item.imageUrl);
      const sourceUrl = safeUrl(item.sourceUrl);
      if (!imageUrl || !sourceUrl) return "";
      const title = escapeHTML(item.title || `Image ${index + 1}`);
      const provider = escapeHTML(item.provider || "Image source");
      const creator = escapeHTML(item.creator || "Creator not listed");
      const license = escapeHTML(item.license || "See source page");
      return `<figure class="nebula-image-card">
        <a href="${escapeHTML(sourceUrl)}" target="_blank" rel="noopener noreferrer" title="Open original source">
          <img src="${escapeHTML(imageUrl)}" alt="${title}" loading="lazy" referrerpolicy="same-origin"
            onerror="const f=this.closest('figure');if(f){f.classList.add('image-error');this.removeAttribute('src');this.alt='Image unavailable';}">
        </a>
        <figcaption><strong>${title}</strong><span>${provider}</span>
          <small>${creator} · ${license}</small>
          <a class="nebula-image-source" href="${escapeHTML(sourceUrl)}" target="_blank" rel="noopener noreferrer">Open source ↗</a>
        </figcaption><span class="image-error-label">IMAGE UNAVAILABLE</span>
      </figure>`;
    }).filter(Boolean).join("");
    return cards ? `<div class="nebula-image-gallery">${cards}</div>` : "";
  } catch (error) {
    console.warn("NEBULA gallery could not be rendered:", error);
    return "<p>Image results could not be displayed. Please search again.</p>";
  }
}

// AI CHAT

function renderChatMessages() {
  const messages = $("messages");
  if (!messages) return;

  messages.innerHTML = state.messages.map(message => `
    <article class="chat-message ${
      message.role === "user" ? "user-message" : "ai-message"
    }">
      <div class="message-identity">
        <span class="message-avatar">${
          message.role === "user" ? "OP" : "N"
        }</span>
        <strong>${
          message.role === "user" ? "OPERATOR" : "NEBULA CORE"
        }</strong>
        <span class="message-role">${
          message.role === "user" ? "USER INPUT" : "AI RESPONSE"
        }</span>
      </div>
      <div class="message-content">
        ${renderMessageContent(message.content)}
      </div>
    </article>
  `).join("") || emptyState("⌘", "NEBULA CORE READY",
    "Send a message to begin your conversation.");

  messages.scrollTop = messages.scrollHeight;
}

async function sendChatMessage(event) {
  event.preventDefault();
  if (state.sending) return;

  const input = $("messageInput");
  const imageInput = $("imageInput");
  const selectedImage = imageInput?.files?.[0] || null;
  const typedMessage = input.value.trim();
  const message = typedMessage || (selectedImage ? "Please analyze this image." : "");
  if ((!message && !selectedImage) || !state.chatId) return;

  if (selectedImage && !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(selectedImage.type)) {
    alert("Choose a JPG, PNG, WEBP, or GIF image.");
    return;
  }
  if (selectedImage && selectedImage.size > 10 * 1024 * 1024) {
    alert("Image is too large. Maximum size is 10 MB.");
    return;
  }

  state.sending = true;
  input.value = "";
  if (imageInput) imageInput.value = "";
  const sendButton = $("sendBtn");
  sendButton.disabled = true;

  const savedUserMessage = selectedImage
    ? `${message}\n\n[Image attached: ${selectedImage.name}]`
    : message;

  try {
    await saveMessage("user", savedUserMessage);
    state.messages.push({ role: "user", content: savedUserMessage });
    renderChatMessages();

    const typing = document.createElement("div");
    typing.className = "typing-indicator";
    typing.textContent = "NEBULA CORE IS PROCESSING...";
    $("messages").appendChild(typing);

    let finalReply;
    if (!selectedImage && isImageSearchRequest(message)) {
      const query = imageSearchQuery(message);
      const imageData = await api(`/api/images/search?q=${encodeURIComponent(query)}`);
      finalReply = imageResultsAsMarkdown(imageData.images || [], imageData.query || query);
    } else {
      let requestBody;
      if (selectedImage) {
        requestBody = new FormData();
        requestBody.append("chatId", state.chatId);
        requestBody.append("message", message);
        requestBody.append("image", selectedImage);
      } else {
        requestBody = JSON.stringify({ chatId: state.chatId, message });
      }
      const data = await api("/api/chat", {
        method: "POST",
        body: requestBody
      });
      if (!data.reply) throw new Error("The AI returned an empty response.");
      finalReply = data.reply;
    }

    typing.remove();
    await saveMessage("assistant", finalReply);
    state.messages.push({ role: "assistant", content: finalReply });
    renderChatMessages();
    await loadChats();
  } catch (error) {
    $("messages")?.querySelector(".typing-indicator")?.remove();
    alert(error.message);
  } finally {
    state.sending = false;
    if (sendButton) sendButton.disabled = false;
    input.focus();
  }
}

async function renderChats() {
  await loadProjects();

  if (!state.projectId && state.projects.length) {
    state.projectId = state.projects[0].id;
  }

  await loadChats();

  pageContent.innerHTML = `
    <section class="chat-workspace">
      <div class="chat-sidebar-panel">
        ${sectionHeader("CH // 001", "CONVERSATION DIRECTORY", "CHANNELS")}
        <button id="newChatBtn" class="command-submit">+ NEW CHANNEL</button>
        <label class="field-label" for="projectSelect">ACTIVE PROJECT</label>
        <select id="projectSelect" class="command-input">
          ${state.projects.map(p => `
            <option value="${p.id}" ${
              String(p.id) === String(state.projectId) ? "selected" : ""
            }>${escapeHTML(p.name)}</option>
          `).join("")}
        </select>
        <div class="channel-list">
          ${state.chats.map(chat => `
            <button class="channel-item ${
              String(chat.id) === String(state.chatId) ? "selected" : ""
            }" data-open-chat="${chat.id}">
              <span>⌘</span>${escapeHTML(chat.title)}
            </button>
          `).join("") || emptyState("◇", "NO CHANNELS",
            "Initialize a new chat.")}
        </div>
      </div>

      <section class="chat-main-panel">
        <div class="chat-topline">
          <div><span class="eyebrow">ARTIFICIAL INTELLIGENCE</span>
            <h2>NEBULA CORE</h2></div>
          <span class="live-indicator"><span class="pulse-dot"></span> READY</span>
        </div>

        ${state.chatId ? `
          <div id="messages" class="chat-messages"></div>
          <form id="chatForm" class="chat-composer">
            <textarea id="messageInput"
              placeholder="Transmit a command to NEBULA..." style="flex:1;min-width:0"></textarea>
            <div class="composer-tools" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <label class="action-btn" for="imageInput">ATTACH IMAGE</label>
              <input id="imageInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden>
              <span id="imageFileName" class="composer-caption">JPG · PNG · WEBP · GIF · MAX 10 MB</span>
              <button id="sendBtn" type="submit">TRANSMIT ↗</button>
            </div>
          </form>
          <div class="composer-caption">NEBULA CORE // GEMINI AI RESPONSE SYSTEM</div>
        ` : `
          <div class="chat-welcome">
            <div class="chat-core">N</div>
            <h2>AWAITING INPUT</h2>
            <p>Select a channel or initialize a new conversation.</p>
          </div>
        `}
      </section>
    </section>`;

  $("newChatBtn").addEventListener("click", async () => {
    try { await createChat(); }
    catch (error) { alert(error.message); }
  });

  $("projectSelect").addEventListener("change", async event => {
    state.projectId = event.target.value;
    state.chatId = null;
    state.messages = [];
    await loadChats();
    await renderPage();
  });

  pageContent.querySelectorAll("[data-open-chat]").forEach(button => {
    button.addEventListener("click", async () => {
      try { await openChat(button.dataset.openChat); }
      catch (error) { alert(error.message); }
    });
  });

  if (state.chatId) {
    renderChatMessages();
    $("chatForm").addEventListener("submit", sendChatMessage);
    $("imageInput").addEventListener("change", event => {
      const file = event.target.files?.[0];
      const label = $("imageFileName");
      if (label) label.textContent = file ? `ATTACHED: ${file.name}` : "JPG · PNG · WEBP · GIF · MAX 10 MB";
    });
  }
}

// FILE VAULT

async function renderFiles() {
  const data = await api("/api/files");
  const files = data.files || [];

  pageContent.innerHTML = `
    <section class="module-layout">
      <div class="module-banner">
        <span class="eyebrow">SECURE STORAGE ENVIRONMENT</span>
        <h2>DATA <span>VAULT</span></h2>
        <p>Manage your personal uploaded files.</p>
      </div>
      <section class="vault-upload">
        ${sectionHeader("VAULT // 01", "INGESTION TERMINAL", "UPLOAD DATA")}
        <form id="fileForm" class="command-form">
          <input type="file" id="fileInput" required>
          <button class="command-submit">UPLOAD TO VAULT ↗</button>
        </form>
      </section>
      <section class="vault-list">
        ${sectionHeader("VAULT // 02", "STORED OBJECTS", "FILE DIRECTORY")}
        <div class="file-grid">
          ${files.map(file => `
            <article class="file-tile">
              <div class="file-icon">▤</div>
              <h3>${escapeHTML(file.original_name)}</h3>
              <p>${Math.ceil(file.size_bytes / 1024)} KB</p>
              <div class="file-actions">
                <button class="action-btn" data-download="${file.id}">DOWNLOAD</button>
                <button class="action-btn" data-delete-file="${file.id}">DELETE</button>
              </div>
            </article>
          `).join("") || emptyState("▤", "VAULT EMPTY",
            "Upload a file to populate your directory.")}
        </div>
      </section>
    </section>`;

  $("fileForm").addEventListener("submit", async event => {
    event.preventDefault();
    const file = $("fileInput").files[0];
    if (!file) return;

    const form = new FormData();
    form.append("file", file);

    try {
      await api("/api/files", { method: "POST", body: form });
      await renderFiles();
    } catch (error) { alert(error.message); }
  });

  pageContent.querySelectorAll("[data-download]").forEach(button => {
    button.addEventListener("click", () => {
      location.href = `/api/files/${button.dataset.download}/download`;
    });
  });

  pageContent.querySelectorAll("[data-delete-file]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("Delete this file?")) return;
      try {
        await api(`/api/files/${button.dataset.deleteFile}`, {
          method: "DELETE"
        });
        await renderFiles();
      } catch (error) { alert(error.message); }
    });
  });
}

// KNOWLEDGE LIBRARY

async function renderLibrary() {
  const data = await api("/api/library");
  const items = data.items || [];

  pageContent.innerHTML = `
    <section class="module-layout">
      <div class="module-banner">
        <span class="eyebrow">PERSONAL KNOWLEDGE DATABASE</span>
        <h2>KNOWLEDGE <span>CORE</span></h2>
        <p>Your notes, references, and saved information.</p>
      </div>
      <section class="vault-upload">
        ${sectionHeader("KB // 01", "KNOWLEDGE INGESTION", "ADD KNOWLEDGE")}
        <form id="libraryForm" class="command-form">
          <input id="libraryName" placeholder="Entry designation"
            maxlength="200" required>
          <select id="libraryType">
            <option value="text">Text</option>
            <option value="note">Note</option>
            <option value="link">Link</option>
          </select>
          <textarea id="libraryData" placeholder="Enter knowledge..."></textarea>
          <button class="command-submit">ADD TO KNOWLEDGE CORE</button>
        </form>
      </section>
      <div class="knowledge-grid">
        ${items.map(item => `
          <article class="knowledge-tile">
            <div class="tile-top">
              <span class="tile-symbol">▧</span>
              <span class="tile-index">${escapeHTML(item.file_type || "TEXT")}</span>
            </div>
            <h3>${escapeHTML(item.name)}</h3>
            <p>${escapeHTML(item.file_data || "")}</p>
            <button class="action-btn" data-delete-library="${item.id}">
              REMOVE ENTRY
            </button>
          </article>
        `).join("") || emptyState("▧", "NO KNOWLEDGE ENTRIES",
          "Add your first entry to the knowledge core.")}
      </div>
    </section>`;

  $("libraryForm").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await api("/api/library", {
        method: "POST",
        body: JSON.stringify({
          name: $("libraryName").value,
          file_type: $("libraryType").value,
          file_data: $("libraryData").value
        })
      });
      await renderLibrary();
    } catch (error) { alert(error.message); }
  });

  pageContent.querySelectorAll("[data-delete-library]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("Delete this knowledge entry?")) return;
      try {
        await api(`/api/library/${button.dataset.deleteLibrary}`, {
          method: "DELETE"
        });
        await renderLibrary();
      } catch (error) { alert(error.message); }
    });
  });
}

// REMINDERS

async function renderReminders() {
  const data = await api("/api/reminders");
  const reminders = data.reminders || [];

  pageContent.innerHTML = `
    <section class="module-layout">
      <div class="module-banner">
        <span class="eyebrow">PERSONAL TASK MANAGEMENT</span>
        <h2>MISSION <span>REMINDERS</span></h2>
        <p>Keep track of your upcoming tasks.</p>
      </div>
      <section class="vault-upload">
        ${sectionHeader("TASK // 01", "TASK SCHEDULER", "CREATE REMINDER")}
        <form id="reminderForm" class="command-form">
          <input id="reminderTitle" placeholder="Reminder title" required>
          <textarea id="reminderDetails" placeholder="Details"></textarea>
          <label for="reminderDate">REMINDER DATE</label>
          <input id="reminderDate" type="datetime-local" required>
          <button class="command-submit">REGISTER REMINDER</button>
        </form>
      </section>
      <div class="task-grid">
        ${reminders.map(item => `
          <article class="task-tile">
            <div class="tile-top">
              <span class="tile-symbol">◷</span>
              <span class="task-status ${item.completed ? "completed" : "pending"}">
                ${item.completed ? "COMPLETED" : "PENDING"}
              </span>
            </div>
            <h3>${escapeHTML(item.title)}</h3>
            <p>${escapeHTML(item.details)}</p>
            <time>${escapeHTML(dateLabel(item.remind_at))}</time>
            <div class="file-actions">
              ${item.completed ? "" : `
                <button class="action-btn" data-complete-reminder="${item.id}">
                  COMPLETE
                </button>`}
              <button class="action-btn" data-delete-reminder="${item.id}">
                DELETE
              </button>
            </div>
          </article>
        `).join("") || emptyState("◷", "NO REMINDERS",
          "Create a reminder to see it here.")}
      </div>
    </section>`;

  $("reminderForm").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await api("/api/reminders", {
        method: "POST",
        body: JSON.stringify({
          title: $("reminderTitle").value,
          details: $("reminderDetails").value,
          remind_at: new Date($("reminderDate").value).toISOString()
        })
      });
      await renderReminders();
    } catch (error) { alert(error.message); }
  });

  pageContent.querySelectorAll("[data-complete-reminder]").forEach(button => {
    button.addEventListener("click", async () => {
      try {
        await api(`/api/reminders/${button.dataset.completeReminder}`, {
          method: "PATCH",
          body: JSON.stringify({ completed: true })
        });
        await renderReminders();
      } catch (error) { alert(error.message); }
    });
  });

  pageContent.querySelectorAll("[data-delete-reminder]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("Delete this reminder?")) return;
      try {
        await api(`/api/reminders/${button.dataset.deleteReminder}`, {
          method: "DELETE"
        });
        await renderReminders();
      } catch (error) { alert(error.message); }
    });
  });
}

// SCHEDULES

async function renderSchedules() {
  const data = await api("/api/schedules");
  const schedules = data.schedules || [];

  pageContent.innerHTML = `
    <section class="module-layout">
      <div class="module-banner">
        <span class="eyebrow">TIME AND ACTIVITY MANAGEMENT</span>
        <h2>OPERATIONS <span>SCHEDULE</span></h2>
        <p>Organize your upcoming activities.</p>
      </div>
      <section class="vault-upload">
        ${sectionHeader("SCH // 01", "SCHEDULING TERMINAL", "CREATE SCHEDULE")}
        <form id="scheduleForm" class="command-form">
          <input id="scheduleTitle" placeholder="Schedule title" required>
          <textarea id="scheduleDetails" placeholder="Details"></textarea>
          <label for="scheduleStart">START TIME</label>
          <input id="scheduleStart" type="datetime-local" required>
          <label for="scheduleEnd">END TIME</label>
          <input id="scheduleEnd" type="datetime-local">
          <button class="command-submit">REGISTER SCHEDULE</button>
        </form>
      </section>
      <div class="task-grid">
        ${schedules.map(item => `
          <article class="task-tile">
            <div class="tile-top">
              <span class="tile-symbol">◫</span>
              <span class="tile-index">SCHEDULED</span>
            </div>
            <h3>${escapeHTML(item.title)}</h3>
            <p>${escapeHTML(item.details)}</p>
            <time>START: ${escapeHTML(dateLabel(item.starts_at))}</time>
            <time>END: ${escapeHTML(item.ends_at ? dateLabel(item.ends_at) : "Not specified")}</time>
            <button class="action-btn" data-delete-schedule="${item.id}">
              DELETE SCHEDULE
            </button>
          </article>
        `).join("") || emptyState("◫", "NO SCHEDULES",
          "Create a schedule to populate this panel.")}
      </div>
    </section>`;

  $("scheduleForm").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const endValue = $("scheduleEnd").value;
      await api("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          title: $("scheduleTitle").value,
          details: $("scheduleDetails").value,
          starts_at: new Date($("scheduleStart").value).toISOString(),
          ends_at: endValue ? new Date(endValue).toISOString() : null
        })
      });
      await renderSchedules();
    } catch (error) { alert(error.message); }
  });

  pageContent.querySelectorAll("[data-delete-schedule]").forEach(button => {
    button.addEventListener("click", async () => {
      if (!confirm("Delete this schedule?")) return;
      try {
        await api(`/api/schedules/${button.dataset.deleteSchedule}`, {
          method: "DELETE"
        });
        await renderSchedules();
      } catch (error) { alert(error.message); }
    });
  });
}

// PLUGINS

async function renderPlugins() {
  const data = await api("/api/plugins");
  const plugins = data.plugins || [];

  const knownPlugins = [
    { key: "web-search", name: "WEB SEARCH", description: "Search preferences for the assistant.", icon: "⌕" },
    { key: "file-tools", name: "FILE TOOLS", description: "Personal file feature preferences.", icon: "▤" },
    { key: "code-helper", name: "CODE HELPER", description: "Programming assistance preferences.", icon: "</>" },
    { key: "study-tools", name: "STUDY TOOLS", description: "Learning feature preferences.", icon: "⌬" }
  ];

  const saved = new Map(plugins.map(p => [p.plugin_key, p]));

  pageContent.innerHTML = `
    <section class="module-layout">
      <div class="module-banner">
        <span class="eyebrow">EXTENSION MANAGEMENT</span>
        <h2>INTEGRATION <span>GRID</span></h2>
        <p>Manage your saved plugin preferences.</p>
      </div>
      <div class="plugin-grid">
        ${knownPlugins.map(plugin => {
          const current = saved.get(plugin.key);
          return `
            <article class="plugin-tile">
              <div class="plugin-icon">${plugin.icon}</div>
              <h3>${plugin.name}</h3>
              <p>${plugin.description}</p>
              <label class="plugin-toggle">
                <input type="checkbox" data-plugin="${plugin.key}"
                  ${current?.enabled ? "checked" : ""}>
                <span>${current?.enabled ? "ENABLED" : "DISABLED"}</span>
              </label>
            </article>`;
        }).join("")}
      </div>
      <p class="status-message">
        These are saved preferences, not external integrations.
      </p>
    </section>`;

  pageContent.querySelectorAll("[data-plugin]").forEach(input => {
    input.addEventListener("change", async () => {
      const label = input.parentElement.querySelector("span");
      try {
        await api(`/api/plugins/${input.dataset.plugin}`, {
          method: "PUT",
          body: JSON.stringify({ enabled: input.checked, settings: {} })
        });
        label.textContent = input.checked ? "ENABLED" : "DISABLED";
      } catch (error) {
        input.checked = !input.checked;
        label.textContent = input.checked ? "ENABLED" : "DISABLED";
        alert(error.message);
      }
    });
  });
}

// PAGE ROUTER

async function renderPage() {
  const titles = {
    projects: "COMMAND DASHBOARD",
    chats: "AI WORKSPACE",
    files: "DATA VAULT",
    library: "KNOWLEDGE CORE",
    reminders: "MISSION REMINDERS",
    schedules: "OPERATIONS SCHEDULE",
    plugins: "INTEGRATION GRID"
  };

  $("pageTitle").textContent =
    titles[state.page] || "NEBULA COMMAND CENTER";

  pageContent.innerHTML = `
    <div class="loading-panel">
      <span class="pulse-dot"></span> LOADING COMMAND INTERFACE...
    </div>`;

  try {
    switch (state.page) {
      case "projects": await renderProjects(); break;
      case "chats": await renderChats(); break;
      case "files": await renderFiles(); break;
      case "library": await renderLibrary(); break;
      case "reminders": await renderReminders(); break;
      case "schedules": await renderSchedules(); break;
      case "plugins": await renderPlugins(); break;
      default:
        state.page = "projects";
        updateNavigation();
        await renderProjects();
    }
  } catch (error) {
    pageContent.innerHTML = `
      <div class="error-panel">
        <span>⚠ SYSTEM NOTICE</span>
        <p>${escapeHTML(error.message)}</p>
      </div>`;
  }
}

// CLOCK

function updateClock() {
  const clock = $("systemClock");
  if (clock) {
    clock.textContent = new Date().toLocaleTimeString();
  }
}

updateClock();
setInterval(updateClock, 1000);

// INITIALIZATION

checkLogin();
