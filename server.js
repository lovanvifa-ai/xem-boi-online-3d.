
import express from "express";
import OpenAI from "openai";
import path from "path";
import { fileURLToPath } from "url";
import {
  TikTokLiveConnection,
  WebcastEvent,
  ControlEvent
} from "tiktok-live-connector";

const app = express();
const PORT = process.env.PORT || 10000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIKTOK_USERNAME = (process.env.TIKTOK_USERNAME || "vitieubao2012")
  .replace(/^@/, "");

const MODEL = process.env.OPENAI_MODEL || "gpt-4.1-mini";
const MIN_GIFT_DIAMONDS = Number(process.env.MIN_GIFT_DIAMONDS || 1);
const AUTO_CONNECT = process.env.AUTO_CONNECT !== "false";

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

let liveConnection = null;
let tiktokStatus = "Chưa kết nối";
let roomId = null;

const clients = new Set();
const queue = [];
const answerHistory = [];
const recentQuestions = new Map();
const lastComments = new Map();

let processing = false;
let currentGuest = null;

function sendEvent(type, data = {}) {
  const payload = `data: ${JSON.stringify({ type, ...data })}\n\n`;

  for (const client of clients) {
    try {
      client.write(payload);
    } catch {
      clients.delete(client);
    }
  }
}

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function addHistory(item) {
  answerHistory.push(item);
  if (answerHistory.length > 100) answerHistory.shift();
}

function getGiftInfo(data) {
  const gift = data.gift || data.giftDetails || {};

  return {
    name: gift.name || gift.giftName || data.giftName || "Quà TikTok",
    type: Number(gift.type ?? gift.giftType ?? data.giftType ?? 0),
    diamonds: Number(
      gift.diamondCount ??
      gift.coins ??
      data.diamondCount ??
      data.coins ??
      0
    ),
    count: Math.max(1, Number(data.repeatCount || 1))
  };
}

function addGuest(guest) {
  const duplicate = queue.some(
    item => item.userId === guest.userId
  );

  if (duplicate || currentGuest?.userId === guest.userId) {
    sendEvent("notice", {
      message: `${guest.name} đã có lượt trong hàng chờ.`
    });
    return;
  }

  queue.push(guest);

  sendEvent("queue", {
    queue: queue.map(item => ({
      name: item.name,
      question: item.question,
      gift: item.gift
    }))
  });

  processQueue();
}

async function createAnswer(guest) {
  if (!openai) {
    throw new Error("Thiếu OPENAI_API_KEY.");
  }

  const previousAnswers = answerHistory
    .slice(-12)
    .map(item => item.answer)
    .join("\n---\n");

  const response = await openai.responses.create({
    model: MODEL,
    instructions: `
Bạn là THẦY BÓI AI của chương trình TIỆM BÓI HUYỀN BÍ 3D.

Phong cách:
- Giọng văn nam tính, vui vẻ, thân thiện, huyền bí.
- Gọi đúng tên TikTok của khách.
- Chào khách trước khi phán.
- Trả lời đúng câu hỏi, khoảng 60-100 từ.
- Mỗi khách có lời phán khác nhau.
- Không khẳng định chắc chắn tương lai.
- Không đưa ra lời khuyên nguy hiểm về sức khỏe,
  tiền bạc hoặc pháp luật.
- Đây là nội dung giải trí.

Những câu trả lời gần đây, tránh lặp lại:
${previousAnswers || "Chưa có câu trả lời."}
    `,
    input: `
Tên khách: ${guest.name}
Câu hỏi: ${guest.question}
Quà đã gửi: ${guest.gift}

Hãy chào khách và đưa ra lời phán riêng.
    `,
    max_output_tokens: 300
  });

  const answer = String(response.output_text || "").trim();

  if (!answer) {
    throw new Error("AI không tạo được câu trả lời.");
  }

  return answer;
}

async function processQueue() {
  if (processing || queue.length === 0) return;

  processing = true;

  while (queue.length > 0) {
    const guest = queue.shift();
    currentGuest = guest;

    sendEvent("guest_start", {
      name: guest.name,
      question: guest.question,
      gift: guest.gift
    });

    try {
      const answer = await createAnswer(guest);

      const result = {
        name: guest.name,
        question: guest.question,
        answer,
        gift: guest.gift,
        time: new Date().toISOString()
      };

      addHistory(result);

      sendEvent("answer", result);
      console.log("Đã trả lời:", guest.name);
    } catch (error) {
      console.error("AI ERROR:", error.message);

      sendEvent("error", {
        message: "AI chưa trả lời được. Kiểm tra API key và cấu hình."
      });
    }

    currentGuest = null;
  }

  processing = false;

  sendEvent("queue", { queue: [] });
  sendEvent("all_done");
}

function startTikTok() {
  if (!AUTO_CONNECT) {
    tiktokStatus = "Đang tắt tự động kết nối";
    return;
  }

  if (liveConnection) return;

  console.log("Đang kết nối TikTok:", TIKTOK_USERNAME);
  tiktokStatus = "Đang kết nối TikTok LIVE";

  const connection = new TikTokLiveConnection(TIKTOK_USERNAME, {
    enableExtendedGiftInfo: true
  });

  liveConnection = connection;

  connection.on(WebcastEvent.CHAT, data => {
    const userId = String(data.user?.uniqueId || "").toLowerCase();
    const name = data.user?.nickname || data.user?.uniqueId || "Khách";
    const comment = String(data.comment || "").trim();

    if (!userId || !comment) return;

    lastComments.set(userId, {
      name,
      question: comment,
      time: Date.now()
    });

    // Chỉ lưu bình luận, không cấp lượt xem bói.
    sendEvent("chat_received", {
      name,
      comment
    });
  });

  connection.on(WebcastEvent.GIFT, data => {
    const userId = String(data.user?.uniqueId || "").toLowerCase();
    const name = data.user?.nickname || data.user?.uniqueId || "Khách";

    if (!userId) return;

    const gift = getGiftInfo(data);

    // Quà dạng streak chỉ xử lý khi kết thúc streak.
    if (gift.type === 1 && Number(data.repeatEnd) !== 1) {
      return;
    }

    if (gift.diamonds * gift.count < MIN_GIFT_DIAMONDS) {
      return;
    }

    const comment = lastComments.get(userId);

    const question =
      comment && Date.now() - comment.time < 10 * 60 * 1000
        ? comment.question
        : "Hãy gửi lời phán vui vẻ dành cho tôi.";

    console.log(
      `${name} gửi ${gift.name} x${gift.count}`
    );

    sendEvent("gift", {
      name,
      gift: gift.name,
      count: gift.count,
      diamonds: gift.diamonds * gift.count
    });

    addGuest({
      userId,
      name,
      question,
      gift: `${gift.name} x${gift.count}`,
      createdAt: Date.now()
    });
  });

  connection.on(ControlEvent.CONNECTED, () => {
    tiktokStatus = "Đã kết nối TikTok LIVE";
    roomId = connection.roomId || null;

    console.log("TikTok LIVE đã kết nối:", roomId);

    sendEvent("tiktok_status", {
      status: tiktokStatus
    });
  });

  connection.on(ControlEvent.DISCONNECTED, () => {
    tiktokStatus = "TikTok đã ngắt kết nối";
    liveConnection = null;

    sendEvent("tiktok_status", {
      status: tiktokStatus
    });

    setTimeout(startTikTok, 30000);
  });

  connection.on(ControlEvent.ERROR, error => {
    console.error("TikTok ERROR:", error?.message || error);
    tiktokStatus = "Lỗi kết nối TikTok";
  });

  connection.connect().catch(error => {
    console.error("Không kết nối được TikTok:", error.message);

    tiktokStatus = "Chưa kết nối được - chờ thử lại";
    liveConnection = null;

    setTimeout(startTikTok, 30000);
  });
}

// Trạng thái máy chủ
app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    server: "online",
    aiStatus: openai ? "Đã cấu hình AI" : "Thiếu API key",
    tiktokStatus,
    tiktokUsername: "@" + TIKTOK_USERNAME,
    waiting: queue.length,
    processing: Boolean(currentGuest),
    history: answerHistory.length
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "Xem Boi Online 3D"
  });
});

// Kết nối sự kiện thời gian thực với giao diện
app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({
    type: "connected",
    status: tiktokStatus
  })}\n\n`);

  clients.add(res);

  req.on("close", () => {
    clients.delete(res);
  });
});

// Lấy hàng chờ và lịch sử
app.get("/api/state", (req, res) => {
  res.json({
    ok: true,
    queue: queue.map(item => ({
      name: item.name,
      question: item.question,
      gift: item.gift
    })),
    currentGuest: currentGuest
      ? {
          name: currentGuest.name,
          question: currentGuest.question
        }
      : null,
    history: answerHistory
  });
});

// Không cho khách tự gọi API để xem bói miễn phí.
app.post("/api/ask", (req, res) => {
  res.status(403).json({
    ok: false,
    error: "Vui lòng gửi quà trong TikTok LIVE để nhận lượt xem bói."
  });
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("XEM BOI ONLINE 3D");
  console.log("Server port:", PORT);
  console.log("TikTok:", "@" + TIKTOK_USERNAME);
  console.log("AI:", openai ? "READY" : "MISSING API KEY");
  console.log("================================");

  startTikTok();
});
