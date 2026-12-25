// Shared helpers for the player, screen and host pages.
const $ = (id) => document.getElementById(id);

// h('div', {class:'x', onclick:fn}, 'text', childNode) — all text goes in as text nodes, never as markup.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

async function api(path, body, pin) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(pin ? { 'x-pin': pin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'تعذّر الاتصال'), { status: res.status });
  return data;
}

// Live state. EventSource reconnects by itself; clockOffset keeps countdowns right on phones with wrong clocks.
let clockOffset = 0;
function live(onState) {
  const es = new EventSource('/api/events');
  es.onmessage = (e) => { const s = JSON.parse(e.data); clockOffset = s.now - Date.now(); onState(s); };
  return es;
}
const remainingMs = (s) => (s.endsAt ? Math.max(0, s.endsAt - (Date.now() + clockOffset)) : null);
function clock(ms) {
  const t = Math.ceil(ms / 1000);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}
const endReasonText = (r) => ({ winners: 'اكتمل عدد الفائزين', timer: 'انتهى الوقت', host: 'أنهى المشرف اللعبة' }[r] || '');

function winnersView(list) {
  if (!list.length) return h('p', { class: 'sub' }, 'لم يُكمل أحد البطاقة');
  return h('div', { class: 'stack' }, list.map((w, i) =>
    h('div', { class: 'winner' }, h('span', { class: 'n' }, i + 1), h('span', {}, w.name), h('span', { class: 't' }, clock(w.ms)))));
}
function statsView(stats) {
  return stats.perQuestion.map((s) => h('div', { class: 'stat' },
    h('div', { class: 'q' }, s.question),
    s.top.length
      ? s.top.map((a) => h('div', { class: 'a' }, h('span', {}, a.name), h('span', { class: 'c' }, a.count)))
      : h('div', { class: 'none' }, 'لا إجابات')));
}
