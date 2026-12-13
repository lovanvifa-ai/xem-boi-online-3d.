
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const OpenAI = require("openai");

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

const PORT = process.env.PORT || 10000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || "missing"
});

let queue = [];
let currentGuest = null;
let answered = [];

function broadcast(data) {
  const message = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}

function isAdmin(req) {
  return ADMIN_PASSWORD &&
    req.headers["x-admin-password"] === ADMIN_PASSWORD;
}

function sendState(res) {
  res.json({
    ok: true,
    queue,
    currentGuest,
    answered
  });
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "XEM BOI ONLINE 3D" });
});

app.get("/api/state", (req, res) => {
  sendState(res);
});

// Chưa có quà được xác minh: không cấp lượt miễn phí.
app.post("/api/ask", (req, res) => {
  return res.status(403).json({
    ok: false,
    error: "Bạn cần gửi quà TikTok và được hệ thống xác nhận trước khi đặt câu hỏi."
  });
});

// API nội bộ để thêm khách sau khi kết nối nguồn quà đã xác minh.
// Không mở quyền thêm lượt công khai.
app.post("/api/gifts/verified", (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Không có quyền." });
  }

  const giftEventId = String(req.body.giftEventId || "").trim();
  const name = String(req.body.name || "Khách bí ẩn").trim();
  const giftName = String(req.body.giftName || "Quà TikTok").trim();
  const question = String(req.body.question || "").trim();

  if (!giftEventId) {
    return res.status(400).json({ error: "Thiếu mã sự kiện quà." });
  }

  if (queue.some(x => x.giftEventId === giftEventId) ||
      (currentGuest && currentGuest.giftEventId === giftEventId) ||
      answered.some(x => x.giftEventId === giftEventId)) {
    return res.status(409).json({ error: "Quà này đã được xử lý." });
  }

  const guest = {
    id: Date.now().toString(),
    giftEventId,
    name: name.slice(0, 40),
    giftName: giftName.slice(0, 80),
    question: question.slice(0, 1000),
    time: new Date().toISOString()
  };

  queue.push(guest);
  broadcast({ type: "state", queue, currentGuest, answered });
  res.json({ ok: true, guest });
});

app.post("/api/admin/next", (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Sai mật khẩu quản trị." });
  }

  currentGuest = queue.shift() || null;
  broadcast({ type: "state", queue, currentGuest, answered });
  sendState(res);
});

app.post("/api/admin/answer", async (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Sai mật khẩu quản trị." });
  }

  if (!currentGuest) {
    return res.status(400).json({ error: "Chưa có khách đang hỏi." });
  }

  if (!currentGuest.question) {
    return res.status(400).json({
      error: "Khách đã có lượt. Hãy nhập câu hỏi trước khi trả lời."
    });
  }

  try {
    const result = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "Bạn là thầy bói nam trẻ, vui vẻ, thân thiện và huyền bí. Hãy trả lời bằng tiếng Việt tự nhiên, đầy đủ, dễ hiểu. Chỉ xem bói giải trí, không khẳng định chắc chắn tương lai, không đưa lời khuyên y tế, tài chính hoặc nguy hiểm."
        },
        {
          role: "user",
          content: currentGuest.question
        }
      ]
    });

    const answer = result.choices[0].message.content || "Hãy thử hỏi thầy một câu khác nhé.";

    const finished = {
      ...currentGuest,
      answer,
      answeredAt: new Date().toISOString()
    };

    answered.unshift(finished);
    answered = answered.slice(0, 30);

    broadcast({
      type: "answer",
      guest: currentGuest,
      answer
    });

    currentGuest = null;
    broadcast({ type: "state", queue, currentGuest, answered });

    res.json({ ok: true, answer });
  } catch (error) {
    console.error("AI error:", error.message);
    res.status(500).json({
      error: "AI gặp lỗi. Hãy kiểm tra OPENAI_API_KEY trên Render."
    });
  }
});

app.post("/api/admin/question", (req, res) => {
  if (!isAdmin(req)) {
    return res.status(401).json({ error: "Sai mật khẩu quản trị." });
  }

  if (!currentGuest) {
    return res.status(400).json({ error: "Chưa có khách đang hỏi." });
  }

  currentGuest.question = String(req.body.question || "").trim().slice(0, 1000);

  if (!currentGuest.question) {
    return res.status(400).json({ error: "Câu hỏi không được để trống." });
  }

  broadcast({ type: "state", queue, currentGuest, answered });
  res.json({ ok: true, currentGuest });
});

wss.on("connection", socket => {
  socket.send(JSON.stringify({
    type: "state",
    queue,
    currentGuest,
    answered
  }));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("XEM BOI ONLINE 3D running on port " + PORT);
});
