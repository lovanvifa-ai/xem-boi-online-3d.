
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

const COMMENT_COOLDOWN = 45000;
const MAX_QUEUE = 50;

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      timeout: 45000,
      maxRetries: 1
    })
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
const recentReplies = new Map();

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

    if (typeof value === "string") candidates.push(value);

    if (Array.isArray(value)) candidates.push(...value);

    if (value && typeof value === "object") {
      candidates.push(value.url, value.uri, value.src);
      candidates.push(...(value.urlList || value.url_list || []));
    }

    for (const candidate of candidates) {
      if (typeof candidate === "string" &&
          /^https:\/\//i.test(candidate)) {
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

    image: firstImageUrl(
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
    ),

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
  if (giftHistory.length > 30) giftHistory.pop();
}

function sendQueue() {
  sendEvent("queue", {
    queue: queue.map(item => ({
      name: item.name,
      question: item.question,
      gift: item.gift,
      kind: item.kind,
      state: "waiting"
    })),

    currentGuest: currentGuest
      ? {
          name: currentGuest.name,
          question: currentGuest.question,
          gift: currentGuest.gift,
          kind: currentGuest.kind
        }
      : null
  });
}

// ĐƯA KHÁCH VÀO HÀNG CHỜ
function addGuest(guest, priority = false) {
  if (!guest.userId) return;

  if (currentGuest?.userId === guest.userId) {
    if (priority && guest.kind === "gift") {
      sendEvent("notice", {
        message: `${guest.name} đã được thầy xử lý.`
      });
    }
    return;
  }

  const existingIndex = queue.findIndex(
    item => item.userId === guest.userId
  );

  if (existingIndex !== -1) {
    const existing = queue[existingIndex];

    // Quà tặng nâng lượt bình luận thành lượt xem bói
    if (priority) {
      queue.splice(existingIndex, 1);
      Object.assign(existing, guest);
      queue.unshift(existing);
    }

    sendQueue();
    processQueue();
    return;
  }

  if (queue.length >= MAX_QUEUE) {
    sendEvent("notice", {
      message: "Hàng chờ đang đông. Xin khách chờ lượt tiếp theo."
    });
    return;
  }

  if (priority) queue.unshift(guest);
  else queue.push(guest);

  sendQueue();
  processQueue();
}

// TẠO LỜI PHÁN AI
async function createAnswer(guest) {
  if (!openai) {
    throw new Error("Thiếu OPENAI_API_KEY.");
  }

  const previousAnswers = answerHistory
    .slice(0, 15)
    .map(item => item.answer)
    .join("\n---\n");

  const isGift = guest.kind === "gift";

  const response = await openai.responses.create({
    model: MODEL,

    instructions: `
Bạn là THẦY BÓI AI của chương trình XEM BÓI ONLINE 3D.

NHIỆM VỤ:
- Nói chuyện trực tiếp với khách TikTok bằng tiếng Việt.
- Gọi đúng tên khách.
- Mở đầu bằng lời chào ngắn, tự nhiên.
- Trả lời đúng nội dung bình luận hoặc câu hỏi.
- Nếu khách hỏi bói, đưa ra lời phán vui vẻ, huyền bí.
- Mỗi khách phải có cách diễn đạt riêng.
- Không dùng một mẫu câu trả lời cho tất cả khách.
- Không lặp lại các câu trả lời gần đây.
- Văn phong thân thiện, dí dỏm, có chút huyền bí.
- Không dùng ký tự trang trí quá nhiều vì nội dung sẽ được đọc thành tiếng.
- Không nói mình có khả năng nhìn thấy tương lai thật.
- Không đưa lời khuyên nguy hiểm về sức khỏe, tiền bạc hoặc pháp luật.
- Đây chỉ là chương trình giải trí.

LOẠI TƯƠNG TÁC:
${isGift
  ? "Khách đã tặng quà. Hãy cảm ơn khách và đưa ra lời phán riêng."
  : "Khách đang bình luận. Hãy phản hồi đúng nội dung bình luận, tự nhiên như đang trò chuyện LIVE."}

Các câu trả lời gần đây cần tránh lặp:
${previousAnswers || "Chưa có câu trả lời."}

Độ dài:
- Bình luận thông thường: khoảng 25-45 từ.
- Lời phán khi tặng quà: khoảng 60-90 từ.
    `,

    input: `
Tên khách: ${guest.name}
Nội dung: ${guest.question}
Quà: ${guest.gift || "Không có"}

Hãy trả lời trực tiếp khách bằng tiếng Việt.
    `,

    max_output_tokens: 300
  });

  const answer = String(response.output_text || "").trim();

  if (!answer) {
    throw new Error("AI không tạo được câu trả lời.");
  }

  return answer;
}

// XỬ LÝ HÀNG CHỜ TỰ ĐỘNG
async function processQueue() {
  if (processing || queue.length === 0) return;

  processing = true;

  try {
    while (queue.length > 0) {
      const guest = queue.shift();
      currentGuest = guest;

      sendEvent("guest_start", {
        name: guest.name,
        question: guest.question,
        gift: guest.gift,
        kind: guest.kind
      });

      sendQueue();

      try {
        const answer = await createAnswer(guest);

        const result = {
          name: guest.name,
          userId: guest.userId,
          question: guest.question,
          answer,
          gift: guest.gift,
          kind: guest.kind,
          time: new Date().toISOString()
        };

        addHistory(result);

        sendEvent("answer", result);

        console.log(
          "AI đã trả lời:",
          guest.name,
          guest.kind
        );

      } catch (error) {
        console.error("AI ERROR:", error.message);

        sendEvent("error", {
          name: guest.name,
          message: `Không thể tạo lời trả lời cho ${guest.name}. Kiểm tra API và thử lại.`
        });
      }

      currentGuest = null;
      sendQueue();

      // Nghỉ ngắn để giọng đọc không bị dồn dập
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } finally {
    currentGuest = null;
    processing = false;
    sendQueue();

    if (queue.length > 0) {
      setImmediate(processQueue);
    } else {
      sendEvent("all_done");
    }
  }
}

// KẾT NỐI TIKTOK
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
    const { userId, name } = getUser(data);
    if (!userId) return;

    const now = Date.now();
    const lastJoin = recentJoins.get(userId) || 0;

    if (now - lastJoin < 60000) return;

    recentJoins.set(userId, now);

    if (recentJoins.size > 2000) {
      for (const [id, time] of recentJoins) {
        if (now - time > 10 * 60 * 1000) {
          recentJoins.delete(id);
        }
      }
    }

    const greeting =
      `Xin chào ${name}! Chào mừng bạn đến với Xem Bói Online 3D. Hôm nay bạn muốn khám phá điều gì nào?`;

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
      data.comment || data.content || ""
    ).trim();

    if (!userId || !comment) return;

    lastComments.set(userId, {
      name,
      question: comment,
      time: Date.now()
    });

    sendEvent("chat_received", {
      name,
      userId,
      comment
    });

    console.log("BÌNH LUẬN:", name, comment);

    const now = Date.now();
    const lastReply = recentReplies.get(userId) || 0;

    // Mỗi khách chỉ được AI phản hồi tối đa một lần
    // trong mỗi khoảng thời gian giới hạn
    if (now - lastReply < COMMENT_COOLDOWN) return;

    recentReplies.set(userId, now);

    addGuest({
      userId,
      name,
      question: comment,
      gift: "",
      kind: "comment",
      createdAt: now
    });
  });

  // KHÁCH GỬI QUÀ
  connection.on(WebcastEvent.GIFT, data => {
    const { userId, name } = getUser(data);
    if (!userId) return;

    const gift = getGiftInfo(data);

    // Chờ kết thúc chuỗi quà liên tiếp
    if (gift.type === 1 && Number(data.repeatEnd) !== 1) {
      return;
    }

    const totalDiamonds = gift.diamonds * gift.count;

    if (totalDiamonds < MIN_GIFT_DIAMONDS) return;

    const comment = lastComments.get(userId);

    const question =
      comment && Date.now() - comment.time < 10 * 60 * 1000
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

    // Ưu tiên khách tặng quà trong hàng chờ
    addGuest({
      userId,
      name,
      question,
      gift: `${gift.name} x${gift.count}`,
      kind: "gift",
      createdAt: Date.now()
    }, true);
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
    console.error("TikTok ERROR:", error?.message || error);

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
      gift: item.gift,
      kind: item.kind
    })),

    currentGuest: currentGuest
      ? {
          name: currentGuest.name,
          question: currentGuest.question,
          gift: currentGuest.gift,
          kind: currentGuest.kind
        }
      : null,

    history: answerHistory,
    giftHistory
  });
});

// KHÔNG CHO GỬI CÂU HỎI TỪ WEBSITE
app.post("/api/ask", (req, res) => {
  res.status(403).json({
    ok: false,
    error: "Vui lòng tham gia TikTok LIVE để tương tác với thầy."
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
  console.log("AI:", openai ? "READY" : "MISSING API KEY");
  console.log("AUTO REPLY: ENABLED");
  console.log("AUTO GREETING: ENABLED");
  console.log("================================");

  startTikTok();
});
