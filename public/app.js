
const form = document.getElementById("chat-form");
const input = document.getElementById("user-input");
const messages = document.getElementById("chat-messages");
const sendButton = document.getElementById("send-button");
const suggestions = document.getElementById("suggestions");

let isSending = false;

function scrollToBottom() {
  messages.scrollTop = messages.scrollHeight;
}

function createMessage(text, sender) {
  const message = document.createElement("div");
  message.className = `message ${sender}`;

  const content = document.createElement("div");
  content.className = "message-content";

  const author = document.createElement("span");
  author.className = "message-author";
  author.textContent = sender === "user" ? "YOU" : "NEBULA";

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";

  // Render text safely without interpreting HTML.
  bubble.textContent = text;

  if (sender === "assistant") {
    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.textContent = "✦";
    message.appendChild(avatar);
  }

  content.appendChild(author);
  content.appendChild(bubble);
  message.appendChild(content);

  messages.appendChild(message);
  scrollToBottom();

  return bubble;
}

function showTyping() {
  const typing = document.createElement("div");
  typing.className = "typing";
  typing.id = "typing-indicator";
  typing.textContent = "NEBULA is thinking...";
  messages.appendChild(typing);
  scrollToBottom();
}

function removeTyping() {
  document.getElementById("typing-indicator")?.remove();
}

async function sendMessage(text) {
  if (!text || isSending) return;

  isSending = true;
  sendButton.disabled = true;

  createMessage(text, "user");
  input.value = "";
  input.style.height = "auto";

  if (suggestions) {
    suggestions.style.display = "none";
  }

  showTyping();

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        message: text
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error || `Request failed (${response.status})`
      );
    }

    removeTyping();

    const reply =
      data.reply ??
      data.response ??
      data.message ??
      data.choices?.[0]?.message?.content;

    if (typeof reply !== "string" || !reply.trim()) {
      throw new Error("The assistant returned an empty response.");
    }

    createMessage(reply, "assistant");

  } catch (error) {
    removeTyping();

    createMessage(
      `I couldn't complete that request. ${error.message || "Please try again."}`,
      "assistant"
    );

    console.error("Chat error:", error);

  } finally {
    isSending = false;
    sendButton.disabled = false;
    input.focus();
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();

  const text = input.value.trim();

  if (text) {
    sendMessage(text);
  }
});

input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height =
    Math.min(input.scrollHeight, 180) + "px";
});

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});

suggestions?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-prompt]");

  if (button) {
    sendMessage(button.dataset.prompt);
  }
});
