
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import {
  TikTokLiveConnection,
  WebcastEvent
} from "tiktok-live-connector";

const app = express();
const PORT = process.env.PORT || 10000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USERNAME = (
  process.env.TIKTOK_USERNAME || "vitieubao2012"
).replace("@", "");

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let live = null;
let connected = false;
let connecting = false;
let reconnectTimer = null;
let reconnectDelay = 10000;
let lastError = "";

const clients = new Set();
const queue = [];
const history = [];
const recentGreetings = new Map();
const recentChats = new Map();

let processing = false;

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

function addHistory(item) {
  history.unshift(item);
  if (history.length > 50) history.pop();
}

// Bộ trả lời tự động bằng JavaScript.
// Không sử dụng OpenAI hoặc API Key.

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function makeChatReply(comment, name) {
  const text = comment.toLowerCase();

  if (/xin chào|chào|hello|hi\b/.test(text)) {
    return randomItem([
      `Xin chào ${name}! Chào mừng con đến với nhà của thầy nhé!`,
      `${name} đã ghé LIVE rồi! Chúc con một ngày thật nhiều may mắn!`,
      `Thầy chào ${name}! Con cứ giao lưu cùng mọi người nhé!`
    ]);
  }

  if (/bói|xem vận|tình duyên|tình yêu|tương lai/.test(text)) {
    return randomItem([
      `${name} muốn xem bói riêng đúng không? Con hãy gửi một món quà LIVE để thầy mở lời phán vui dành riêng cho con nhé!`,
      `Thầy đã thấy câu hỏi của ${name}. Muốn nhận lời phán riêng, con hãy gửi quà tặng LIVE nhé!`,
      `${name} ơi, quà tặng sẽ mở lượt xem bói vui dành riêng cho con nhé!`
    ]);
  }

  if (/cảm ơn|thank|thanks/.test(text)) {
    return `Thầy cảm ơn ${name} đã giao lưu cùng LIVE nhé! Chúc con luôn vui vẻ!`;
  }

  if (/mấy giờ|bao lâu|hướng dẫn|làm sao/.test(text)) {
    return `Thầy chào ${name}! Con cứ theo dõi LIVE và gửi quà để mở lượt xem bói vui nhé!`;
  }

  return randomItem([
    `Thầy đã đọc bình luận của ${name} rồi nhé! Chúc con nhiều niềm vui!`,
    `${name} ơi, cảm ơn con đã ghé thăm LIVE của thầy!`,
    `Thầy đang đọc bình luận của mọi người. ${name} cứ giao lưu nhé!`,
    `Chúc ${name} một ngày bình an và gặp nhiều điều tốt đẹp!`
  ]);
}

function makeGiftFortune(name, gift, count) {
  const love = [
    "Đường tình duyên của con được dự báo có nhiều cơ hội gặp gỡ thú vị.",
    "Chuyện tình cảm sắp tới có thể có một bất ngờ vui vẻ.",
    "Hãy dành thời gian lắng nghe cảm xúc của mình trong chuyện tình duyên."
  ];

  const work = [
    "Công việc có thể xuất hiện cơ hội mới nếu con kiên trì.",
    "Một kế hoạch còn dang dở có thể được con hoàn thành tốt đẹp.",
    "Hãy tự tin hơn vào khả năng của mình trong thời gian tới."
  ];

  const luck = [
    "Vận may hôm nay mang màu sắc của sự vui vẻ và khởi đầu mới.",
    "Một niềm vui nhỏ có thể đến từ những người xung quanh con.",
    "Hãy giữ tinh thần tích cực và đón nhận những điều tốt đẹp."
  ];

  return [
    `Thầy cảm ơn ${name} đã tặng ${gift} x${count}!`,
    `Về tình duyên: ${randomItem(love)}`,
    `Về công việc: ${randomItem(work)}`,
    `Về vận may: ${randomItem(luck)}`,
    "Đây là lời bói vui để giải trí, con nhé!"
  ].join(" ");
}

function addToQueue(job) {
  if (queue.length >= 50) {
    sendEvent({
      type: "notice",
      message: "Hàng chờ đang đông, vui lòng chờ một chút."
    });
    return;
  }

  queue.push(job);

  sendEvent({
    type: "queue",
    queue
  });

  processQueue();
}

async function processQueue() {
  if (processing) return;

  processing = true;

  try {
    while (queue.length > 0) {
      const job = queue.shift();

      sendEvent({
        type: "queue",
        queue
      });

      if (job.kind === "gift") {
        sendEvent({
          type: "guest_start",
          name: job.name,
          question: "Xem bói vui dành riêng cho người tặng quà."
        });

        sendEvent({
          type: "notice",
          message: "Đang xem bói vui cho " + job.name
        });
      }

      const answer = job.kind === "gift"
        ? makeGiftFortune(job.name, job.gift, job.count)
        : job.answer;

      const result = {
        type: "answer",
        source: job.kind,
        name: job.name,
        gift: job.gift || "",
        question: job.comment || "",
        answer,
        time: new Date().toISOString()
      };

      addHistory(result);
      sendEvent(result);

      // Giãn cách để giọng đọc không bị dồn dập.
      await new Promise(resolve => setTimeout(resolve, 2500));
    }
  } finally {
    processing = false;
  }
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  clients.add(res);

  res.write(`data: ${JSON.stringify({
    type: "notice",
    message: "Giao diện đã kết nối."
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
    aiReady: false,
    autoReplyReady: true,
    username: USERNAME,
    tiktokStatus: connected ? "Đã kết nối" : "Chưa kết nối",
    aiStatus: "Trả lời tự động bằng JavaScript",
    queueLength: queue.length,
    lastError
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    connected,
    autoReplyReady: true
  });
});

app.get("/api/state", (req, res) => {
  res.json({
    queue,
    history
  });
});

// Bình luận thường được trả lời tự động.
// Không xem bói riêng nếu chưa tặng quà.
app.post("/api/ask", (req, res) => {
  const name = String(req.body?.name || "Khách").slice(0, 50);
  const comment = String(req.body?.comment || "").slice(0, 500);

  if (!comment.trim()) {
    return res.status(400).json({
      error: "Bạn chưa nhập câu hỏi."
    });
  }

  const answer = makeChatReply(comment, name);

  addToQueue({
    kind: "chat",
    name,
    comment,
    answer
  });

  res.json({
    ok: true,
    message: "Đã đưa câu trả lời vào hàng chờ."
  });
});

function scheduleReconnect() {
  if (reconnectTimer) return;

  connected = false;
  connecting = false;

  sendEvent({
    type: "notice",
    message: "TikTok bị ngắt kết nối. Đang thử kết nối lại."
  });

  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 1.5, 60000);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startTikTok();
  }, delay);
}

async function startTikTok() {
  if (connecting || connected) return;

  connecting = true;

  try {
    sendEvent({
      type: "notice",
      message: "Đang kết nối TikTok @" + USERNAME
    });

    const current = new TikTokLiveConnection(USERNAME);
    live = current;

    current.on("connected", () => {
      if (live !== current) return;

      connected = true;
      connecting = false;
      reconnectDelay = 10000;
      lastError = "";

      sendEvent({
        type: "notice",
        message: "Đã kết nối TikTok LIVE thành công!"
      });
    });

    current.on("disconnected", () => {
      if (live === current) scheduleReconnect();
    });

    current.on("error", error => {
      if (live !== current) return;

      lastError = error?.message || String(error);
      console.error("TikTok:", lastError);

      sendEvent({
        type: "error",
        message: lastError
      });

      scheduleReconnect();
    });

    // Khách vào LIVE.
    current.on(WebcastEvent.MEMBER, event => {
      if (live !== current) return;

      const name = getName(event.user);
      const key = getUsername(event.user).toLowerCase();
      const now = Date.now();

      if (
        recentGreetings.has(key) &&
        now - recentGreetings.get(key) < 60000
      ) return;

      recentGreetings.set(key, now);

      sendEvent({
        type: "member_join",
        name
      });
    });

    // Khách bình luận.
    current.on(WebcastEvent.CHAT, event => {
      if (live !== current) return;

      const name = getName(event.user);
      const username = getUsername(event.user).toLowerCase();
      const comment = String(
        event.content || event.comment || ""
      ).trim();

      if (!comment) return;

      sendEvent({
        type: "chat_received",
        name,
        comment,
        username
      });

      const now = Date.now();
      const lastChat = recentChats.get(username) || 0;

      // Mỗi người tối đa một câu trả lời trong 12 giây.
      if (now - lastChat < 12000) return;

      recentChats.set(username, now);

      addToQueue({
        kind: "chat",
        name,
        comment,
        answer: makeChatReply(comment, name)
      });
    });

    // Khách tặng quà thật.
    current.on(WebcastEvent.GIFT, event => {
      if (live !== current) return;

      if (
        event.giftType === 1 &&
        event.repeatEnd === false
      ) return;

      const name = getName(event.user);

      const gift =
        event.giftDetails?.giftName ||
        event.giftName ||
        event.gift?.name ||
        "Quà TikTok";

      const count = Math.max(
        1,
        Number(event.repeatCount || event.count || 1)
      );

      sendEvent({
        type: "gift_received",
        name,
        gift,
        count
      });

      sendEvent({
        type: "notice",
        message: `Cảm ơn ${name} đã tặng ${gift}!`
      });

      addToQueue({
        kind: "gift",
        name,
        gift,
        count
      });
    });

    await current.connect();

    if (live === current) {
      connected = true;
      connecting = false;
      reconnectDelay = 10000;
    }
  } catch (error) {
    lastError = error?.message || String(error);
    console.error("Kết nối TikTok thất bại:", lastError);

    connected = false;
    connecting = false;

    sendEvent({
      type: "error",
      message: lastError
    });

    scheduleReconnect();
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log("Máy chủ đang chạy cổng " + PORT);
  console.log("TikTok @" + USERNAME);
  console.log("Chế độ trả lời tự động JavaScript.");
  console.log("Không cần OpenAI API Key.");

  startTikTok();
});
