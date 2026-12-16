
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
const AUTO_CONNECT = process.env.AUTO_CONNECT !== "false";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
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

function cleanText(value, max = 500) {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, max);
}

function addHistory(item) {
  history.unshift({
    ...item,
    time: new Date().toISOString()
  });

  if (history.length > MAX_HISTORY) history.pop();
}

function renderQueue() {
  sendEvent({
    type: "queue",
    queue
  });
}

// ===================================
// AI THẦY BÓI BẰNG JAVASCRIPT MIỄN PHÍ
// Không API KEY - Không Gemini
// ===================================

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasAny(text, words) {
  return words.some(word => text.includes(normalize(word)));
}

function makeRuleAnswer (name, question) {
  const q = normalize(question);
  const guest = cleanText(name, 50) || "con";

  if (!q || q.length < 3) {
    return `Thầy chưa nghe rõ câu hỏi của ${guest}. Con hãy nói rõ hơn một chút nhé. Con muốn hỏi về tình duyên, công việc, tiền bạc hay chuyện gia đình?`;
  }

  // Chào hỏi
  if (hasAny(q, [
    "xin chao", "chao thay", "hello", "hi thay",
    "thay oi", "chao"
  ]) && q.length < 35) {
    return `Thầy chào ${guest}! Chào mừng con đến với phiên chợ huyền bí. Hôm nay con muốn hỏi điều gì? Thầy có thể cùng con luận giải vui về tình duyên, công việc, học tập, tài lộc hoặc gia đình. Chúc con có một buổi LIVE thật vui vẻ và nhiều may mắn!`;
  }

  // Tình yêu, tình duyên
  if (hasAny(q, [
    "tinh duyen", "tinh yeu", "nguoi yeu",
    "crush", "vo chong", "hon nhan",
    "ket hon", "chia tay", "nguoi ay",
    "co nguoi yeu", "bao gio yeu"
  ])) {
    let detail = "";

    if (hasAny(q, ["chia tay", "nguoi cu", "quay lai", "nguoi yeu cu"])) {
      detail = `Nếu con đang băn khoăn về người cũ, hãy nhìn vào lý do hai người từng xa cách và xem điều gì đã thực sự thay đổi. Đừng chỉ vì nhớ một kỷ niệm đẹp mà bỏ qua những vấn đề cũ.`;
    } else if (hasAny(q, ["bao gio", "khi nao", "may thang", "nam nay"])) {
      detail = `Về thời điểm gặp được người phù hợp, thầy không thể khẳng định ngày tháng chính xác. Con hãy mở rộng các mối quan hệ, tham gia hoạt động mình yêu thích và cho bản thân cơ hội gặp gỡ người mới.`;
    } else {
      detail = `Chuyện tình cảm cần có sự chân thành từ cả hai phía. Con hãy quan sát cách người ấy quan tâm, lắng nghe và tôn trọng mình, thay vì chỉ dựa vào lời nói hoặc những dấu hiệu mơ hồ.`;
    }

    return `${guest}, thầy luận vui về đường tình duyên của con nhé. ${detail} Điều quan trọng là con cần biết mình mong muốn một mối quan hệ như thế nào và đừng vội vàng đưa ra quyết định. Chúc con sớm tìm được niềm vui và sự bình yên trong tình cảm!`;
  }

  // Tiền bạc, tài lộc
  if (hasAny(q, [
    "tien bac", "tai loc", "giau", "kiem tien",
    "trung so", "xo so", "lam an", "kinh doanh",
    "may man", "thu nhap", "no tien"
  ])) {
    let detail = "";

    if (hasAny(q, ["trung so", "xo so", "so de", "danh de"])) {
      detail = `Riêng chuyện trúng số hay con số may mắn, không ai có thể dự đoán chính xác kết quả. Con đừng đặt tiền vào may rủi hoặc vay mượn để chơi nhé.`;
    } else if (hasAny(q, ["no tien", "kho khan", "thieu tien"])) {
      detail = `Nếu đang khó khăn tài chính, con hãy ghi rõ các khoản thu chi, ưu tiên khoản cần thiết và lên kế hoạch trả nợ phù hợp. Tránh vay nóng để giải quyết tạm thời.`;
    } else if (hasAny(q, ["kinh doanh", "buon ban", "lam an"])) {
      detail = `Nếu con đang kinh doanh, hãy chú ý nhu cầu khách hàng, chi phí và dòng tiền. Nên thử ở quy mô nhỏ trước khi bỏ một khoản vốn lớn.`;
    } else {
      detail = `Muốn tài chính tốt hơn, con nên quản lý chi tiêu, tích lũy đều đặn và tìm cách nâng cao kỹ năng để tăng thu nhập. Cơ hội thường cần đi cùng sự chuẩn bị.`;
    }

    return `${guest}, về đường tài lộc, thầy gửi con một lời luận giải vui. ${detail} Đừng xem lời bói là căn cứ để đầu tư hoặc đánh cược tiền bạc. Chúc con làm ăn thuận lợi, chi tiêu sáng suốt và cuộc sống ngày càng ổn định!`;
  }

  // Công việc, sự nghiệp
  if (hasAny(q, [
    "cong viec", "su nghiep", "doi viec",
    "that nghiep", "sep", "dong nghiep",
    "thang tien", "di lam", "nghe nghiep"
  ])) {
    let detail = "";

    if (hasAny(q, ["doi viec", "nghi viec", "chuyen viec"])) {
      detail = `Nếu con đang muốn đổi việc, hãy cân nhắc mức lương, môi trường, cơ hội phát triển và khoản dự phòng trước khi nghỉ. Tốt nhất nên tìm hiểu công việc mới thật kỹ.`;
    } else if (hasAny(q, ["that nghiep", "tim viec"])) {
      detail = `Nếu con đang tìm việc, hãy cập nhật hồ sơ, luyện cách phỏng vấn và chủ động ứng tuyển những vị trí phù hợp. Đừng nản lòng nếu chưa có kết quả ngay.`;
    } else {
      detail = `Con hãy tập trung hoàn thành từng mục tiêu, giữ thái độ chuyên nghiệp và trao đổi rõ ràng với đồng nghiệp. Kết quả tốt thường đến từ sự kiên trì và năng lực thực tế.`;
    }

    return `${guest}, về con đường công việc, lời luận vui hôm nay nhắc con nên bình tĩnh và chủ động. ${detail} Chúc con sớm đạt được mục tiêu và gặp được những người đồng hành tốt!`;
  }

  // Học tập, thi cử
  if (hasAny(q, [
    "hoc tap", "thi cu", "thi dau",
    "diem so", "tot nghiep", "vao dai hoc",
    "kiem tra", "hoc hanh", "truong hoc"
  ])) {
    return `${guest}, về chuyện học hành, thầy luận vui rằng điều quan trọng nhất lúc này là sự chuẩn bị. Con hãy chia nội dung thành từng phần nhỏ, ôn tập đều đặn và dành thời gian nghỉ ngơi hợp lý. Nếu sắp thi, hãy luyện đề và xem lại những phần mình còn yếu. Không ai có thể chắc chắn trước kết quả thi, nhưng sự cố gắng sẽ giúp con tiến bộ. Chúc con tự tin và đạt kết quả tốt!`;
  }

  // Gia đình
  if (hasAny(q, [
    "gia dinh", "cha me", "bo me",
    "con cai", "anh em", "ba me",
    "nguoi than", "gia dao"
  ])) {
    return `${guest}, về chuyện gia đình, thầy muốn nhắn con rằng sự lắng nghe và chia sẻ rất quan trọng. Nếu đang có bất đồng, con hãy chọn lúc mọi người bình tĩnh để nói chuyện, tránh nóng giận hoặc giữ mọi chuyện trong lòng. Hãy quan tâm đến nhau bằng những hành động nhỏ mỗi ngày. Thầy chúc gia đình con luôn mạnh khỏe, hòa thuận và bình an!`;
  }

  // Sức khỏe
  if (hasAny(q, [
    "suc khoe", "benh", "dau dau",
    "mat ngu", "met moi", "om dau"
  ])) {
    return `${guest}, về sức khỏe, thầy chỉ có thể gửi con lời nhắc hãy chăm sóc bản thân, ngủ đủ giấc, ăn uống điều độ và vận động phù hợp. Lời bói không thể chẩn đoán bệnh hay thay thế bác sĩ. Nếu con đang có triệu chứng bất thường hoặc kéo dài, hãy đi khám để được tư vấn đúng cách. Chúc con luôn mạnh khỏe và bình an!`;
  }

  // Tương lai, vận mệnh chung
  if (hasAny(q, [
    "tuong lai", "van menh", "so phan",
    "tuong lai cua con", "cuoc doi",
    "van may", "so menh"
  ])) {
    return `${guest}, nếu luận vui về tương lai, thầy muốn con nhớ rằng ngày mai chịu ảnh hưởng rất nhiều từ lựa chọn hôm nay. Hãy xác định điều con thực sự mong muốn, kiên trì với mục tiêu và đừng ngại điều chỉnh khi gặp khó khăn. Không ai có thể biết chắc mọi chuyện sẽ xảy ra. Con vẫn có quyền chủ động tạo ra những thay đổi tích cực cho cuộc sống của mình. Chúc con vững tin và gặp nhiều điều tốt đẹp!`;
  }

  // Thiếu chủ đề hoặc chưa hiểu
  return `${guest}, thầy đã nhận được câu hỏi: "${cleanText(question, 160)}". Nhưng thầy chưa xác định được con đang muốn hỏi về điều gì. Con nói rõ hơn giúp thầy nhé: con muốn hỏi về tình duyên, tiền bạc, công việc, học tập, gia đình hay một chuyện cụ thể khác? Thầy chờ con chia sẻ thêm!`;
}

// =================================== 
}
// ===================================
// GOOGLE GEMINI AI
// ===================================

async function makeAIAnswer(name, question) {
  try {
    if (!GEMINI_API_KEY) {
      return {
        answer: makeRuleAnswer(name, question),
        aiUsed: false
      };
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": GEMINI_API_KEY
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "Bạn là thầy bói vui vẻ trong livestream TikTok. Hãy trả lời bình luận bằng tiếng Việt, thân thiện, dí dỏm, ngắn gọn từ 1 đến 3 câu. Chỉ xem bói giải trí, không khẳng định chắc chắn tương lai, không đưa ra chẩn đoán y tế hay lời khuyên nguy hiểm."
            }]
          },
          contents: [{
            role: "user",
            parts: [{
              text: `Tên khách: ${name}\nCâu hỏi: ${question}`
            }]
          }],
          generationConfig: {
            maxOutputTokens: 180
          }
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!response.ok) {
      throw new Error("Gemini API lỗi: " + response.status);
    }

    const data = await response.json();

    const answer = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("")
      .trim();

    if (!answer) {
      throw new Error("Gemini không trả về câu trả lời");
    }

    return {
      answer: `${name}, ${answer}`,
      aiUsed: true
    };

  } catch (error) {
    console.error("Gemini lỗi:", error.message);

    return {
      answer: makeRuleAnswer(name, question),
      aiUsed: false
    };
  }
}// CHÀO KHÁCH VÀ QUÀ TẶNG
// ===================================

function makeWelcome(name) {
  return `Thầy chào ${name}! Chào mừng con ghé thăm phiên chợ huyền bí. Con cứ thoải mái đặt câu hỏi nhé. Chúc con một ngày vui vẻ, bình an và nhiều may mắn!`;
}

function makeGiftFortune(name, gift, count) {
  return `${name} vừa gửi tặng ${gift}${count > 1 ? ` số lượng ${count}` : ""}! Thầy cảm ơn tấm lòng của con. Chúc con luôn vui vẻ, bình an, công việc thuận lợi và gặp nhiều điều tốt đẹp!`;
}

// ===================================
// HÀNG CHỜ
// ===================================

function addToQueue(job) {
  if (queue.length >= MAX_QUEUE) {
    notice("Hàng chờ đang đông. Con vui lòng đợi lượt nhé!");
    return false;
  }

  queue.push(job);
  renderQueue();

  if (autoMode) processQueue();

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
      } else if (job.kind === "gift") {
        answer = makeGiftFortune(job.name, job.gift, job.count);
      } else if (job.kind === "chat") {
  const aiResult = await makeAIAnswer(job.name, job.comment);
  answer = aiResult.answer;
  aiUsed = aiResult.aiUsed;
}

      const result = {
        type: "answer",
        source: job.kind,
        name: job.name,
        comment: job.comment || "",
        gift: job.gift || "",
        answer,
       aiUsed: aiUsed, 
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

// ===================================
// API
// ===================================

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "xem-boi-online-3d",
    version: "3.0",
    aiEngine: GEMINI_API_KEY ? "Google Gemini" : "JavaScript fallback",
aiReady: Boolean(GEMINI_API_KEY),
apiKeyRequired: true,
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
    
    saiReady: Boolean(GEMINI_API_KEY),
aiEngine: GEMINI_API_KEY ? "Google Gemini" : "JavaScript fallback",
apiKeyRequired: true,peechReady: true,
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

app.post("/api/auto", (req, res) => {
  autoMode = req.body?.enabled === true;

  sendEvent({
    type: "auto_status",
    enabled: autoMode
  });

  if (autoMode) processQueue();

  res.json({
    ok: true,
    autoMode
  });
});

// ===================================
// KẾT NỐI TIKTOK LIVE
// ===================================

function isDeviceBlocked(error) {
  return /DEVICE_BLOCKED|rate_limit_account_day/i.test(
    String(error?.message || error || "")
  );
}

function scheduleRetry(delay = 60000) {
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

      if (recentReplies.size > 1000) {
        for (const [k, time] of recentReplies) {
          if (now - time > 60000) recentReplies.delete(k);
        }
      }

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
      notice("TikTok đang giới hạn kết nối. Hệ thống đã dừng tự thử lại để tránh bị giới hạn thêm.");
      return;
    }

    notice("TikTok kết nối thất bại: " + lastError);
    scheduleRetry(60000);
  }
}

// ===================================
// KHỞI ĐỘNG MÁY CHỦ
// ===================================

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
  console.log("TikTok:", USERNAME);
  console.log("Gemini AI:", GEMINI_API_KEY ? "API KEY CONFIGURED" : "NO API KEY");
  console.log("Vietnamese browser speech: READY");

  if (AUTO_CONNECT) {
    startTikTok();
  } else {
    console.log("TikTok auto-connect disabled.");
  }
});
