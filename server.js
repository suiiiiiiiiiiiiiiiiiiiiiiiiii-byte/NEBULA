require('dotenv').config();
const express = require('express');
const path = require('path');
const { neon } = require('@neondatabase/serverless');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Neon PostgreSQL setup (using @neondatabase/serverless HTTP driver)
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL.trim()) : null;

async function initDB() {
  if (!sql) {
    console.warn('DATABASE_URL not set — running without Neon persistence.');
    return;
  }
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        model TEXT DEFAULT 'gemini-helium',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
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
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        url TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    console.log('Neon database tables ready.');
  } catch (err) {
    console.error('Neon init error:', err.message);
  }
}

initDB();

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
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon (Deep Reasoning)' },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite (Ultra Fast)' }
    ]
  });
});

// 3. Saved Chats (Neon)
app.get('/api/chats', async (req, res) => {
  if (!sql) return res.json({ chats: [], db: false });
  try {
    const chats = await sql`
      SELECT id, title, model, created_at, updated_at
      FROM chats
      ORDER BY updated_at DESC
      LIMIT 50
    `;
    res.json({ chats, db: true });
  } catch (err) {
    console.error('GET /api/chats error:', err);
    res.status(500).json({ error: 'Failed to load chats from Neon.' });
  }
});

app.get('/api/chats/:id/messages', async (req, res) => {
  if (!sql) return res.json({ messages: [] });
  try {
    const messages = await sql`
      SELECT id, role, content, created_at
      FROM messages
      WHERE chat_id = ${req.params.id}
      ORDER BY id ASC
    `;
    res.json({ messages });
  } catch (err) {
    console.error('GET /api/chats/:id/messages error:', err);
    res.status(500).json({ error: 'Failed to load messages.' });
  }
});

app.delete('/api/chats/:id', async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM chats WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/chats/:id error:', err);
    res.status(500).json({ error: 'Failed to delete chat.' });
  }
});

// 4. Library (Saved replies & images)
app.get('/api/library', async (req, res) => {
  if (!sql) return res.json({ items: [], db: false });
  try {
    const items = await sql`
      SELECT id, type, title, content, url, created_at
      FROM library_items
      ORDER BY created_at DESC
      LIMIT 100
    `;
    res.json({ items, db: true });
  } catch (err) {
    console.error('GET /api/library error:', err);
    res.status(500).json({ error: 'Failed to load library.' });
  }
});

app.post('/api/library', async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB not configured.' });
  try {
    const { type = 'text', title = 'Saved item', content = '', url = '' } = req.body || {};
    const id = `lib_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [item] = await sql`
      INSERT INTO library_items (id, type, title, content, url)
      VALUES (${id}, ${type}, ${title}, ${content}, ${url})
      RETURNING id, type, title, content, url, created_at
    `;
    res.json({ item });
  } catch (err) {
    console.error('POST /api/library error:', err);
    res.status(500).json({ error: 'Failed to save to library.' });
  }
});

app.delete('/api/library/:id', async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM library_items WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/library/:id error:', err);
    res.status(500).json({ error: 'Failed to delete library item.' });
  }
});

// 5. Notebook (Persistent notes)
app.get('/api/notes', async (req, res) => {
  if (!sql) return res.json({ notes: [], db: false });
  try {
    const notes = await sql`
      SELECT id, title, content, updated_at
      FROM notes
      ORDER BY updated_at DESC
      LIMIT 100
    `;
    res.json({ notes, db: true });
  } catch (err) {
    console.error('GET /api/notes error:', err);
    res.status(500).json({ error: 'Failed to load notes.' });
  }
});

app.post('/api/notes', async (req, res) => {
  if (!sql) return res.status(503).json({ error: 'Neon DB not configured.' });
  try {
    const { id, title = 'Untitled Note', content = '' } = req.body || {};
    const noteId = id || `note_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [note] = await sql`
      INSERT INTO notes (id, title, content, updated_at)
      VALUES (${noteId}, ${title}, ${content}, NOW())
      ON CONFLICT (id)
      DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content, updated_at = NOW()
      RETURNING id, title, content, updated_at
    `;
    res.json({ note });
  } catch (err) {
    console.error('POST /api/notes error:', err);
    res.status(500).json({ error: 'Failed to save note.' });
  }
});

app.delete('/api/notes/:id', async (req, res) => {
  if (!sql) return res.json({ ok: true });
  try {
    await sql`DELETE FROM notes WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /api/notes/:id error:', err);
    res.status(500).json({ error: 'Failed to delete note.' });
  }
});

// 6. Revamped Chat Route (Gemini Helium API + Neon Saving + Plugins)
app.post('/api/chat', async (req, res) => {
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

    const selectedModel = model || 'gemini-helium';
    const activeChatId = chatId || `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userText = message.trim();

    // Build plugin-aware system instructions
    let systemText =
      'You are Nebula, a sharp, helpful, flagship AI assistant. Format responses cleanly with Markdown when useful.';
    if (plugins.concise) {
      systemText += ' Keep responses ultra-concise and direct.';
    }
    if (plugins.coder) {
      systemText += ' Act as a senior software engineer: provide clean, well-commented code blocks and brief explanations.';
    }
    if (plugins.tutor) {
      systemText += ' Explain concepts step-by-step like a friendly expert tutor with clear examples.';
    }

    // Load safe history
    const safeHistory = Array.isArray(history)
      ? history
          .filter(
            m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
          )
          .slice(-12)
          .map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          }))
      : [];

    const contents = [
      ...safeHistory,
      { role: 'user', parts: [{ text: userText }] }
    ];

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      selectedModel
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

    const rawText = await response.text();
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({ error: 'Gemini API returned an invalid response.' });
    }

    if (!response.ok) {
      console.error('Gemini API error:', data);
      return res.status(response.status).json({
        error: data?.error?.message || `Gemini API error (${response.status}).`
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

    // Save to Neon PostgreSQL if configured
    const title = userText.length > 42 ? userText.slice(0, 42) + '...' : userText;
    if (sql) {
      try {
        await sql`
          INSERT INTO chats (id, title, model, updated_at)
          VALUES (${activeChatId}, ${title}, ${selectedModel}, NOW())
          ON CONFLICT (id)
          DO UPDATE SET updated_at = NOW(), model = EXCLUDED.model
        `;
        await sql`
          INSERT INTO messages (chat_id, role, content)
          VALUES (${activeChatId}, 'user', ${userText}), (${activeChatId}, 'assistant', ${reply})
        `;
      } catch (dbErr) {
        console.error('Neon save error (non-fatal):', dbErr.message);
      }
    }

    res.json({ reply, model: selectedModel, chatId: activeChatId, title });
  } catch (err) {
    if (err.name === 'AbortError') {
      return res.status(504).json({ error: 'The Gemini request timed out. Please retry.' });
    }
    console.error('Chat route crash:', err);
    res.status(500).json({ error: 'Server error while generating a reply.' });
  }
});

// 7. Image Search Route (unchanged behavior)
app.get('/api/images', async (req, res) => {
  const query = (req.query.q || '').toString().trim();
  if (!query) {
    return res.status(400).json({ error: 'Please enter a search term.' });
  }

  try {
    // Option A: Serper if configured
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

    // Option B: Unsplash if configured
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

    // Option C: Keyless fallback (Wikimedia Commons)
    const wikiUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
      `&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=12` +
      `&prop=imageinfo&iiprop=url|mime&iiurlwidth=600&format=json&origin=*`;

    const r = await fetch(wikiUrl, {
      headers: { 'User-Agent': 'NebulaAI/3.0 (nebula-lc2i.onrender.com)' }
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

// Fallback to index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Nebula AI running on http://localhost:${PORT}`);
});