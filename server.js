require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');

const app = express();
const PORT = process.env.PORT || 3000;
const PRIMARY_HOST = (process.env.PRIMARY_HOST || 'nebulaai.pro').trim().toLowerCase();
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || 'dev-secret-change-in-render';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);

app.disable('x-powered-by');
app.set('trust proxy', 1);

if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET?.trim()) {
  console.warn('SECURITY WARNING: SESSION_SECRET is not set in production; using insecure fallback.');
}

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Redirect duplicate hosts (e.g. www / Render subdomain) to the canonical domain
app.use((req, res, next) => {
  if (
    process.env.NODE_ENV === 'production' &&
    process.env.DISABLE_CANONICAL_REDIRECT !== 'true' &&
    (req.method === 'GET' || req.method === 'HEAD') &&
    req.path !== '/api/health'
  ) {
    const host = String(req.headers.host || '').toLowerCase().split(':')[0];
    if (host === `www.${PRIMARY_HOST}` || host === 'nebula-lc2i.onrender.com') {
      return res.redirect(301, `https://${PRIMARY_HOST}${req.originalUrl}`);
    }
  }
  next();
});

// Explicit crawler & favicon routes
app.get('/robots.txt', (req, res) => {
  res.type('text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(__dirname, 'public', 'robots.txt'));
});

app.get('/sitemap.xml', (req, res) => {
  res.type('application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(__dirname, 'public', 'sitemap.xml'));
});

app.get('/favicon.ico', (req, res) => {
  res.type('image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(path.join(__dirname, 'public', 'favicon.svg'));
});

// Increased limit so users can send photos & files as base64
app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Neon PostgreSQL setup
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL.trim()) : null;

async function initDB() {
  if (!sql) {
    console.warn('DATABASE_URL not set — running without Neon persistence.');
    return;
  }
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        title TEXT NOT NULL,
        model TEXT DEFAULT 'gemini-helium',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS user_id TEXT`;
    await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS model TEXT DEFAULT 'gemini-helium'`;
    await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()`;
    await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()`;

    await sql`
      CREATE TABLE IF NOT EXISTS messages (
        id BIGSERIAL PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS library_items (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        url TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE library_items ADD COLUMN IF NOT EXISTS user_id TEXT`;

    await sql`
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE notes ADD COLUMN IF NOT EXISTS user_id TEXT`;

    console.log('Neon database tables & auth columns ready.');
  } catch (err) {
    console.error('Neon init error:', err.message);
  }
}

initDB();

// --- Auth Helpers ---
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, key] = String(storedHash).split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function setSessionCookie(res, user) {
  const exp = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  const token = signToken({ id: user.id, username: user.username, exp });
  const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `nebula_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
      SESSION_DAYS * 24 * 60 * 60
    }${secureFlag}`
  );
}

function clearSessionCookie(res) {
  const secureFlag = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `nebula_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`);
}

function getUserFromReq(req) {
  return verifyToken(parseCookies(req).nebula_session);
}

function requireAuth(req, res, next) {
  const user = getUserFromReq(req);
  if (!user) return res.status(401).json({ error: 'Please log in to continue.' });
  req.user = user;
  next();
}

// Lightweight in-memory rate limiter for auth endpoints (per IP)
const authBuckets = new Map();
function authRateLimit(maxAttempts = 15, windowMs = 15 * 60 * 1000) {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = authBuckets.get(ip);
    if (!entry || now > entry.resetAt) {
      authBuckets.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (entry.count >= maxAttempts) {
      return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    entry.count += 1;
    next();
  };
}

// --- Fixed Image Search Helper (Serper -> Unsplash -> Wikimedia Commons -> Wikipedia) ---
async function searchImagesHelper(query, limit = 8) {
  const headers = {
    'User-Agent': 'NebulaAI/4.1 (https://nebulaai.pro; contact@nebulaai.pro)'
  };

  // 1. Serper (if configured in Render)
  if (process.env.SERPER_API_KEY) {
    try {
      const r = await fetch('https://google.serper.dev/images', {
        method: 'POST',
        headers: {
          'X-API-KEY': process.env.SERPER_API_KEY.trim(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ q: query, num: limit })
      });
      const data = await r.json();
      if (r.ok && Array.isArray(data.images) && data.images.length > 0) {
        return {
          provider: 'serper',
          images: data.images.map(img => ({
            title: img.title || query,
            url: img.imageUrl,
            thumbnail: img.thumbnailUrl || img.imageUrl,
            source: img.link || img.source || img.imageUrl
          }))
        };
      }
    } catch (err) {
      console.warn('Serper search failed:', err.message);
    }
  }

  // 2. Unsplash (if configured in Render)
  if (process.env.UNSPLASH_ACCESS_KEY) {
    try {
      const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${limit}`;
      const r = await fetch(url, {
        headers: { Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY.trim()}` }
      });
      const data = await r.json();
      if (r.ok && Array.isArray(data.results) && data.results.length > 0) {
        return {
          provider: 'unsplash',
          images: data.results.map(item => ({
            title: item.alt_description || query,
            url: item.urls.regular,
            thumbnail: item.urls.small,
            source: item.links.html
          }))
        };
      }
    } catch (err) {
      console.warn('Unsplash search failed:', err.message);
    }
  }

  // 3. Wikimedia Commons (filtered strictly to real bitmap photos)
  const qBitmap = `${query} filetype:bitmap`;
  const wikiCommonsUrl =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
    `&gsrnamespace=6&gsrsearch=${encodeURIComponent(qBitmap)}&gsrlimit=${limit}` +
    `&prop=imageinfo&iiprop=url|mime&iiurlwidth=600&format=json&origin=*`;

  try {
    const r = await fetch(wikiCommonsUrl, { headers });
    const data = await r.json();
    const pages = Object.values(data?.query?.pages || {});
    const images = pages
      .map(p => {
        const info = p.imageinfo?.[0];
        if (!info || !info.mime?.startsWith('image/')) return null;
        return {
          title: p.title.replace(/^File:/, ''),
          url: info.url,
          thumbnail: info.thumburl || info.url,
          source: info.descriptionurl || info.url
        };
      })
      .filter(Boolean);

    if (images.length > 0) {
      return { provider: 'wikimedia', images };
    }
  } catch (err) {
    console.warn('Commons search failed:', err.message);
  }

  // 4. Fallback: English Wikipedia pageimages (great for people/places like "Cristiano Ronaldo")
  const wpUrl =
    `https://en.wikipedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${limit}` +
    `&prop=pageimages|info&inprop=url&piprop=thumbnail|original&pithumbsize=600&format=json&origin=*`;

  try {
    const r = await fetch(wpUrl, { headers });
    const data = await r.json();
    const pages = Object.values(data?.query?.pages || {});
    const images = pages
      .map(p => {
        const thumb = p.thumbnail?.source;
        const orig = p.original?.source || thumb;
        if (!thumb) return null;
        return {
          title: p.title,
          url: orig,
          thumbnail: thumb,
          source: p.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title)}`
        };
      })
      .filter(Boolean);

    return { provider: 'wikipedia', images };
  } catch (err) {
    console.error('Wikipedia fallback failed:', err.message);
    return { provider: 'wikipedia', images: [] };
  }
}

// --- Shared Image Generation Helper ---
async function generateImageHelper(prompt) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY is missing.');

  const primaryModel = process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-nano-banana-3';
  const modelsToTry = [primaryModel, 'imagen-3.0-generate-002'].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  let lastErr = 'Image generation failed.';

  for (const model of modelsToTry) {
    const genUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const r = await fetch(genUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
      })
    });

    if (r.ok) {
      const data = await r.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find(p => p.inlineData?.data);
      const textPart = parts.find(p => p.text)?.text || '';
      if (imgPart) {
        return {
          model,
          mimeType: imgPart.inlineData.mimeType || 'image/png',
          dataUrl: `data:${imgPart.inlineData.mimeType || 'image/png'};base64,${imgPart.inlineData.data}`,
          caption: textPart
        };
      }
    } else {
      const errText = await r.text();
      lastErr = `Model ${model} (${r.status}): ${errText.slice(0, 180)}`;
    }

    const predUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:predict?key=${encodeURIComponent(apiKey)}`;

    const r2 = await fetch(predUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: { sampleCount: 1 }
      })
    });

    if (r2.ok) {
      const data2 = await r2.json();
      const b64 = data2?.predictions?.[0]?.bytesBase64Encoded;
      if (b64) {
        return {
          model,
          mimeType: 'image/png',
          dataUrl: `data:image/png;base64,${b64}`,
          caption: `Generated with ${model}`
        };
      }
    }
  }

  throw new Error(lastErr);
}

// --- Auth Routes ---
app.get('/api/auth/me', (req, res) => {
  const user = getUserFromReq(req);
  res.json({ user: user ? { id: user.id, username: user.username } : null });
});

app.post('/api/auth/register', authRateLimit(10, 15 * 60 * 1000), async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB is not configured.' });
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (username.length < 3 || username.length > 24 || !/^[a-z0-9_]+$/.test(username)) {
      return res.status(400).json({ error: 'Username must be 3–24 chars (letters, numbers, _).' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const existing = await sql`SELECT id FROM users WHERE username = ${username}`;
    if (existing.length > 0) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }

    const id = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await sql`INSERT INTO users (id, username, password_hash) VALUES (${id}, ${username}, ${hashPassword(password)})`;

    const user = { id, username };
    setSessionCookie(res, user);
    res.json({ user });
  } catch (err) {
    console.error('Register error:', err.message);
    res.status(500).json({ error: 'Failed to create account.' });
  }
});

app.post('/api/auth/login', authRateLimit(20, 15 * 60 * 1000), async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB is not configured.' });
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const rows = await sql`SELECT id, username, password_hash FROM users WHERE username = ${username}`;
    if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    const user = { id: rows[0].id, username: rows[0].username };
    setSessionCookie(res, user);
    res.json({ user });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: 'Failed to log in.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// --- Health & Models ---
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    neonConfigured: Boolean(sql),
    models: {
      chat: process.env.GEMINI_MODEL?.trim() || 'gemini-helium',
      image: process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-nano-banana-3',
      vision: process.env.GEMINI_VISION_MODEL?.trim() || 'gemini-helium'
    }
  });
});

app.get('/api/models', (req, res) => {
  const defaultModel = process.env.GEMINI_MODEL?.trim() || 'gemini-helium';
  res.json({
    models: [
      { id: defaultModel, name: `${defaultModel} (Default)` },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite (Ultra Fast)' },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon (Deep Reasoning)' }
    ].filter((m, i, arr) => arr.findIndex(x => x.id === m.id) === i)
  });
});

// --- Chats / Library / Notes ---
app.get('/api/chats', requireAuth, async (req, res) => {
  if (!sql) return res.json({ chats: [] });
  try {
    const chats = await sql`
      SELECT id, title, model, created_at, updated_at
      FROM chats WHERE user_id = ${req.user.id}
      ORDER BY updated_at DESC LIMIT 50
    `;
    res.json({ chats });
  } catch (err) {
    console.error('Get chats error:', err.message);
    res.status(500).json({ error: 'Failed to load chats.' });
  }
});

app.get('/api/chats/:id/messages', requireAuth, async (req, res) => {
  if (!sql) return res.json({ messages: [] });
  try {
    const owned = await sql`SELECT id FROM chats WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    if (owned.length === 0) return res.status(404).json({ error: 'Chat not found.' });
    const messages = await sql`
      SELECT id, role, content, created_at FROM messages
      WHERE chat_id = ${req.params.id} ORDER BY id ASC
    `;
    res.json({ messages });
  } catch (err) {
    console.error('Get messages error:', err.message);
    res.status(500).json({ error: 'Failed to load messages.' });
  }
});

app.delete('/api/chats/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM chats WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete chat error:', err.message);
    res.status(500).json({ error: 'Failed to delete chat.' });
  }
});

app.get('/api/library', requireAuth, async (req, res) => {
  if (!sql) return res.json({ items: [] });
  try {
    const items = await sql`
      SELECT id, type, title, content, url, created_at
      FROM library_items WHERE user_id = ${req.user.id}
      ORDER BY created_at DESC LIMIT 100
    `;
    res.json({ items });
  } catch (err) {
    console.error('Get library error:', err.message);
    res.status(500).json({ error: 'Failed to load library items.' });
  }
});

app.post('/api/library', requireAuth, async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB not configured.' });
  try {
    const { type = 'text', title = 'Saved item', content = '', url = '' } = req.body || {};
    const id = `lib_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [item] = await sql`
      INSERT INTO library_items (id, user_id, type, title, content, url)
      VALUES (${id}, ${req.user.id}, ${type}, ${title}, ${content}, ${url})
      RETURNING id, type, title, content, url, created_at
    `;
    res.json({ item });
  } catch (err) {
    console.error('Save library error:', err.message);
    res.status(500).json({ error: 'Failed to save library item.' });
  }
});

app.delete('/api/library/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM library_items WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete library error:', err.message);
    res.status(500).json({ error: 'Failed to delete library item.' });
  }
});

app.get('/api/notes', requireAuth, async (req, res) => {
  if (!sql) return res.json({ notes: [] });
  try {
    const notes = await sql`
      SELECT id, title, content, updated_at
      FROM notes WHERE user_id = ${req.user.id}
      ORDER BY updated_at DESC LIMIT 100
    `;
    res.json({ notes });
  } catch (err) {
    console.error('Get notes error:', err.message);
    res.status(500).json({ error: 'Failed to load notes.' });
  }
});

app.post('/api/notes', requireAuth, async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB not configured.' });
  try {
    const { id, title = 'Untitled Note', content = '' } = req.body || {};
    const noteId = id || `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [note] = await sql`
      INSERT INTO notes (id, user_id, title, content, updated_at)
      VALUES (${noteId}, ${req.user.id}, ${title}, ${content}, NOW())
      ON CONFLICT (id)
      DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, updated_at = NOW()
      WHERE notes.user_id = ${req.user.id}
      RETURNING id, title, content, updated_at
    `;
    if (!note) return res.status(404).json({ error: 'Note not found.' });
    res.json({ note });
  } catch (err) {
    console.error('Save note error:', err.message);
    res.status(500).json({ error: 'Failed to save note.' });
  }
});

app.delete('/api/notes/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM notes WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('Delete note error:', err.message);
    res.status(500).json({ error: 'Failed to delete note.' });
  }
});

// --- Standalone Image Search & Image Generation Endpoints ---
app.get('/api/images', requireAuth, async (req, res) => {
  const query = (req.query.q || '').toString().trim();
  if (!query) return res.status(400).json({ error: 'Please enter a search term.' });
  try {
    const result = await searchImagesHelper(query, 12);
    res.json(result);
  } catch (err) {
    console.error('Image search error:', err);
    res.status(500).json({ error: 'Failed to search images.' });
  }
});

app.post('/api/generate-image', requireAuth, async (req, res) => {
  const prompt = String(req.body?.prompt || '').trim();
  if (!prompt) return res.status(400).json({ error: 'Please enter an image prompt.' });
  try {
    const result = await generateImageHelper(prompt);
    res.json(result);
  } catch (err) {
    console.error('Image generation error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// --- Main Chat Route (Text + Vision + Files + Inline Image Search + Image Gen) ---
app.post('/api/chat', requireAuth, async (req, res) => {
  try {
    const {
      message = '',
      model,
      history = [],
      chatId,
      plugins = {},
      attachments = []
    } = req.body || {};

    const userText = String(message || '').trim();
    const safeAttachments = Array.isArray(attachments) ? attachments.slice(0, 5) : [];

    if (!userText && safeAttachments.length === 0) {
      return res.status(400).json({ error: 'Message or attachment cannot be empty.' });
    }

    const activeChatId = chatId || `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    if (sql && chatId) {
      const existingChat = await sql`SELECT user_id FROM chats WHERE id = ${activeChatId}`;
      if (existingChat.length > 0 && existingChat[0].user_id !== req.user.id) {
        return res.status(403).json({ error: 'Access denied for this chat session.' });
      }
    }

    // 1. Detect image generation intent
    const genMatch = userText.match(
      /^(?:\/gen|\/generate|generate(?: an| a)? image of|create(?: an| a)? image of|draw(?: me)?|make(?: an| a)? picture of)\s+(.+)/i
    );
    if (genMatch && safeAttachments.length === 0) {
      const prompt = genMatch[1].trim();
      const generated = await generateImageHelper(prompt);
      const reply = generated.caption || `Image generated for: **${prompt}** (${generated.model})`;
      return res.json({
        reply,
        model: generated.model,
        chatId: activeChatId,
        generatedImage: { dataUrl: generated.dataUrl, prompt }
      });
    }

    // 2. Detect inline image search intent ("show me pictures of X", "photos of X")
    const imgSearchMatch = userText.match(
      /^(?:\/img|show me (?:pictures|photos|images) of|find (?:pictures|photos|images) of|search images for|pictures of|photos of|images of)\s+(.+)/i
    );
    if (imgSearchMatch && safeAttachments.length === 0) {
      const query = imgSearchMatch[1].trim();
      const { images, provider } = await searchImagesHelper(query, 6);
      const reply =
        images.length > 0
          ? `Found **${images.length} images** for **${query}** via ${provider}:`
          : `No images found for **${query}**.`;
      return res.json({
        reply,
        model: provider,
        chatId: activeChatId,
        images
      });
    }

    // 3. Normal Chat / Vision / File Analysis
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is missing.' });
    }

    const hasBinaryMedia = safeAttachments.some(a => a.isBinary && a.base64);
    const chosenModel = hasBinaryMedia
      ? process.env.GEMINI_VISION_MODEL?.trim() || 'gemini-helium'
      : model || process.env.GEMINI_MODEL?.trim() || 'gemini-helium';

    let systemText =
      'You are Nebula, a sharp, flagship AI assistant. Format responses cleanly with Markdown and clickable links [Label](https://...).';
    if (plugins.concise) systemText += ' Keep responses ultra-concise.';
    if (plugins.coder) systemText += ' Act as a senior software engineer with clean code blocks.';
    if (plugins.tutor) systemText += ' Explain step-by-step like an expert tutor.';

    const safeHistory = Array.isArray(history)
      ? history
          .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-12)
          .map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          }))
      : [];

    const userParts = [];
    if (userText) userParts.push({ text: userText });

    for (const att of safeAttachments) {
      if (att.isBinary && att.base64 && att.mimeType) {
        userParts.push({
          inlineData: { mimeType: att.mimeType, data: att.base64 }
        });
      } else if (att.textContent) {
        userParts.push({
          text: `\n\n[ATTACHED FILE: ${att.name}]\n\`\`\`\n${att.textContent.slice(0, 40000)}\n\`\`\``
        });
      }
    }

    if (userParts.length === 0) userParts.push({ text: 'Analyze the attached file(s).' });

    const contents = [...safeHistory, { role: 'user', parts: userParts }];
    const modelsToTry = [chosenModel, 'gemini-3.5-flash-lite', 'gemini-4-carbon'].filter(
      (m, i, arr) => m && arr.indexOf(m) === i
    );

    let data = null;
    let usedModel = chosenModel;
    let lastStatus = 500;
    let lastError = null;

    for (const candidateModel of modelsToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        candidateModel
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      let response;
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemText }] },
            contents,
            generationConfig: {
              temperature: plugins.coder ? 0.3 : 0.7,
              maxOutputTokens: 2048
            }
          }),
          signal: controller.signal
        });
      } catch (fetchErr) {
        clearTimeout(timeout);
        const isTimeout = fetchErr?.name === 'AbortError';
        lastStatus = isTimeout ? 504 : 502;
        lastError = isTimeout
          ? `Model ${candidateModel} timed out after 25s.`
          : `Model ${candidateModel} network error.`;
        console.warn(lastError, fetchErr?.message || '');
        continue;
      } finally {
        clearTimeout(timeout);
      }

      lastStatus = response.status;
      const rawText = await response.text();
      try {
        data = JSON.parse(rawText);
      } catch {
        data = { error: { message: 'Invalid response from Gemini API.' } };
      }

      if (response.ok && data?.candidates?.[0]?.content?.parts?.length) {
        usedModel = candidateModel;
        break;
      }
      lastError = data?.error?.message || `Gemini API error (${lastStatus}).`;
      console.warn(`Model ${candidateModel} failed (${lastStatus}):`, lastError);
      if (![404, 429, 500, 503, 504].includes(response.status)) break;
    }

    if (!data?.candidates?.[0]?.content?.parts?.length) {
      return res.status(lastStatus).json({
        error: lastError || `Gemini API error (${lastStatus}).`
      });
    }

    const reply = data.candidates[0].content.parts
      .map(p => p.text)
      .filter(Boolean)
      .join('\n')
      .trim();

    if (sql) {
      const title = (userText || safeAttachments[0]?.name || 'New Chat').slice(0, 42);
      try {
        const existingChat = await sql`SELECT user_id FROM chats WHERE id = ${activeChatId}`;
        if (existingChat.length > 0 && existingChat[0].user_id !== req.user.id) {
          return res.status(403).json({ error: 'Access denied for this chat session.' });
        }
        await sql`
          INSERT INTO chats (id, user_id, title, model, updated_at)
          VALUES (${activeChatId}, ${req.user.id}, ${title}, ${usedModel}, NOW())
          ON CONFLICT (id)
          DO UPDATE SET updated_at = NOW(), model = EXCLUDED.model
          WHERE chats.user_id = ${req.user.id}
        `;
        await sql`
          INSERT INTO messages (chat_id, role, content)
          VALUES (${activeChatId}, 'user', ${userText || `[Uploaded ${safeAttachments.length} file(s)]`}),
                 (${activeChatId}, 'assistant', ${reply})
        `;
      } catch (dbErr) {
        console.error('Neon save error:', dbErr.message);
      }
    }

    res.json({ reply, model: usedModel, chatId: activeChatId });
  } catch (err) {
    console.error('Chat route error:', err);
    res.status(500).json({ error: err.message || 'Server error.' });
  }
});

// Return real 404s for unknown API routes and non-existent paths to prevent soft-404s
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((req, res) => {
  res.status(404).type('text/plain; charset=utf-8').send('404 Not Found');
});

app.listen(PORT, () => {
  console.log(`Nebula AI running on http://localhost:${PORT}`);
});