
console.log("NEBULA frontend loaded");

const API = {
  chat: "/api/chat",
  chats: "/api/chats"
};

const input = document.getElementById("messageInput");
const sendButton = document.getElementById("sendButton");
const chatForm = document.getElementById("chatForm");
const messages = document.getElementById("messages");
const chatList = document.getElementById("chatList");
const welcomeScreen = document.getElementById("welcomeScreen");
const newChatButton = document.getElementById("newChat");

let currentChatId = null;
let isSending = false;

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || data.message || `HTTP ${response.status}`);
  }

  return data;
}

function displayMessage(role, content) {
  const row = document.createElement("div");
  row.className = `message ${role}-message`;

  const bubble = document.createElement("div");
  bubble.className = "message-content";
  bubble.textContent = content;

  row.appendChild(bubble);
  messages.appendChild(row);
  messages.scrollTop = messages.scrollHeight;

  return row;
}

async function createChat(title) {
  const data = await request(API.chats, {
    method: "POST",
    body: JSON.stringify({
      title: title.slice(0, 45) || "New Chat"
    })
  });

  const chat = data.chat || data;

  if (!chat.id) {
    throw new Error("The server did not return a chat ID.");
  }

  currentChatId = chat.id;
  return chat.id;
}

async function saveMessage(role, content) {
  return request(`${API.chats}/${currentChatId}/messages`, {
    method: "POST",
    body: JSON.stringify({ role, content })
  });
}

async function sendMessage(text) {
  const message = String(text || "").trim();

  if (!message || isSending) return;

  isSending = true;
  input.disabled = true;
  sendButton.disabled = true;

  welcomeScreen.hidden = true;
  displayMessage("user", message);
  input.value = "";

  const typing = displayMessage("assistant", "NEBULA is thinking...");

  try {
    if (!currentChatId) {
      await createChat(message);
    }

    await saveMessage("user", message);

    const result = await request(API.chat, {
      method: "POST",
      body: JSON.stringify({ message })
    });

    const reply = result.reply || result.response;

    if (!reply) {
      throw new Error("The AI returned no reply.");
    }

    typing.remove();
    displayMessage("assistant", reply);

    await saveMessage("assistant", reply);
    await loadChatList();

  } catch (error) {
    typing.remove();
    displayMessage("assistant", `Error: ${error.message}`);
    console.error("NEBULA error:", error);

  } finally {
    isSending = false;
    input.disabled = false;
    sendButton.disabled = false;
    input.focus();
  }
}

async function loadChatList() {
  const data = await request(API.chats);
  const chats = Array.isArray(data) ? data : data.chats || [];

  chatList.replaceChildren();

  chats.forEach(chat => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-item";
    button.textContent = chat.title || "New Chat";

    button.addEventListener("click", () => loadChat(chat.id));

    chatList.appendChild(button);
  });
}

async function loadChat(id) {
  currentChatId = id;
  messages.replaceChildren();
  welcomeScreen.hidden = true;

  try {
    const data = await request(`${API.chats}/${id}/messages`);
    const history = Array.isArray(data) ? data : data.messages || [];

    history.forEach(item => {
      displayMessage(item.role, item.content);
    });

  } catch (error) {
    displayMessage("assistant", `Couldn't load chat: ${error.message}`);
  }
}

function startNewChat() {
  currentChatId = null;
  messages.replaceChildren();
  welcomeScreen.hidden = false;
  input.focus();
}

chatForm.addEventListener("submit", event => {
  event.preventDefault();
  sendMessage(input.value);
});

newChatButton.addEventListener("click", startNewChat);

document.querySelectorAll("[data-prompt]").forEach(button => {
  button.addEventListener("click", () => {
    sendMessage(button.dataset.prompt);
  });
});

async function initialize() {
  try {
    await loadChatList();
  } catch (error) {
    console.error("Could not load saved chats:", error);
  }
}

initialize();
