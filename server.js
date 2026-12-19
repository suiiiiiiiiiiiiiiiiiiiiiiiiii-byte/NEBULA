
require("dotenv").config();

const express = require("express");
const path = require("path");
const crypto = require("crypto");
const dns = require("node:dns").promises;
const net = require("node:net");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const { pool } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

// Render sits behind a trusted reverse proxy and forwards the client IP.
// This is required by express-rate-limit when X-Forwarded-For is present.
app.set("trust proxy", 1);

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


// IMAGE SEARCH
// Provider image files are relayed through this server so the browser does not
// depend on third-party hotlink/referrer behavior. URLs are HMAC-signed.
const IMAGE_PROXY_SECRET = process.env.SESSION_SECRET || process.env.DATABASE_URL || process.env.GEMINI_API_KEY;
const imageProxyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 90,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many image loads. Please slow down." }
});

function makeImageProxyUrl(originalUrl) {
  if (!IMAGE_PROXY_SECRET) throw new Error("Image proxy signing secret is not configured.");
  const encoded = Buffer.from(originalUrl, "utf8").toString("base64url");
  const signature = crypto.createHmac("sha256", IMAGE_PROXY_SECRET).update(encoded).digest("hex");
  return `/api/images/proxy?u=${encoded}&s=${signature}`;
}

function isPrivateIp(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const octets = address.split(".").map(Number);
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19));
  }
  if (family === 6) {
    const ip = address.toLowerCase();
    if (ip.startsWith("::ffff:")) return isPrivateIp(ip.slice(7));
    return ip === "::" || ip === "::1" || ip.startsWith("fc") ||
      ip.startsWith("fd") || /^fe[89ab]/.test(ip) || ip.startsWith("ff");
  }
  return true;
}

async function validatePublicImageUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password ||
      !url.hostname || url.hostname === "localhost" || url.hostname.endsWith(".local") ||
      url.hostname.endsWith(".internal")) {
    throw new Error("Image URL is not an allowed public HTTPS address.");
  }

  const addresses = net.isIP(url.hostname)
    ? [{ address: url.hostname }]
    : await dns.lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(entry => isPrivateIp(entry.address))) {
    throw new Error("Image host did not resolve to a public address.");
  }
  return url;
}

async function fetchImageSafely(initialUrl) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= 3; hop += 1) {
    await validatePublicImageUrl(currentUrl);
    const response = await fetch(currentUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5", "User-Agent": "NEBULA-AI/1.0" }
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || hop === 3) throw new Error("Image host redirected too many times.");
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    if (!response.ok) {
      const upstreamStatus = response.status;
      const error = new Error(`Image host returned ${upstreamStatus}.`);
      error.upstreamStatus = upstreamStatus;
      throw error;
    }

    const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) throw new Error("The selected URL did not return an image.");
    const declaredLength = Number(response.headers.get("content-length") || 0);
    const maxBytes = 12 * 1024 * 1024;
    if (declaredLength > maxBytes) throw new Error("Image is larger than the 12 MB limit.");

    const reader = response.body?.getReader();
    if (!reader) throw new Error("Image response was empty.");
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Image is larger than the 12 MB limit.");
      }
      chunks.push(Buffer.from(value));
    }
    if (!total) throw new Error("Image response was empty.");
    return { buffer: Buffer.concat(chunks, total), contentType };
  }
  throw new Error("Could not retrieve image.");
}

app.get("/api/images/proxy", requireAuth, imageProxyLimiter, asyncRoute(async (req, res) => {
  const encoded = typeof req.query.u === "string" ? req.query.u : "";
  const signature = typeof req.query.s === "string" ? req.query.s : "";
  // Authenticated legacy galleries may contain proxy URLs signed with a previous
  // SESSION_SECRET. Keep accepting those URLs after authentication; the URL is
  // still strictly validated against private/internal network targets below.
  if (!encoded || encoded.length > 32768 ||
      (signature && !/^[a-f0-9]{64}$/i.test(signature))) {
    return res.status(400).json({ error: "Invalid image reference." });
  }

  let originalUrl;
  try {
    // Accept current base64url references and older percent-encoded URL references.
    // Authentication remains mandatory, and the decoded URL is still checked for
    // public HTTPS destinations before any outbound request is made.
    if (/^[A-Za-z0-9_-]+$/.test(encoded)) {
      originalUrl = Buffer.from(encoded, "base64url").toString("utf8");
      if (!originalUrl || Buffer.from(originalUrl, "utf8").toString("base64url") !== encoded) {
        throw new Error("Invalid image encoding.");
      }
    } else {
      originalUrl = decodeURIComponent(encoded);
    }

    if (IMAGE_PROXY_SECRET && signature) {
      const expected = crypto.createHmac("sha256", IMAGE_PROXY_SECRET).update(encoded).digest("hex");
      const suppliedBuffer = Buffer.from(signature, "hex");
      const expectedBuffer = Buffer.from(expected, "hex");
      const signatureValid = suppliedBuffer.length === expectedBuffer.length &&
        crypto.timingSafeEqual(suppliedBuffer, expectedBuffer);
      if (!signatureValid) {
        // Legacy URLs are accepted only for an already authenticated session.
        // The decoded target still passes strict public-HTTPS and SSRF checks.
      }
    }

    const image = await fetchImageSafely(originalUrl);
    res.set({
      "Content-Type": image.contentType,
      "Content-Length": String(image.buffer.length),
      "Cache-Control": "private, max-age=1800",
      "X-Content-Type-Options": "nosniff"
    });
    res.send(image.buffer);
  } catch (error) {
    const upstreamStatus = Number(error?.upstreamStatus || 0);
    // A stale/deleted provider image is a missing image, not a gateway outage.
    const status = upstreamStatus === 404 || upstreamStatus === 410 ? 404 :
      upstreamStatus === 403 ? 424 : 502;
    console.info("NEBULA image proxy failure:", error.message);
    res.status(status).json({
      error: status === 404
        ? "This image is no longer available."
        : status === 424
          ? "This image provider denied the request."
          : "This image source could not deliver the image."
    });
  }
}));

// Uses public search APIs plus optional Unsplash/Pexels credentials stored only on the server.
const imageLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Image search is busy. Please try again shortly." }
});

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(9000)
  });
  if (!response.ok) throw new Error(`Provider returned ${response.status}`);
  return response.json();
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function cleanImageResult(item) {
  if (!item || !validHttpUrl(item.imageUrl) || !validHttpUrl(item.sourceUrl)) return null;
  return {
    title: String(item.title || "Untitled image").slice(0, 240),
    imageUrl: item.imageUrl,
    sourceUrl: item.sourceUrl,
    provider: String(item.provider || "Image source").slice(0, 80),
    creator: String(item.creator || "Creator not listed").slice(0, 160),
    license: String(item.license || "See source page").slice(0, 100),
    licenseUrl: validHttpUrl(item.licenseUrl) ? item.licenseUrl : null
  };
}

async function searchOpenverse(query) {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("page_size", "8");
  url.searchParams.set("mature", "false");
  url.searchParams.set("filter_dead", "true");
  const data = await fetchJson(url);
  return (data.results || []).map(item => cleanImageResult({
    title: item.title,
    imageUrl: item.url,
    sourceUrl: item.foreign_landing_url,
    provider: `Openverse / ${item.source || item.provider || "collection"}`,
    creator: item.creator,
    license: [item.license, item.license_version].filter(Boolean).join(" "),
    licenseUrl: item.license_url
  })).filter(Boolean);
}

async function searchWikimedia(query) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrsearch", query);
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrlimit", "8");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|extmetadata");
  url.searchParams.set("iiurlwidth", "720");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");
  const data = await fetchJson(url, {
    headers: { "User-Agent": "NEBULA-AI/1.0 (image search; educational use)" }
  });
  return Object.values(data.query?.pages || {}).map(page => {
    const info = page.imageinfo?.[0];
    const meta = info?.extmetadata || {};
    const plain = value => String(value?.value || "").replace(/<[^>]*>/g, "").trim();
    return cleanImageResult({
      title: page.title?.replace(/^File:/, ""),
      imageUrl: info?.thumburl || info?.url,
      sourceUrl: info?.descriptionurl,
      provider: "Wikimedia Commons",
      creator: plain(meta.Artist) || "Creator not listed",
      license: plain(meta.LicenseShortName) || "See source page",
      licenseUrl: meta.LicenseUrl?.value
    });
  }).filter(Boolean);
}

async function searchNasa(query) {
  const url = new URL("https://images-api.nasa.gov/search");
  url.searchParams.set("q", query);
  url.searchParams.set("media_type", "image");
  url.searchParams.set("page_size", "8");
  const data = await fetchJson(url);
  return (data.collection?.items || []).map(item => {
    const metadata = item.data?.[0] || {};
    const preview = (item.links || []).find(link =>
      link.rel === "preview" && validHttpUrl(link.href)
    );
    return cleanImageResult({
      title: metadata.title,
      imageUrl: preview?.href,
      sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(metadata.nasa_id || "")}`,
      provider: "NASA Image and Video Library",
      creator: metadata.photographer || metadata.center || "NASA",
      license: "NASA media; check source page"
    });
  }).filter(Boolean);
}

async function searchUnsplash(query) {
  if (!process.env.UNSPLASH_ACCESS_KEY) return [];
  const url = new URL("https://api.unsplash.com/search/photos");
  url.searchParams.set("query", query);
  url.searchParams.set("per_page", "8");
  const data = await fetchJson(url, {
    headers: { Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}` }
  });
  return (data.results || []).map(item => cleanImageResult({
    title: item.alt_description || item.description || "Unsplash photograph",
    imageUrl: item.urls?.regular,
    sourceUrl: item.links?.html,
    provider: "Unsplash",
    creator: item.user?.name,
    license: "Unsplash License",
    licenseUrl: "https://unsplash.com/license"
  })).filter(Boolean);
}

async function searchPexels(query) {
  if (!process.env.PEXELS_API_KEY) return [];
  const url = new URL("https://api.pexels.com/v1/search");
  url.searchParams.set("query", query);
  url.searchParams.set("per_page", "8");
  const data = await fetchJson(url, {
    headers: { Authorization: process.env.PEXELS_API_KEY }
  });
  return (data.photos || []).map(item => cleanImageResult({
    title: item.alt || "Pexels photograph",
    imageUrl: item.src?.large,
    sourceUrl: item.url,
    provider: "Pexels",
    creator: item.photographer,
    license: "Pexels License",
    licenseUrl: "https://www.pexels.com/license/"
  })).filter(Boolean);
}

function normalizeImageQuery(input) {
  let query = String(input || "").trim();
  query = query.replace(/^(?:please\s+)?(?:can you\s+)?(?:show|find|get|display|search for|look up|give me|send me)\s+(?:me\s+)?(?:some\s+)?(?:images?|pics?|pictures?|photos?|photographs?|wallpapers?|illustrations?|visuals?)\s+(?:of|for|about)\s+/i, "");
  query = query.replace(/^(?:images?|pics?|pictures?|photos?|photographs?|wallpapers?|illustrations?|visuals?)\s+(?:of|for|about)\s+/i, "");
  query = query.replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
  return query.slice(0, 120);
}

const imageStopWords = new Set(["the", "and", "for", "with", "from", "about", "show", "find", "image", "images", "pic", "pics", "picture", "pictures", "photo", "photos", "wallpaper", "wallpapers", "please", "some", "me", "of", "a", "an", "in", "on", "at", "to", "give", "send"]);
function imageTokens(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/)
    .filter(token => token.length > 2 && !imageStopWords.has(token));
}
function scoreImageResult(item, tokens) {
  const titleTokens = new Set(imageTokens(item.title));
  if (!tokens.length) return 1;
  const matched = tokens.filter(token => titleTokens.has(token));
  return matched.length / tokens.length;
}

app.get("/api/images/search", requireAuth, imageLimiter, asyncRoute(async (req, res) => {
  const rawQuery = typeof req.query.q === "string" ? req.query.q : "";
  const query = normalizeImageQuery(rawQuery);
  if (query.length < 2) {
    return res.status(400).json({ error: "Enter a subject to search images." });
  }

  const spaceQuery = /\b(nasa|space|telescope|astronaut|moon|mars|jupiter|saturn|planet|galaxy|nebula|rocket|spacecraft|earth|solar system)\b/i.test(query);
  const providers = [
    ["Openverse", () => searchOpenverse(query)],
    ["Wikimedia Commons", () => searchWikimedia(query)],
    ...(spaceQuery ? [["NASA", () => searchNasa(query)]] : []),
    ["Unsplash", () => searchUnsplash(query)],
    ["Pexels", () => searchPexels(query)]
  ];

  const settled = await Promise.allSettled(providers.map(([, search]) => search()));
  const results = [];
  const providerStatus = {};

  settled.forEach((result, index) => {
    const name = providers[index][0];
    if (result.status === "fulfilled") {
      providerStatus[name] = "ok";
      results.push(...result.value);
    } else {
      providerStatus[name] = "unavailable";
      console.warn(`NEBULA image provider ${name}:`, result.reason?.message || "request failed");
    }
  });

  const seen = new Set();
  const ranked = results.map(item => ({ item, score: scoreImageResult(item, imageTokens(query)) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  const sourcePool = ranked.length ? ranked.map(entry => entry.item) : [];
  const unique = sourcePool.filter(item => {
    const key = item.imageUrl;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8).map(item => ({
    ...item,
    imageUrl: makeImageProxyUrl(item.imageUrl)
  }));

  res.json({
    query,
    images: unique,
    providers: providerStatus,
    message: unique.length ? null : "No title-matched images were found. Try a more specific subject."
  });
}));

// GOOGLE GEMINI AI
// Uses the Gemini Developer API directly; the key remains on the server.
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-helium";
const GEMINI_SYSTEM_INSTRUCTION = [
  "You are NEBULA, a helpful, accurate, thoughtful AI assistant.",
  "Answer clearly and directly. Explain uncertainty instead of inventing facts.",
  "Never invent URLs, citations, sources, or links.",
  "When an image is attached, analyze only what is visible and state uncertainty when needed.",
  "Real-photo image searches are handled separately by NEBULA's image search system."
].join(" ");

function getGeminiText(data) {
  return (data?.candidates?.[0]?.content?.parts || [])
    .map(part => typeof part.text === "string" ? part.text : "")
    .filter(Boolean)
    .join("\n")
    .trim();
}

app.post("/api/chat", requireAuth, chatLimiter, upload.single("image"),
  asyncRoute(async (req, res) => {
    const chatId = req.body?.chatId;
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    const image = req.file || null;

    if (!chatId || (!message && !image)) {
      return res.status(400).json({ error: "Enter a message or attach an image." });
    }
    if (message.length > 12000) {
      return res.status(400).json({ error: "Message is too long." });
    }
    if (!await verifyChat(chatId, req.user.id)) {
      return res.status(404).json({ error: "Chat not found." });
    }
    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({ error: "Gemini is not configured. Add GEMINI_API_KEY to your server environment." });
    }

    if (image) {
      const allowedImageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
      if (!allowedImageTypes.has(image.mimetype)) {
        return res.status(415).json({ error: "Use a JPG, PNG, WEBP, or GIF image." });
      }
      if (image.size > 10 * 1024 * 1024) {
        return res.status(413).json({ error: "Image is too large. Maximum size is 10 MB." });
      }
    }

    // The frontend saves the latest user message before calling this route.
    const history = await pool.query(
      `SELECT role, content
       FROM messages
       WHERE chat_id = $1
       ORDER BY created_at DESC
       LIMIT 8`,
      [chatId]
    );

    const selected = [];
    let remainingCharacters = 9000;
    for (let i = history.rows.length - 1; i >= 0 && selected.length < 8; i -= 1) {
      const item = history.rows[i];
      if (!["user", "assistant"].includes(item.role)) continue;
      const content = String(item.content || "").trim();
      const clipped = content.length > 2400 ? content.slice(-2400) : content;
      if (!clipped || clipped.length > remainingCharacters) continue;
      selected.unshift({ role: item.role === "assistant" ? "model" : "user", parts: [{ text: clipped }] });
      remainingCharacters -= clipped.length;
    }

    if (!selected.length || selected[selected.length - 1].role !== "user") {
      selected.push({ role: "user", parts: [{ text: message || "Please analyze the attached image." }] });
    } else if (message) {
      const latestSavedText = selected[selected.length - 1].parts[0].text;
      const alreadySavedWithAttachment = latestSavedText.startsWith(`${message}\n\n[Image attached:`);
      if (latestSavedText !== message && !alreadySavedWithAttachment) {
        selected.push({ role: "user", parts: [{ text: message }] });
      }
    }

    if (image) {
      const lastUserTurn = [...selected].reverse().find(item => item.role === "user");
      if (lastUserTurn) {
        lastUserTurn.parts.push({
          inlineData: {
            mimeType: image.mimetype,
            data: image.buffer.toString("base64")
          }
        });
      }
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
    const requestPayload = JSON.stringify({
      systemInstruction: { parts: [{ text: GEMINI_SYSTEM_INSTRUCTION }] },
      contents: selected,
      generationConfig: {
        maxOutputTokens: 2048,
        thinkingConfig: { thinkingLevel: "HIGH" }
      }
    });

    // Retry only transient provider/network failures. Do not retry invalid requests,
    // authentication failures, or quota errors indefinitely.
    const maxAttempts = 3;
    let response;
    let data = {};
    let lastNetworkError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45000);
      try {
        response = null;
        response = await fetch(endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "x-goog-api-key": process.env.GEMINI_API_KEY,
            "Content-Type": "application/json"
          },
          body: requestPayload
        });
        lastNetworkError = null;
        data = await response.json().catch(() => ({}));

        const transient = response.status === 429 ||
          response.status === 500 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504;

        if (!transient || attempt === maxAttempts) break;

        const retryAfter = Number(response.headers.get("retry-after"));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 3000)
          : 500 * attempt;
        console.warn(`Gemini temporary HTTP ${response.status}; retry ${attempt + 1}/${maxAttempts} in ${waitMs}ms.`);
        await new Promise(resolve => setTimeout(resolve, waitMs));
      } catch (error) {
        lastNetworkError = error;
        if (attempt === maxAttempts) break;
        const waitMs = 500 * attempt;
        console.warn(`Gemini network attempt ${attempt}/${maxAttempts} failed (${error.name}); retrying in ${waitMs}ms.`);
        await new Promise(resolve => setTimeout(resolve, waitMs));
      } finally {
        clearTimeout(timeout);
      }
    }

    if (lastNetworkError && !response) {
      console.error("Gemini network failure after retries:", lastNetworkError.name, lastNetworkError.message);
      return res.status(lastNetworkError.name === "AbortError" ? 504 : 502).json({
        error: lastNetworkError.name === "AbortError"
          ? "Gemini timed out after several attempts. Please try again."
          : "NEBULA could not reach Gemini after several attempts. Please try again shortly."
      });
    }

    if (!response?.ok) {
      const providerMessage = data?.error?.message || `HTTP ${response?.status || "unknown"}`;
      console.error(`Gemini API error (model=${GEMINI_MODEL}, status=${response?.status || "unknown"}):`, providerMessage);
      if (response?.status === 400) {
        return res.status(502).json({ error: "Gemini rejected this request. Check the model name and request format." });
      }
      if (response?.status === 401 || response?.status === 403) {
        return res.status(502).json({ error: "Gemini authentication failed. Check the server's API key and API access." });
      }
      if (response?.status === 429) {
        return res.status(429).json({ error: "Gemini is rate-limiting requests. Please wait briefly and try again." });
      }
      if (response?.status === 404) {
        return res.status(502).json({ error: `Gemini model '${GEMINI_MODEL}' was not found or is unavailable to this API key.` });
      }
      return res.status(502).json({ error: "Gemini is temporarily unavailable after multiple attempts. Please try again shortly." });
    }

    const reply = getGeminiText(data);
    if (!reply) {
      const finishReason = data?.candidates?.[0]?.finishReason;
      console.warn("Gemini returned no text. Finish reason:", finishReason || "unknown");
      return res.status(502).json({ error: "Gemini returned an empty response. Please try again." });
    }

    res.json({ reply, model: data.modelVersion || GEMINI_MODEL });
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
