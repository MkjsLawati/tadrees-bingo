// Tadrees Camp human bingo — one small Node server, no framework.
// State lives in memory (mirrored to state.json); live updates go out over SSE.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const HOST_PIN = String(process.env.HOST_PIN || '2026');
const DATA_FILE = path.join(process.env.DATA_DIR || __dirname, 'state.json');
const PUBLIC = path.join(__dirname, 'public');
const MAX_Q = 25; // enough for 5x5

// ---------- state ----------
const freshState = () => ({
  config: { title: 'بينغو التعارف', size: 4, winners: 3, timerMin: 10, maxRepeat: 2, shuffle: true, questions: Array(MAX_Q).fill('') },
  phase: 'lobby', // lobby | playing | ended
  startedAt: null, endsAt: null, endedAt: null, endReason: null,
  players: {}, // id -> {id, token, name, order, answers, joinedAt, finishedAt}
  finishOrder: [],
});
let S = freshState();
try { S = { ...S, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; } catch {}

let saveTimer = null;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(DATA_FILE, JSON.stringify(S), () => {}), 300);
};

// ---------- helpers ----------
const cells = () => S.config.size * S.config.size;
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// Same person, different spelling: strip diacritics/tatweel and unify common Arabic letter variants.
const nameKey = (s) => clean(s, 60).toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
const shuffled = (n, on) => {
  const a = Array.from({ length: n }, (_, i) => i);
  if (on) for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const filledCount = (p) => Object.keys(p.answers).length;
const byToken = (t) => Object.values(S.players).find((p) => p.token === t);

function topAnswers(list, n) {
  const tally = new Map();
  for (const raw of list) {
    const k = nameKey(raw);
    if (!k) continue;
    const e = tally.get(k) || { name: raw, count: 0 };
    e.count++; tally.set(k, e);
  }
  return [...tally.values()].sort((a, b) => b.count - a.count).slice(0, n);
}
function stats() {
  const players = Object.values(S.players);
  const perQuestion = S.config.questions.slice(0, cells()).map((q, i) => {
    const answers = players.map((p) => p.answers[i]).filter(Boolean);
    return { question: q, total: answers.length, top: topAnswers(answers, 2) };
  });
  const all = players.flatMap((p) => Object.values(p.answers));
  return { perQuestion, mostNamed: topAnswers(all, 3), totalAnswers: all.length };
}
function publicState() {
  const players = Object.values(S.players).map((p) => ({
    id: p.id, name: p.name, filled: filledCount(p),
    rank: p.finishedAt ? S.finishOrder.indexOf(p.id) + 1 : 0,
  }));
  return {
    phase: S.phase, title: S.config.title, size: S.config.size, winners: S.config.winners,
    maxRepeat: S.config.maxRepeat, timerMin: S.config.timerMin,
    startedAt: S.startedAt, endsAt: S.endsAt, endReason: S.endReason, now: Date.now(),
    questions: S.phase === 'lobby' ? [] : S.config.questions.slice(0, cells()),
    players,
    winnersList: S.finishOrder.map((id) => {
      const p = S.players[id];
      return p && { name: p.name, ms: p.finishedAt - S.startedAt };
    }).filter(Boolean),
    stats: S.phase === 'ended' ? stats() : null,
  };
}
const me = (p) => ({ id: p.id, name: p.name, order: p.order || [], answers: p.answers, rank: p.finishedAt ? S.finishOrder.indexOf(p.id) + 1 : 0 });

// ---------- live updates (SSE) ----------
const streams = new Set();
let pushTimer = null;
function push() {
  save();
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const msg = `data: ${JSON.stringify(publicState())}\n\n`;
    for (const res of streams) res.write(msg);
  }, 250);
}
setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 20000);

// ---------- game flow ----------
let endTimer = null;
function armTimer() {
  clearTimeout(endTimer);
  if (S.phase === 'playing' && S.endsAt) endTimer = setTimeout(() => endGame('timer'), Math.max(0, S.endsAt - Date.now()));
}
function startGame() {
  const n = cells();
  S.phase = 'playing'; S.startedAt = Date.now();
  S.endsAt = S.config.timerMin > 0 ? S.startedAt + S.config.timerMin * 60000 : null;
  S.endedAt = null; S.endReason = null; S.finishOrder = [];
  for (const p of Object.values(S.players)) { p.order = shuffled(n, S.config.shuffle); p.answers = {}; p.finishedAt = null; }
  armTimer(); push();
}
function endGame(reason) {
  if (S.phase !== 'playing') return;
  clearTimeout(endTimer);
  S.phase = 'ended'; S.endedAt = Date.now(); S.endReason = reason;
  push();
}
armTimer();

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const PAGES = { '/': 'player.html', '/host': 'host.html', '/screen': 'screen.html' };
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const fail = (res, code, error) => json(res, code, { error });
const readBody = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 50000) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
});
const isHost = (req) => {
  const a = Buffer.from(String(req.headers['x-pin'] || '')), b = Buffer.from(HOST_PIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const routes = {
  'GET /api/state': (req, res) => json(res, 200, publicState()),

  'GET /api/events': (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`data: ${JSON.stringify(publicState())}\n\n`);
    streams.add(res);
    req.on('close', () => streams.delete(res));
  },

  'GET /api/me': (req, res, url) => {
    const p = byToken(url.searchParams.get('token'));
    return p ? json(res, 200, me(p)) : fail(res, 404, 'unknown');
  },

  'GET /qr.svg': async (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0];
    const svg = await QRCode.toString(`${proto}://${req.headers.host}/`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#2b1a12', light: '#ffffff' } });
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(svg);
  },

  'POST /api/join': async (req, res) => {
    const name = clean((await readBody(req)).name, 30);
    if (name.length < 2) return fail(res, 400, 'اكتب اسمك');
    if (S.phase === 'ended') return fail(res, 400, 'انتهت اللعبة');
    if (Object.values(S.players).some((p) => nameKey(p.name) === nameKey(name))) return fail(res, 409, 'هذا الاسم مستخدم، أضف اسم العائلة');
    if (Object.keys(S.players).length >= 500) return fail(res, 400, 'اكتمل العدد');
    const p = { id: crypto.randomBytes(5).toString('hex'), token: crypto.randomBytes(16).toString('hex'), name, order: null, answers: {}, joinedAt: Date.now(), finishedAt: null };
    if (S.phase === 'playing') p.order = shuffled(cells(), S.config.shuffle); // late joiners still get a card
    S.players[p.id] = p; push();
    json(res, 200, { token: p.token, me: me(p) });
  },

  'POST /api/fill': async (req, res) => {
    const b = await readBody(req);
    const p = byToken(b.token);
    if (!p) return fail(res, 404, 'unknown');
    if (S.phase !== 'playing') return fail(res, 400, 'اللعبة غير جارية');
    if (p.finishedAt) return fail(res, 400, 'أكملت بطاقتك');
    const q = Number(b.q);
    if (!Number.isInteger(q) || q < 0 || q >= cells()) return fail(res, 400, 'خانة غير صحيحة');
    const name = clean(b.name, 30);
    if (!name) { delete p.answers[q]; push(); return json(res, 200, me(p)); }
    if (name.length < 2) return fail(res, 400, 'اكتب الاسم كاملاً');
    const max = S.config.maxRepeat;
    const used = Object.entries(p.answers).filter(([k, v]) => Number(k) !== q && nameKey(v) === nameKey(name)).length;
    if (max > 0 && used >= max) return fail(res, 400, max === 1 ? 'استخدمت هذا الاسم في خانة أخرى' : (max === 2 ? "استخدمت هذا الاسم مرتين، ابحث عن شخص آخر" : `استخدمت هذا الاسم ${max} مرات، ابحث عن شخص آخر`));
    p.answers[q] = name;
    if (filledCount(p) === cells()) {
      p.finishedAt = Date.now(); S.finishOrder.push(p.id);
      if (S.finishOrder.length >= S.config.winners) endGame('winners');
    }
    push(); json(res, 200, me(p));
  },

  // ----- host -----
  'GET /api/host/config': (req, res) => json(res, 200, { config: S.config, phase: S.phase }),

  'POST /api/host/config': async (req, res) => {
    if (S.phase === 'playing') return fail(res, 400, 'لا يمكن التعديل أثناء اللعب');
    const b = await readBody(req), c = S.config;
    const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
    c.title = clean(b.title, 40) || c.title;
    c.size = int(b.size, 2, 5, c.size);
    c.winners = int(b.winners, 1, 50, c.winners);
    c.timerMin = int(b.timerMin, 0, 180, c.timerMin);
    c.maxRepeat = int(b.maxRepeat, 0, 5, c.maxRepeat);
    c.shuffle = b.shuffle !== false;
    if (Array.isArray(b.questions)) c.questions = Array.from({ length: MAX_Q }, (_, i) => clean(b.questions[i], 90));
    push(); json(res, 200, { config: c });
  },

  'POST /api/host/start': (req, res) => {
    if (S.phase === 'playing') return fail(res, 400, 'اللعبة جارية');
    const missing = S.config.questions.slice(0, cells()).filter((q) => !q).length;
    if (missing) return fail(res, 400, `بقي ${missing} أسئلة فارغة`);
    if (S.phase === 'ended') for (const p of Object.values(S.players)) { p.answers = {}; p.finishedAt = null; }
    startGame(); json(res, 200, { ok: true });
  },
  'POST /api/host/end': (req, res) => { endGame('host'); json(res, 200, { ok: true }); },
  'POST /api/host/reset': async (req, res) => {
    const keep = (await readBody(req)).keepPlayers;
    clearTimeout(endTimer);
    if (keep) for (const p of Object.values(S.players)) { p.answers = {}; p.finishedAt = null; p.order = null; }
    else S.players = {};
    Object.assign(S, { phase: 'lobby', startedAt: null, endsAt: null, endedAt: null, endReason: null, finishOrder: [] });
    push(); json(res, 200, { ok: true });
  },
  'POST /api/host/kick': async (req, res) => {
    const id = (await readBody(req)).id;
    delete S.players[id]; S.finishOrder = S.finishOrder.filter((x) => x !== id);
    push(); json(res, 200, { ok: true });
  },
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = `${req.method} ${url.pathname}`;
  try {
    if (url.pathname.startsWith('/api/host/')) {
      if (!isHost(req)) { await new Promise((r) => setTimeout(r, 400)); return fail(res, 401, 'الرمز غير صحيح'); }
    }
    if (routes[key]) return await routes[key](req, res, url);
    if (req.method !== 'GET') return fail(res, 404, 'not found');
    const file = PAGES[url.pathname] || path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, '');
    const full = path.join(PUBLIC, file);
    if (!full.startsWith(PUBLIC)) return fail(res, 403, 'forbidden');
    fs.readFile(full, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  } catch (e) { console.error(e); fail(res, 500, 'خطأ في الخادم'); }
}).listen(PORT, () => console.log(`Tadrees bingo on :${PORT}`));
