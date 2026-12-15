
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
let processing = false;

const clients = new Set();
const queue = [];
const history = [];
const recentGreetings = new Map();
const recentReplies = new Map();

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
    return `${name}, lời bói vui hôm nay báo hiệu chuyện tình cảm có nhiều điều đáng mong đợi. Hãy chân thành và biết trân trọng người bên cạnh con nhé!`;
  }

  if (/tiền|tài lộc|giàu|may mắn/.test(text)) {
    return `${name}, con hãy chú ý những cơ hội nhỏ trong công việc và quản lý tiền bạc thật tốt. Chúc con tài lộc hanh thông!`;
  }

  if (/công việc|sự nghiệp|học tập/.test(text)) {
    return `${name}, hãy kiên trì với mục tiêu của mình. Cố gắng hôm nay sẽ giúp con tiến gần hơn đến thành công!`;
  }

  if (/bói|xem bói|xem cho/.test(text)) {
    return `${name}, thầy đã nhận được lời nhắn. Hãy chọn một món quà để mở lời phán vui dành riêng cho con nhé!`;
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
  const isRose = /hoa hồng|rose/i.test(gift);

  if (isRose) {
    return `${name} gửi tặng ${gift}! Thầy cảm ơn con. Lời phán tình duyên vui: trái tim con đang hướng đến những điều ngọt ngào. Hãy chân thành và trân trọng tình cảm nhé!`;
  }

  return `${name} đã gửi ${gift}${count > 1 ? ` x${count}` : ""}! Thầy cảm ơn con. Lời bói vui: tình duyên cần chân thành, công việc cần kiên trì, tài lộc cần biết nắm bắt cơ hội. Chúc con may mắn!`;
}

function renderQueue() {
  sendEvent({
    type: "queue",
    queue
  });
}

function addToQueue(job) {
  if (queue.length >= 100) {
    notice("Hàng chờ đang đông, vui lòng đợi!");
    return;
  }

  queue.push(job);
  renderQueue();
  processQueue();
}

async function processQueue() {
  if (processing) return;

  processing = true;

  while (queue.length > 0) {
    const job = queue.shift();
    renderQueue();

    let answer;

    if (job.kind === "gift") {
      answer = makeGiftFortune(job.name, job.gift, job.count);
    } else if (job.kind === "welcome") {
      answer = `Thầy chào ${job.name} đã ghé thăm! Chúc con hôm nay gặp nhiều may mắn và bình an!`;
    } else {
      answer = makeChatReply(job.name, job.comment);
    }

    const result = {
      type: "answer",
      source: job.kind,
      name: job.name,
      gift: job.gift || "",
      answer,

      // Thông tin dành cho giọng đọc miễn phí trên trình duyệt
      speak: true,
      speechText: answer,
      speech: {
        engine: "browser",
        lang: "vi-VN",
        rate: 0.9,
        pitch: 0.85,
        volume: 1
      }
    };

    addHistory(result);
    sendEvent(result);

    await new Promise(resolve => setTimeout(resolve, 5000));
  }

  processing = false;
}

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "xem-boi-online-3d",
    speechEngine: "browser-speech-synthesis",
    speechKeyRequired: false
  });
});

app.get("/api/status", (req, res) => {
  res.json({
    connected,
    connecting,
    blocked,
    lastError,
    username: USERNAME,
    autoReplyReady: true,
    aiReady: false,
    speechReady: true,
    speechKeyRequired: false
  });
});

app.get("/api/state", (req, res) => {
  res.json({
    connected,
    queue,
    history
  });
});

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  clients.add(res);

  res.write(`data: ${JSON.stringify({
    type: "status",
    connected,
    blocked
  })}\n\n`);

  req.on("close", () => {
    clients.delete(res);
  });
});

app.post("/api/ask", (req, res) => {
  const name = String(req.body?.name || "Khách").slice(0, 50);
  const comment = String(req.body?.comment || "").slice(0, 500);

  if (!comment.trim()) {
    return res.status(400).json({
      error: "Chưa có nội dung bình luận."
    });
  }

  addToQueue({
    kind: "chat",
    name,
    comment
  });

  res.json({ ok: true });
});

function isDeviceBlocked(error) {
  const message = String(
    error?.message || error?.toString?.() || error || ""
  );

  return /DEVICE_BLOCKED/i.test(message);
}

function scheduleRetry(delay = 30000) {
  if (retryTimer || blocked) return;

  retryTimer = setTimeout(() => {
    retryTimer = null;
    startTikTok();
  }, delay);
}

async function startTikTok() {
  if (connecting || connected || blocked) return;

  connecting = true;
  lastError = "";

  notice("Đang thử kết nối TikTok LIVE...");

  try {
    connection = new TikTokLiveConnection(USERNAME);

    connection.on(WebcastEvent.MEMBER, data => {
      const name =
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách";

      const now = Date.now();
      const previous = recentGreetings.get(name) || 0;

      if (now - previous < 60000) return;

      recentGreetings.set(name, now);

      sendEvent({
        type: "member_join",
        name
      });

      addToQueue({
        kind: "welcome",
        name
      });
    });

    connection.on(WebcastEvent.CHAT, data => {
      const name =
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách";

      const comment = String(data?.comment || "");

      sendEvent({
        type: "chat_received",
        name,
        comment
      });

      const now = Date.now();
      const previous = recentReplies.get(name) || 0;

      if (now - previous < 5000) return;

      recentReplies.set(name, now);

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

      const gift =
        data?.giftDetails?.giftName ||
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
    console.log("TikTok connected:", USERNAME);

  } catch (error) {
    connected = false;
    connecting = false;

    lastError = String(error?.message || error);

    console.error("TikTok connection error:", lastError);

    if (isDeviceBlocked(error)) {
      blocked = true;

      notice(
        "TikTok từ chối kết nối DEVICE_BLOCKED. Đã dừng tự thử lại."
      );

      return;
    }

    notice("Kết nối TikTok thất bại: " + lastError);
    scheduleRetry(30000);
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
  console.log("Free browser speech enabled - No API KEY.");

  if (process.env.AUTO_CONNECT !== "false") {
    startTikTok();
  } else {
    console.log("TikTok auto-connect is disabled.");
  }
});
