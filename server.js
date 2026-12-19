// ZeroLag mail server — Gmail SMTP, одноразовые коды
// npm install express nodemailer cors dotenv
require('dotenv').config();
const express    = require('express');
const nodemailer = require('nodemailer');
const cors       = require('cors');
const crypto     = require('crypto');

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '100kb' }));

const GMAIL_USER = process.env.GMAIL_USER;
const GMAIL_PASS = process.env.GMAIL_APP_PASS;
const PORT       = process.env.PORT || 8787;

const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com',
  port: 465,
  secure: true,
  auth: { user: GMAIL_USER, pass: GMAIL_PASS }
});

const codes = new Map();
const lastSent = new Map();

const TTL_MS       = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RATE_MS      = 60 * 1000;

function genCode(){
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}
function isEmail(e){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }

function buildEmail(code){
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#000;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#000;padding:40px 20px">
<tr><td align="center">
<table width="520" cellpadding="0" cellspacing="0" style="background:#0a0a0a;border:1px solid #222;border-radius:16px;overflow:hidden">
<tr><td style="padding:36px 44px 18px;border-bottom:1px solid #1a1a1a">
  <div style="font-size:28px;font-weight:900;letter-spacing:5px;color:#fff;text-shadow:0 0 14px rgba(255,255,255,.6)">ZEROLAG</div>
  <div style="font-size:13px;color:#666;letter-spacing:2px;margin-top:6px">ИГРЫ. ЧИТЫ. БЕЗ КОМПРОМИССОВ.</div>
</td></tr>
<tr><td style="padding:36px 44px">
  <p style="color:#fff;font-size:20px;line-height:1.6;margin:0 0 20px">Привет!</p>
  <p style="color:#aaa;font-size:17px;line-height:1.6;margin:0 0 30px">Ты запрашивал код входа в ZeroLag Store. Вот он:</p>
  <div style="text-align:center;padding:32px 0;margin:0 0 30px;background:#000;border:1px solid #333;border-radius:12px">
    <div style="font-size:56px;font-weight:900;letter-spacing:16px;color:#fff;font-family:'Courier New',monospace;text-shadow:0 0 20px rgba(255,255,255,.8)">${code}</div>
  </div>
  <p style="color:#aaa;font-size:17px;line-height:1.6;margin:0 0 16px">Код действует <b style="color:#fff">10 минут</b> и работает только один раз.</p>
  <p style="color:#888;font-size:15px;line-height:1.6;margin:0 0 28px">Никому его не передавай — даже если кто-то представится сотрудником ZeroLag.</p>
  <div style="padding:18px;background:#111;border-left:4px solid #444;border-radius:6px;font-size:14px;color:#777;line-height:1.6">
    Если ты не запрашивал код — просто проигнорируй это письмо. Ничего не произойдёт, аккаунт останется в безопасности.
  </div>
</td></tr>
<tr><td style="padding:28px 44px;border-top:1px solid #1a1a1a;text-align:center">
  <a href="https://t.me/+ciGnXQ8etuo3Mzky" style="color:#fff;text-decoration:none;font-size:13px;letter-spacing:2px;margin:0 10px">TELEGRAM</a>
  <a href="https://www.tiktok.com/@zerolag096" style="color:#fff;text-decoration:none;font-size:13px;letter-spacing:2px;margin:0 10px">TIKTOK</a>
  <div style="color:#555;font-size:12px;margin-top:18px">© 2026 ZEROLAG STORE</div>
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

app.post('/send-code', async (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  if (!isEmail(email)) return res.status(400).json({ error: 'bad_email' });

  const now = Date.now();
  const last = lastSent.get(email) || 0;
  if (now - last < RATE_MS){
    const wait = Math.ceil((RATE_MS - (now - last)) / 1000);
    return res.status(429).json({ error: 'cooldown', wait });
  }

  const code = genCode();
  codes.set(email, { code, exp: now + TTL_MS, attempts: 0 });
  lastSent.set(email, now);

  try {
    await transporter.sendMail({
      from: `"ZeroLag" <${GMAIL_USER}>`,
      to: email,
      subject: 'ZeroLag — код входа',
      text: `Привет!\n\nТвой код входа в ZeroLag Store:\n\n${code}\n\nКод действует 10 минут и работает один раз.`,
      html: buildEmail(code)
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('sendMail:', e);
    res.status(500).json({ error: 'send_failed', detail: e.message });
  }
});

app.post('/verify-code', (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const code  = String(req.body.code  || '').trim();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'bad_input' });

  const rec = codes.get(email);
  if (!rec) return res.status(400).json({ error: 'no_code' });
  if (Date.now() > rec.exp){ codes.delete(email); return res.status(400).json({ error: 'expired' }); }
  if (rec.attempts >= MAX_ATTEMPTS){ codes.delete(email); return res.status(429).json({ error: 'too_many' }); }
  rec.attempts++;

  if (rec.code !== code) return res.status(400).json({ error: 'wrong_code' });

  codes.delete(email);
  res.json({ ok: true, email });
});

app.get('/health', (_, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log('ZeroLag mail server on :' + PORT));
