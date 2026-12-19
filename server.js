// ZeroLag — единый сервер: почта, авторизация, заказы, админка, данные
require('dotenv').config();
const express    = require('express');
const nodemailer = require('nodemailer');
const cors       = require('cors');
const crypto     = require('crypto');

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '5mb' }));

// ==================== КОНФИГ ====================
const GMAIL_USER   = process.env.GMAIL_USER;
const GMAIL_PASS   = process.env.GMAIL_APP_PASS;
const GH_TOKEN     = process.env.GITHUB_TOKEN;
const GH_OWNER     = process.env.GITHUB_OWNER || 'zerolag42';
const GH_REPO      = process.env.GITHUB_REPO  || 'zerolag';
const GH_FILE      = process.env.DATA_FILE    || 'data.json';
const GH_BRANCH    = process.env.GH_BRANCH    || 'main';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || 'romangolgsy@gmail.com')
                     .split(',').map(s => s.trim().toLowerCase());
const PORT         = process.env.PORT || 8787;

const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com', port: 465, secure: true,
  auth: { user: GMAIL_USER, pass: GMAIL_PASS }
});

// ==================== ХРАНИЛИЩА В ПАМЯТИ ====================
const codes     = new Map(); // email → { code, exp, attempts }
const lastSent  = new Map(); // email → ts
const sessions  = new Map(); // token → { email, exp }
const rateLimit = new Map(); // ip → { count, reset }

const TTL_MS       = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RATE_MS      = 60 * 1000;
const SESSION_MS   = 7 * 24 * 60 * 60 * 1000;

// ==================== УТИЛИТЫ ====================
const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const now = () => Date.now();
const genCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const genToken = () => crypto.randomBytes(24).toString('hex');

function checkRate(ip, max = 60, win = 60000){
  const r = rateLimit.get(ip) || { count: 0, reset: now() + win };
  if (now() > r.reset) { r.count = 0; r.reset = now() + win; }
  r.count++;
  rateLimit.set(ip, r);
  return r.count <= max;
}

// ==================== СЕССИИ ====================
function makeSession(email){
  const token = genToken();
  sessions.set(token, { email, exp: now() + SESSION_MS });
  return token;
}
function readSession(token){
  const s = sessions.get(token);
  if (!s) return null;
  if (now() > s.exp) { sessions.delete(token); return null; }
  return s;
}
function requireAuth(req, res, next){
  const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const s = readSession(tok);
  if (!s) return res.status(401).json({ error: 'no_session' });
  req.user = s;
  next();
}
function requireAdmin(req, res, next){
  requireAuth(req, res, () => {
    if (!ADMIN_EMAILS.includes(req.user.email.toLowerCase()))
      return res.status(403).json({ error: 'not_admin' });
    next();
  });
}

// ==================== GITHUB DATA ====================
async function ghGetFile(){
  const r = await fetch(
    `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${GH_FILE}?ref=${GH_BRANCH}&t=${Date.now()}`,
    { headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json' } }
  );
  if (!r.ok) throw new Error('ghGet: ' + r.status);
  const j = await r.json();
  const content = JSON.parse(Buffer.from(j.content, 'base64').toString('utf8'));
  return { sha: j.sha, content };
}
async function ghPutFile(data, message = 'update data.json'){
  const { sha } = await ghGetFile();
  const content = Buffer.from(JSON.stringify(data, null, 2)).toString('base64');
  const r = await fetch(
    `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${GH_FILE}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${GH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ message, content, sha, branch: GH_BRANCH })
    }
  );
  if (!r.ok) throw new Error('ghPut: ' + r.status + ' ' + (await r.text()));
  return r.json();
}

// ==================== ПОЧТА ====================
function buildEmail(code){
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#000;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#000;padding:40px 20px">
<tr><td align="center"><table width="520" cellpadding="0" cellspacing="0" style="background:#0a0a0a;border:1px solid #222;border-radius:16px;overflow:hidden">
<tr><td style="padding:36px 44px 18px;border-bottom:1px solid #1a1a1a">
<div style="font-size:28px;font-weight:900;letter-spacing:5px;color:#fff">ZEROLAG</div>
<div style="font-size:13px;color:#666;letter-spacing:2px;margin-top:6px">ИГРЫ. ЧИТЫ. БЕЗ КОМПРОМИССОВ.</div>
</td></tr>
<tr><td style="padding:36px 44px">
<p style="color:#fff;font-size:20px;line-height:1.6;margin:0 0 20px">Привет!</p>
<p style="color:#aaa;font-size:17px;line-height:1.6;margin:0 0 30px">Ты запрашивал код входа в ZeroLag Store. Вот он:</p>
<div style="text-align:center;padding:32px 0;margin:0 0 30px;background:#000;border:1px solid #333;border-radius:12px">
<div style="font-size:56px;font-weight:900;letter-spacing:16px;color:#fff;font-family:'Courier New',monospace">${code}</div>
</div>
<p style="color:#aaa;font-size:17px;line-height:1.6;margin:0 0 16px">Код действует <b style="color:#fff">10 минут</b> и работает только один раз.</p>
<p style="color:#888;font-size:15px;line-height:1.6;margin:0 0 28px">Никому его не передавай.</p>
</td></tr>
<tr><td style="padding:28px 44px;border-top:1px solid #1a1a1a;text-align:center">
<a href="https://t.me/+ciGnXQ8etuo3Mzky" style="color:#fff;text-decoration:none;font-size:13px;letter-spacing:2px;margin:0 10px">TELEGRAM</a>
<a href="https://www.tiktok.com/@zerolag096" style="color:#fff;text-decoration:none;font-size:13px;letter-spacing:2px;margin:0 10px">TIKTOK</a>
<div style="color:#555;font-size:12px;margin-top:18px">© 2026 ZEROLAG STORE</div>
</td></tr></table></td></tr></table></body></html>`;
}

// ==================== AUTH ====================
app.post('/api/send-code', async (req, res) => {
  if (!checkRate(req.ip, 10, 60000)) return res.status(429).json({ error: 'rate' });
  const email = String(req.body.email || '').toLowerCase().trim();
  if (!isEmail(email)) return res.status(400).json({ error: 'bad_email' });
  const last = lastSent.get(email) || 0;
  if (now() - last < RATE_MS){
    const wait = Math.ceil((RATE_MS - (now() - last)) / 1000);
    return res.status(429).json({ error: 'cooldown', wait });
  }
  const code = genCode();
  codes.set(email, { code, exp: now() + TTL_MS, attempts: 0 });
  lastSent.set(email, now());
  try {
    await transporter.sendMail({
      from: `"ZeroLag" <${GMAIL_USER}>`,
      to: email, subject: 'ZeroLag — код входа',
      text: `Твой код входа: ${code}\nДействует 10 минут.`,
      html: buildEmail(code)
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('sendMail:', e);
    res.status(500).json({ error: 'send_failed', detail: e.message });
  }
});

app.post('/api/verify-code', (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const code  = String(req.body.code  || '').trim();
  if (!isEmail(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'bad_input' });
  const rec = codes.get(email);
  if (!rec) return res.status(400).json({ error: 'no_code' });
  if (now() > rec.exp) { codes.delete(email); return res.status(400).json({ error: 'expired' }); }
  if (rec.attempts >= MAX_ATTEMPTS) { codes.delete(email); return res.status(429).json({ error: 'too_many' }); }
  rec.attempts++;
  if (rec.code !== code) return res.status(400).json({ error: 'wrong_code' });
  codes.delete(email);
  const token = makeSession(email);
  const isAdmin = ADMIN_EMAILS.includes(email);
  res.json({ ok: true, token, email, isAdmin });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ email: req.user.email, isAdmin: ADMIN_EMAILS.includes(req.user.email.toLowerCase()) });
});

app.post('/api/logout', requireAuth, (req, res) => {
  const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  sessions.delete(tok);
  res.json({ ok: true });
});

// ==================== ПУБЛИЧНЫЕ ДАННЫЕ ====================
app.get('/api/data', async (req, res) => {
  try {
    const { content } = await ghGetFile();
    res.json({
      settings: content.settings || {},
      products: content.products || []
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/library', requireAuth, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    const lib = (content.library || {})[req.user.email.toLowerCase()] || [];
    res.json({ items: lib });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/buy', requireAuth, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    const id = String(req.body.id || '');
    const p = (content.products || []).find(x => x.id === id);
    if (!p) return res.status(404).json({ error: 'no_product' });
    content.library = content.library || {};
    const key = req.user.email.toLowerCase();
    content.library[key] = content.library[key] || [];
    if (content.library[key].some(x => x.id === id)) return res.json({ ok: true, already: true });
    content.library[key].push({
      id: p.id, title: p.title, price: p.price, img: p.img || '',
      date: new Date().toISOString()
    });
    await ghPutFile(content, 'buy ' + id);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/order', requireAuth, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    const { title, desc, platform } = req.body;
    if (!title) return res.status(400).json({ error: 'no_title' });
    content.orders = content.orders || [];
    const order = {
      id: 'ord_' + Date.now(),
      title: String(title).substring(0, 120),
      desc: String(desc || '').substring(0, 1000),
      platform: String(platform || '').substring(0, 40),
      email: req.user.email,
      status: 'new',
      createdAt: new Date().toISOString()
    };
    content.orders.unshift(order);
    await ghPutFile(content, 'new order');
    res.json({ ok: true, id: order.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/orders', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    res.json({ orders: content.orders || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/orders/:id', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    const id = req.params.id;
    const o = (content.orders || []).find(x => x.id === id);
    if (!o) return res.status(404).json({ error: 'no_order' });
    if (req.body.status) o.status = String(req.body.status).substring(0, 30);
    await ghPutFile(content, 'order status');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==================== АДМИН: ТОВАРЫ / НАСТРОЙКИ / ЛОГИ ====================
app.post('/api/products', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    const p = req.body;
    if (!p.title || !p.price) return res.status(400).json({ error: 'no_fields' });
    content.products = content.products || [];
    const item = {
      id: String(p.id || ('p_' + Date.now())),
      title: String(p.title).substring(0, 120),
      category: String(p.category || 'games'),
      price: String(p.price).substring(0, 30),
      desc: String(p.desc || '').substring(0, 2000),
      img: String(p.img || ''),
      platform: String(p.platform || 'Windows, Android')
    };
    const i = content.products.findIndex(x => x.id === item.id);
    if (i >= 0) content.products[i] = item; else content.products.push(item);
    await ghPutFile(content, 'upsert product');
    res.json({ ok: true, id: item.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/products/:id', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    content.products = (content.products || []).filter(x => x.id !== req.params.id);
    await ghPutFile(content, 'delete product');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/settings', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    content.settings = Object.assign({}, content.settings || {}, req.body);
    await ghPutFile(content, 'settings');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/logs', requireAuth, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    content.logs = content.logs || [];
    content.logs.unshift({
      time: new Date().toISOString(),
      email: req.user.email,
      ip: req.ip,
      device: String(req.headers['user-agent'] || '').substring(0, 200),
      action: String(req.body.action || '').substring(0, 200)
    });
    content.logs = content.logs.slice(0, 200);
    await ghPutFile(content, 'log');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/logs', requireAdmin, async (req, res) => {
  try {
    const { content } = await ghGetFile();
    res.json({ logs: content.logs || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ==================== МЕДИА ====================
app.post('/api/upload', requireAdmin, async (req, res) => {
  try {
    const { name, data, type } = req.body;
    if (!name || !data) return res.status(400).json({ error: 'no_file' });
    const safe = String(name).replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `media/${Date.now()}_${safe}`;
    const r = await fetch(
      `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/${path}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${GH_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ message: 'upload ' + safe, content: data, branch: GH_BRANCH })
      }
    );
    if (!r.ok) return res.status(500).json({ error: 'gh_upload', detail: await r.text() });
    res.json({ ok: true, url: `https://raw.githubusercontent.com/${GH_OWNER}/${GH_REPO}/${GH_BRANCH}/${path}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/health', (_, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log('ZeroLag API on :' + PORT));
