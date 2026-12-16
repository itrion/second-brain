#!/usr/bin/env node
// Validates a my-domain-storytelling HTML file: model shape, references, and layout collisions.
// Usage: node validate.js <story.html>
// Exit code 1 when any ERROR is found; WARN lines are layout hints worth fixing.
const fs = require('fs');

const file = process.argv[2];
if (!file) { console.error('usage: node validate.js <story.html>'); process.exit(2); }
const html = fs.readFileSync(file, 'utf8');
const start = html.indexOf('/* === MODEL START');
const end = html.indexOf('/* === MODEL END === */');
if (start < 0 || end < 0) { console.error('ERROR model markers not found'); process.exit(1); }
const modelSrc = html.slice(html.indexOf('*/', start) + 2, end);
const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
try { new Function(script); } catch (e) { console.error('ERROR script does not parse:', e.message); process.exit(1); }

const MODEL = new Function(modelSrc + '; return MODEL;')();
const TONES = ['ok', 'warn', 'bad', 'future', 'decide'];
const KINDS = { person: [34, 46], agent: [66, 30], system: [80, 30], object: [84, 28] };
const VERDICTS = ['keep', 'discard', 'change', 'decide'];
let errors = 0, warnings = 0;
const err = (...a) => { errors++; console.log('ERROR', ...a); };
const warn = (...a) => { warnings++; console.log('WARN ', ...a); };

// Same geometry as the renderer (curve + boundary).
function boundary(n, tx, ty) {
  const [hw, hh] = KINDS[n.kind];
  const dx = tx - n.x, dy = ty - n.y;
  if (!dx && !dy) return [n.x, n.y];
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [n.x + dx * t, n.y + dy * t];
}
function curve(a, b, bend) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
  const cx = (a.x + b.x) / 2 + nx * bend, cy = (a.y + b.y) / 2 + ny * bend;
  const p0 = boundary(a, cx, cy), p2 = boundary(b, cx, cy);
  const at = t => [(1 - t) ** 2 * p0[0] + 2 * t * (1 - t) * cx + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * t * (1 - t) * cy + t * t * p2[1]];
  return { at, bubble: at(0.5) };
}
const inside = (n, [x, y], pad) => {
  const [hw, hh] = KINDS[n.kind];
  return Math.abs(x - n.x) < hw + pad && Math.abs(y - n.y) < hh + pad;
};

for (const [key, story] of Object.entries(MODEL.stories || {})) {
  const where = `[${key}]`;
  for (const f of ['tab', 'title', 'intro', 'view', 'nodes', 'steps']) if (!story[f]) err(where, 'missing', f);
  const [W, H] = story.view || [1200, 600];
  const ids = new Map();
  for (const n of story.nodes || []) {
    if (ids.has(n.id)) err(where, 'duplicate node id', n.id);
    ids.set(n.id, n);
    if (!KINDS[n.kind]) { err(where, n.id, 'unknown kind', n.kind); continue; }
    const [hw, hh] = KINDS[n.kind];
    if (n.x - hw < 0 || n.x + hw > W || n.y - hh < 0 || n.y + hh + 20 > H) warn(where, n.id, 'is outside or touching the view box', story.view);
    if (n.kind !== 'person' && n.label && n.label.length > 24) warn(where, n.id, `label is ${n.label.length} chars; boxes fit about 24`);
    if (n.sub && n.sub.length > 30) warn(where, n.id, `sub is ${n.sub.length} chars; boxes fit about 30`);
  }
  const nodes = [...ids.values()].filter(n => KINDS[n.kind]);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    const a = nodes[i], b = nodes[j];
    const [ahw, ahh] = KINDS[a.kind], [bhw, bhh] = KINDS[b.kind];
    if (Math.abs(a.x - b.x) < ahw + bhw + 20 && Math.abs(a.y - b.y) < ahh + bhh + 20) warn(where, `nodes ${a.id} and ${b.id} overlap or are closer than 20px`);
  }
  const bubbles = [];
  (story.steps || []).forEach((s, i) => {
    const n = `${where} step ${i + 1}`;
    const a = ids.get(s.from), b = ids.get(s.to);
    if (!a || !b) { err(n, 'unknown node', !a ? s.from : s.to); return; }
    if (!TONES.includes(s.tone)) err(n, 'unknown tone', s.tone);
    if (!s.text) err(n, 'missing text');
    if (!s.short) warn(n, 'missing short label');
    else if (s.short.length > 26) warn(n, `short label is ${s.short.length} chars; keep it under ~26`);
    if (!KINDS[a.kind] || !KINDS[b.kind]) return;
    const c = curve(a, b, s.bend ?? 0);
    for (const other of nodes) {
      if (other === a || other === b) continue;
      for (let t = 0.1; t <= 0.9; t += 0.05) {
        if (inside(other, c.at(t), 4)) { warn(n, `arrow ${s.from}→${s.to} crosses node ${other.id}; change bend (positive bulges to the right of travel)`); break; }
      }
      if (inside(other, c.bubble, 14)) warn(n, `number bubble sits on node ${other.id}`);
    }
    for (const [j, p] of bubbles.entries()) if (Math.hypot(p[0] - c.bubble[0], p[1] - c.bubble[1]) < 28) warn(n, `number bubble collides with step ${j + 1}'s bubble`);
    bubbles.push(c.bubble);
    if (c.bubble[1] - 30 < 0) warn(n, 'short label above the bubble is cut off by the top of the view');
  });
}

if (MODEL.compare) {
  const w = MODEL.compare.headers?.length;
  if (!w) err('[compare] missing headers');
  MODEL.compare.rows?.forEach((r, i) => { if (r.length !== w) err(`[compare] row ${i + 1} has ${r.length} cells, headers have ${w}`); });
}
if (MODEL.board) {
  MODEL.board.rows?.forEach((r, i) => {
    if (r.length !== 4) err(`[board] row ${i + 1} must have 4 cells`);
    if (!VERDICTS.includes(r[2])) err(`[board] row ${i + 1} verdict must be one of ${VERDICTS.join('|')}`);
  });
}

const stories = Object.entries(MODEL.stories || {}).map(([k, s]) => `${k}: ${s.nodes?.length} nodes, ${s.steps?.length} steps`).join('; ');
console.log(`${errors} error(s), ${warnings} warning(s). ${stories}`);
process.exit(errors ? 1 : 0);
