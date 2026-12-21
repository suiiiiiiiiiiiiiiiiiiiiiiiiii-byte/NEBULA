require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || 'dev-secret-change-in-render';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Neon PostgreSQL setup
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL.trim()) : null;

async function initDB() {
  if (!sql) {
    console.warn('DATABASE_URL not set — running without Neon persistence.');
    return;
  }
  try {
    // Users table
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    // Chats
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

    // Messages
    await sql`
      CREATE TABLE IF NOT EXISTS messages (
        id BIGSERIAL PRIMARY KEY,
        chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    // Library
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

    // Notebook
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

// --- Auth Helpers (Node built-in crypto, zero extra packages) ---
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
  if (sig !== expected) return null;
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
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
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
  res.setHeader('Set-Cookie', 'nebula_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

function getUserFromReq(req) {
  const cookies = parseCookies(req);
  return verifyToken(cookies.nebula_session);
}

function requireAuth(req, res, next) {
  const user = getUserFromReq(req);
  if (!user) {
    return res.status(401).json({ error: 'Please log in to continue.' });
  }
  req.user = user;
  next();
}

// --- Auth Routes ---
app.get('/api/auth/me', (req, res) => {
  const user = getUserFromReq(req);
  res.json({ user: user ? { id: user.id, username: user.username } : null });
});

app.post('/api/auth/register', async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB is not configured.' });
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (username.length < 3 || username.length > 24 || !/^[a-z0-9_]+$/.test(username)) {
      return res.status(400).json({
        error: 'Username must be 3–24 characters (letters, numbers, or underscores only).'
      });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const existing = await sql`SELECT id FROM users WHERE username = ${username}`;
    if (existing.length > 0) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }

    const id = `usr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const passwordHash = hashPassword(password);
    await sql`
      INSERT INTO users (id, username, password_hash)
      VALUES (${id}, ${username}, ${passwordHash})
    `;

    const user = { id, username };
    setSessionCookie(res, user);
    res.json({ user });
  } catch (err) {
    console.error('Register error:', err.message);
    res.status(500).json({ error: 'Failed to create account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB is not configured.' });
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Enter both username and password.' });
    }

    const rows = await sql`
      SELECT id, username, password_hash FROM users WHERE username = ${username}
    `;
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

// 1. Health check
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    neonConfigured: Boolean(sql)
  });
});

// 2. Models list
app.get('/api/models', (req, res) => {
  res.json({
    models: [
      { id: 'gemini-helium', name: 'Gemini Helium (Fast & Smart)' },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite (Ultra Fast)' },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon (Deep Reasoning)' }
    ]
  });
});

// 3. Saved Chats (Private per user)
app.get('/api/chats', requireAuth, async (req, res) => {
  if (!sql) return res.json({ chats: [], db: false });
  try {
    const chats = await sql`
      SELECT id, title, model, created_at, updated_at
      FROM chats
      WHERE user_id = ${req.user.id}
      ORDER BY updated_at DESC
      LIMIT 50
    `;
    res.json({ chats, db: true });
  } catch (err) {
    console.error('GET /api/chats error:', err.message);
    res.status(500).json({ error: 'Failed to load chats from Neon.' });
  }
});

app.get('/api/chats/:id/messages', requireAuth, async (req, res) => {
  if (!sql) return res.json({ messages: [] });
  try {
    const owned = await sql`
      SELECT id FROM chats WHERE id = ${req.params.id} AND user_id = ${req.user.id}
    `;
    if (owned.length === 0) return res.status(404).json({ error: 'Chat not found.' });

    const messages = await sql`
      SELECT id, role, content, created_at
      FROM messages
      WHERE chat_id = ${req.params.id}
      ORDER BY id ASC
    `;
    res.json({ messages });
  } catch (err) {
    console.error('GET /api/chats/:id/messages error:', err.message);
    res.status(500).json({ error: 'Failed to load messages.' });
  }
});

app.delete('/api/chats/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM chats WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/chats/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete chat.' });
  }
});

// 4. Library (Private per user)
app.get('/api/library', requireAuth, async (req, res) => {
  if (!sql) return res.json({ items: [], db: false });
  try {
    const items = await sql`
      SELECT id, type, title, content, url, created_at
      FROM library_items
      WHERE user_id = ${req.user.id}
      ORDER BY created_at DESC
      LIMIT 100
    `;
    res.json({ items, db: true });
  } catch (err) {
    console.error('GET /api/library error:', err.message);
    res.status(500).json({ error: 'Failed to load library.' });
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
    console.error('POST /api/library error:', err.message);
    res.status(500).json({ error: 'Failed to save to library.' });
  }
});

app.delete('/api/library/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM library_items WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/library/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete library item.' });
  }
});

// 5. Notebook (Private per user)
app.get('/api/notes', requireAuth, async (req, res) => {
  if (!sql) return res.json({ notes: [], db: false });
  try {
    const notes = await sql`
      SELECT id, title, content, updated_at
      FROM notes
      WHERE user_id = ${req.user.id}
      ORDER BY updated_at DESC
      LIMIT 100
    `;
    res.json({ notes, db: true });
  } catch (err) {
    console.error('GET /api/notes error:', err.message);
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
    res.json({ note });
  } catch (err) {
    console.error('POST /api/notes error:', err.message);
    res.status(500).json({ error: 'Failed to save note.' });
  }
});

app.delete('/api/notes/:id', requireAuth, async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM notes WHERE id = ${req.params.id} AND user_id = ${req.user.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/notes/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete note.' });
  }
});

// 6. Chat Route (Gemini Helium + Auto-Fallback + Private Neon Saving)
app.post('/api/chat', requireAuth, async (req, res) => {
  try {
    const { message, model, history = [], chatId, plugins = {} } = req.body || {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message cannot be empty.' });
    }

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY is missing in your Render Environment Variables.'
      });
    }

    const selectedModel = model || process.env.GEMINI_MODEL?.trim() || 'gemini-helium';
    const activeChatId = chatId || `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userText = message.trim();

    let systemText =
      'You are Nebula, a sharp, helpful, flagship AI assistant. Format responses cleanly with Markdown when useful.';
    if (plugins.concise) systemText += ' Keep responses ultra-concise and direct.';
    if (plugins.coder) systemText += ' Act as a senior software engineer: provide clean, well-commented code blocks.';
    if (plugins.tutor) systemText += ' Explain concepts step-by-step like a friendly expert tutor with clear examples.';

    const safeHistory = Array.isArray(history)
      ? history
          .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-12)
          .map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          }))
      : [];

    const contents = [...safeHistory, { role: 'user', parts: [{ text: userText }] }];

    const modelsToTry = [selectedModel, 'gemini-3.5-flash-lite', 'gemini-4-carbon'].filter(
      (m, i, arr) => m && arr.indexOf(m) === i
    );

    let data = null;
    let usedModel = selectedModel;
    let lastStatus = 500;

    for (const candidateModel of modelsToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        candidateModel
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);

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
      } finally {
        clearTimeout(timeout);
      }

      lastStatus = response.status;
      const rawText = await response.text();
      try {
        data = JSON.parse(rawText);
      } catch {
        data = { error: { message: 'Gemini API returned an invalid response.' } };
      }

      if (response.ok && data?.candidates?.[0]?.content?.parts?.length) {
        usedModel = candidateModel;
        break;
      }

      if (![429, 500, 503, 504].includes(response.status)) break;
      console.warn(`Model ${candidateModel} returned ${response.status}, trying fallback...`);
    }

    if (!data || !data.candidates) {
      console.error('Gemini API error:', data);
      return res.status(lastStatus).json({
        error: data?.error?.message || `Gemini API error (${lastStatus}).`
      });
    }

    const reply = data?.candidates?.[0]?.content?.parts
      ?.map(p => p.text)
      .filter(Boolean)
      .join('\n')
      .trim();

    if (!reply) {
      return res.status(502).json({ error: 'Gemini returned an empty reply. Please try again.' });
    }

    const title = userText.length > 42 ? userText.slice(0, 42) + '...' : userText;
    if (sql) {
      try {
        await sql`
          INSERT INTO chats (id, user_id, title, model, updated_at)
          VALUES (${activeChatId}, ${req.user.id}, ${title}, ${usedModel}, NOW())
          ON CONFLICT (id)
          DO UPDATE SET updated_at = NOW(), model = EXCLUDED.model
          WHERE chats.user_id = ${req.user.id}
        `;
        await sql`
          INSERT INTO messages (chat_id, role, content)
          VALUES (${activeChatId}, 'user', ${userText}), (${activeChatId}, 'assistant', ${reply})
        `;
      } catch (dbErr) {
        console.error('Neon save error (non-fatal):', dbErr.message);
      }
    }

    res.json({ reply, model: usedModel, chatId: activeChatId, title });
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(504).json({ error: 'The Gemini request timed out. Please retry.' });
    }
    console.error('Chat route crash:', err);
    res.status(500).json({ error: 'Server error while generating a reply.' });
  }
});

// 7. Image Search Route (unchanged)
app.get('/api/images', async (req, res) => {
  const query = (req.query.q || '').toString().trim();
  if (!query) return res.status(400).json({ error: 'Please enter a search term.' });

  try {
    if (process.env.SERPER_API_KEY) {
      const r = await fetch('https://google.serper.dev/images', {
        method: 'POST',
        headers: {
          'X-API-KEY': process.env.SERPER_API_KEY.trim(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ q: query, num: 12 })
      });
      const data = await r.json();
      if (r.ok && Array.isArray(data.images)) {
        const images = data.images.map(img => ({
          title: img.title || query,
          url: img.imageUrl,
          thumbnail: img.thumbnailUrl || img.imageUrl,
          source: img.source || img.link || ''
        }));
        return res.json({ images, provider: 'serper' });
      }
    }

    if (process.env.UNSPLASH_ACCESS_KEY) {
      const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
        query
      )}&per_page=12`;
      const r = await fetch(url, {
        headers: { Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY.trim()}` }
      });
      const data = await r.json();
      if (r.ok && Array.isArray(data.results)) {
        const images = data.results.map(item => ({
          title: item.alt_description || query,
          url: item.urls.regular,
          thumbnail: item.urls.small,
          source: item.links.html
        }));
        return res.json({ images, provider: 'unsplash' });
      }
    }

    const wikiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=12` +
      `&prop=imageinfo&iiprop=url|mime&iiurlwidth=600&format=json&origin=*`;

    const r = await fetch(wikiUrl, {
      headers: { 'User-Agent': 'NebulaAI/3.2 (nebulaai.pro)' }
    });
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

    res.json({ images, provider: 'wikimedia' });
  } catch (err) {
    console.error('Image search error:', err);
    res.status(500).json({ error: 'Failed to search images. Please try again.' });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Nebula AI running on http://localhost:${PORT}`);
});