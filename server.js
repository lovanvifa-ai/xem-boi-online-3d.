
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import {
  TikTokLiveConnection,
  WebcastEvent
} from "tiktok-live-connector";

const app = express();
const PORT = process.env.PORT || 10000;
const USERNAME = process.env.TIKTOK_USERNAME || "vitieubao2012";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let connection = null;
let connected = false;
let connecting = false;
let blocked = false;
let lastError = "";
let retryTimer = null;

const clients = new Set();
const queue = [];
const history = [];
const recentGreetings = new Map();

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

function notice(message) {
  sendEvent({ type: "notice", message });
}

function addHistory(item) {
  history.unshift({
    ...item,
    time: new Date().toISOString()
  });
  if (history.length > 50) history.pop();
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function makeChatReply(name, comment) {
  const text = String(comment || "").toLowerCase();

  if (/xin chào|chào thầy|hello|hi\b/.test(text)) {
    return `Thầy chào ${name}! Chúc con hôm nay gặp nhiều may mắn nhé!`;
  }

  if (/tình yêu|tình duyên|người yêu|crush/.test(text)) {
    return `${name}, đường tình duyên của con đang có nhiều điều thú vị. Hãy mở lòng và trân trọng người thật lòng với mình nhé!`;
  }

  if (/tiền|tài lộc|giàu|may mắn/.test(text)) {
    return `${name}, lời bói vui hôm nay nhắc con biết nắm bắt cơ hội và chi tiêu hợp lý. Chúc con tài lộc hanh thông!`;
  }

  if (/công việc|sự nghiệp|học tập/.test(text)) {
    return `${name}, hãy kiên trì với mục tiêu của mình. Những cố gắng nhỏ hôm nay có thể tạo nên kết quả tốt ngày mai!`;
  }

  if (/bói|xem bói|xem cho/.test(text)) {
    return `${name}, thầy đã nhận được lời nhắn. Hãy gửi quà tặng để mở màn lời phán vui dành riêng cho con nhé!`;
  }

  if (/cảm ơn|thanks/.test(text)) {
    return `Thầy cảm ơn ${name} đã ghé thăm. Chúc con luôn vui vẻ và bình an!`;
  }

  return randomItem([
    `${name}, thầy đã nghe thấy lời nhắn của con. Chúc con một ngày thật nhiều niềm vui!`,
    `${name}, hãy luôn tin vào bản thân và cố gắng mỗi ngày nhé!`,
    `Thầy gửi ${name} một lời chúc bình an, may mắn và thuận lợi!`
  ]);
}

function makeGiftFortune(name, gift, count) {
  return `${name} đã gửi ${gift}${count > 1 ? ` x${count}` : ""}! Thầy cảm ơn con. Lời bói vui dành cho con: tình duyên hãy chân thành, công việc hãy kiên trì, tài lộc hãy biết nắm bắt cơ hội. Chúc con gặp nhiều may mắn!`;
}

function renderQueue() {
  sendEvent({ type: "queue", queue });
}

function addToQueue(job) {
  queue.push(job);
  renderQueue();
  processQueue();
}

let processing = false;

async function processQueue() {
  if (processing) return;
  processing = true;

  while (queue.length) {
    const job = queue.shift();
    renderQueue();

    const answer = job.kind === "gift"
      ? makeGiftFortune(job.name, job.gift, job.count)
      : makeChatReply(job.name, job.comment);

    const result = {
      type: "answer",
      source: job.kind,
      name: job.name,
      gift: job.gift || "",
      answer
    };

    addHistory(result);
    sendEvent(result);

    await new Promise(resolve => setTimeout(resolve, 2500));
  }

  processing = false;
}

app.get("/api/health", (req, res) => {
  res.json({ ok: true, service: "xem-boi-online-3d" });
});

app.get("/api/status", (req, res) => {
  res.json({
    connected,
    connecting,
    blocked,
    lastError,
    autoReplyReady: true,
    aiReady: false,
    username: USERNAME
  });
});

app.get("/api/state", (req, res) => {
  res.json({ connected, queue, history });
});

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  clients.add(res);

  res.write(`data: ${JSON.stringify({
    type: "queue",
    queue
  })}\n\n`);

  req.on("close", () => clients.delete(res));
});

app.post("/api/ask", (req, res) => {
  const name = String(req.body?.name || "Khách").slice(0, 50);
  const comment = String(req.body?.comment || "").slice(0, 500);

  if (!comment.trim()) {
    return res.status(400).json({ error: "Chưa có nội dung bình luận." });
  }

  addToQueue({ kind: "chat", name, comment });
  res.json({ ok: true });
});

function isDeviceBlocked(error) {
  const message = String(
    error?.message || error?.toString?.() || error || ""
  );
  return /DEVICE_BLOCKED/i.test(message);
}

function scheduleRetry(delay = 30000) {
  if (blocked || retryTimer) return;

  retryTimer = setTimeout(() => {
    retryTimer = null;
    startTikTok();
  }, delay);
}

async function startTikTok() {
  if (connecting || connected || blocked) return;

  connecting = true;
  lastError = "";
  sendEvent({ type: "notice", message: "Đang kết nối TikTok..." });

  try {
    connection = new TikTokLiveConnection(USERNAME);

    connection.on(WebcastEvent.MEMBER, data => {
      const name =
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách";

      const now = Date.now();
      const previous = recentGreetings.get(name) || 0;

      if (now - previous > 60000) {
        recentGreetings.set(name, now);

        sendEvent({
          type: "member_join",
          name
        });

        addToQueue({
          kind: "chat",
          name,
          comment: "Khách vừa vào phòng LIVE"
        });
      }
    });

    connection.on(WebcastEvent.CHAT, data => {
      const name =
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách";

      const comment = data?.comment || "";

      sendEvent({
        type: "chat_received",
        name,
        comment
      });

      addToQueue({
        kind: "chat",
        name,
        comment
      });
    });

    connection.on(WebcastEvent.GIFT, data => {
      const name =
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách";

      const gift = data?.giftDetails?.giftName ||
        data?.giftName ||
        data?.gift?.name ||
        "Quà tặng";

      const count = Number(data?.repeatCount || 1);

      if (data?.repeatEnd === false) return;

      sendEvent({
        type: "gift_received",
        name,
        gift,
        count
      });

      addToQueue({
        kind: "gift",
        name,
        gift,
        count
      });
    });

    await connection.connect();

    connected = true;
    connecting = false;
    blocked = false;
    lastError = "";

    notice("Đã kết nối TikTok LIVE!");
  } catch (error) {
    connected = false;
    connecting = false;
    lastError = String(error?.message || error);

    console.error("TikTok connection error:", error);

    if (isDeviceBlocked(error)) {
      blocked = true;
      notice("TikTok đang từ chối kết nối DEVICE_BLOCKED. Đã dừng tự thử lại.");
      return;
    }

    notice("Kết nối TikTok thất bại: " + lastError);
    scheduleRetry(30000);
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);

  if (process.env.AUTO_CONNECT !== "false") {
    startTikTok();
  }
});
