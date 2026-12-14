
import express from "express";
import OpenAI from "openai";
import path from "path";
import { fileURLToPath } from "url";
import { TikTokLiveConnection, WebcastEvent } from "tiktok-live-connector";

const app = express();
const PORT = process.env.PORT || 10000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const USERNAME = (process.env.TIKTOK_USERNAME || "vitieubao2012").replace("@", "");
const MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";

const ai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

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
  if (history.length > 30) history.pop();
}

// Chỉ quà tặng thật mới được đưa vào hàng chờ xem bói.
function addGiftToQueue(name, gift, count) {
  if (!ai) {
    sendEvent({
      type: "error",
      message: "Chưa cài OPENAI_API_KEY trên Render."
    });
    return;
  }

  if (queue.length >= 30) {
    sendEvent({
      type: "notice",
      message: "Hàng chờ xem bói đang đông."
    });
    return;
  }

  queue.push({
    name,
    gift,
    count,
    question: "Con vừa tặng " + gift +
      " x" + count +
      ". Hãy xem bói vui dành riêng cho con về tình duyên, công việc và vận may."
  });

  sendEvent({
    type: "queue",
    queue
  });

  processQueue();
}

async function processQueue() {
  if (processing || !ai) return;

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

      sendEvent({
        type: "notice",
        message: "Đang xem bói cho " + guest.name
      });

      let answer;

      try {
        const result = await ai.responses.create({
          model: MODEL,
          instructions: `
Bạn là thầy bói vui vẻ trong chương trình TikTok LIVE.
Chỉ xem bói mang tính giải trí, không khẳng định tương lai là sự thật.
Nói tiếng Việt tự nhiên, thân thiện, có chút huyền bí.
Gọi người xem bằng tên.
Cảm ơn món quà họ vừa tặng.
Luận giải vui về tình duyên, công việc và vận may.
Trả lời khoảng 60 đến 100 từ.
Không đưa ra lời khuyên nguy hiểm về sức khỏe, tiền bạc hoặc pháp luật.
          `,
          input:
            "Người tặng quà: " + guest.name +
            "\nMón quà: " + guest.gift +
            "\nSố lượng: " + guest.count +
            "\nYêu cầu: " + guest.question
        });

        answer = result.output_text?.trim() ||
          "Thầy chưa nhận được lời phán, con chờ thầy một chút nhé.";
      } catch (error) {
        console.error("Lỗi AI:", error.message);
        answer = "Thầy đang gặp chút trục trặc, con vui lòng chờ một lát nhé.";
      }

      const result = {
        type: "answer",
        name: guest.name,
        gift: guest.gift,
        question: guest.question,
        answer,
        time: new Date().toISOString()
      };

      addHistory(result);
      sendEvent(result);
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
    aiReady: !!ai,
    username: USERNAME,
    tiktokStatus: connected ? "Đã kết nối" : "Chưa kết nối",
    aiStatus: ai ? "AI sẵn sàng" : "Chưa có API key",
    lastError
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    connected,
    aiReady: !!ai
  });
});

app.get("/api/state", (req, res) => {
  res.json({
    queue,
    history
  });
});

// Không cho bình luận thông thường kích hoạt xem bói.
app.post("/api/ask", (req, res) => {
  res.status(403).json({
    error: "Chỉ người tặng quà LIVE mới được xem bói."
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

    // Khách vào phòng: tự chào.
    current.on(WebcastEvent.MEMBER, event => {
      if (live !== current) return;

      const name = getName(event.user);
      const key = getUsername(event.user).toLowerCase();
      const now = Date.now();

      if (recentGreetings.has(key) &&
          now - recentGreetings.get(key) < 60000) {
        return;
      }

      recentGreetings.set(key, now);

      sendEvent({
        type: "member_join",
        name
      });
    });

    // Bình luận: chỉ hiển thị, tuyệt đối không kích hoạt xem bói.
    current.on(WebcastEvent.CHAT, event => {
      if (live !== current) return;

      const name = getName(event.user);
      const comment = String(
        event.content || event.comment || ""
      ).trim();

      if (!comment) return;

      sendEvent({
        type: "chat_received",
        name,
        comment,
        username: getUsername(event.user)
      });
    });

    // Quà thật: cảm ơn và kích hoạt AI xem bói.
    current.on(WebcastEvent.GIFT, event => {
      if (live !== current) return;

      // Bỏ qua các lượt giữa của quà tặng theo chuỗi.
      if (event.giftType === 1 && event.repeatEnd === false) {
        return;
      }

      const name = getName(event.user);

      const gift =
        event.giftDetails?.giftName ||
        event.giftName ||
        event.gift?.name ||
        "Quà TikTok";

      const count = Number(
        event.repeatCount || event.count || 1
      );

      sendEvent({
        type: "gift_received",
        name,
        gift,
        count
      });

      sendEvent({
        type: "notice",
        message: "Cảm ơn " + name + " đã tặng " + gift + "!"
      });

      addGiftToQueue(name, gift, count);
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

  if (!ai) {
    console.log("Thiếu OPENAI_API_KEY.");
  }

  startTikTok();
});
