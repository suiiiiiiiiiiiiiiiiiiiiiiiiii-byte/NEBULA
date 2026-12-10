
const $ = id => document.getElementById(id);

const messages = $("messages");
const input = $("messageInput");
const form = $("chatForm");
const chatList = $("chatList");
const welcome = $("welcomeScreen");
const imageInput = $("imageInput");
const preview = $("uploadPreview");

let currentChat = null;
let selectedImages = [];

async function api(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function textMessage(role, text) {
  welcome.hidden = true;
  const article = document.createElement("article");
  article.className = `message ${role}`;
  const heading = document.createElement("strong");
  heading.textContent = role === "user" ? "YOU" : "NEBULA";
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  article.append(heading, paragraph);
  messages.appendChild(article);
  messages.scrollTop = messages.scrollHeight;
  return article;
}

function showGallery(items) {
  const article = textMessage("assistant", "Visual examples");

  const gallery = document.createElement("div");
  gallery.className = "gallery";

  items.forEach(item => {
    const card = document.createElement("a");
    card.href = item.source || item.url;
    card.target = "_blank";
    card.rel = "noopener noreferrer";

    const image = document.createElement("img");
    image.src = item.url;
    image.alt = item.title || "Image";
    image.loading = "lazy";
    image.onerror = () => card.remove();

    const caption = document.createElement("span");
    caption.textContent = item.title || "View image";

    card.append(image, caption);
    gallery.appendChild(card);
  });

  article.appendChild(gallery);
}

async function loadChats() {
  const chats = await api("/api/chats");
  chatList.replaceChildren();

  chats.forEach(chat => {
    const button = document.createElement("button");
    button.textContent = chat.title;
    button.onclick = () => openChat(chat.id);
    chatList.appendChild(button);
  });
}

async function openChat(id) {
  currentChat = id;
  messages.replaceChildren();
  const saved = await api(`/api/chats/${id}/messages`);
  saved.forEach(m => textMessage(m.role, m.content));
}

async function saveMessage(role, content) {
  if (!currentChat) return;
  await api(`/api/chats/${currentChat}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role, content })
  });
}

$("newChat").onclick = async () => {
  const chat = await api("/api/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "New Chat" })
  });

  currentChat = chat.id;
  messages.replaceChildren();
  messages.appendChild(welcome);
  welcome.hidden = false;
  await loadChats();
};

$("attachButton").onclick = () => imageInput.click();

imageInput.onchange = () => {
  [...imageInput.files].forEach(file => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return;
    if (file.size > 4 * 1024 * 1024 || selectedImages.length >= 3) return;
    selectedImages.push(file);
  });

  preview.replaceChildren();
  selectedImages.forEach(file => {
    const image = document.createElement("img");
    image.src = URL.createObjectURL(file);
    image.className = "preview-image";
    preview.appendChild(image);
  });

  imageInput.value = "";
};

function isVisual(text) {
  return /\b(show|find|display|pictures|photos|images|visual examples)\b/i.test(text);
}

form.onsubmit = async event => {
  event.preventDefault();

  const message = input.value.trim();
  if (!message && !selectedImages.length) return;

  try {
    if (!currentChat) {
      const chat = await api("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: (message || "Image chat").slice(0, 50) })
      });
      currentChat = chat.id;
      await loadChats();
    }

    textMessage("user", message || "Uploaded pictures");
    await saveMessage("user", message || "[Image attachment]");

    selectedImages.forEach(file => {
      const image = document.createElement("img");
      image.className = "uploaded-image";
      image.src = URL.createObjectURL(file);
      image.alt = file.name;
      messages.lastElementChild.appendChild(image);
    });

    selectedImages = [];
    preview.replaceChildren();
    input.value = "";

    if (message && isVisual(message)) {
      textMessage("assistant", "Searching for pictures...");
      const query = message.replace(/\b(show|find|display|pictures|photos|images|visual examples|of|me|please)\b/gi, "").trim();
      const data = await api(`/api/images?q=${encodeURIComponent(query || message)}`);
      messages.lastElementChild.remove();

      if (data.images.length) {
        showGallery(data.images);
        await saveMessage("assistant", `Found ${data.images.length} images.`);
      } else {
        textMessage("assistant", "No matching images found.");
      }
      return;
    }

    if (selectedImages.length) {
      textMessage("assistant", "Picture analysis is not configured yet.");
      return;
    }

    if (!message) return;

    const data = await api("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message })
    });

    textMessage("assistant", data.reply);
    await saveMessage("assistant", data.reply);
  } catch (error) {
    textMessage("assistant", error.message);
  }
};

function switchPage(name) {
  ["chat", "projects", "library", "settings"].forEach(page => {
    $(`${page}Page`).hidden = page !== name;
  });
  $("pageTitle").textContent = name[0].toUpperCase() + name.slice(1);
  if (name === "projects") loadProjects();
  if (name === "library") loadLibrary();
}

document.querySelectorAll("[data-page]").forEach(button => {
  button.onclick = () => switchPage(button.dataset.page);
});

async function loadProjects() {
  const list = $("projectList");
  list.replaceChildren();
  const projects = await api("/api/projects");
  projects.forEach(project => {
    const item = document.createElement("p");
    item.textContent = project.name;
    list.appendChild(item);
  });
}

$("projectForm").onsubmit = async event => {
  event.preventDefault();
  await api("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: $("projectName").value })
  });
  $("projectName").value = "";
  await loadProjects();
};

async function loadLibrary() {
  const list = $("libraryList");
  list.textContent = "No files have been saved yet.";
  const files = await api("/api/library");
  if (files.length) {
    list.replaceChildren();
    files.forEach(file => {
      const item = document.createElement("p");
      item.textContent = `${file.name} (${file.file_type || "file"})`;
      list.appendChild(item);
    });
  }
}

loadChats().catch(console.error);
