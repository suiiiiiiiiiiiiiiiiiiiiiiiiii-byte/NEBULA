
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL =
  process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

const PUBLIC_DIR = path.join(__dirname, "public");
const GROQ_URL =
  "https://api.groq.com/openai/v1/chat/completions";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8"
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8"
  });
  res.end(JSON.stringify(data));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;
    const limit = 1_000_000;

    req.on("data", chunk => {
      size += chunk.length;

      if (size > limit) {
        reject(new Error("Request body is too large"));
        req.destroy();
        return;
      }

      body += chunk.toString();
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("Invalid JSON request"));
      }
    });

    req.on("error", reject);
  });
}

async function handleChat(req, res) {
  try {
    if (!GROQ_API_KEY) {
      console.error("GROQ_API_KEY is not configured");

      return sendJson(res, 500, {
        error: "GROQ_API_KEY is not configured on the server"
      });
    }

    const body = await readRequestBody(req);
    const messages = body.messages;

    if (!Array.isArray(messages) || messages.length === 0) {
      return sendJson(res, 400, {
        error: "Messages are missing or invalid"
      });
    }

    const cleanMessages = messages
      .filter(message =>
        ["system", "user", "assistant"].includes(message.role)
      )
      .map(message => ({
        role: message.role,
        content: message.content
      }));

    if (cleanMessages.length === 0) {
      return sendJson(res, 400, {
        error: "No valid messages were provided"
      });
    }

    console.log("Sending request to Groq");

    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: cleanMessages,
        stream: false
      })
    });

    const result = await response.json();

    if (!response.ok) {
      const apiError =
        result?.error?.message || "Groq request failed";

      console.error(
        `Groq API returned status ${response.status}: ${apiError}`
      );

      return sendJson(res, response.status, {
        error: `Groq API error: ${apiError}`
      });
    }

    const answer =
      result?.choices?.[0]?.message?.content;

    if (!answer) {
      console.error("Groq returned an empty response");

      return sendJson(res, 502, {
        error: "Groq returned an empty response"
      });
    }

    console.log("Groq response received successfully");

    return sendJson(res, 200, {
      message: {
        role: "assistant",
        content: answer
      },
      done: true,
      model: GROQ_MODEL
    });

  } catch (error) {
    console.error("Chat request failed:", error.message);

    if (!res.headersSent) {
      return sendJson(res, 500, {
        error: error.message || "Chat request failed"
      });
    }
  }
}

function serveStatic(req, res) {
  let pathname;

  try {
    pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname
    );
  } catch {
    return sendJson(res, 400, {
      error: "Invalid URL"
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
    filePath !== PUBLIC_DIR &&
    !filePath.startsWith(PUBLIC_DIR + path.sep)
  ) {
    return sendJson(res, 403, {
      error: "Forbidden"
    });
  }

  fs.readFile(filePath, (error, file) => {
    if (error) {
      return sendJson(res, 404, {
        error: "File not found"
      });
    }

    const extension = path.extname(filePath).toLowerCase();

    res.writeHead(200, {
      "Content-Type":
        MIME_TYPES[extension] || "application/octet-stream"
    });

    res.end(file);
  });
}

const server = http.createServer((req, res) => {
  const pathname = new URL(
    req.url,
    "http://localhost"
  ).pathname;

  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      status: "ok",
      provider: "Groq",
      configured: Boolean(GROQ_API_KEY)
    });
  }

  if (req.method === "GET" && pathname === "/api/models") {
    return sendJson(res, 200, {
      models: [
        {
          name: GROQ_MODEL,
          model: GROQ_MODEL
        }
      ]
    });
  }

  if (req.method === "POST" && pathname === "/api/chat") {
    return handleChat(req, res);
  }

  if (req.method === "GET") {
    return serveStatic(req, res);
  }

  return sendJson(res, 404, {
    error: "Route not found"
  });
});

server.listen(PORT, () => {
  console.log(`Nebula server running on port ${PORT}`);
  console.log("AI provider: Groq");
  console.log(`Model: ${GROQ_MODEL}`);
  console.log(
    `GROQ_API_KEY configured: ${Boolean(GROQ_API_KEY)}`
  );
});
