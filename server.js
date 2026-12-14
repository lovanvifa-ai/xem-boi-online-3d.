
import express from "express";
import OpenAI from "openai";
import path from "path";
import { fileURLToPath } from "url";
import { TikTokLiveConnection, WebcastEvent } from "tiktok-live-connector";

const app = express();
const PORT = process.env.PORT || 10000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIKTOK_USERNAME = (process.env.TIKTOK_USERNAME || "vitieubao2012").replace("@", "");
const MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let connection = null;
let connected = false;
let connecting = false;
let reconnectTimer = null;
let reconnectDelay = 10000;

const clients = new Set();
const queue = [];
const history = [];
const recentAnswers = new Map();
const recentGreetings = new Map();

let processing = false;
let lastError = "";

function sendEvent(data) {
  const message = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    try {
      client.write(message);
    } catch {
      clients.delete(client);
    }
  }
}

function addHistory(item) {
  history.unshift(item);
  if (history.length > 30) history.pop();
}

function getName(user) {
  return user?.nickname ||
    user?.displayId ||
    user?.uniqueId ||
    "Khách";
}

function getUsername(user) {
  return user?.uniqueId ||
    user?.displayId ||
    getName(user);
}

function addToQueue(name, question) {
  if (!openai) {
    sendEvent({
      type: "notice",
      message: "Chưa cài OPENAI_API_KEY trên Render."
    });
    return;
  }

  const key = name.toLowerCase();
  const now = Date.now();

  if (recentAnswers.has(key) && now - recentAnswers.get(key) < 10000) {
    return;
  }

  recentAnswers.set(key, now);

  if (queue.length >= 20) {
    sendEvent({
      type: "notice",
      message: "Hàng chờ đang đông, vui lòng đợi."
    });
    return;
  }

  queue.push({
    name,
    question,
    createdAt: now
  });

  sendEvent({
    type: "queue",
    queue
  });

  processQueue();
}

async function processQueue() {
  if (processing || !openai) return;

  processing = true;

  try {
    while (queue.length > 0) {
      const guest = queue.shift();

      sendEvent({
        type: "queue",
        queue
      });

      sendEvent({
        type: "guest_start",
        name: guest.name,
        question: guest.question
      });

      let answer = "";

      try {
        const result = await openai.responses.create({
          model: MODEL,
          instructions: `
Bạn là một thầy bói vui vẻ trong chương trình giải trí TikTok LIVE.
Hãy trả lời bằng tiếng Việt tự nhiên, thân thiện, dễ nghe.
Lời xem bói chỉ mang tính giải trí, không khẳng định tương lai là sự thật.
Không đưa ra lời khuyên nguy hiểm về sức khỏe, tiền bạc hoặc pháp luật.
Trả lời ngắn khoảng 40 đến 80 từ.
Gọi người xem bằng tên nếu phù hợp.
          `,
          input: `Tên người xem: ${guest.name}\nCâu hỏi: ${guest.question}`
        });

        answer = result.output_text?.trim() || "Thầy chưa nghĩ ra lời phán, con thử hỏi lại nhé.";
      } catch (error) {
        console.error("Lỗi OpenAI:", error.message);
        answer = "Thầy đang gặp chút trục trặc, con vui lòng hỏi lại sau nhé.";
      }

      const item = {
        type: "answer",
        name: guest.name,
        question: guest.question,
        answer,
        time: new Date().toISOString()
      };

      addHistory(item);
      sendEvent(item);
    }
  } finally {
    processing = false;
  }
}

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  clients.add(res);

  res.write(`data: ${JSON.stringify({
    type: "notice",
    message: "Đã kết nối giao diện."
  })}\n\n`);

  const heartbeat = setInterval(() => {
    res.write(": heartbeat\n\n");
  }, 20000);

  req.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    connected,
    aiReady: !!openai,
    username: TIKTOK_USERNAME,
    tiktokStatus: connected ? "Đã kết nối" : "Chưa kết nối",
    aiStatus: openai ? "AI sẵn sàng" : "Thiếu API key",
    lastError
  });
});

app.get("/api/health", (req, res) => {
  res.json({ ok: true, connected, aiReady: !!openai });
});

app.get("/api/state", (req, res) => {
  res.json({
    queue,
    history
  });
});

app.post("/api/ask", (req, res) => {
  const name = String(req.body?.name || "Khách").slice(0, 50);
  const question = String(req.body?.question || "").trim().slice(0, 500);

  if (!question) {
    return res.status(400).json({ error: "Bạn chưa nhập câu hỏi." });
  }

  addToQueue(name, question);
  res.json({ success: true });
});

function scheduleReconnect() {
  if (reconnectTimer) return;

  connected = false;
  connecting = false;

  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 1.5, 60000);

  sendEvent({
    type: "notice",
    message: `Mất kết nối TikTok. Đang thử kết nối lại sau ${Math.round(delay / 1000)} giây.`
  });

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startTikTok();
  }, delay);
}

async function startTikTok() {
  if (connecting || connected) return;

  connecting = true;
  lastError = "";

  try {
    sendEvent({
      type: "notice",
      message: `Đang kết nối TikTok @${TIKTOK_USERNAME}...`
    });

    const live = new TikTokLiveConnection(TIKTOK_USERNAME);
    connection = live;

    live.on("connected", () => {
      if (connection !== live) return;

      connected = true;
      connecting = false;
      reconnectDelay = 10000;
      lastError = "";

      sendEvent({
        type: "notice",
        message: "TikTok LIVE đã kết nối thành công!"
      });
    });

    live.on("disconnected", () => {
      if (connection !== live) return;
      scheduleReconnect();
    });

    live.on("error", (error) => {
      lastError = error?.message || String(error);
      console.error("TikTok lỗi:", lastError);
      sendEvent({
        type: "error",
        message: lastError
      });
      scheduleReconnect();
    });

    live.on(WebcastEvent.MEMBER, (event) => {
      const user = event.user;
      const name = getName(user);
      const key = getUsername(user).toLowerCase();
      const now = Date.now();

      if (recentGreetings.has(key) && now - recentGreetings.get(key) < 60000) {
        return;
      }

      recentGreetings.set(key, now);

      sendEvent({
        type: "member_join",
        name
      });

      sendEvent({
        type: "notice",
        message: `${name} vừa vào phòng LIVE.`
      });
    });

    live.on(WebcastEvent.CHAT, (event) => {
      const user = event.user;
      const name = getName(user);
      const comment = String(event.content || event.comment || "").trim();

      if (!comment) return;

      sendEvent({
        type: "chat_received",
        name,
        comment,
        username: getUsername(user)
      });

      // Bỏ qua bình luận chỉ có biểu tượng hoặc quá ngắn.
      if (comment.length < 2) return;

      addToQueue(name, comment);
    });

    live.on(WebcastEvent.GIFT, (event) => {
      const user = event.user;
      const name = getName(user);
      const gift = event.giftDetails?.giftName ||
        event.giftName ||
        event.gift?.name ||
        "quà";

      const count = event.repeatCount || event.count || 1;

      // Chỉ xử lý lượt cuối của quà tặng theo chuỗi.
      if (event.giftType === 1 && event.repeatEnd === false) return;

      sendEvent({
        type: "gift_received",
        name,
        gift,
        count
      });

      sendEvent({
        type: "notice",
        message: `${name} gửi ${gift} x${count}.`
      });
    });

    await live.connect();

    if (connection === live) {
      connected = true;
      connecting = false;
      reconnectDelay = 10000;
    }
  } catch (error) {
    lastError = error?.message || String(error);
    console.error("Không kết nối được TikTok:", lastError);

    connected = false;
    connecting = false;

    sendEvent({
      type: "error",
      message: "Không kết nối được TikTok: " + lastError
    });

    scheduleReconnect();
  }
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server đang chạy tại cổng ${PORT}`);
  console.log(`TikTok: @${TIKTOK_USERNAME}`);

  if (!openai) {
    console.log("CẢNH BÁO: Chưa có OPENAI_API_KEY.");
  }

  startTikTok();
});
