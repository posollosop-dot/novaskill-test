// Vercel serverless: Telegram webhook for Task 2 test assignment.
// POST /api/telegram  (Telegram Bot API webhook)
// Behaviour: extracts email(s) from any message text and appends them,
// via a Google Apps Script web app, to the "Задача 2" sheet of the
// submission Google Sheet. Replies to the user with a confirmation.
//
// Env vars (Vercel -> Settings -> Environment Variables):
//   BOT_TOKEN               token from @BotFather
//   SHEET_WEBHOOK_URL       Apps Script web app URL bound to the Google Sheet
//   SHEET_SECRET            shared secret with the Apps Script (const SECRET in .gs)
//   TELEGRAM_WEBHOOK_SECRET (optional) secret_token set in setWebhook
//   TELEGRAM_API_BASE       (optional, for local tests) default https://api.telegram.org

export const config = { api: { bodyParser: false } };

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function extractEmails(text) {
  const found = String(text || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  return [...new Set(found.map((e) => e.toLowerCase()))];
}

async function saveEmailViaSheet({ email, messageText, from, chatId }) {
  const url = process.env.SHEET_WEBHOOK_URL;
  if (!url) throw new Error("SHEET_WEBHOOK_URL is not set");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      secret: process.env.SHEET_SECRET || "",
      email,
      messageText: String(messageText || "").slice(0, 500),
      telegramUserId: from && from.id != null ? String(from.id) : "",
      username: (from && from.username) || "",
      firstName: (from && from.first_name) || "",
      chatId: chatId != null ? String(chatId) : "",
      date: new Date().toISOString(),
    }),
  });
  if (!res.ok) throw new Error("Sheet webhook HTTP " + res.status);
  return res.json().catch(() => ({}));
}

async function sendTelegram(token, chatId, text) {
  const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
  await fetch(`${base}/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") return send(res, 200, { ok: true, hint: "Telegram webhook. POST updates here." });

  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (secret && req.headers["x-telegram-bot-api-secret-token"] !== secret) {
    return send(res, 401, { ok: false, error: "bad secret_token" });
  }

  let update;
  try {
    const raw = await readBody(req);
    update = JSON.parse(raw || "{}");
  } catch {
    return send(res, 200, { ok: true }); // Telegram must not retry malformed payloads forever
  }

  const msg = update.message || update.edited_message;
  if (!msg || !msg.text) return send(res, 200, { ok: true });

  const chatId = msg.chat && msg.chat.id;
  const from = msg.from || {};
  const token = process.env.BOT_TOKEN;

  try {
    if (msg.text.trim().startsWith("/start")) {
      if (token && chatId != null) {
        await sendTelegram(token, chatId,
          "Здравствуйте! Это бот из тестового задания (Задача 2).\n" +
          "Пришлите в сообщении любой email — я запишу его в Google-таблицу на лист «Задача 2» и подтвержу здесь.");
      }
      return send(res, 200, { ok: true });
    }

    const emails = extractEmails(msg.text);
    if (!emails.length) {
      if (token && chatId != null) {
        await sendTelegram(token, chatId, "Не нашёл email в сообщении. Пришлите, пожалуйста, адрес в виде name@example.com — я запишу его в таблицу «Задача 2».");
      }
      return send(res, 200, { ok: true });
    }

    const saved = [];
    for (const email of emails) {
      await saveEmailViaSheet({ email, messageText: msg.text, from, chatId });
      saved.push(email);
    }

    if (token && chatId != null) {
      await sendTelegram(token, chatId, "✅ Сохранил в таблицу «Задача 2»: " + saved.join(", "));
    }
    return send(res, 200, { ok: true, saved });
  } catch (err) {
    console.error("[telegram webhook]", err && err.message ? err.message : err);
    // Still 200: retrying would duplicate rows. The failure is visible in Vercel logs.
    return send(res, 200, { ok: true, error: "internal" });
  }
}
