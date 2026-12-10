
require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const { pool } = require("./db");

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GROQ_API_KEY;
const MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;

    req.on("data", chunk => {
      size += chunk.length;

      if (size > 1000000) {
        reject(new Error("Request too large."));
        req.destroy();
        return;
      }

      body += chunk;
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid JSON."));
      }
    });

    req.on("error", reject);
  });
}

function validId(value) {
  return /^\d+$/.test(String(value));
}

// GROQ CHAT
async function handleChat(req, res) {
  if (!API_KEY) {
    return sendJson(res, 503, {
      error: "AI service is not configured."
    });
  }

  let data;

  try {
    data = await readBody(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }

  const message =
    typeof data.message === "string" ? data.message.trim() : "";

  if (!message || message.length > 12000) {
    return sendJson(res, 400, {
      error: "Enter a message under 12,000 characters."
    });
  }

  try {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            {
              role: "system",
              content: "You are NEBULA, a helpful, clear and friendly AI assistant."
            },
            {
              role: "user",
              content: message
            }
          ],
          temperature: 0.7,
          max_completion_tokens: 2048
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("Groq error:", response.status);
      return sendJson(res, 502, {
        error: "The AI service could not complete your request."
      });
    }

    const reply = result.choices?.[0]?.message?.content;

    if (!reply) {
      return sendJson(res, 502, {
        error: "The AI returned an empty response."
      });
    }

    return sendJson(res, 200, { reply });

  } catch (error) {
    console.error("Chat error:", error.message);
    return sendJson(res, 502, {
      error: "Could not connect to the AI service."
    });
  }
}

// CREATE PROJECT
async function createProject(req, res) {
  try {
    const data = await readBody(req);
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const description =
      typeof data.description === "string" ? data.description.trim() : "";

    if (!name || name.length > 120) {
      return sendJson(res, 400, {
        error: "Project name must be between 1 and 120 characters."
      });
    }

    const result = await pool.query(
      `INSERT INTO projects (name, description)
       VALUES ($1, $2)
       RETURNING *`,
      [name, description]
    );

    return sendJson(res, 201, { project: result.rows[0] });
  } catch (error) {
    console.error("Create project error:", error.message);
    return sendJson(res, 500, { error: "Could not create project." });
  }
}

// LIST PROJECTS
async function listProjects(res) {
  try {
    const result = await pool.query(
      "SELECT * FROM projects ORDER BY created_at DESC"
    );

    return sendJson(res, 200, { projects: result.rows });
  } catch (error) {
    console.error("List projects error:", error.message);
    return sendJson(res, 500, { error: "Could not load projects." });
  }
}

// UPDATE PROJECT
async function updateProject(req, res, id) {
  if (!validId(id)) {
    return sendJson(res, 400, { error: "Invalid project ID." });
  }

  try {
    const data = await readBody(req);
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const description =
      typeof data.description === "string" ? data.description.trim() : "";

    if (!name || name.length > 120) {
      return sendJson(res, 400, { error: "Invalid project name." });
    }

    const result = await pool.query(
      `UPDATE projects
       SET name = $1, description = $2
       WHERE id = $3
       RETURNING *`,
      [name, description, id]
    );

    if (!result.rowCount) {
      return sendJson(res, 404, { error: "Project not found." });
    }

    return sendJson(res, 200, { project: result.rows[0] });
  } catch (error) {
    console.error("Update project error:", error.message);
    return sendJson(res, 500, { error: "Could not update project." });
  }
}

// DELETE PROJECT
async function deleteProject(res, id) {
  if (!validId(id)) {
    return sendJson(res, 400, { error: "Invalid project ID." });
  }

  try {
    const result = await pool.query(
      "DELETE FROM projects WHERE id = $1 RETURNING id",
      [id]
    );

    if (!result.rowCount) {
      return sendJson(res, 404, { error: "Project not found." });
    }

    return sendJson(res, 200, { success: true });
  } catch (error) {
    console.error("Delete project error:", error.message);
    return sendJson(res, 500, { error: "Could not delete project." });
  }
}

// CREATE SAVED CHAT
async function createChat(req, res) {
  try {
    const data = await readBody(req);
    const title =
      typeof data.title === "string" ? data.title.trim() : "New Chat";

    const projectId = data.projectId || null;

    if (title.length > 200) {
      return sendJson(res, 400, { error: "Chat title is too long." });
    }

    if (projectId !== null && !validId(projectId)) {
      return sendJson(res, 400, { error: "Invalid project ID." });
    }

    const result = await pool.query(
      `INSERT INTO chats (title, project_id)
       VALUES ($1, $2)
       RETURNING *`,
      [title || "New Chat", projectId]
    );

    return sendJson(res, 201, { chat: result.rows[0] });
  } catch (error) {
    console.error("Create chat error:", error.message);
    return sendJson(res, 500, { error: "Could not create chat." });
  }
}

// LIST SAVED CHATS
async function listChats(res) {
  try {
    const result = await pool.query(
      "SELECT * FROM chats ORDER BY updated_at DESC"
    );

    return sendJson(res, 200, { chats: result.rows });
  } catch (error) {
    console.error("List chats error:", error.message);
    return sendJson(res, 500, { error: "Could not load chats." });
  }
}

// SAVE A MESSAGE
async function saveMessage(req, res, chatId) {
  if (!validId(chatId)) {
    return sendJson(res, 400, { error: "Invalid chat ID." });
  }

  try {
    const data = await readBody(req);
    const role = data.role;
    const content =
      typeof data.content === "string" ? data.content.trim() : "";

    if (!["user", "assistant"].includes(role)) {
      return sendJson(res, 400, { error: "Invalid message role." });
    }

    if (!content || content.length > 12000) {
      return sendJson(res, 400, { error: "Invalid message content." });
    }

    const result = await pool.query(
      `INSERT INTO messages (chat_id, role, content)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [chatId, role, content]
    );

    await pool.query(
      "UPDATE chats SET updated_at = NOW() WHERE id = $1",
      [chatId]
    );

    return sendJson(res, 201, { message: result.rows[0] });
  } catch (error) {
    console.error("Save message error:", error.message);
    return sendJson(res, 500, { error: "Could not save message." });
  }
}

// LOAD CHAT MESSAGES
async function listMessages(res, chatId) {
  if (!validId(chatId)) {
    return sendJson(res, 400, { error: "Invalid chat ID." });
  }

  try {
    const result = await pool.query(
      `SELECT * FROM messages
       WHERE chat_id = $1
       ORDER BY created_at ASC`,
      [chatId]
    );

    return sendJson(res, 200, { messages: result.rows });
  } catch (error) {
    console.error("Load messages error:", error.message);
    return sendJson(res, 500, { error: "Could not load messages." });
  }
}

// STATIC FILES
function serveStatic(req, res) {
  let pathname;

  try {
    pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname
    );
  } catch {
    res.writeHead(400);
    return res.end("Bad request.");
  }

  const requestedPath =
    pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");

  const filePath = path.resolve(PUBLIC_DIR, requestedPath);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden.");
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404);
      return res.end("Page not found.");
    }

    res.writeHead(200, {
      "Content-Type":
        MIME_TYPES[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream"
    });

    res.end(content);
  });
}

// ROUTER
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const pathname = url.pathname;

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      status: "ok",
      aiConfigured: Boolean(API_KEY)
    });
  }

  if (req.method === "POST" && pathname === "/api/chat") {
    return handleChat(req, res);
  }

  if (pathname === "/api/projects" && req.method === "GET") {
    return listProjects(res);
  }

  if (pathname === "/api/projects" && req.method === "POST") {
    return createProject(req, res);
  }

  const projectMatch = pathname.match(/^\/api\/projects\/(\d+)$/);

  if (projectMatch && req.method === "PUT") {
    return updateProject(req, res, projectMatch[1]);
  }

  if (projectMatch && req.method === "DELETE") {
    return deleteProject(res, projectMatch[1]);
  }

  if (pathname === "/api/chats" && req.method === "GET") {
    return listChats(res);
  }

  if (pathname === "/api/chats" && req.method === "POST") {
    return createChat(req, res);
  }

  const messagesMatch = pathname.match(/^\/api\/chats\/(\d+)\/messages$/);

  if (messagesMatch && req.method === "GET") {
    return listMessages(res, messagesMatch[1]);
  }

  if (messagesMatch && req.method === "POST") {
    return saveMessage(req, res, messagesMatch[1]);
  }

  if (req.method === "GET" && !pathname.startsWith("/api/")) {
    return serveStatic(req, res);
  }

  return sendJson(res, 404, { error: "Route not found." });
});

server.listen(PORT, () => {
  console.log(`NEBULA running on port ${PORT}`);
  console.log(`Groq API key loaded: ${Boolean(API_KEY)}`);
});
