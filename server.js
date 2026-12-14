
import express from "express";
import OpenAI from "openai";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
const PORT = process.env.PORT || 10000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

const MODEL = process.env.OPENAI_MODEL || "gpt-6.3-astra";

// Lưu lịch sử trong bộ nhớ máy chủ
const answerHistory = [];
const questionHistory = new Map();
const MAX_HISTORY = 100;

// Hàng chờ xử lý AI
let queueTail = Promise.resolve();

function enqueue(task) {
  const result = queueTail.then(task, task);
  queueTail = result.catch(() => {});
  return result;
}

function normalize(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function saveHistory(item) {
  answerHistory.push(item);
  if (answerHistory.length > MAX_HISTORY) {
    answerHistory.shift();
  }
}

app.get("/api/status", (req, res) => {
  res.json({
    ok: true,
    server: "online",
    aiStatus: openai ? "AI đã cấu hình API" : "Thiếu OPENAI_API_KEY",
    tiktokStatus:
      "Máy chủ đang hoạt động; cần cấu hình cầu nối TikTok LIVE riêng.",
    waiting: 0,
    history: answerHistory.length
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    service: "Tiem Boi Huyen Bi 3D"
  });
});

app.post("/api/ask", async (req, res) => {
  const name = String(req.body?.name || req.body?.guest || "").trim();
  const question = String(req.body?.question || "").trim();

  if (!name || !question) {
    return res.status(400).json({
      ok: false,
      error: "Vui lòng nhập tên và câu hỏi."
    });
  }

  if (name.length > 40 || question.length > 500) {
    return res.status(400).json({
      ok: false,
      error: "Tên hoặc câu hỏi quá dài."
    });
  }

  if (!openai) {
    return res.status(503).json({
      ok: false,
      error: "Chưa cấu hình OPENAI_API_KEY trên Render."
    });
  }

  const questionKey = normalize(name) + ":" + normalize(question);
  const previousTime = questionHistory.get(questionKey);

  if (previousTime && Date.now() - previousTime < 5 * 60 * 1000) {
    return res.status(429).json({
      ok: false,
      error: "Bạn vừa gửi câu hỏi này. Hãy chờ 5 phút nhé!"
    });
  }

  questionHistory.set(questionKey, Date.now());

  try {
    const result = await enqueue(async () => {
      const previousAnswers = answerHistory
        .slice(-15)
        .map(item => item.answer)
        .join("\n---\n");

      let answer = "";

      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await openai.responses.create({
          model: MODEL,
          instructions: `
Bạn là THẦY BÓI AI của chương trình giải trí
TIỆM BÓI HUYỀN BÍ trên TikTok LIVE.

Cách nói:
- Giọng văn thân thiện, vui vẻ, huyền bí.
- Gọi khách bằng đúng tên TikTok.
- Chào khách trước khi trả lời.
- Trả lời đúng trọng tâm câu hỏi.
- Trả lời đầy đủ, tự nhiên, khoảng 60 đến 120 từ.
- Mỗi câu trả lời phải có cách diễn đạt riêng.
- Không được sao chép nguyên văn câu trả lời trước.
- Không khẳng định chắc chắn tương lai.
- Không đưa ra lời khuyên nguy hiểm về sức khỏe,
  tiền bạc, pháp luật hoặc quyết định quan trọng.
- Xem bói chỉ là giải trí.

Các câu trả lời gần đây, tuyệt đối tránh lặp lại:
${previousAnswers || "Chưa có câu trả lời trước đó."}

Nếu câu hỏi giống câu cũ, hãy tạo cách diễn đạt
mới và nội dung giải trí khác biệt.
          `,
          input: `
Tên khách: ${name}
Câu hỏi: ${question}

Hãy chào khách và đưa ra lời phán riêng dành cho họ.
          `,
          max_output_tokens: 350
        });

        answer = String(response.output_text || "").trim();

        if (!answer) {
          throw new Error("AI chưa tạo được câu trả lời.");
        }

        const normalizedAnswer = normalize(answer);
        const duplicate = answerHistory.some(
          item => normalize(item.answer) === normalizedAnswer
        );

        if (!duplicate) break;
        answer = "";
      }

      if (!answer) {
        throw new Error("AI tạo câu trả lời trùng. Vui lòng thử lại.");
      }

      const item = {
        name,
        question,
        answer,
        time: new Date().toISOString()
      };

      saveHistory(item);

      return item;
    });

    res.json({
      ok: true,
      name: result.name,
      question: result.question,
      answer: result.answer,
      time: result.time
    });

  } catch (error) {
    console.error("AI ERROR:", error);

    res.status(500).json({
      ok: false,
      error: "AI gặp lỗi. Hãy kiểm tra API key, số dư API và cấu hình máy chủ."
    });
  }
});

// Trang chủ
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Khởi động máy chủ
app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("TIEM BOI HUYEN BI 3D");
  console.log("Server running on port " + PORT);
  console.log("AI: " + (openai ? "READY" : "MISSING API KEY"));
  console.log("================================");
});
