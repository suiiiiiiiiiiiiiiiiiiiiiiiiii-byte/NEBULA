const http = require("http");
const fs = require("fs");
const path = require("path");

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
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8"
};

function sendJSON(res, status, data) {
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

      if (size > 1024 * 1024) {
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
        reject(new Error("Invalid JSON request."));
      }
    });

    req.on("error", reject);
  });
}

async function handleChat(req, res) {
  if (!API_KEY) {
    return sendJSON(res, 500, {
      error: "AI service is not configured."
    });
  }

  let body;

  try {
    body = await readBody(req);
  } catch (error) {
    return sendJSON(res, 400, {
      error: error.message
    });
  }

  const message = body.message;

  if (typeof message !== "string" || !message.trim()) {
    return sendJSON(res, 400, {
      error: "Please enter a message."
    });
  }

  if (message.length > 12000) {
    return sendJSON(res, 400, {
      error: "Message is too long."
    });
  }

  try {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${API_KEY}`,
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
              content: message.trim()
            }
          ],
          temperature: 0.7,
          max_completion_tokens: 2048
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("AI provider error:", response.status, result);

      return sendJSON(res, 502, {
        error: "The AI service could not complete your request. Please try again."
      });
    }

    const reply = result.choices?.[0]?.message?.content;

    if (typeof reply !== "string" || !reply.trim()) {
      console.error("Unexpected AI response structure.");

      return sendJSON(res, 502, {
        error: "The AI service returned an empty response."
      });
    }

    return sendJSON(res, 200, {
      reply: reply.trim()
    });

  } catch (error) {
    console.error("Chat request failed:", error);

    return sendJSON(res, 500, {
      error: "Unable to connect to the AI service."
    });
  }
}

function serveStatic(req, res) {
  let pathname;

  try {
    pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname
    );
  } catch {
    return sendJSON(res, 400, {
      error: "Invalid URL."
    });
  }

  if (pathname === "/") {
    pathname = "/index.html";
  }

  const filePath = path.resolve(
    PUBLIC_DIR,
    "." + pathname
  );

  if (
    !filePath.startsWith(PUBLIC_DIR + path.sep) &&
    filePath !== path.join(PUBLIC_DIR, "index.html")
  ) {
    return sendJSON(res, 403, {
      error: "Access denied."
    });
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      return sendJSON(res, 404, {
        error: "File not found."
      });
    }

    const ext = path.extname(filePath).toLowerCase();

    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff"
    });

    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/api/health") {
    return sendJSON(res, 200, {
      status: "online",
      name: "NEBULA"
    });
  }

  if (req.method === "POST" && req.url === "/api/chat") {
    return handleChat(req, res);
  }

  if (req.method === "GET") {
    return serveStatic(req, res);
  }

  return sendJSON(res, 405, {
    error: "Method not allowed."
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NEBULA running on port ${PORT}`);
});
