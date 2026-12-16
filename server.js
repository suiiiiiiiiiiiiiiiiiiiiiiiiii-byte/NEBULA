
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const { pool } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

const SESSION_COOKIE = "nebula_session";
const SESSION_DAYS = 7;
const MAX_FILE_SIZE = 10 * 1024 * 1024;

app.disable("x-powered-by");

app.use(helmet({
  contentSecurityPolicy: false
}));

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    return next();
  }

  const origin = req.get("origin");

  if (!origin) return next();

  try {
    const originHost = new URL(origin).host;
    if (originHost !== req.get("host")) {
      return res.status(403).json({ error: "Invalid request origin." });
    }
  } catch {
    return res.status(403).json({ error: "Invalid request origin." });
  }

  next();
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Try again later." }
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Please slow down and try again shortly." }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE }
});

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function createToken() {
  return crypto.randomBytes(32).toString("hex");
}

function setSessionCookie(res, token) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/"
  });
}

async function requireAuth(req, res, next) {
  try {
    const token = req.cookies[SESSION_COOKIE];

    if (!token) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const result = await pool.query(
      `SELECT u.id, u.username
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
       LIMIT 1`,
      [hashToken(token)]
    );

    if (!result.rows.length) {
      clearSessionCookie(res);
      return res.status(401).json({ error: "Session expired." });
    }

    req.user = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function requireFields(body, fields) {
  return fields.every(field =>
    typeof body[field] === "string" && body[field].trim()
  );
}

async function verifyProject(projectId, userId) {
  const result = await pool.query(
    `SELECT id FROM projects
     WHERE id = $1 AND user_id = $2`,
    [projectId, userId]
  );
  return result.rows.length > 0;
}

async function verifyChat(chatId, userId) {
  const result = await pool.query(
    `SELECT c.id
     FROM chats c
     JOIN projects p ON p.id = c.project_id
     WHERE c.id = $1
       AND p.user_id = $2
       AND (c.user_id = $2 OR c.user_id IS NULL)`,
    [chatId, userId]
  );
  return result.rows.length > 0;
}

// HEALTH

app.get("/api/health", asyncRoute(async (req, res) => {
  await pool.query("SELECT 1");
  res.json({ status: "online", service: "NEBULA" });
}));

// AUTHENTICATION

app.post("/api/register", authLimiter, asyncRoute(async (req, res) => {
  const { username, password } = req.body;

  if (!requireFields(req.body, ["username", "password"])) {
    return res.status(400).json({ error: "Username and password are required." });
  }

  if (username.trim().length < 3 || username.trim().length > 40) {
    return res.status(400).json({ error: "Username must be 3–40 characters." });
  }

  if (password.length < 8 || password.length > 128) {
    return res.status(400).json({ error: "Password must be 8–128 characters." });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  let user;

  try {
    const result = await pool.query(
      `INSERT INTO users (username, password_hash)
       VALUES ($1, $2)
       RETURNING id, username`,
      [username.trim(), passwordHash]
    );
    user = result.rows[0];
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "That username is already registered." });
    }
    throw error;
  }

  const token = createToken();

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, created_at)
     VALUES ($1, $2, NOW() + INTERVAL '7 days', NOW())`,
    [user.id, hashToken(token)]
  );

  setSessionCookie(res, token);
  res.status(201).json({ user });
}));

app.post("/api/login", authLimiter, asyncRoute(async (req, res) => {
  const { username, password } = req.body;

  if (!requireFields(req.body, ["username", "password"])) {
    return res.status(400).json({ error: "Username and password are required." });
  }

  const result = await pool.query(
    `SELECT id, username, password_hash
     FROM users WHERE username = $1`,
    [username.trim()]
  );

  if (!result.rows.length) {
    return res.status(401).json({ error: "Invalid username or password." });
  }

  const user = result.rows[0];
  const valid = await bcrypt.compare(password, user.password_hash);

  if (!valid) {
    return res.status(401).json({ error: "Invalid username or password." });
  }

  const token = createToken();

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, created_at)
     VALUES ($1, $2, NOW() + INTERVAL '7 days', NOW())`,
    [user.id, hashToken(token)]
  );

  setSessionCookie(res, token);
  res.json({ user: { id: user.id, username: user.username } });
}));

app.post("/api/logout", asyncRoute(async (req, res) => {
  const token = req.cookies[SESSION_COOKIE];

  if (token) {
    await pool.query(
      "DELETE FROM sessions WHERE token_hash = $1",
      [hashToken(token)]
    );
  }

  clearSessionCookie(res);
  res.json({ success: true });
}));

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// PROJECTS

app.get("/api/projects", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT id, name, description, created_at
     FROM projects
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({ projects: result.rows });
}));

app.post("/api/projects", requireAuth, asyncRoute(async (req, res) => {
  if (!requireFields(req.body, ["name"])) {
    return res.status(400).json({ error: "Project name is required." });
  }

  const result = await pool.query(
    `INSERT INTO projects (name, description, user_id, created_at)
     VALUES ($1, $2, $3, NOW())
     RETURNING *`,
    [
      req.body.name.trim(),
      req.body.description || "",
      req.user.id
    ]
  );

  res.status(201).json({ project: result.rows[0] });
}));

app.put("/api/projects/:id", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `UPDATE projects
     SET name = COALESCE($1, name),
         description = COALESCE($2, description)
     WHERE id = $3 AND user_id = $4
     RETURNING *`,
    [
      req.body.name || null,
      req.body.description ?? null,
      req.params.id,
      req.user.id
    ]
  );

  if (!result.rows.length) {
    return res.status(404).json({ error: "Project not found." });
  }

  res.json({ project: result.rows[0] });
}));

app.delete("/api/projects/:id", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    "DELETE FROM projects WHERE id = $1 AND user_id = $2 RETURNING id",
    [req.params.id, req.user.id]
  );

  if (!result.rows.length) {
    return res.status(404).json({ error: "Project not found." });
  }

  res.json({ success: true });
}));

// CHATS

app.get("/api/projects/:projectId/chats", requireAuth,
  asyncRoute(async (req, res) => {
    if (!await verifyProject(req.params.projectId, req.user.id)) {
      return res.status(404).json({ error: "Project not found." });
    }

    const result = await pool.query(
      `SELECT id, project_id, title, created_at, updated_at
       FROM chats
       WHERE project_id = $1
         AND (user_id = $2 OR user_id IS NULL)
       ORDER BY updated_at DESC NULLS LAST`,
      [req.params.projectId, req.user.id]
    );

    res.json({ chats: result.rows });
  })
);

app.post("/api/projects/:projectId/chats", requireAuth,
  asyncRoute(async (req, res) => {
    if (!await verifyProject(req.params.projectId, req.user.id)) {
      return res.status(404).json({ error: "Project not found." });
    }

    const title = typeof req.body.title === "string" && req.body.title.trim()
      ? req.body.title.trim()
      : "New Chat";

    const result = await pool.query(
      `INSERT INTO chats (project_id, title, user_id, created_at, updated_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       RETURNING *`,
      [req.params.projectId, title, req.user.id]
    );

    res.status(201).json({ chat: result.rows[0] });
  })
);

app.get("/api/chats/:chatId/messages", requireAuth,
  asyncRoute(async (req, res) => {
    if (!await verifyChat(req.params.chatId, req.user.id)) {
      return res.status(404).json({ error: "Chat not found." });
    }

    const result = await pool.query(
      `SELECT id, chat_id, role, content, created_at
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at ASC`,
      [req.params.chatId]
    );

    res.json({ messages: result.rows });
  })
);

app.post("/api/chats/:chatId/messages", requireAuth,
  asyncRoute(async (req, res) => {
    if (!await verifyChat(req.params.chatId, req.user.id)) {
      return res.status(404).json({ error: "Chat not found." });
    }

    const { role, content } = req.body;

    if (!["user", "assistant"].includes(role) ||
        typeof content !== "string" ||
        !content.trim() ||
        content.length > 50000) {
      return res.status(400).json({ error: "Invalid message." });
    }

    const result = await pool.query(
      `INSERT INTO messages (chat_id, role, content, created_at)
       VALUES ($1, $2, $3, NOW())
       RETURNING *`,
      [req.params.chatId, role, content]
    );

    await pool.query(
      "UPDATE chats SET updated_at = NOW() WHERE id = $1",
      [req.params.chatId]
    );

    res.status(201).json({ message: result.rows[0] });
  })
);

// GROQ AI

app.post("/api/chat", requireAuth, chatLimiter,
  asyncRoute(async (req, res) => {
    const { chatId, message } = req.body;

    if (!chatId || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({ error: "Chat and message are required." });
    }

    if (message.length > 12000) {
      return res.status(400).json({ error: "Message is too long." });
    }

    if (!await verifyChat(chatId, req.user.id)) {
      return res.status(404).json({ error: "Chat not found." });
    }

    if (!process.env.GROQ_API_KEY) {
      return res.status(503).json({ error: "AI service is not configured." });
    }

    const history = await pool.query(
      `SELECT role, content
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at DESC
       LIMIT 20`,
      [chatId]
    );

    const messages = history.rows.reverse().map(item => ({
      role: item.role,
      content: item.content
    }));

    if (!messages.length || messages[messages.length - 1].content !== message) {
      messages.push({ role: "user", content: message });
    }

    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
          messages: [
            {
              role: "system",
              content: "You are NEBULA, a helpful AI assistant. Give clear, accurate, useful responses."
            },
            ...messages
          ],
          temperature: 0.7,
          max_tokens: 2048
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error("Groq API error:", data.error?.message || response.status);
      return res.status(502).json({ error: "The AI service could not complete your request." });
    }

    const reply = data.choices?.[0]?.message?.content;

    if (!reply) {
      return res.status(502).json({ error: "The AI service returned an empty response." });
    }

    res.json({ reply });
  })
);

// FILES

app.get("/api/files", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT id, original_name, mime_type, size_bytes, created_at
     FROM files WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({ files: result.rows });
}));

app.post("/api/files", requireAuth, upload.single("file"),
  asyncRoute(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Select a file to upload." });
    }

    const result = await pool.query(
      `INSERT INTO files
       (user_id, original_name, mime_type, file_data, size_bytes, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       RETURNING id, original_name, mime_type, size_bytes, created_at`,
      [
        req.user.id,
        path.basename(req.file.originalname).slice(0, 255),
        req.file.mimetype,
        req.file.buffer,
        req.file.size
      ]
    );

    res.status(201).json({ file: result.rows[0] });
  })
);

app.get("/api/files/:id/download", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      `SELECT original_name, mime_type, file_data
       FROM files WHERE id = $1 AND user_id = $2`,
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "File not found." });
    }

    const file = result.rows[0];

    res.setHeader("Content-Type", file.mime_type || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(file.original_name)}`
    );

    res.send(file.file_data);
  })
);

app.delete("/api/files/:id", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      "DELETE FROM files WHERE id = $1 AND user_id = $2 RETURNING id",
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "File not found." });
    }

    res.json({ success: true });
  })
);

// LIBRARY

app.get("/api/library", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT id, name, file_type, file_data, created_at
     FROM library WHERE user_id = $1
     ORDER BY created_at DESC`,
    [req.user.id]
  );

  res.json({ items: result.rows });
}));

app.post("/api/library", requireAuth, asyncRoute(async (req, res) => {
  const { name, file_type, file_data } = req.body;

  if (!requireFields(req.body, ["name"])) {
    return res.status(400).json({ error: "Entry name is required." });
  }

  const result = await pool.query(
    `INSERT INTO library
     (name, file_type, file_data, user_id, created_at)
     VALUES ($1, $2, $3, $4, NOW())
     RETURNING *`,
    [
      name.trim(),
      file_type || "text",
      file_data || "",
      req.user.id
    ]
  );

  res.status(201).json({ item: result.rows[0] });
}));

app.delete("/api/library/:id", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      "DELETE FROM library WHERE id = $1 AND user_id = $2 RETURNING id",
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Entry not found." });
    }

    res.json({ success: true });
  })
);

// REMINDERS

app.get("/api/reminders", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT * FROM reminders
     WHERE user_id = $1
     ORDER BY remind_at ASC`,
    [req.user.id]
  );

  res.json({ reminders: result.rows });
}));

app.post("/api/reminders", requireAuth, asyncRoute(async (req, res) => {
  const { title, details, remind_at } = req.body;

  if (!requireFields(req.body, ["title", "remind_at"]) ||
      Number.isNaN(Date.parse(remind_at))) {
    return res.status(400).json({ error: "A valid title and reminder date are required." });
  }

  const result = await pool.query(
    `INSERT INTO reminders
     (user_id, title, details, remind_at, completed, created_at)
     VALUES ($1, $2, $3, $4, FALSE, NOW())
     RETURNING *`,
    [req.user.id, title.trim(), details || "", remind_at]
  );

  res.status(201).json({ reminder: result.rows[0] });
}));

app.patch("/api/reminders/:id", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      `UPDATE reminders
       SET completed = $1
       WHERE id = $2 AND user_id = $3
       RETURNING *`,
      [Boolean(req.body.completed), req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Reminder not found." });
    }

    res.json({ reminder: result.rows[0] });
  })
);

app.delete("/api/reminders/:id", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      "DELETE FROM reminders WHERE id = $1 AND user_id = $2 RETURNING id",
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Reminder not found." });
    }

    res.json({ success: true });
  })
);

// SCHEDULES

app.get("/api/schedules", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT * FROM schedules
     WHERE user_id = $1
     ORDER BY starts_at ASC`,
    [req.user.id]
  );

  res.json({ schedules: result.rows });
}));

app.post("/api/schedules", requireAuth, asyncRoute(async (req, res) => {
  const { title, details, starts_at, ends_at } = req.body;

  if (!requireFields(req.body, ["title", "starts_at"]) ||
      Number.isNaN(Date.parse(starts_at)) ||
      (ends_at && Number.isNaN(Date.parse(ends_at)))) {
    return res.status(400).json({ error: "A valid title and start date are required." });
  }

  const result = await pool.query(
    `INSERT INTO schedules
     (user_id, title, details, starts_at, ends_at, created_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     RETURNING *`,
    [req.user.id, title.trim(), details || "", starts_at, ends_at || null]
  );

  res.status(201).json({ schedule: result.rows[0] });
}));

app.delete("/api/schedules/:id", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      "DELETE FROM schedules WHERE id = $1 AND user_id = $2 RETURNING id",
      [req.params.id, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Schedule not found." });
    }

    res.json({ success: true });
  })
);

// PLUGINS

app.get("/api/plugins", requireAuth, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT id, plugin_key, enabled, settings, created_at
     FROM plugins WHERE user_id = $1
     ORDER BY plugin_key`,
    [req.user.id]
  );

  res.json({ plugins: result.rows });
}));

app.put("/api/plugins/:pluginKey", requireAuth,
  asyncRoute(async (req, res) => {
    const pluginKey = req.params.pluginKey;

    if (!/^[a-z0-9-]{1,60}$/i.test(pluginKey)) {
      return res.status(400).json({ error: "Invalid plugin key." });
    }

    const enabled = Boolean(req.body.enabled);
    const settings = req.body.settings &&
      typeof req.body.settings === "object" &&
      !Array.isArray(req.body.settings)
      ? req.body.settings
      : {};

    const result = await pool.query(
      `INSERT INTO plugins
       (user_id, plugin_key, enabled, settings, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (user_id, plugin_key)
       DO UPDATE SET enabled = EXCLUDED.enabled,
                     settings = EXCLUDED.settings
       RETURNING *`,
      [req.user.id, pluginKey, enabled, JSON.stringify(settings)]
    );

    res.json({ plugin: result.rows[0] });
  })
);

app.delete("/api/plugins/:pluginKey", requireAuth,
  asyncRoute(async (req, res) => {
    const result = await pool.query(
      `DELETE FROM plugins
       WHERE plugin_key = $1 AND user_id = $2
       RETURNING id`,
      [req.params.pluginKey, req.user.id]
    );

    if (!result.rows.length) {
      return res.status(404).json({ error: "Plugin preference not found." });
    }

    res.json({ success: true });
  })
);

// STATIC FRONTEND

app.use(express.static(path.join(__dirname, "public")));

app.get("*path", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ERRORS

app.use((error, req, res, next) => {
  console.error("NEBULA SERVER ERROR:", error);

  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE"
      ? "File is too large. Maximum size is 10 MB."
      : "File upload failed.";

    return res.status(400).json({ error: message });
  }

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "An internal server error occurred."
  });
});

// START SERVER

app.listen(PORT, () => {
  console.log(`NEBULA running on port ${PORT}`);
});
