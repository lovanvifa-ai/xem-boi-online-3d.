
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const OpenAI = require("openai");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json());
app.use(express.static("public"));

const PORT = process.env.PORT || 10000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || "missing"
});

let queue = [];
let currentGuest = null;

function broadcast(data) {
  const message = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "XEM BOI ONLINE 3D" });
});

app.get("/api/state", (req, res) => {
  res.json({ ok: true, queue, currentGuest });
});

app.post("/api/ask", (req, res) => {
  const question = String(req.body.question || "").trim();
  const name = String(req.body.name || "Khách bí ẩn").trim();

  if (!question) {
    return res.status(400).json({ error: "Bạn chưa nhập câu hỏi." });
  }

  const guest = {
    id: Date.now().toString(),
    name: name.slice(0, 40),
    question: question.slice(0, 1000),
    time: new Date().toISOString()
  };

  queue.push(guest);
  broadcast({ type: "state", queue, currentGuest });
  res.json({ ok: true, guest });
});

app.post("/api/admin/next", (req, res) => {
  if (!ADMIN_PASSWORD ||
      req.headers["x-admin-password"] !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Sai mật khẩu quản trị." });
  }

  currentGuest = queue.shift() || null;
  broadcast({ type: "state", queue, currentGuest });
  res.json({ ok: true, queue, currentGuest });
});

app.post("/api/admin/answer", async (req, res) => {
  if (!ADMIN_PASSWORD ||
      req.headers["x-admin-password"] !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: "Sai mật khẩu quản trị." });
  }

  if (!currentGuest) {
    return res.status(400).json({ error: "Chưa có khách đang hỏi." });
  }

  try {
    const result = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "Bạn là thầy bói vui vẻ, thân thiện, huyền bí. Trả lời tiếng Việt tự nhiên, đầy đủ nhưng ngắn gọn. Xem bói chỉ mang tính giải trí, không khẳng định chắc chắn tương lai và không hướng dẫn quyết định y tế, tài chính hoặc nguy hiểm."
        },
        {
          role: "user",
          content: currentGuest.question
        }
      ]
    });

    const answer = result.choices[0].message.content;
    broadcast({ type: "answer", guest: currentGuest, answer });
    res.json({ ok: true, answer });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "AI gặp lỗi. Hãy kiểm tra OPENAI_API_KEY trên Render." });
  }
});

wss.on("connection", socket => {
  socket.send(JSON.stringify({ type: "state", queue, currentGuest }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("XEM BOI ONLINE running on port " + PORT);
});
