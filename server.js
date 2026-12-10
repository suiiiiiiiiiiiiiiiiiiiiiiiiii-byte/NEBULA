
require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { pool } = require("./db");

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, "public");

function json(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json"
  });
  res.end(JSON.stringify(data));
}

function body(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 2_000_000) {
        reject(new Error("Request too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

async function images(query) {
  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: query,
    gsrnamespace: "6",
    gsrlimit: "8",
    prop: "imageinfo",
    iiprop: "url",
    iiurlwidth: "700",
    format: "json"
  });

  const response = await fetch(
    `https://commons.wikimedia.org/w/api.php?${params}`
  );

  if (!response.ok) throw new Error("Image provider unavailable");

  const data = await response.json();

  return Object.values(data.query?.pages || {})
    .map(page => {
      const info = page.imageinfo?.[0];
      if (!info?.thumburl) return null;

      return {
        url: info.thumburl,
        title: page.title.replace(/^File:/, ""),
        source: info.descriptionurl
      };
    })
    .filter(Boolean);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (url.pathname === "/api/health") {
      return json(res, 200, { status: "ok" });
    }

    if (url.pathname === "/api/images" && req.method === "GET") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q || q.length > 150) {
        return json(res, 400, { error: "Invalid query" });
      }
      return json(res, 200, { images: await images(q) });
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      const input = await body(req);
      const message = String(input.message || "").trim();

      if (!message) return json(res, 400, { error: "Message required" });

      const response = await fetch(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
            messages: [{ role: "user", content: message }]
          })
        }
      );

      const result = await response.json();
      if (!response.ok) {
        return json(res, 502, { error: "AI service failed" });
      }

      return json(res, 200, {
        reply: result.choices?.[0]?.message?.content || ""
      });
    }

    if (url.pathname === "/api/projects" && req.method === "GET") {
      const result = await pool.query(
        "SELECT * FROM projects ORDER BY created_at DESC"
      );
      return json(res, 200, result.rows);
    }

    if (url.pathname === "/api/projects" && req.method === "POST") {
      const input = await body(req);
      const result = await pool.query(
        "INSERT INTO projects(name, description) VALUES($1,$2) RETURNING *",
        [input.name || "New Project", input.description || ""]
      );
      return json(res, 201, result.rows[0]);
    }

    if (url.pathname === "/api/chats" && req.method === "GET") {
      const result = await pool.query(
        "SELECT * FROM chats ORDER BY updated_at DESC"
      );
      return json(res, 200, result.rows);
    }

    if (url.pathname === "/api/chats" && req.method === "POST") {
      const input = await body(req);
      const result = await pool.query(
        "INSERT INTO chats(title, project_id) VALUES($1,$2) RETURNING *",
        [input.title || "New Chat", input.project_id || null]
      );
      return json(res, 201, result.rows[0]);
    }

    const match = url.pathname.match(/^\/api\/chats\/(\d+)\/messages$/);

    if (match && req.method === "GET") {
      const result = await pool.query(
        "SELECT * FROM messages WHERE chat_id=$1 ORDER BY created_at",
        [match[1]]
      );
      return json(res, 200, result.rows);
    }

    if (match && req.method === "POST") {
      const input = await body(req);
      const result = await pool.query(
        "INSERT INTO messages(chat_id,role,content) VALUES($1,$2,$3) RETURNING *",
        [match[1], input.role, input.content || ""]
      );
      await pool.query(
        "UPDATE chats SET updated_at=NOW() WHERE id=$1",
        [match[1]]
      );
      return json(res, 201, result.rows[0]);
    }

    if (url.pathname === "/api/library" && req.method === "GET") {
      const result = await pool.query(
        "SELECT id,name,file_type,created_at FROM library ORDER BY created_at DESC"
      );
      return json(res, 200, result.rows);
    }

    if (url.pathname === "/api/library" && req.method === "POST") {
      const input = await body(req);
      if (!input.name || !input.file_data) {
        return json(res, 400, { error: "File data required" });
      }
      return json(res, 400, {
        error: "File storage is not enabled in this baseline"
      });
    }

    if (req.method === "GET") {
      const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = path.resolve(PUBLIC, requested);

      if (!file.startsWith(PUBLIC + path.sep)) {
        return json(res, 403, { error: "Forbidden" });
      }

      fs.readFile(file, (error, content) => {
        if (error) {
          res.writeHead(404);
          return res.end("Not found");
        }

        const ext = path.extname(file);
        const types = {
          ".html": "text/html",
          ".css": "text/css",
          ".js": "application/javascript"
        };

        res.writeHead(200, {
          "Content-Type": types[ext] || "application/octet-stream"
        });
        res.end(content);
      });
      return;
    }

    json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent) json(res, 500, { error: "Server error" });
  }
});

server.listen(PORT, () => {
  console.log(`NEBULA running on ${PORT}`);
});
