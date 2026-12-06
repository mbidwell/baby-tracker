#!/usr/bin/env node
// Screen check: opens every screen and sheet in all four themes (local preview, sample data, no network)
// and fails on script errors, blank screens, tap targets under 44px, and UI animations over 300ms.
// Usage: node tools/screencheck.mjs [--shots] [--only=home,feed]
// Adapted from the HomeOS screen check.
// Needs the local server: python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/code
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8765/baby-tracker/';
const PORT = 9335;
const SHOTS = process.argv.includes('--shots');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);

const MIN_TAP = 44;     // Fitts's law: comfortable thumb target
const MAX_ANIM = 300;   // UI motion ceiling, ms

// Long motion that is meant to be long. Matched against "selector | property".
const ALLOW_ANIM = [
  [/infinite/, 'ambient loops (spinners, glow, shimmer) are not a wait on the user'],
  [/confetti|cheer|burst/, 'the celebration is the peak moment; it never blocks a tap'],
];
// Small targets that are fine: text inputs are sized by their row, the sheet's grab bar has a large invisible hit area.
const ALLOW_TAP = [
  [/^(input|textarea|select)\b/, 'form fields are full-width rows'],
];

const THEMES = [
  ['blue', 'theme=night-shift&clock=7:41'],
  ['deep', 'theme=night-shift&clock=23:10'],
  ['cozy', 'theme=cozy&clock=7:41'],
  ['cozynight', 'theme=cozy-night&clock=21:10'],
];
const SCREENS = [
  ['signin', 'preview=signin'],
  ['home', 'preview=home'],
  ['home-asleep', 'preview=home&asleep=1&tummy=1'],
  ['home-empty', 'preview=home&empty=1'],
  ['timeline', 'preview=timeline'],
  ['tasks', 'preview=tasks'],
  ['tasks-empty', 'preview=tasks&empty=1'],
  ['trends', 'preview=trends'],
  ['undo', 'preview=timeline&undo=1'],
  ['sync-offline', 'preview=home&sync=offline&waiting=2'],
  ['sync-failed', 'preview=home&sync=failed'],
  ['sync-busy', 'preview=home&sync=busy'],
];
const SHEETS = ['feed', 'diaper', 'more', 'med', 'measure', 'note', 'pastsleep', 'edit', 'task', 'taskedit', 'taskdetail', 'calendar', 'settings', 'look', 'name'];
const CASES = [
  ...SCREENS,
  ...SHEETS.map((s) => [`sheet:${s}`, `preview=home&sheet=${s}`]),
  // Keyboard up (336px, an iPhone keyboard): sheets with typing must end above it.
  ...['feed', 'note', 'measure', 'task', 'name'].map((s) => [`kb:${s}`, `preview=home&sheet=${s}&kb=336`]),
].filter(([n]) => !ONLY.length || ONLY.some((o) => n.includes(o)));

/* ---------- a tiny CDP client (no dependencies) ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && wait.has(msg.id)) { const { res, rej } = wait.get(msg.id); wait.delete(msg.id); msg.error ? rej(new Error(msg.error.message)) : res(msg.result); }
    else if (msg.method) handlers.forEach((h) => h(msg));
  };
  return {
    send: (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }),
    on: (h) => handlers.push(h),
    close: () => ws.close(),
  };
}

// Runs inside the page.
const PROBE = `(() => {
  const out = { blank: false, small: [], anim: [] };
  const app = document.getElementById('app');
  out.blank = !app || app.innerText.trim().length < 5;
  const scope = document.querySelector('#sheet-root .sheet') || document;
  const SEL = 'a[href],button,[data-act],input:not([type=hidden]),select,textarea,summary';
  const name = (el) => (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + (el.dataset.act ? '[' + el.dataset.act + ']' : ''));
  const shown = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false; } return true; };
  for (const el of scope.querySelectorAll(SEL)) {
    if (el.parentElement && el.parentElement.closest(SEL)) continue; // count the outer target only
    if (el.classList.contains('scrim')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || !shown(el)) continue;
    // A ::before/::after that pads the hit area counts.
    let w = r.width, h = r.height;
    for (const p of ['::before', '::after']) {
      const cs = getComputedStyle(el, p);
      if (cs.content !== 'none' && cs.position === 'absolute' && cs.pointerEvents !== 'none') {
        const ins = (v) => parseFloat(v) || 0;
        w = Math.max(w, r.width - ins(cs.left) - ins(cs.right)); h = Math.max(h, r.height - ins(cs.top) - ins(cs.bottom));
      }
    }
    if (w < 44 || h < 44) out.small.push({ el: name(el), text: (el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 30), w: Math.round(w), h: Math.round(h) });
  }
  const ms = (v) => v.split(',').map((s) => s.trim().endsWith('ms') ? parseFloat(s) : parseFloat(s) * 1000);
  for (const el of document.querySelectorAll('*')) {
    for (const p of ['', '::before', '::after']) {
      const cs = getComputedStyle(el, p || null);
      if (p && cs.content === 'none') continue;
      const tn = cs.transitionProperty.split(','), td = ms(cs.transitionDuration);
      td.forEach((d, i) => { if (d > 300) out.anim.push({ el: name(el) + p, prop: 'transition ' + (tn[i] || tn[0]).trim(), ms: d }); });
      if (cs.animationName !== 'none') {
        const an = cs.animationName.split(','), ad = ms(cs.animationDuration), it = cs.animationIterationCount.split(',');
        an.forEach((a, i) => { const d = ad[i] ?? ad[0]; if (d > 300) out.anim.push({ el: name(el) + p, prop: 'animation ' + a.trim() + ((it[i] || it[0]).trim() === 'infinite' ? ' infinite' : ''), ms: d }); });
      }
    }
  }
  for (const a of document.getAnimations()) {
    const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
    if (t && typeof t.duration === 'number' && t.duration > 300 && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))
      out.anim.push({ el: a.effect.target ? name(a.effect.target) : '?', prop: 'script animation' + (t.iterations === Infinity ? ' infinite' : ''), ms: t.duration });
  }
  // Preview mode stills entrance motion, so also read the stylesheet itself.
  const root = getComputedStyle(document.documentElement);
  const val = (v) => v.replace(/var\((--[\w-]+)\)/g, (_, k) => root.getPropertyValue(k).trim() || '0s');
  const walk = (rules, media) => { for (const r of rules) {
    if (r.cssRules && !r.selectorText) { walk(r.cssRules, r.conditionText || media); continue; }
    if (!r.style || /prefers-reduced-motion:\s*reduce/.test(media || '')) continue;
    const st = r.style, sel = r.selectorText;
    const td = st.transitionDuration && ms(val(st.transitionDuration)), tp = (st.transitionProperty || 'all').split(',');
    (td || []).forEach((d, i) => { if (d > 300) out.anim.push({ el: 'css ' + sel, prop: 'transition ' + (tp[i] || tp[0]).trim(), ms: d }); });
    if (st.animationName && st.animationName !== 'none') {
      const ad = ms(val(st.animationDuration || '0s')), it = (st.animationIterationCount || '1').split(',');
      st.animationName.split(',').forEach((a, i) => { const d = ad[i] ?? ad[0]; if (d > 300) out.anim.push({ el: 'css ' + sel, prop: 'animation ' + a.trim() + ((it[i] || it[0]).trim() === 'infinite' ? ' infinite' : ''), ms: d }); });
    }
  } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch (e) {} }
  return out;
})()`;

// Reduced-motion pass: with the phone set to reduce motion, nothing should move. Triggers the app's short
// effects (theme cross-fade, check pop) and reports any element that still has a transition or animation.
const RM_CASES = [['home', 'preview=home'], ['sheet:feed', 'preview=home&sheet=feed'], ['kb:note', 'preview=home&sheet=note&kb=336'], ['undo', 'preview=timeline&undo=1']];
const RM_PROBE = `(() => {
  document.documentElement.classList.add('tx');
  document.querySelectorAll('.checkbtn').forEach((b) => b.classList.add('pop'));
  const out = [];
  const ms = (v) => v.split(',').map((s) => s.trim().endsWith('ms') ? parseFloat(s) : parseFloat(s) * 1000);
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '');
  for (const el of document.querySelectorAll('*')) for (const p of ['', '::before', '::after']) {
    const cs = getComputedStyle(el, p || null);
    if (p && cs.content === 'none') continue;
    if (ms(cs.transitionDuration).some((d) => d > 0)) out.push(name(el) + p + ' | transition ' + cs.transitionProperty);
    if (cs.animationName !== 'none' && ms(cs.animationDuration).some((d) => d > 0)) out.push(name(el) + p + ' | animation ' + cs.animationName);
  }
  return out;
})()`;

/* ---------- run ---------- */
const profile = mkdtempSync(join(tmpdir(), 'bt-check-'));
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const cleanup = () => { try { chrome.kill(); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} };
process.on('exit', cleanup);

let target;
for (let i = 0; i < 50 && !target; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch {}
  if (!target) await sleep(200);
}
if (!target) { console.error('Chrome did not start.'); process.exit(2); }
try { await fetch(BASE); } catch { console.error(`No server at ${BASE}. Start: python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/code`); process.exit(2); }

const c = await cdp(target.webSocketDebuggerUrl);
let errs = [];
c.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errs.push(m.params.entry.text + (m.params.entry.url ? ' ' + m.params.entry.url : ''));
});
await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Log.enable');
await c.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true });
await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await c.send('Network.enable');
await c.send('Network.setBlockedURLs', { urls: ['*supabase.co*'] }); // preview never needs the network; make sure of it
if (SHOTS) mkdirSync(join(ROOT, 'review', 'check'), { recursive: true });

const fails = { error: [], blank: [] }, small = new Map(), anim = new Map();
let n = 0;
for (const [tn, tq] of THEMES) {
  for (const [cn, cq] of CASES) {
    errs = [];
    const url = `${BASE}?${cq}&${tq}`;
    const loaded = new Promise((res) => c.on((m) => m.method === 'Page.loadEventFired' && res()));
    await c.send('Page.navigate', { url });
    await Promise.race([loaded, sleep(5000)]);
    await sleep(900);
    const { result } = await c.send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
    const r = result.value || { blank: true, small: [], anim: [] };
    const key = `${tn} ${cn}`;
    if (errs.length) fails.error.push(`${key}: ${[...new Set(errs)].join(' | ')}`);
    if (r.blank) fails.blank.push(key);
    for (const s of r.small) {
      if (ALLOW_TAP.some(([re]) => re.test(s.el))) continue;
      const k = `${s.el} "${s.text}"`;
      if (!small.has(k)) small.set(k, { ...s, where: new Set() });
      small.get(k).where.add(cn);
    }
    for (const a of r.anim) {
      const k = `${a.el} | ${a.prop}`;
      if (ALLOW_ANIM.some(([re]) => re.test(k))) continue;
      if (!anim.has(k)) anim.set(k, { ...a, where: new Set() });
      anim.get(k).where.add(cn);
    }
    if (SHOTS) {
      const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(ROOT, 'review', 'check', `${tn}-${cn.replace(':', '-')}.png`), Buffer.from(data, 'base64'));
    }
    n++;
    process.stdout.write(`\r${n}/${THEMES.length * CASES.length}`);
  }
}
const moving = new Map();
await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
for (const [tn, tq] of THEMES) for (const [cn, cq] of RM_CASES) {
  if (ONLY.length && !ONLY.some((o) => cn.includes(o))) continue;
  const loaded = new Promise((res) => c.on((m) => m.method === 'Page.loadEventFired' && res()));
  await c.send('Page.navigate', { url: `${BASE}?${cq}&${tq}` });
  await Promise.race([loaded, sleep(5000)]);
  await sleep(600);
  const { result } = await c.send('Runtime.evaluate', { expression: RM_PROBE, returnByValue: true });
  for (const k of result.value || []) { if (!moving.has(k)) moving.set(k, new Set()); moving.get(k).add(`${tn} ${cn}`); }
}
await c.send('Emulation.setEmulatedMedia', { features: [] });
c.close();
process.stdout.write('\n');

const list = (title, items) => { console.log(`\n${title}: ${items.length ? items.length : 'none'}`); items.forEach((x) => console.log('  ' + x)); };
list('Script errors', fails.error);
list('Blank screens', fails.blank);
list(`Tap targets under ${MIN_TAP}px`, [...small.entries()].map(([k, s]) => `${s.w}x${s.h}  ${k}  (${[...s.where].slice(0, 4).join(', ')}${s.where.size > 4 ? ` +${s.where.size - 4}` : ''})`));
list(`Animations over ${MAX_ANIM}ms`, [...anim.entries()].map(([k, a]) => `${a.ms}ms  ${k}  (${[...a.where].slice(0, 4).join(', ')}${a.where.size > 4 ? ` +${a.where.size - 4}` : ''})`));
list('Still moving with reduced motion on', [...moving.entries()].map(([k, w]) => `${k}  (${[...w].slice(0, 3).join(', ')}${w.size > 3 ? ` +${w.size - 3}` : ''})`));
const bad = fails.error.length + fails.blank.length + small.size + anim.size + moving.size;
console.log(bad ? `\nFAIL: ${bad} problem(s).` : '\nPASS: every screen and sheet, all four themes.');
process.exit(bad ? 1 : 0);
