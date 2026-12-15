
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
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const AUTO_CONNECT = process.env.AUTO_CONNECT !== "false";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

let connection = null;
let connected = false;
let connecting = false;
let blocked = false;
let lastError = "";
let retryTimer = null;
let processing = false;
let autoMode = true;

const clients = new Set();
const queue = [];
const history = [];
const recentGreetings = new Map();
const recentReplies = new Map();

const MAX_QUEUE = 100;
const MAX_HISTORY = 50;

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

  if (history.length > MAX_HISTORY) {
    history.pop();
  }
}

function renderQueue() {
  sendEvent({
    type: "queue",
    queue
  });
}

function cleanText(value, max = 500) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, max);
}

// ==============================
// AI THẦY BÓI
// ==============================

async function askGemini(name, question) {
  if (!GEMINI_API_KEY) {
    return {
      ok: false,
      answer: `${name}, hiện thầy chưa được kết nối trí tuệ AI. Con vui lòng chờ chủ phòng cấu hình AI rồi hỏi lại nhé!`
    };
  }

  const prompt = `
Bạn là Thầy Bói Huyền Bí trong một trò chơi giải trí tương tác TikTok LIVE.

Người hỏi: ${name}
Câu hỏi nguyên văn: ${question}

YÊU CẦU:
1. Trả lời đúng trọng tâm câu hỏi của khách.
2. Xưng hô là thầy và con.
3. Mở đầu bằng cách gọi đúng tên khách.
4. Phân tích cụ thể theo nội dung khách hỏi.
5. Đưa ra lời khuyên thực tế, dễ hiểu.
6. Kết thúc bằng một câu chúc tốt đẹp.
7. Trả lời tự nhiên, ấm áp, có phong cách thầy bói huyền bí.
8. Độ dài khoảng 80 đến 140 từ tiếng Việt.
9. Không dùng một câu trả lời chung cho mọi câu hỏi.
10. Không tự bịa thông tin về cuộc đời, ngày sinh hoặc hoàn cảnh khách.
11. Không khẳng định chắc chắn tương lai, không hứa hẹn chắc chắn về tiền bạc, tình duyên hoặc vận mệnh.
12. Nếu câu hỏi thiếu thông tin hoặc không hiểu, hãy hỏi lại một cách lịch sự.
13. Không lặp lại nguyên văn câu hỏi quá nhiều.
14. Không trả lời nội dung nguy hiểm hoặc hướng dẫn gây hại.

Đây là nội dung giải trí, không phải dự đoán khoa học.

Chỉ trả về lời nói của thầy bằng tiếng Việt.
`;

  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: prompt }]
            }
          ],
          generationConfig: {
            temperature: 0.65,
            maxOutputTokens: 500
          }
        }),
        signal: AbortSignal.timeout(30000)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini error:", data);
      return {
        ok: false,
        answer: `${name}, thầy đang gặp trục trặc khi luận giải câu hỏi. Con vui lòng thử lại sau nhé!`
      };
    }

    const answer = data?.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    if (!answer) {
      return {
        ok: false,
        answer: `${name}, thầy chưa hiểu rõ ý con. Con hãy viết câu hỏi cụ thể hơn nhé!`
      };
    }

    return {
      ok: true,
      answer
    };

  } catch (error) {
    console.error("AI error:", error.message);

    return {
      ok: false,
      answer: `${name}, đường truyền AI đang gián đoạn. Con vui lòng hỏi lại sau nhé!`
    };
  }
}

// ==============================
// LỜI CHÀO VÀ QUÀ TẶNG
// ==============================

function makeWelcome(name) {
  return `Thầy chào ${name}! Chào mừng con ghé thăm phiên chợ huyền bí. Chúc con luôn bình an, vui vẻ và gặp nhiều may mắn!`;
}

function makeGiftFortune(name, gift, count) {
  return `${name} vừa gửi tặng ${gift}${count > 1 ? ` số lượng ${count}` : ""}! Thầy cảm ơn tấm lòng của con. Chúc con luôn gặp điều tốt đẹp, công việc thuận lợi và cuộc sống nhiều niềm vui!`;
}

// ==============================
// HÀNG CHỜ TỰ ĐỘNG
// ==============================

function addToQueue(job) {
  if (queue.length >= MAX_QUEUE) {
    notice("Hàng chờ đang đông. Vui lòng đợi lượt nhé!");
    return false;
  }

  queue.push(job);
  renderQueue();

  if (autoMode) {
    processQueue();
  }

  return true;
}

async function processQueue() {
  if (processing || !autoMode) return;

  processing = true;

  try {
    while (queue.length > 0 && autoMode) {
      const job = queue.shift();
      renderQueue();

      let answer = "";
      let aiUsed = false;

      if (job.kind === "welcome") {
        answer = makeWelcome(job.name);
      }

      else if (job.kind === "gift") {
        answer = makeGiftFortune(
          job.name,
          job.gift,
          job.count
        );
      }

      else if (job.kind === "chat") {
        const result = await askGemini(
          job.name,
          job.comment
        );

        answer = result.answer;
        aiUsed = result.ok;
      }

      const result = {
        type: "answer",
        source: job.kind,
        name: job.name,
        comment: job.comment || "",
        gift: job.gift || "",
        answer,
        aiUsed,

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

      // Khoảng cách giữa các lượt đọc
      await new Promise(resolve => setTimeout(resolve, 4500));
    }
  } catch (error) {
    console.error("Queue error:", error);
  } finally {
    processing = false;
    renderQueue();

    if (queue.length > 0 && autoMode) {
      processQueue();
    }
  }
}

// ==============================
// API MÁY CHỦ
// ==============================

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "xem-boi-online-3d",
    version: "2.0",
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
    autoMode,
    aiReady: Boolean(GEMINI_API_KEY),
    speechReady: true,
    speechKeyRequired: false
  });
});

app.get("/api/state", (req, res) => {
  res.json({
    connected,
    connecting,
    autoMode,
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
    blocked,
    autoMode
  })}\n\n`);

  req.on("close", () => {
    clients.delete(res);
  });
});

// Khách gửi câu hỏi thủ công
app.post("/api/ask", (req, res) => {
  const name = cleanText(req.body?.name || "Khách", 50);
  const comment = cleanText(req.body?.comment, 500);

  if (!comment) {
    return res.status(400).json({
      error: "Chưa có nội dung câu hỏi."
    });
  }

  const ok = addToQueue({
    kind: "chat",
    name,
    comment
  });

  if (!ok) {
    return res.status(429).json({
      error: "Hàng chờ đã đầy."
    });
  }

  res.json({ ok: true });
});

// Bật tắt tự động
app.post("/api/auto", (req, res) => {
  autoMode = req.body?.enabled === true;

  sendEvent({
    type: "auto_status",
    enabled: autoMode
  });

  if (autoMode) {
    processQueue();
  }

  res.json({
    ok: true,
    autoMode
  });
});

// ==============================
// KẾT NỐI TIKTOK LIVE
// ==============================

function isDeviceBlocked(error) {
  return /DEVICE_BLOCKED/i.test(
    String(error?.message || error || "")
  );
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

  notice("Đang kết nối TikTok LIVE...");

  try {
    connection = new TikTokLiveConnection(USERNAME);

    connection.on(WebcastEvent.MEMBER, data => {
      const name = cleanText(
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách",
        50
      );

      sendEvent({
        type: "member_join",
        name
      });

      const now = Date.now();
      const previous = recentGreetings.get(name) || 0;

      if (now - previous < 60000) return;

      recentGreetings.set(name, now);

      addToQueue({
        kind: "welcome",
        name
      });
    });

    connection.on(WebcastEvent.CHAT, data => {
      const name = cleanText(
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách",
        50
      );

      const comment = cleanText(data?.comment, 500);

      if (!comment) return;

      sendEvent({
        type: "chat_received",
        name,
        comment
      });

      const now = Date.now();
      const key = `${name}:${comment}`;
      const previous = recentReplies.get(key) || 0;

      if (now - previous < 10000) return;

      recentReplies.set(key, now);

      // Chỉ đưa câu hỏi có nội dung vào hàng chờ.
      if (/^(hi|hello|chào|xin chào|ok|haha|😂|❤️)$/i.test(comment)) {
        return;
      }

      addToQueue({
        kind: "chat",
        name,
        comment
      });
    });

    connection.on(WebcastEvent.GIFT, data => {
      const name = cleanText(
        data?.user?.nickname ||
        data?.user?.uniqueId ||
        "Khách",
        50
      );

      const gift = cleanText(
        data?.giftDetails?.giftName ||
        data?.giftName ||
        data?.gift?.name ||
        "Quà tặng",
        80
      );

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

    notice("TikTok LIVE đã kết nối!");
    console.log("TikTok connected:", USERNAME);

  } catch (error) {
    connected = false;
    connecting = false;

    lastError = String(error?.message || error);

    console.error("TikTok connection error:", lastError);

    if (isDeviceBlocked(error)) {
      blocked = true;
      notice("TikTok từ chối kết nối DEVICE_BLOCKED. Đã dừng tự thử lại.");
      return;
    }

    notice("TikTok kết nối thất bại: " + lastError);
    scheduleRetry(30000);
  }
}

// ==============================
// KHỞI ĐỘNG
// ==============================

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
  console.log("TikTok:", USERNAME);
  console.log("AI Gemini:", GEMINI_API_KEY ? "READY" : "NOT CONFIGURED");
  console.log("Browser Vietnamese speech: READY");

  if (AUTO_CONNECT) {
    startTikTok();
  } else {
    console.log("TikTok auto-connect disabled.");
  }
});
