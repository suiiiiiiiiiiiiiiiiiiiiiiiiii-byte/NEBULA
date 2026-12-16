require("dotenv").config();
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { pool } = require("./db");
const app = express();
app.get("/test-route", (req, res) => {
  res.send("NEBULA NEW SERVER FILE IS RUNNING");
});
const PORT = process.env.PORT || 3000;
const SESSION_DAYS = 7;
const isProduction = process.env.NODE_ENV === "production";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing from your environment.");
}

if (!process.env.GROQ_API_KEY) {
  console.warn("WARNING: GROQ_API_KEY is not configured.");
}

if (isProduction) {
  app.set("trust proxy", 1);
}

app.disable("x-powered-by");
app.use(express.json({ limit: "10mb" }));

// Basic security headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

// Cookie helpers
function getCookies(req) {
  const result = {};
  const cookieHeader = req.headers.cookie || "";

  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;

    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();

    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = "";
    }
  }

  return result;
}

function setSessionCookie(res, token) {
  const cookieParts = [
    `nebula_session=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Strict",
    `Max-Age=${SESSION_DAYS * 24 * 60 * 60}`
  ];

  if (isProduction) cookieParts.push("Secure");

  res.setHeader("Set-Cookie", cookieParts.join("; "));
}

function clearSessionCookie(res) {
  const cookieParts = [
    "nebula_session=",
    "HttpOnly",
    "Path=/",
    "SameSite=Strict",
    "Max-Age=0"
  ];

  if (isProduction) cookieParts.push("Secure");

  res.setHeader("Set-Cookie", cookieParts.join("; "));
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createToken() {
  return crypto.randomBytes(32).toString("hex");
}

// Check that browser write requests come from this site.
function checkSameOrigin(req, res, next) {
  const origin = req.headers.origin;

  if (!origin) {
    return res.status(403).json({ error: "Request origin is required." });
  }

  try {
    const originUrl = new URL(origin);

    if (originUrl.host !== req.get("host")) {
      return res.status(403).json({ error: "Invalid request origin." });
    }
  } catch {
    return res.status(403).json({ error: "Invalid request origin." });
  }

  next();
}

app.use("/api", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    return checkSameOrigin(req, res, next);
  }

  next();
});

// Authentication middleware
async function requireAuth(req, res, next) {
  let connection;

  try {
    const token = getCookies(req).nebula_session;

    if (!token || token.length > 200) {
      return res.status(401).json({ error: "Please sign in." });
    }

    connection = await pool.connect();

    const result = await connection.query(
      `SELECT users.id, users.username, sessions.id AS session_id
       FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = $1
       AND sessions.expires_at > NOW()
       LIMIT 1`,
      [hashToken(token)]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: "Session expired. Please sign in again." });
    }

    req.user = {
      id: result.rows[0].id,
      username: result.rows[0].username
    };

    req.sessionId = result.rows[0].session_id;

    next();
  } catch (error) {
    console.error("Authentication error:", error.message);
    res.status(500).json({ error: "Authentication failed." });
  } finally {
    if (connection) connection.release();
  }
}

// Health endpoint — keep this before the API 404 handler.
app.get("/api/health", (req, res) => {
  res.json({
    status: "online",
    application: "NEBULA"
  });
});

// Register
app.post("/api/auth/register", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");

  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({
      error: "Username must be 3–30 characters and use only letters, numbers, or underscores."
    });
  }

  if (password.length < 10 || password.length > 128) {
    return res.status(400).json({
      error: "Password must be between 10 and 128 characters."
    });
  }

  let connection;

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    connection = await pool.connect();

    const result = await connection.query(
      `INSERT INTO users (username, password_hash)
       VALUES ($1, $2)
       RETURNING id, username`,
      [username, passwordHash]
    );

    res.status(201).json({
      message: "Account created. Please sign in.",
      user: result.rows[0]
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "That username is already taken." });
    }

    console.error("Registration error:", error.message);
    res.status(500).json({ error: "Could not create account." });
  } finally {
    if (connection) connection.release();
  }
});

// Login
app.post("/api/auth/login", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");

  if (!username || !password || password.length > 128) {
    return res.status(400).json({ error: "Enter your username and password." });
  }

  let connection;

  try {
    connection = await pool.connect();

    const result = await connection.query(
      `SELECT id, username, password_hash
       FROM users
       WHERE username = $1
       LIMIT 1`,
      [username]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: "Invalid username or password." });
    }

    const user = result.rows[0];
    const passwordMatches = await bcrypt.compare(password, user.password_hash);

    if (!passwordMatches) {
      return res.status(401).json({ error: "Invalid username or password." });
    }

    const token = createToken();
    const tokenHash = hashToken(token);

    await connection.query(
      `DELETE FROM sessions
       WHERE user_id = $1 OR expires_at <= NOW()`,
      [user.id]
    );

    await connection.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
      [user.id, tokenHash]
    );

    setSessionCookie(res, token);

    res.json({
      message: "Signed in successfully.",
      user: {
        id: user.id,
        username: user.username
      }
    });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).json({ error: "Could not sign in." });
  } finally {
    if (connection) connection.release();
  }
});

// Current user
app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// Logout
app.post("/api/auth/logout", async (req, res) => {
  const token = getCookies(req).nebula_session;

  try {
    if (token) {
      await pool.query(
        "DELETE FROM sessions WHERE token_hash = $1",
        [hashToken(token)]
      );
    }

    clearSessionCookie(res);
    res.json({ message: "Signed out." });
  } catch (error) {
    console.error("Logout error:", error.message);
    res.status(500).json({ error: "Could not sign out." });
  }
});

// All project routes require authentication.
app.get("/api/projects", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, description, created_at
       FROM projects
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Projects error:", error.message);
    res.status(500).json({ error: "Could not load projects." });
  }
});

app.post("/api/projects", requireAuth, async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const description = String(req.body?.description || "");

  if (!name || name.length > 120 || description.length > 5000) {
    return res.status(400).json({ error: "Invalid project details." });
  }

  try {
    const result = await pool.query(
      `INSERT INTO projects (user_id, name, description)
       VALUES ($1, $2, $3)
       RETURNING id, name, description, created_at`,
      [req.user.id, name, description]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error("Create project error:", error.message);
    res.status(500).json({ error: "Could not create project." });
  }
});

app.delete("/api/projects/:id", requireAuth, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid project ID." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM projects
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, req.user.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Project not found." });
    }

    res.json({ message: "Project deleted." });
  } catch (error) {
    console.error("Delete project error:", error.message);
    res.status(500).json({ error: "Could not delete project." });
  }
});

// Chats
app.get("/api/chats", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, project_id, title, created_at, updated_at
       FROM chats
       WHERE user_id = $1
       ORDER BY updated_at DESC`,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Chats error:", error.message);
    res.status(500).json({ error: "Could not load chats." });
  }
});

app.post("/api/chats", requireAuth, async (req, res) => {
  const title = String(req.body?.title || "New Chat").trim().slice(0, 200);
  const projectId = req.body?.project_id || null;

  try {
    if (projectId !== null) {
      const project = await pool.query(
        "SELECT id FROM projects WHERE id = $1 AND user_id = $2",
        [projectId, req.user.id]
      );

      if (project.rowCount === 0) {
        return res.status(404).json({ error: "Project not found." });
      }
    }

    const result = await pool.query(
      `INSERT INTO chats (user_id, project_id, title)
       VALUES ($1, $2, $3)
       RETURNING id, project_id, title, created_at, updated_at`,
      [req.user.id, projectId, title || "New Chat"]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error("Create chat error:", error.message);
    res.status(500).json({ error: "Could not create chat." });
  }
});

app.get("/api/chats/:id/messages", requireAuth, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid chat ID." });
  }

  try {
    const chat = await pool.query(
      "SELECT id FROM chats WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );

    if (chat.rowCount === 0) {
      return res.status(404).json({ error: "Chat not found." });
    }

    const result = await pool.query(
      `SELECT id, role, content, created_at
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at ASC`,
      [req.params.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Messages error:", error.message);
    res.status(500).json({ error: "Could not load messages." });
  }
});

app.delete("/api/chats/:id", requireAuth, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid chat ID." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM chats
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, req.user.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Chat not found." });
    }

    res.json({ message: "Chat deleted." });
  } catch (error) {
    console.error("Delete chat error:", error.message);
    res.status(500).json({ error: "Could not delete chat." });
  }
});

// AI chat
app.post("/api/chat", requireAuth, async (req, res) => {
  const message = String(req.body?.message || "").trim();
  const chatId = req.body?.chatId;

  if (!message || message.length > 12000) {
    return res.status(400).json({ error: "Message must be between 1 and 12,000 characters." });
  }

  if (!chatId || !/^\d+$/.test(String(chatId))) {
    return res.status(400).json({ error: "A valid chat ID is required." });
  }

  if (!process.env.GROQ_API_KEY) {
    return res.status(503).json({ error: "AI service is not configured." });
  }

  let connection;

  try {
    connection = await pool.connect();

    const chat = await connection.query(
      "SELECT id FROM chats WHERE id = $1 AND user_id = $2",
      [chatId, req.user.id]
    );

    if (chat.rowCount === 0) {
      return res.status(404).json({ error: "Chat not found." });
    }

    const history = await connection.query(
      `SELECT role, content
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at ASC
       LIMIT 30`,
      [chatId]
    );

    const messages = [
      {
        role: "system",
        content: "You are NEBULA, a helpful and clear AI assistant."
      },
      ...history.rows
        .filter(item => ["user", "assistant"].includes(item.role))
        .map(item => ({ role: item.role, content: item.content })),
      { role: "user", content: message }
    ];

    const groqResponse = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
          messages,
          temperature: 0.7,
          max_tokens: 2048
        }),
        signal: AbortSignal.timeout(60000)
      }
    );

    const data = await groqResponse.json();

    if (!groqResponse.ok) {
      console.error("Groq API error:", data?.error?.message || groqResponse.status);
      return res.status(502).json({ error: "The AI service could not complete your request." });
    }

    const reply = data?.choices?.[0]?.message?.content;

    if (!reply || typeof reply !== "string") {
      return res.status(502).json({ error: "The AI service returned an empty response." });
    }

    await connection.query(
      `INSERT INTO messages (chat_id, role, content)
       VALUES ($1, 'user', $2), ($1, 'assistant', $3)`,
      [chatId, message, reply]
    );

    await connection.query(
      "UPDATE chats SET updated_at = NOW() WHERE id = $1 AND user_id = $2",
      [chatId, req.user.id]
    );

    res.json({ reply });
  } catch (error) {
    console.error("AI chat error:", error.message);
    res.status(500).json({ error: "Something went wrong while generating a reply." });
  } finally {
    if (connection) connection.release();
  }
});

// Library
app.get("/api/library", requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, file_type, created_at
       FROM library
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Library error:", error.message);
    res.status(500).json({ error: "Could not load library." });
  }
});

app.post("/api/library", requireAuth, async (req, res) => {
  const name = String(req.body?.name || "").trim();
  const fileType = String(req.body?.file_type || "text/plain").slice(0, 100);
  const fileData = String(req.body?.file_data || "");

  if (!name || name.length > 255 || fileData.length > 5_000_000) {
    return res.status(400).json({ error: "Invalid library item or file too large." });
  }

  try {
    const result = await pool.query(
      `INSERT INTO library (user_id, name, file_type, file_data)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, file_type, created_at`,
      [req.user.id, name, fileType, fileData]
    );

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error("Library upload error:", error.message);
    res.status(500).json({ error: "Could not save library item." });
  }
});

app.delete("/api/library/:id", requireAuth, async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid library item ID." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM library
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, req.user.id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Library item not found." });
    }

    res.json({ message: "Library item deleted." });
  } catch (error) {
    console.error("Library delete error:", error.message);
    res.status(500).json({ error: "Could not delete library item." });
  }
});

// Serve frontend files
app.use(express.static(path.join(__dirname, "public")));

// Frontend fallback for non-API GET routes
app.use((req, res, next) => {
  if (req.method !== "GET" || req.path.startsWith("/api/")) {
    return next();
  }

  res.sendFile(path.join(__dirname, "public", "index.html"), error => {
    if (error) next(error);
  });
});

// API 404 handler — keep this after every API route.
app.use("/api", (req, res) => {
  res.status(404).json({ error: "API endpoint not found" });
});

// General error handler
app.use((error, req, res, next) => {
  console.error("Server error:", error.message);

  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
    return res.status(400).json({ error: "Invalid JSON request." });
  }

  res.status(500).json({ error: "Internal server error." });
});

// Start server
app.listen(PORT, () => {
  console.log(`NEBULA server running on port ${PORT}`);
});
