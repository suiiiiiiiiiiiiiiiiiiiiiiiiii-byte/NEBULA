
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL =
  process.env.GROQ_MODEL || "openai/gpt-oss-120b";

const PUBLIC_DIR = path.resolve(__dirname, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

function sendJSON(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });

  res.end(JSON.stringify(data));
}

function serveStatic(req, res, pathname) {
  let decodedPath;

  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendJSON(res, 400, { error: "Invalid URL" });
    return;
  }

  if (decodedPath.includes("\0")) {
    sendJSON(res, 400, { error: "Invalid path" });
    return;
  }

  if (decodedPath === "/") {
    decodedPath = "/index.html";
  }

  const filePath = path.resolve(
    PUBLIC_DIR,
    "." + decodedPath
  );

  // Prevent requests from accessing files outside public.
  if (
    filePath !== PUBLIC_DIR &&
    !filePath.startsWith(PUBLIC_DIR + path.sep)
  ) {
    sendJSON(res, 403, { error: "Forbidden" });
    return;
  }

  fs.stat(filePath, (statError, stats) => {
    if (statError || !stats.isFile()) {
      sendJSON(res, 404, { error: "File not found" });
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const contentType =
      MIME_TYPES[extension] || "application/octet-stream";

    const headers = {
      "Content-Type": contentType,
      "Cache-Control": "no-cache"
    };

    res.writeHead(200, headers);

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);

    stream.on("error", () => {
      if (!res.headersSent) {
        sendJSON(res, 500, { error: "File read error" });
      } else {
        res.destroy();
      }
    });

    stream.pipe(res);
  });
}

async function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;

    req.on("data", chunk => {
      size += chunk.length;

      if (size > 1024 * 1024) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }

      body += chunk;
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });

    req.on("error", reject);
  });
}

async function handleChat(req, res) {
  if (!GROQ_API_KEY) {
    return sendJSON(res, 500, {
      error: "GROQ_API_KEY is not configured"
    });
  }

  try {
    const body = await readRequestBody(req);

    let messages = body.messages;

    if (!Array.isArray(messages)) {
      if (typeof body.message === "string") {
        messages = [
          { role: "user", content: body.message }
        ];
      } else {
        return sendJSON(res, 400, {
          error: "A messages array or message string is required"
        });
      }
    }

    if (
      messages.length === 0 ||
      messages.some(
        item =>
          !item ||
          !["system", "user", "assistant"].includes(item.role) ||
          typeof item.content !== "string"
      )
    ) {
      return sendJSON(res, 400, {
        error: "Invalid messages format"
      });
    }

    const groqResponse = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${GROQ_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages,
          temperature: 0.7,
          max_tokens: 2048
        })
      }
    );

    const result = await groqResponse.json();

    if (!groqResponse.ok) {
      console.error("Groq API error:", result);

      return sendJSON(res, groqResponse.status, {
        error:
          result.error?.message ||
          "Groq API request failed"
      });
    }

    const answer =
      result.choices?.[0]?.message?.content;

    if (typeof answer !== "string") {
      return sendJSON(res, 502, {
        error: "Invalid response from Groq"
      });
    }

    return sendJSON(res, 200, {
      message: {
        role: "assistant",
        content: answer
      },
      done: true,
      model: GROQ_MODEL
    });

  } catch (error) {
    console.error("Chat error:", error);

    return sendJSON(res, 500, {
      error: error.message || "Chat request failed"
    });
  }
}

const server = http.createServer(async (req, res) => {
  const parsedURL = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`
  );

  const pathname = parsedURL.pathname;

  // Health check
  if (
    pathname === "/api/health" &&
    req.method === "GET"
  ) {
    return sendJSON(res, 200, {
      status: "ok",
      service: "Nebula",
      model: GROQ_MODEL
    });
  }

  // Available model
  if (
    pathname === "/api/models" &&
    req.method === "GET"
  ) {
    return sendJSON(res, 200, {
      models: [GROQ_MODEL],
      default: GROQ_MODEL
    });
  }

  // AI chat
  if (
    pathname === "/api/chat" &&
    req.method === "POST"
  ) {
    return handleChat(req, res);
  }

  // Static website files
  if (
    req.method === "GET" ||
    req.method === "HEAD"
  ) {
    return serveStatic(req, res, pathname);
  }

  return sendJSON(res, 405, {
    error: "Method not allowed"
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Nebula running on port ${PORT}`);
  console.log(`Model: ${GROQ_MODEL}`);
  console.log(`Public directory: ${PUBLIC_DIR}`);
});
