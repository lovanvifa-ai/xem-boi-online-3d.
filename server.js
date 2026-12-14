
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
let processing = false;
let currentGuest = null;
let reconnectTimer = null;

const clients = new Set();
const queue = [];
const answerHistory = [];
const giftHistory = [];
const lastComments = new Map();
const recentJoins = new Map();

function sendEvent(type, data = {}) {
  const payload = `data: ${JSON.stringify({
    type,
    ...data
  })}\n\n`;

  for (const client of clients) {
    try {
      client.write(payload);
    } catch {
      clients.delete(client);
    }
  }
}

function addHistory(item) {
  answerHistory.unshift(item);
  if (answerHistory.length > 100) answerHistory.pop();
}

function getUser(data) {
  const user = data?.user || data?.author || {};

  const name =
    user.nickname ||
    user.displayName ||
    user.displayId ||
    user.uniqueId ||
    data?.nickname ||
    data?.displayName ||
    data?.displayId ||
    data?.uniqueId ||
    "Khách TikTok";

  const rawId =
    user.userId ||
    user.id ||
    user.uniqueId ||
    user.displayId ||
    data?.userId ||
    data?.uniqueId ||
    data?.displayId ||
    name;

  return {
    userId: String(rawId).toLowerCase(),
    name: String(name)
  };
}

function firstImageUrl(...values) {
  for (const value of values) {
    const candidates = [];

    if (typeof value === "string") {
      candidates.push(value);
    }

    if (Array.isArray(value)) {
      candidates.push(...value);
    }

    if (value && typeof value === "object") {
      candidates.push(value.url, value.uri, value.src);
      candidates.push(...(value.urlList || value.url_list || []));
    }

    for (const candidate of candidates) {
      if (
        typeof candidate === "string" &&
        /^https:\/\//i.test(candidate)
      ) {
        return candidate;
      }
    }
  }

  return "";
}

function getGiftInfo(data) {
  const gift =
    data.extendedGiftInfo ||
    data.gift ||
    data.giftDetails ||
    {};

  const image = firstImageUrl(
    gift.image,
    gift.icon,
    gift.picture,
    gift.imageUrl,
    gift.image_url,
    gift.giftImage,
    gift.giftPictureUrl,
    data.giftImage,
    data.giftPictureUrl,
    data.image
  );

  return {
    name:
      gift.name ||
      gift.giftName ||
      data.giftName ||
      "Quà TikTok",

    id: String(
      gift.id ??
      gift.giftId ??
      data.giftId ??
      ""
    ),

    image,

    type: Number(
      gift.type ??
      gift.giftType ??
      data.giftType ??
      0
    ),

    diamonds: Number(
      gift.diamondCount ??
      gift.diamond_count ??
      gift.coins ??
      data.diamondCount ??
      data.coins ??
      0
    ),

    count: Math.max(1, Number(data.repeatCount || 1))
  };
}

function rememberGift(item) {
  giftHistory.unshift(item);
  if (giftHistory.length > 20) giftHistory.pop();
}

function sendQueue() {
  sendEvent("queue", {
    queue: queue.map(item => ({
      name: item.name,
      question: item.question,
      gift: item.gift,
      state: "waiting"
    })),

    currentGuest: currentGuest
      ? {
          name: currentGuest.name,
          question: currentGuest.question,
          gift: currentGuest.gift
        }
      : null
  });
}

function addGuest(guest) {
  const duplicate =
    queue.some(item => item.userId === guest.userId) ||
    currentGuest?.userId === guest.userId;

  if (duplicate) {
    sendEvent("notice", {
      message: `${guest.name} đã có lượt xem bói.`
    });
    return;
  }

  queue.push(guest);
  sendQueue();
  processQueue();
}

async function createAnswer(guest) {
  if (!openai) {
    throw new Error("Thiếu OPENAI_API_KEY.");
  }

  const previousAnswers = answerHistory
    .slice(0, 12)
    .map(item => item.answer)
    .join("\n---\n");

  const response = await openai.responses.create({
    model: MODEL,

    instructions: `
Bạn là THẦY BÓI AI của chương trình TIỆM BÓI HUYỀN BÍ 3D.

Phong cách:
- Giọng nam tính, vui vẻ, thân thiện và huyền bí.
- Gọi đúng tên TikTok của khách.
- Chào khách trước khi phán.
- Trả lời đúng câu hỏi, khoảng 60-100 từ.
- Mỗi khách có cách diễn đạt riêng, tránh lặp lại.
- Không khẳng định chắc chắn tương lai.
- Không đưa lời khuyên nguy hiểm về sức khỏe,
  tiền bạc hoặc pháp luật.
- Đây là nội dung giải trí.

Các câu trả lời gần đây, tránh lặp:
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

    sendQueue();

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
        message: `Không thể trả lời ${guest.name}. Kiểm tra API key và cấu hình AI.`
      });
    }

    currentGuest = null;
    sendQueue();
  }

  processing = false;
  sendEvent("all_done");
}

function startTikTok() {
  if (!AUTO_CONNECT) {
    tiktokStatus = "Đã tắt tự động kết nối";
    return;
  }

  if (liveConnection) return;

  console.log("Đang kết nối TikTok:", TIKTOK_USERNAME);
  tiktokStatus = "Đang kết nối TikTok LIVE";

  const connection = new TikTokLiveConnection(
    TIKTOK_USERNAME,
    {
      enableExtendedGiftInfo: true
    }
  );

  liveConnection = connection;

  // KHÁCH VÀO LIVE
  connection.on(WebcastEvent.MEMBER, data => {
    // Ghi nhận dữ liệu gốc để kiểm tra lỗi
    console.log(
      "NHẬN ĐƯỢC SỰ KIỆN MEMBER:",
      JSON.stringify(data)
    );

    const { userId, name } = getUser(data);

    if (!userId) {
      console.log("Sự kiện MEMBER không có thông tin người dùng.");
      return;
    }

    const now = Date.now();
    const lastJoin = recentJoins.get(userId) || 0;

    // Không chào cùng một người liên tục trong 60 giây
    if (now - lastJoin < 60000) {
      console.log("Bỏ qua chào lặp:", name);
      return;
    }

    recentJoins.set(userId, now);

    // Giới hạn bộ nhớ lưu lượt vào LIVE
    if (recentJoins.size > 2000) {
      for (const [id, time] of recentJoins) {
        if (now - time > 10 * 60 * 1000) {
          recentJoins.delete(id);
        }
      }
    }

    const greeting =
      `Xin chào ${name}! Chào mừng bạn đến với Tiệm Bói Huyền Bí 3D. Hôm nay bạn muốn khám phá điều gì nào?`;

    console.log("KHÁCH VÀO LIVE:", name);

    sendEvent("member_join", {
      name,
      userId,
      message: greeting
    });
  });

  // KHÁCH BÌNH LUẬN
  connection.on(WebcastEvent.CHAT, data => {
    const { userId, name } = getUser(data);

    const comment = String(
      data.comment ||
      data.content ||
      ""
    ).trim();

    if (!userId || !comment) return;

    lastComments.set(userId, {
      name,
      question: comment,
      time: Date.now()
    });

    sendEvent("chat_received", {
      name,
      comment
    });

    console.log("Bình luận:", name, comment);
  });

  // KHÁCH GỬI QUÀ THẬT
  connection.on(WebcastEvent.GIFT, data => {
    const { userId, name } = getUser(data);

    if (!userId) return;

    const gift = getGiftInfo(data);

    if (
      gift.type === 1 &&
      Number(data.repeatEnd) !== 1
    ) {
      return;
    }

    const totalDiamonds = gift.diamonds * gift.count;

    if (totalDiamonds < MIN_GIFT_DIAMONDS) return;

    const comment = lastComments.get(userId);

    const question =
      comment &&
      Date.now() - comment.time < 10 * 60 * 1000
        ? comment.question
        : "Hãy gửi lời phán vui vẻ dành cho tôi.";

    const giftEvent = {
      name,
      gift: gift.name,
      giftId: gift.id,
      giftImage: gift.image,
      count: gift.count,
      diamonds: totalDiamonds,
      question,
      time: new Date().toISOString()
    };

    rememberGift(giftEvent);
    sendEvent("gift_received", giftEvent);

    console.log(
      `${name} gửi ${gift.name} x${gift.count}`
    );

    addGuest({
      userId,
      name,
      question,
      gift: `${gift.name} x${gift.count}`,
      createdAt: Date.now()
    });
  });

  // KẾT NỐI THÀNH CÔNG
  connection.on(ControlEvent.CONNECTED, () => {
    tiktokStatus = "Đã kết nối TikTok LIVE";
    roomId = connection.roomId || null;

    console.log("TikTok LIVE đã kết nối:", roomId);

    sendEvent("tiktok_status", {
      status: tiktokStatus
    });
  });

  // MẤT KẾT NỐI
  connection.on(ControlEvent.DISCONNECTED, () => {
    tiktokStatus = "TikTok đã ngắt kết nối";
    liveConnection = null;

    console.log("TikTok đã ngắt kết nối.");

    sendEvent("tiktok_status", {
      status: tiktokStatus
    });

    if (reconnectTimer) clearTimeout(reconnectTimer);

    reconnectTimer = setTimeout(startTikTok, 30000);
  });

  // LỖI KẾT NỐI
  connection.on(ControlEvent.ERROR, error => {
    console.error(
      "TikTok ERROR:",
      error?.message || error
    );

    tiktokStatus = "Lỗi kết nối TikTok";

    sendEvent("tiktok_status", {
      status: tiktokStatus
    });
  });

  connection.connect().catch(error => {
    console.error(
      "Không kết nối được TikTok:",
      error.message
    );

    tiktokStatus = "Chưa kết nối được - chờ thử lại";
    liveConnection = null;

    if (reconnectTimer) clearTimeout(reconnectTimer);

    reconnectTimer = setTimeout(startTikTok, 30000);
  });
}

// TRẠNG THÁI
app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    server: "online",
    aiStatus: openai
      ? "Đã cấu hình AI"
      : "Thiếu API key",
    tiktokStatus,
    tiktokUsername: "@" + TIKTOK_USERNAME,
    waiting: queue.length,
    processing: Boolean(currentGuest),
    history: answerHistory.length,
    gifts: giftHistory.length
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "Xem Boi Online 3D"
  });
});

// SỰ KIỆN THỜI GIAN THỰC
app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");

  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify({
    type: "connected",
    status: tiktokStatus
  })}\n\n`);

  clients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {
      clearInterval(heartbeat);
      clients.delete(res);
    }
  }, 20000);

  req.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
  });
});

// TRẠNG THÁI HÀNG CHỜ VÀ QUÀ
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
          question: currentGuest.question,
          gift: currentGuest.gift
        }
      : null,

    history: answerHistory,
    giftHistory
  });
});

// KHÔNG CHO GỬI CÂU HỎI MIỄN PHÍ
app.post("/api/ask", (req, res) => {
  res.status(403).json({
    ok: false,
    error: "Vui lòng gửi quà trong TikTok LIVE để nhận lượt xem bói."
  });
});

app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("XEM BOI ONLINE 3D");
  console.log("Server port:", PORT);
  console.log("TikTok:", "@" + TIKTOK_USERNAME);
  console.log(
    "AI:",
    openai ? "READY" : "MISSING API KEY"
  );
  console.log("================================");

  startTikTok();
});
