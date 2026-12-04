'use strict';

// Pages are rendered at SCALE px per PDF point; crops are shown at ZOOM css px per point.
const SCALE = 2.5, ZOOM = 1.75, PT = SCALE;

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nos = s => String(s).replace(/\s+/g, '');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

const TAXONOMY = {
  'Reading and Writing': {
    'Information and Ideas': ['Central Ideas and Details', 'Command of Evidence', 'Inferences'],
    'Craft and Structure': ['Words in Context', 'Text Structure and Purpose', 'Cross-Text Connections'],
    'Expression of Ideas': ['Rhetorical Synthesis', 'Transitions'],
    'Standard English Conventions': ['Boundaries', 'Form, Structure, and Sense'],
  },
  'Math': {
    'Algebra': ['Linear equations in one variable', 'Linear functions', 'Linear equations in two variables', 'Systems of two linear equations in two variables', 'Linear inequalities in one or two variables'],
    'Advanced Math': ['Nonlinear functions', 'Nonlinear equations in one variable and systems of equations in two variables', 'Equivalent expressions'],
    'Problem-Solving and Data Analysis': ['Ratios, rates, proportional relationships, and units', 'Percentages', 'One-variable data: Distributions and measures of center and spread', 'Two-variable data: Models and scatterplots', 'Probability and conditional probability', 'Inference from sample statistics and margin of error', 'Evaluating statistical claims: Observational studies and experiments'],
    'Geometry and Trigonometry': ['Area and volume', 'Lines, angles, and triangles', 'Right triangles and trigonometry', 'Circles'],
  },
};
// The three tests of the digital SAT suite. A question bank export names its test in the "Assessment" column.
// Their modules are timed the same way, so what differs is which questions belong to which.
const TESTS = { SAT: 'SAT', PSAT: 'PSAT/NMSQT & PSAT 10', PSAT89: 'PSAT 8/9' };
const TEST_SHORT = { SAT: 'SAT', PSAT: 'PSAT', PSAT89: 'PSAT 8/9' };
function testOf(s) {
  const k = nos(s || '').toLowerCase();
  return k.startsWith('psat8') ? 'PSAT89' : k.startsWith('psat') ? 'PSAT' : k.startsWith('sat') ? 'SAT' : null;
}
// The PDF text layer has stray spaces ("Algebr a"), so names are matched with whitespace removed.
const CANON = new Map();
for (const [sec, doms] of Object.entries(TAXONOMY)) {
  for (const [dom, skills] of Object.entries(doms)) {
    CANON.set(nos(dom).toLowerCase(), dom);
    for (const sk of skills) CANON.set(nos(sk).toLowerCase(), sk);
  }
}
for (const d of ['Easy', 'Medium', 'Hard']) CANON.set(d.toLowerCase(), d);
const canon = s => CANON.get(nos(s).toLowerCase()) || s.replace(/\s+/g, ' ').trim();

// ---------- storage ----------
// Two homes for the database. Run locally with server.py, it lives in the data folder next to the app.
// On the hosted site (GitHub Pages) there is no server, so it lives in this browser's IndexedDB.
// "?browser" in the address forces browser storage, for testing the hosted mode locally.
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && !new URLSearchParams(location.search).has('browser');
let backend = 'server';
// Inside a preview frame (a Claude artifact) the browser blocks file downloads, so backup export is unavailable there.
const FRAMED = (() => { try { return window.top !== window.self; } catch { return true; } })();
const where = () => backend === 'browser' ? 'in this browser' : 'in the data folder next to this app';
// In the browser, each space (guest, or one per Google account) is its own database; see "accounts" below.
let SPACE_DB = 'module-builder-browser', bdbp;
function browserDb() {
  return bdbp ??= new Promise((res, rej) => {
    const r = indexedDB.open(SPACE_DB, 1);
    r.onupgradeneeded = () => { for (const s of ['questions', 'modules', 'attempts']) r.result.createObjectStore(s, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idb(store, mode, fn) {
  const d = await browserDb();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
async function api(method, path, body) {
  const r = await fetch(path, {
    method, body: body && JSON.stringify(body),
    headers: { 'X-Module-Builder': '1', 'Content-Type': 'application/json' },
    keepalive: !!body && path.startsWith('/api/attempts'),   // lets the last save finish when the tab closes
  });
  if (!r.ok) throw new Error(`${method} ${path} failed (${r.status})`);
  return r.json();
}
// Every save and delete is noted for Google Drive sync, except the ones a sync makes itself (quiet).
const put = (store, v, quiet) => (backend === 'browser' ? idb(store, 'readwrite', o => o.put(v)) : api('PUT', `/api/${store}/${v.id}`, v))
  .then(r => { if (!quiet) touched(store, v.id); return r; }).catch(saveFailed);
async function del(store, id, quiet) {
  await (backend === 'browser' ? idb(store, 'readwrite', o => o.delete(id)) : api('DELETE', `/api/${store}/${id}`));
  if (!quiet) touched(store, id, true);
}
function saveFailed(err) {
  console.error(err);
  S.notice = backend === 'browser' ? 'Could not save in this browser. It may be out of storage space, or blocking site data.' : 'Could not save. Is the Module Builder window (the server) still open?';
  S.noticeErr = true;
}
const toDataUrl = blob => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
const cropsOf = q => ({ stem: q.stem, answer: q.answerImg, rationale: q.rationale, c0: q.choices[0], c1: q.choices[1], c2: q.choices[2], c3: q.choices[3] });
// On disk, records keep only each image's size and the URL follows from the question id.
// In the browser, the images are stored inside the record and shown through object URLs.
function hydrate(q) {
  if (q.kind === 'text') return q;
  for (const [name, c] of Object.entries(cropsOf(q))) {
    if (!c) continue;
    c.url = backend === 'browser' ? URL.createObjectURL(c.blob) : `data/questions/${q.id}/${name}.png?v=${q.updatedAt}`;
  }
  return q;
}
async function saveQuestion(q, quiet) {
  const saved = await storeQuestion(q);
  if (!quiet) touched('questions', q.id);
  return saved;
}
async function storeQuestion(q) {
  if (backend === 'browser') {
    const rec = structuredClone({ ...q, updatedAt: Date.now() });
    for (const c of Object.values(cropsOf(rec))) if (c) delete c.url;
    await idb('questions', 'readwrite', o => o.put(rec));
    return hydrate(rec);
  }
  // Questions imported from a JSON set are plain text and are stored as they are.
  if (q.kind === 'text') { const meta = { ...q, updatedAt: Date.now() }; await api('PUT', `/api/questions/${q.id}`, { meta, images: {} }); return meta; }
  const images = {}, size = c => c && { w: c.w, h: c.h };
  for (const [name, c] of Object.entries(cropsOf(q))) if (c) images[name] = await toDataUrl(c.blob || await (await fetch(c.url)).blob());
  const meta = { ...q, updatedAt: Date.now(), stem: size(q.stem), answerImg: size(q.answerImg), rationale: size(q.rationale), choices: q.choices.map(size) };
  await api('PUT', `/api/questions/${q.id}`, { meta, images });
  return hydrate(meta);
}

// ---------- state ----------
const S = {
  questions: new Map(), modules: [], attempts: [],
  view: 'home', busy: '', notice: '', noticeErr: false,
  filter: { section: '', diff: new Set(), skills: new Set(), status: 'any', minHard: 0 }, test: '',
  skillsOpen: false, prog: '',
  form: { mode: 'test', count: null, minutes: null, timed: true, shuffle: false },
  cur: null, elim: false, nav: false, clockHidden: false, ref: false, blend: false,
  rev: null,
  mistakeFilter: '', mistakeSec: '', showCleared: false, skillSel: null, skillsOpen: false,
};

// ---------- PDF import ----------
function toLines(items) {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const L = lines.at(-1);
    if (L && Math.abs(it.y - L.y) < 2 * PT) L.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  for (const L of lines) {
    L.items.sort((a, b) => a.x - b.x);
    L.text = L.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    L.key = nos(L.text);
    L.x = L.items[0].x;
    L.h = Math.max(...L.items.map(i => i.h)) || 10 * PT;
  }
  return lines;
}

async function importPdf(file, progress) {
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const groups = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: SCALE });
    const tc = await page.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str.trim()) continue;
      const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
      items.push({ str: it.str, x, y, w: it.width * SCALE, h: Math.hypot(it.transform[2], it.transform[3]) * 10 * SCALE });
      // ^ the export's text matrix scale is a tenth of the font size in points (0.9 for 9pt body text)
    }
    // A page without a "Question ID" line continues the previous question.
    const starts = nos(items.map(i => i.str).join('')).includes('QuestionID:');
    if (starts || !groups.length) groups.push([]);
    groups.at(-1).push({ page, vp, items });
  }
  const out = [], addedAt = Date.now();
  for (const [i, g] of groups.entries()) {
    progress(i + 1, groups.length);
    const q = await buildQuestion(g, file.name);
    if (q) out.push({ ...q, addedAt, seq: i });
  }
  return out;
}

async function buildQuestion(pages, source) {
  // Stack the question's pages into one tall canvas so every region shares one coordinate space.
  const W = Math.round(pages[0].vp.width);
  const H = pages.reduce((s, p) => s + Math.round(p.vp.height), 0);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  const items = [];
  let off = 0;
  for (const p of pages) {
    const pc = document.createElement('canvas');
    pc.width = Math.round(p.vp.width); pc.height = Math.round(p.vp.height);
    // intent 'print' makes pdf.js render without requestAnimationFrame, which stalls in a background tab.
    await p.page.render({ canvasContext: pc.getContext('2d'), viewport: p.vp, intent: 'print' }).promise;
    ctx.drawImage(pc, 0, off);
    for (const it of p.items) items.push({ ...it, y: it.y + off });
    off += pc.height;
  }
  const lines = toLines(items);
  const px = ctx.getImageData(0, 0, W, H).data;
  const dark = o => px[o] < 235 || px[o + 1] < 235 || px[o + 2] < 235;
  const ink = new Uint8Array(H);
  const ix0 = Math.round(10 * PT), ix1 = W - Math.round(8 * PT);
  for (let y = 0; y < H; y++) {
    let o = (y * W + ix0) * 4;
    for (let x = ix0; x < ix1; x++, o += 4) if (dark(o)) { ink[y] = 1; break; }
  }

  // Section labels sit at the left margin.
  const left = L => L.x < 26 * PT;
  const find = (pred, after = -1) => lines.findIndex((L, i) => i > after && pred(L));
  const iId = find(L => L.key.startsWith('QuestionID:'));
  if (iId < 0) return null;
  const id = lines[iId].key.slice('QuestionID:'.length);
  const iQ = find(L => left(L) && L.key === 'Question', iId);
  if (iQ < 0 || !id) return null;
  const iR = find(L => left(L) && L.key === 'Rationale', iQ);
  const iC = find(L => left(L) && L.key.startsWith('CorrectAnswer:'), iQ);
  const iA = find(L => left(L) && L.key === 'Answer', iQ);

  // Header table: map each value to the column whose heading starts at or before it.
  const meta = ['', '', '', '', ''];
  const iH = find(L => L.key.startsWith('AssessmentTest'), iId);
  if (iH >= 0 && iH < iQ) {
    const words = ['Assessment', 'Test', 'Domain', 'Skill', 'Difficulty'], starts = [];
    let acc = 0, wi = 0, target = 0;
    for (const it of lines[iH].items) {
      const len = nos(it.str).length;
      while (wi < 5 && target < acc + len) { starts.push(it.x + (target - acc) / len * it.w); target += words[wi].length; wi++; }
      acc += len;
    }
    if (starts.length === 5) {
      for (const L of lines.slice(iH + 1, iQ)) for (const it of L.items) {
        let c = 0;
        for (let k = 0; k < 5; k++) if (starts[k] <= it.x + 6 * PT) c = k;
        meta[c] += ' ' + it.str;
      }
    }
  }
  const testKey = nos(meta[1]).toLowerCase();
  let section = testKey.includes('math') ? 'Math' : testKey.includes('reading') ? 'Reading and Writing' : '';
  const domain = canon(meta[2]), skill = canon(meta[3]), difficulty = canon(meta[4]);
  if (!section) section = Object.keys(TAXONOMY).find(s => TAXONOMY[s][domain]) || 'Other';

  // Answer choices: four left-margin lines starting A. B. C. D. in order.
  const endIdx = iC >= 0 ? iC : iR >= 0 ? iR : lines.length;
  let choiceLines = [];
  for (let i = (iA >= 0 ? iA : iQ) + 1; i < endIdx && choiceLines.length < 4; i++) {
    if (left(lines[i]) && lines[i].key.startsWith('ABCD'[choiceLines.length] + '.')) choiceLines.push(lines[i]);
  }
  if (choiceLines.length !== 4) choiceLines = [];

  const below = L => Math.round(L.y + 0.35 * L.h);
  const above = L => Math.round(L.y - 1.05 * L.h);
  // Boundary between two labelled blocks: the lowest blank band that is about as tall as the tallest one.
  // (Text choices have even line gaps, so the lowest wins; a tall fraction has only hairline gaps inside it.)
  const splitBetween = (prev, next) => {
    const ya = Math.round(prev.y + 0.3 * prev.h), yb = Math.round(next.y - 0.3 * next.h);
    const runs = [];
    for (let y = ya; y < yb;) {
      if (ink[y]) { y++; continue; }
      let e = y; while (e < yb && !ink[e]) e++;
      runs.push([y, e]); y = e;
    }
    if (!runs.length) return above(next);
    const big = Math.max(...runs.map(r => r[1] - r[0]));
    const r = runs.filter(r => r[1] - r[0] >= 0.6 * big).at(-1);
    return Math.round((r[0] + r[1]) / 2);
  };

  async function crop(y0, y1, opt = {}) {
    y0 = Math.max(0, y0); y1 = Math.min(H, y1);
    while (y0 < y1 && !ink[y0]) y0++;
    while (y1 > y0 && !ink[y1 - 1]) y1--;
    if (y1 <= y0) return null;
    // Collapse page-break sized blank bands.
    const maxGap = Math.round(30 * PT), keep = Math.round(6 * PT), segs = [];
    let s = y0;
    for (let y = y0; y < y1;) {
      if (ink[y]) { y++; continue; }
      let e = y; while (e < y1 && !ink[e]) e++;
      if (e - y > maxGap) { segs.push([s, y + keep]); s = e - keep; }
      y = e;
    }
    segs.push([s, y1]);
    const xa = Math.round(opt.x0 ?? 14 * PT), xb = ix1;
    let xmin = W, xmax = -1;
    for (const [a, b] of segs) for (let y = a; y < b; y++) {
      if (!ink[y]) continue;
      for (let x = xa; x < xb; x++) if (dark((y * W + x) * 4)) { if (x < xmin) xmin = x; break; }
      for (let x = xb - 1; x >= xa; x--) if (dark((y * W + x) * 4)) { if (x > xmax) xmax = x; break; }
    }
    if (xmax < xmin) return null;
    const pad = 6, xl = opt.trimLeft ? xmin : xa;
    const out = document.createElement('canvas');
    out.width = xmax - xl + 1 + pad * 2;
    out.height = segs.reduce((n, [a, b]) => n + b - a, 0) + pad * 2;
    const o = out.getContext('2d');
    o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
    let dy = pad;
    for (const [a, b] of segs) { o.drawImage(cv, xl, a, xmax - xl + 1, b - a, pad, dy, xmax - xl + 1, b - a); dy += b - a; }
    return { blob: await imageBlob(out), w: out.width, h: out.height };
  }

  const endL = iC >= 0 ? lines[iC] : iR >= 0 ? lines[iR] : null;
  const bodyEnd = endL ? above(endL) : H;
  let stemEnd = bodyEnd;
  const choices = [];
  if (choiceLines.length) {
    stemEnd = iA >= 0 ? above(lines[iA]) : splitBetween(lines[iQ], choiceLines[0]);
    // The letter is drawn by the UI, so cut each choice just right of its "A." label.
    const base = choiceLines[0].items[0].x + 10 * PT;
    const bounds = [iA >= 0 ? below(lines[iA]) : stemEnd];
    for (let i = 1; i < 4; i++) bounds.push(splitBetween(choiceLines[i - 1], choiceLines[i]));
    bounds.push(bodyEnd);
    for (let i = 0; i < 4; i++) {
      const L = choiceLines[i];
      let cut = Math.round(base), best = Infinity;
      for (let x = Math.round(base - 1.2 * PT); x <= base + 0.4 * PT; x++) {
        let blank = true;
        for (let y = Math.round(L.y - 0.8 * L.h); y < L.y + 0.25 * L.h && blank; y++) if (dark((y * W + x) * 4)) blank = false;
        if (blank && Math.abs(x - base) < best) { best = Math.abs(x - base); cut = x; }
      }
      choices.push(await crop(bounds[i], bounds[i + 1], { x0: cut, trimLeft: true }));
    }
  }
  const stem = await crop(below(lines[iQ]), stemEnd);
  if (!stem) return null;
  const answerImg = iC >= 0 ? await crop(above(lines[iC]), iR >= 0 ? above(lines[iR]) : H) : null;
  const rationale = iR >= 0 ? await crop(below(lines[iR]), H) : null;

  // Answer key: the "Correct Answer:" line, or the opening of the rationale on older questions.
  const ratText = iR >= 0 ? lines.slice(iR + 1).map(L => L.text).join(' ') : '';
  const raw = (iC >= 0 ? lines[iC].key.slice('CorrectAnswer:'.length) : '').replace(/[−–]/g, '-');
  const type = choices.length === 4 && choices.every(Boolean) ? 'mc' : 'spr';
  let correct = null, accepted = [];
  if (type === 'mc') {
    const m = /^[A-D]$/.exec(raw) || /Choice\s*([A-D])\s*is\s*(?:the\s*)?(?:corr\s*ect|best)/i.exec(ratText);
    correct = m ? m[1] || m[0] : null;
  } else {
    let r = raw;
    if (!r) {
      const m = /corr\s*ect\s*answer\s*is\s*([-−]?[\d\s.,\/]*\d)\s*\./i.exec(ratText);
      if (m) r = nos(m[1]).replace(/−/g, '-');
    }
    // When the answer itself is drawn as math, the rationale may still end with
    // "Note that 3/2 and 1.5 are examples of ways to enter a correct answer."
    if (!r) {
      const m = /notethat(.+?)(?:are|is)(?:an)?examples?ofwaystoenteracorrectanswer/.exec(nos(ratText).toLowerCase().replace(/[−–]/g, '-'));
      if (m) r = m[1].split(/,|and/).join(',');
    }
    accepted = r.split(',').filter(t => !isNaN(parseNum(t)));
    correct = accepted.length ? accepted.join(' or ') : null;
  }
  const test = testOf(meta[0]);
  return { id, source, tests: test ? [test] : [], section, domain, skill, difficulty, type, correct, accepted, stem, choices: type === 'mc' ? choices : [], answerImg, rationale };
}

// ---------- grading ----------
function parseNum(s) {
  s = nos(s).replace(/[−–]/g, '-');
  const m = /^(-?)(\d+)\/(\d+)$/.exec(s);
  if (m) return +m[3] ? (m[1] ? -1 : 1) * m[2] / m[3] : NaN;
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? +s : NaN;
}
function gradeSpr(input, accepted) {
  const u = parseNum(input);
  if (isNaN(u)) return false;
  const s = nos(input), dec = (s.split('.')[1] || '').length;
  return accepted.some(a => {
    const v = parseNum(a);
    if (isNaN(v)) return false;
    if (Math.abs(u - v) < 1e-9) return true;
    // A long decimal may be truncated or rounded (2/3 as .666 or .667), but not shortened further.
    if (s.includes('/') || dec < 3) return false;
    const f = 10 ** dec;
    return Math.abs(u - Math.trunc(v * f) / f) < 1e-9 || Math.abs(u - Math.round(v * f) / f) < 1e-9;
  });
}
// true / false, or null when there is no readable key and the user has not marked it yet.
function grade(q, a) {
  const v = a.answers[q.id];
  if (v == null || v === '') return false;
  if (q.type === 'mc') return q.correct ? v === q.correct : a.self[q.id] ?? null;
  return q.accepted.length ? gradeSpr(v, q.accepted) : a.self[q.id] ?? null;
}
const attemptQs = a => a.qids.map(id => S.questions.get(id)).filter(Boolean);
// Questions that count toward a score: all of them in a test, only the checked ones in a study session.
const counted = a => attemptQs(a).filter(q => a.mode !== 'study' || a.checked[q.id]);
function tally(a) {
  const qs = counted(a);
  let c = 0, p = 0;
  for (const q of qs) { const g = grade(q, a); if (g === true) c++; else if (g === null) p++; }
  return { n: qs.length, c, p };
}
const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function defaultSeconds(qs) {
  let s = 0;
  for (const q of qs) s += q.section === 'Math' ? 35 * 60 / 22 : 32 * 60 / 27;
  return Math.max(60, Math.round(s / 60) * 60);
}

// ---------- module building ----------
// Per question, across every finished attempt: how many times it was wrong, and the latest result.
function history() {
  const h = new Map();
  // Study sessions count as soon as an answer is checked, even if the session is never finished.
  const when = a => a.finishedAt || a.startedAt;
  for (const a of S.attempts.filter(a => a.finishedAt || a.mode === 'study').sort((x, y) => when(x) - when(y))) {
    for (const q of counted(a)) {
      const g = grade(q, a);
      if (g === null) continue;
      const r = h.get(q.id) || { wrong: 0, last: null };
      if (!g) r.wrong++;
      r.last = g;
      h.set(q.id, r);
    }
  }
  return h;
}
// 'missed' = wrong (or omitted) the last time it was answered; 'ever' = wrong at least once, even if fixed since.
// Accuracy per skill and per domain over every answer that counted (each time a question was answered, not just the latest).
function accuracy() {
  const by = { skill: new Map(), domain: new Map(), section: new Map(), diff: new Map(), total: { n: 0, c: 0, a: [] } };
  const add = (map, k, g, h) => { const r = map.get(k) || { n: 0, c: 0, a: [] }; r.n++; if (g) r.c++; r.a.push({ h, g }); map.set(k, r); };
  const t = curTest();
  for (const a of S.attempts.filter(a => a.finishedAt || a.mode === 'study')) {
    for (const q of counted(a)) {
      const g = grade(q, a);
      if (g === null || !forTest(q, t)) continue;
      const h = hardFor(q);
      add(by.skill, q.skill, g, h); add(by.domain, q.domain, g, h); add(by.section, q.section, g, h);
      add(by.diff, `${q.section}|${q.difficulty}`, g, h);
      by.total.n++; if (g) by.total.c++; by.total.a.push({ h, g });
    }
  }
  // The hardness-adjusted score of each group, measured over that group's questions in the bank.
  const bank = bankQs();
  for (const key of ['skill', 'domain', 'section']) for (const [k, r] of by[key]) r.x = adjusted(r.a, bank.filter(q => q[key] === k));
  for (const [k, r] of by.diff) { const [sec, d] = k.split('|'); r.x = adjusted(r.a, bank.filter(q => q.section === sec && q.difficulty === d)); }
  by.total.x = adjusted(by.total.a, bank);
  return by;
}
// The test being studied for ('' = all), chosen at the top of Practice, Mistakes and Skills once the bank holds
// more than one. A question that doesn't say which test it is from counts for every test.
function testsInBank() {
  const have = new Set();
  for (const q of S.questions.values()) for (const t of q.tests || []) have.add(t);
  return Object.keys(TESTS).filter(t => have.has(t));
}
const curTest = () => S.test && testsInBank().includes(S.test) ? S.test : '';
const forTest = (q, t = curTest()) => !t || !q.tests?.length || q.tests.includes(t);
const bankQs = () => { const t = curTest(); return [...S.questions.values()].filter(q => forTest(q, t)); };
function testPicker() {
  const tests = testsInBank();
  if (tests.length < 2) return '';
  const all = [...S.questions.values()];
  return `<div class="test-pick"><span class="lab">Studying for</span>${seg('set-test', [['', 'All tests', all.length], ...tests.map(t => [t, TESTS[t], all.filter(q => forTest(q, t)).length])], curTest())}</div>`;
}
const STATUS = {
  unseen: (h, q) => !h.has(q.id),
  missed: (h, q) => h.get(q.id)?.last === false,
  ever: (h, q) => h.get(q.id)?.wrong > 0,
};
function matching() {
  const f = S.filter, h = f.status === 'any' ? null : history();
  return bankQs().filter(q =>
    (!f.section || q.section === f.section) &&
    (!f.diff.size || f.diff.has(q.difficulty)) &&
    (!f.skills.size || f.skills.has(q.skill)) &&
    (!f.minHard || hardOf(q) >= f.minHard) &&
    (!h || STATUS[f.status](h, q)));
}
// ---------- difficulty ratings ----------
// rate.py asks Claude to score each question 0 to 100 on the question alone (steps, abstraction, traps, reading
// load) and name the concepts it tests. The rating travels with the question: in backups, through Drive sync, and
// in a ratings file dropped on the page. hardOf() is -1 for an unrated question, so "70+" never includes it.
// Hardness is a rank, not the model's raw number: every rated question is placed among the others in its
// section of the bank, so "top 10%" is always the hardest tenth, whatever scale the rating model settled on.
const HARD_STEPS = [60, 70, 80, 90];
const rawHard = q => Number.isFinite(q.rating?.score) ? q.rating.score : -1;
let HP = new Map();
function rankHardness() {
  HP = new Map();
  const bySec = new Map();
  for (const q of S.questions.values()) if (rawHard(q) >= 0) { if (!bySec.has(q.section)) bySec.set(q.section, []); bySec.get(q.section).push(q); }
  for (const qs of bySec.values()) {
    qs.sort((a, b) => rawHard(a) - rawHard(b));
    for (let i = 0; i < qs.length;) {
      let j = i;
      while (j < qs.length && rawHard(qs[j]) === rawHard(qs[i])) j++;
      const pct = Math.round(100 * (i + (j - i) / 2) / qs.length);
      for (let k = i; k < j; k++) HP.set(qs[k].id, pct);
      i = j;
    }
  }
}
const hardOf = q => HP.has(q.id) ? HP.get(q.id) : -1;
// ---------- hardness-adjusted score ----------
// A raw percent right rewards a diet of easy questions. The adjusted score fits a level to the answers (a miss on an
// easy question pulls it down more than a miss on a hard one, and a right answer on a hard question lifts it more),
// then reports the share of that part of the bank you'd be expected to get right at that level. The level is held
// near the middle until the answers say otherwise, so a couple of lucky hits don't send it to the top.
const hardFor = q => hardOf(q) >= 0 ? hardOf(q) : ({ Easy: 20, Medium: 50, Hard: 75 }[q.difficulty] ?? 50);
const ADJ = { scale: 20, prior: 50, sd: 30 };
const sig = z => 1 / (1 + Math.exp(-z));
function fitLevel(answers) {
  let best = ADJ.prior, bestLL = -Infinity;
  for (let t = -40; t <= 140; t++) {
    let ll = -((t - ADJ.prior) ** 2) / (2 * ADJ.sd ** 2);
    for (const { h, g } of answers) ll += Math.log(sig((g ? 1 : -1) * (t - h) / ADJ.scale));
    if (ll > bestLL) { bestLL = ll; best = t; }
  }
  return best;
}
// Expected percent right over a pool of questions (the raw percent when there is no pool to measure against).
function adjusted(answers, pool) {
  if (!answers.length) return null;
  if (!pool.length) return Math.round(100 * answers.filter(a => a.g).length / answers.length);
  const t = fitLevel(answers);
  return Math.round(100 * pool.reduce((sum, q) => sum + sig((t - hardFor(q)) / ADJ.scale), 0) / pool.length);
}
const hardTag = q => hardOf(q) >= 0 ? `<span class="hard ${hardOf(q) >= 90 ? 'top' : ''}" title="${esc(`Ranks above ${hardOf(q)}% of the ${q.section} questions in your bank; model score ${rawHard(q)} of 100. ${q.rating.why || ''}`)}">${hardOf(q)}</span>` : '';
const concepts = q => q.rating?.concepts?.length ? esc(q.rating.concepts.join(', ')) : '';
const byHardest = (a, b) => hardOf(b) - hardOf(a) || rawHard(b) - rawHard(a);
// A ratings file: { kind: 'module-builder-ratings', ratings: { <question id>: { score, concepts, why, model, at } } }.
async function applyRatings(file) {
  const data = JSON.parse(await file.text());
  const all = Object.entries(data.ratings || {});
  let applied = 0, same = 0, unknown = 0, i = 0;
  for (const [id, r] of all) {
    i++;
    const q = S.questions.get(id);
    if (!q) { unknown++; continue; }
    if (q.rating && q.rating.at === r.at && q.rating.score === r.score) { same++; continue; }
    S.busy = `Applying ratings — ${i} of ${all.length}`;
    const p = $('#status-text'); if (p) p.textContent = S.busy; else render();
    q.rating = { score: Math.max(0, Math.min(100, Math.round(+r.score || 0))), concepts: (r.concepts || []).slice(0, 3), why: r.why || '', model: r.model || '', at: r.at || Date.now() };
    S.questions.set(id, await saveQuestion(q));
    applied++;
  }
  return `${file.name}: difficulty ratings applied to ${plural(applied, 'question')}${same ? `, ${same} already had them` : ''}${unknown ? `, ${unknown} not in this bank` : ''}.`;
}
// A rating written straight into the data folder (by rate.py) is a change the app did not make itself, so
// it would never reach Drive. On start-up, a question whose file is newer than its last sync is queued.
function noteDiskEdits() {
  if (!DRIVE_OK || backend !== 'server') return;
  let n = 0;
  for (const q of S.questions.values()) {
    const j = J[`q-${q.id}`];
    if (j && !j.up && j.t && q.updatedAt > j.t + 1000) { touched('questions', q.id); n++; }
  }
  if (n) console.info(`${n} questions changed on disk since the last sync; queued for upload.`);
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const sectionOf = qs => { const s = new Set(qs.map(q => q.section)); return s.size === 1 ? [...s][0] : 'Mixed'; };

// mode 'test' = Bluebook-style module graded at the end; 'study' = one question at a time, checked as you go.
// extra: { today, kinds, auto } for sets the app builds itself.
async function createModule(qs, name, seconds, mode = 'test', extra = {}) {
  const tests = new Set(qs.flatMap(q => q.tests || []));
  const m = { ...extra, id: uid(), name, mode, qids: qs.map(q => q.id), seconds: mode === 'study' ? null : seconds, section: sectionOf(qs), test: curTest() || (tests.size === 1 ? [...tests][0] : ''), createdAt: Date.now() };
  await put('modules', m);
  S.modules.push(m);
  return m;
}
async function startAttempt(m) {
  const qids = m.qids.filter(id => S.questions.has(id));
  if (!qids.length) { S.notice = 'That module has no questions left in the bank.'; S.noticeErr = true; return render(); }
  const a = { id: uid(), moduleId: m.id, name: m.name, mode: m.mode || 'test', checked: {}, checkedAt: {}, why: {}, section: m.section, qids, seconds: m.seconds, remaining: m.seconds, elapsed: 0, idx: 0, answers: {}, marked: {}, struck: {}, self: {}, startedAt: Date.now(), finishedAt: null };
  await put('attempts', a);
  S.attempts.push(a);
  openAttempt(a);
}
function openAttempt(a) {
  S.cur = a; S.elim = false; S.nav = false; S.ref = false; S.view = a.mode === 'study' ? 'study' : 'test';
  startTimer();
  render();
}
let tick = null;
function startTimer() {
  clearInterval(tick);
  // Count wall-clock seconds: browsers slow timers down in background tabs.
  let n = 0, last = Date.now();
  tick = setInterval(() => {
    const a = S.cur, dt = Math.floor((Date.now() - last) / 1000);
    if (!a || a.finishedAt || dt < 1) return;
    last += dt * 1000;
    a.elapsed += dt;
    // Study mode also times each question, until its answer is checked.
    if (a.mode === 'study') { const id = a.qids[a.idx]; a.qtime ||= {}; if (!a.checked[id]) a.qtime[id] = (a.qtime[id] || 0) + dt; }
    if (a.remaining != null && (a.remaining -= dt) <= 0) { a.remaining = 0; return submit(); }
    updateClock();
    if (++n % 5 === 0) put('attempts', a);
  }, 250);
}
function updateClock() {
  const el = $('#clock'), a = S.cur;
  if (!el || !a) return;
  if (a.mode === 'study') {
    el.textContent = S.clockHidden ? '' : `${fmtTime(a.qtime?.[a.qids[a.idx]] || 0)} on this question, ${fmtTime(a.elapsed)} in total`;
    return;
  }
  el.textContent = S.clockHidden ? '' : fmtTime(a.remaining ?? a.elapsed);
  el.classList.toggle('low', a.remaining != null && a.remaining < 300);
}
async function submit() {
  const a = S.cur;
  clearInterval(tick);
  // In study mode only checked answers count; a choice that was picked but never checked is dropped.
  if (a.mode === 'study') for (const id of a.qids) if (!a.checked[id]) delete a.answers[id];
  a.finishedAt = Date.now();
  await put('attempts', a);
  S.cur = null; S.rev = { attempt: a, idx: null };
  S.view = 'results';
  render();
  afterSession();
}
async function leaveTest() {
  clearInterval(tick);
  if (S.cur) await put('attempts', S.cur);
  S.cur = null; S.view = 'home';
  render();
  afterSession();
}

// ---------- review schedule ----------
// A missed question comes back the day after the miss, then 3 days after the next right answer,
// and is cleared after two right answers in a row.
const DAY = 864e5;
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dateKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function reviewState() {
  const ev = new Map(), why = new Map();
  for (const a of S.attempts.filter(a => a.finishedAt || a.mode === 'study')) {
    for (const q of counted(a)) {
      const g = grade(q, a);
      if (g === null) continue;
      const t = a.checkedAt?.[q.id] || a.finishedAt || a.startedAt;
      if (!ev.has(q.id)) ev.set(q.id, []);
      ev.get(q.id).push({ t, g });
      const w = a.why?.[q.id];
      if (w && (!why.has(q.id) || why.get(q.id).t < t)) why.set(q.id, { ...w, t });
    }
  }
  const out = new Map(), today = startOfDay(Date.now()), t = curTest();
  for (const [id, list] of ev) {
    const q = S.questions.get(id);
    if (q && !forTest(q, t)) continue;
    list.sort((x, y) => x.t - y.t);
    const wrongs = list.filter(e => !e.g).length;
    if (!wrongs) continue;
    let streak = 0;
    for (let i = list.length - 1; i >= 0 && list[i].g; i--) streak++;
    const last = list[list.length - 1];
    const due = startOfDay(last.t) + (streak === 0 ? 1 : 3) * DAY;
    const status = streak >= 2 ? 'cleared' : due <= today ? 'due' : 'later';
    out.set(id, { wrongs, streak, last: last.t, due, status, why: why.get(id) || null });
  }
  return out;
}
const REASONS = {
  rule: 'Didn’t know the rule',
  trap: 'Fell for a trap answer',
  misread: 'Misread the question',
  rushed: 'Rushed or ran out of time',
  slip: 'Careless slip',
};

// ---------- accuracy helpers ----------
const pctOf = r => Math.round(100 * r.c / r.n);
const adjOf = r => r.x ?? pctOf(r);   // hardness-adjusted where it was worked out, else the raw percent
const level = p => p < 60 ? 'low' : p < 80 ? 'mid' : 'high';
function weakSkills(acc) {
  return [...acc.skill].filter(([k, r]) => r.n >= 3 && adjOf(r) < 80 && bankQs().some(q => q.skill === k))
    .sort((x, y) => adjOf(x[1]) - adjOf(y[1]) || y[1].n - x[1].n);
}

// ---------- rendering ----------
// One piece of a question: a cropped image from a PDF, or text (passage, prompt, choice, explanation, rule) from a JSON set.
function content(c) {
  if (!c) return '';
  if (c.url) return img(c);
  return `<span class="tq">${c.note ? `<span class="tq-note">Based on ${esc(c.note)}</span>` : ''}${c.passage ? `<span class="tq-passage">${esc(c.passage)}</span>` : ''}${c.text ? `<span class="tq-text">${esc(c.text)}</span>` : ''}${c.rule ? `<span class="tq-rule"><b>Rule:</b> ${esc(c.rule)}</span>` : ''}</span>`;
}
function img(c) {
  if (!c) return '';
  return `<img class="crop" src="${c.url}" alt="" width="${c.w}" height="${c.h}" style="width:${Math.round(c.w / SCALE * ZOOM)}px">`;
}
// Question crops come out of the PDF on white paper. "Blend images" recolours them to sit on the page instead:
// multiplied onto a light page, inverted and screened onto a dark one (see --crop-filter / --crop-blend in style.css).
const applyBlend = () => document.documentElement.classList.toggle('blend', !!S.blend);
const blendTool = q => q.stem?.url ? tick_('blend', '', 'Blend images', S.blend) : '';
const SHELL = ['home', 'practice', 'mistakes', 'skills', 'bank', 'results', 'account'];
function render() {
  rankHardness();
  const views = { account: viewAccount, home: viewStart, practice: viewPractice, mistakes: viewMistakes, skills: viewSkills, bank: viewBank, results: viewResults, test: viewTest, study: viewStudy, check: viewCheck, review: viewReview };
  const onMath = (S.view === 'test' || S.view === 'study') && S.cur && S.questions.get(S.cur.qids[S.cur.idx])?.section === 'Math';
  const html = views[S.view]();
  $('#app').innerHTML = SHELL.includes(S.view) ? shell(html) : html + (S.ref && onMath ? refSheet() : '');
  if (S.view === 'test' || S.view === 'study') { updateClock(); const i = $('#spr'); if (i && !i.disabled) i.focus(); }
  if (S.view === 'check') updateClock();
  drawCharts();
  // Load Google's sign-in script ahead of the click, so the sign-in window can open straight away.
  if (DRIVE_OK && document.querySelector('[data-act="drive-on"]')) loadGis().catch(() => {});
}
const ICONS = {
  home: '<circle cx="10" cy="10" r="7"/><path d="M8 7l5 3-5 3z"/>',
  practice: '<path d="M4 3.5h12v13H4z"/><path d="M7 7.5h6M7 10.5h6M7 13.5h3.5"/>',
  mistakes: '<path d="M5.5 3h9v14l-4.5-3-4.5 3z"/><path d="M8.3 7l3.4 3.4M11.7 7l-3.4 3.4"/>',
  skills: '<path d="M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z"/>',
  bank: '<path d="M3 6.5l7-3.5 7 3.5-7 3.5z"/><path d="M3 10l7 3.5 7-3.5M3 13.5l7 3.5 7-3.5"/>',
};
const icon = k => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ICONS[k]}</svg>`;
// The mark: a question page with one line under the marker, in the theme's own colours.
const LOGO = '<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="var(--ink)"/><rect x="8" y="5.5" width="16" height="21" rx="2.5" fill="var(--surface)"/><rect x="11" y="10" width="10" height="2" rx="1" fill="var(--ink)"/><rect x="10" y="14.5" width="12" height="4" rx="1.2" fill="var(--marker)"/><rect x="11" y="15.5" width="8" height="2" rx="1" fill="#1b1d21"/><rect x="11" y="21" width="6" height="2" rx="1" fill="var(--ink)"/></svg>';
const BRAND = `${LOGO}<span>Module Builder</span>`;
const CREDIT = `<a class="credit" href="https://github.com/iamraging123" target="_blank" rel="noopener">Designed by Luka Gruev</a>`;
// Feedback goes to GitHub issues. The problem form gets the browser and setup filled in, which the person sees before sending.
const REPO = 'https://github.com/iamraging123/module-builder';
function feedbackLinks() {
  const env = `${backend === 'browser' ? 'Saved in the browser' : 'Saved in the data folder'}${FRAMED ? ', in a Claude preview' : ''}, ${plural(S.questions.size, 'question')} in the bank, ${navigator.userAgent}`;
  return `<a class="fb-link" href="${REPO}/issues/new?template=bug_report.yml&environment=${encodeURIComponent(env)}" target="_blank" rel="noopener">Report an issue</a><a class="fb-link" href="${REPO}/issues/new?template=feature_request.yml" target="_blank" rel="noopener">Request a feature</a><a class="fb-link" href="privacy.html" target="_blank" rel="noopener">Privacy and terms</a>`;
}
const NAV = [['home', 'Get started'], ['practice', 'Practice'], ['mistakes', 'Mistakes'], ['skills', 'Skills'], ['bank', 'Question bank']];
function shell(main) {
  const due = [...reviewState().values()].filter(r => r.status === 'due').length;
  const here = S.view === 'results' ? 'practice' : S.view;
  const nav = NAV.map(([v, label]) => `<button class="nav-i" data-act="go" data-v="${v}" ${here === v ? 'aria-current="page"' : ''}>${icon(v)}<span>${label}</span>${v === 'mistakes' && due ? `<em class="badge" title="${due} due for review">${due}</em>` : ''}</button>`).join('');
  const status = S.busy || S.notice ? `<div class="status ${!S.busy && S.noticeErr ? 'err' : ''}" role="status"><span id="status-text">${esc(S.busy || S.notice)}</span>${S.busy ? '' : '<button class="link" data-act="dismiss">Dismiss</button>'}</div>` : '';
  return `<div class="shell"><nav class="side" aria-label="Main"><div class="brand">${BRAND}</div>${accountChip()}<div class="nav">${nav}</div>
      <div class="side-foot"><span>${S.questions.size ? plural(S.questions.size, 'question') + ' in your bank' : 'Your bank is empty'}</span><button class="btn ghost small" data-act="choose" ${S.busy ? 'disabled' : ''}>Add questions</button><div class="foot-links">${feedbackLinks()}</div>${CREDIT}</div></nav>
    <main class="main">${DRIVE_OK ? `<header class="topbar"><span class="brand">${BRAND}</span>${accountChip()}</header>` : ''}${status}${main}</main></div><div class="dropveil" aria-hidden="true">Drop to add these questions to your bank</div>`;
}
const shortDate = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const longDate = (t = Date.now()) => new Date(t).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
// Short names for the test's longest skill names, for tiles and tight spaces.
const SHORT = {
  'Nonlinear equations in one variable and systems of equations in two variables': 'Nonlinear equations',
  'Systems of two linear equations in two variables': 'Systems of linear equations',
  'Linear inequalities in one or two variables': 'Linear inequalities',
  'Ratios, rates, proportional relationships, and units': 'Ratios, rates, units',
  'One-variable data: Distributions and measures of center and spread': 'One-variable data',
  'Two-variable data: Models and scatterplots': 'Two-variable data',
  'Inference from sample statistics and margin of error': 'Sample statistics',
  'Evaluating statistical claims: Observational studies and experiments': 'Statistical claims',
  'Probability and conditional probability': 'Probability',
};
const short = k => SHORT[k] || k;
function seg(act, options, current) {
  return `<div class="seg" role="radiogroup">${options.map(([v, label, n]) => `<button role="radio" aria-checked="${v === current}" data-act="${act}" data-v="${esc(v)}">${esc(label)}${n != null ? `<small>${n}</small>` : ''}</button>`).join('')}</div>`;
}
function tick_(act, val, label, on, extra = '') {
  return `<button class="tick" role="checkbox" aria-checked="${on}" data-act="${act}" data-v="${esc(val)}"><i aria-hidden="true"></i><span>${esc(label)}</span>${extra}</button>`;
}
function accBadge(r) {
  if (!r) return '';
  const p = adjOf(r);
  return `<em class="acc ${level(p)}" title="${p}% adjusted for hardness; ${r.c} right out of ${r.n} answered">${p}%</em>`;
}
function fmtDuration(sec) {
  const h = Math.floor(sec / 3600), m = Math.round(sec % 3600 / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}

// ---------- Get started ----------
const KIND_LABEL = { review: 'Review', weak: 'Weakest skill', new: 'New' };
// How progress is kept, and the backup controls. Shared by Get started and Question bank.
function saveHelp() {
  if (SY.user) return `<p>Your progress saves by itself after every answer, ${backend === 'server' ? 'in the data folder next to this app' : 'in this browser'}, and syncs to the Google Drive of ${esc(SY.user.email)}.</p><div class="row"><button class="btn ghost" data-act="go" data-v="account">Account and sync</button></div>`;
  if (backend === 'server') return `<p>Your progress saves by itself after every answer, in the data folder next to this app. To back it up or move it to another computer, copy that folder${DRIVE_OK ? ', or sign in with Google to sync it' : ''}.</p>`;
  return `<p>Your progress saves by itself after every answer, in this browser on this device. ${DRIVE_OK ? 'Unless you sign in with Google, nothing is uploaded' : 'There’s no account and nothing is uploaded'}, so:</p>
    <ul><li>Another browser or another computer won’t see it.</li><li>Clearing your browsing data deletes it, and a private window doesn’t keep it.</li></ul>
    <p>${DRIVE_OK ? 'Sign in with Google to keep it in your Google Drive, or export a backup now and then and restore it on the other computer.' : 'Export a backup now and then. To move to another computer, restore that file there.'}</p>${DRIVE_OK ? '<div class="row"><button class="btn" data-act="drive-on">Sign in with Google</button></div>' : ''}`;
}
function backupControls() {
  if (FRAMED) return `<p class="fine">Exporting a backup doesn\u2019t work in this preview, because it can\u2019t save files. Open the app at <a href="https://iamraging123.github.io/module-builder/" target="_blank" rel="noopener">iamraging123.github.io/module-builder</a> to export.</p><div class="row"><button class="link" data-act="choose">Restore a backup</button></div>`;
  return `<div class="row"><button class="btn ghost" data-act="export" data-v="all">Export everything</button><button class="btn ghost" data-act="export" data-v="results">Export results only</button><button class="link" data-act="choose">Restore a backup</button></div>
    <p class="fine">Everything includes the question images, so the file is large. Results only is small: restore it after adding the same PDFs again.</p>`;
}
function viewStart() {
  if (S.offline) return `<h1 class="title">The database is not running.</h1><p class="lede">Close this tab, double-click \u201cStart Module Builder.bat\u201d, and use the page it opens.</p>`;
  const n = S.questions.size, acc = accuracy(), answered = acc.total.n > 0, missed = reviewState().size > 0;
  const step = (done, title, body, actions = '') => `<li class="gs ${done ? 'done' : ''}"><div class="gs-body"><h2>${title}${done ? '<span class="gs-done">Done</span>' : ''}</h2>${body}${actions ? `<div class="row">${actions}</div>` : ''}</div></li>`;
  return `<h1 class="title">Get started</h1>
    <p class="lede">Module Builder turns SAT and PSAT questions from the College Board question bank into timed practice tests and study sessions, then brings back what you got wrong until you\u2019ve got it.</p>
    <ol class="gs-list">
      ${DRIVE_OK ? step(!!SY.user || !!LS.get('mb-guest-ok'), 'Choose where your progress saves', SY.user
        ? `<p>Signed in as ${esc(SY.user.email)}. Your progress saves to your Google Drive, so you can pick it up on any computer.</p>`
        : `<p>Sign in with Google to keep your progress in your own Google Drive and pick it up on any computer. Or use Module Builder without an account, and your progress stays in this browser.</p>`,
        SY.user ? '' : `<button class="btn" data-act="drive-on">Sign in with Google</button>${LS.get('mb-guest-ok') ? '' : '<button class="link" data-act="guest-ok">Continue without an account</button>'}`) : ''}
      ${step(n > 0, 'Get questions from the College Board', `<p>Open the <a href="https://satsuiteeducatorquestionbank.collegeboard.org/" target="_blank" rel="noopener">College Board question bank</a>. It\u2019s free and needs no account.</p>
        <ul><li>Choose the test (SAT, PSAT/NMSQT and PSAT 10, or PSAT 8/9), a section, and the domains and skills you want. You can add questions from more than one test: Module Builder keeps track of which is which, and Practice lets you pick the test you’re studying for.</li><li>Tick the questions you want, or select them all.</li><li>Press <b>Export</b>, choose <b>With correct answers and explanations</b>, then press <b>Download PDF</b>.</li></ul>
        <p class="fine">The other two export options leave out the answers, so Module Builder couldn’t grade those questions. Full practice tests from Bluebook can\u2019t be imported. Question bank exports are the way in.</p>`)}
      ${step(n > 0, 'Add the PDF here', `<p>Drop the PDF anywhere on this page, or press Add questions. It takes about a second per question. Adding the same questions again updates them instead of making copies.</p>
        ${n ? `<p class="fine">Your bank has ${plural(n, 'question')}.</p>` : ''}`, `<button class="btn" data-act="choose">Add questions</button>`)}
      ${step(answered, 'Practice', `<p>In Practice, filter by section, difficulty, skill or history, then pick a mode:</p>
        <ul><li><b>Test</b>: timed like the real thing, with your score and answers at the end.</li><li><b>Study</b>: no clock pressure. Check each answer as you go and read the explanation.</li></ul>
        <p class="fine">Math questions have the Desmos calculator used on the test and a formula reference.</p>`, n ? `<button class="btn ghost" data-act="go" data-v="practice">Go to Practice</button>` : '')}
      ${step(missed, 'Review your mistakes', `<p>Every question you miss goes to Mistakes. It comes back the next day, then 3 days later, and clears once you get it right twice in a row. In study mode you can note why you missed it, so you can spot patterns like falling for trap answers.</p>`, missed ? `<button class="btn ghost" data-act="go" data-v="mistakes">Go to Mistakes</button>` : '')}
      ${step(answered, 'Watch your skills', `<p>Skills colors every skill on the test by how often you get it right. Click one to see your numbers and drill it with five new questions.</p>`, answered ? `<button class="btn ghost" data-act="go" data-v="skills">Go to Skills</button>` : '')}
      ${DRIVE_OK ? '' : step(false, 'Keep your progress safe', saveHelp(), '')}
    </ol>${backupControls()}<p class="credit-end">${feedbackLinks()}${CREDIT}</p>`;
}

// ---------- Practice ----------
function viewPractice() {
  const all = bankQs(), f = S.filter;
  if (!all.length) return `<h1 class="title">Practice</h1><p class="lede">Add questions to your bank first, then build modules from them here.</p><div class="row"><button class="btn" data-act="choose">Add questions</button></div>`;
  const secs = [...new Set(all.map(q => q.section))];
  const inSec = all.filter(q => !f.section || q.section === f.section);
  const count = (key, v) => inSec.filter(q => q[key] === v).length;
  const diffs = ['Easy', 'Medium', 'Hard'].filter(d => count('difficulty', d));
  const hist = history(), statusCount = k => inSec.filter(q => STATUS[k](hist, q)).length;
  const doms = new Map();
  for (const q of inSec) { if (!doms.has(q.domain)) doms.set(q.domain, new Set()); doms.get(q.domain).add(q.skill); }
  const qs = matching(), acc = accuracy();
  const n = Math.min(S.form.count ?? qs.length, qs.length);
  const mins = S.form.minutes ?? Math.round(defaultSeconds(qs.slice(0, n)) / 60);
  const filtered = f.section || f.diff.size || f.skills.size || f.status !== 'any' || f.minHard;
  const study = S.form.mode === 'study';
  const rated = inSec.filter(q => hardOf(q) >= 0).length, hardCount = t => inSec.filter(q => hardOf(q) >= t).length;
  let h = `<h1 class="title">Practice</h1><p class="lede">Build a module from your bank: a timed test like the real thing, or a study session that checks each answer.</p>${testPicker()}<div class="builder">`;
  if (secs.length > 1) h += `<div class="field"><span class="lab">Section</span>${seg('f-section', [['', 'Both', all.length], ...secs.map(x => [x, x, all.filter(q => q.section === x).length])], f.section)}</div>`;
  if (diffs.length > 1) h += `<div class="field"><span class="lab">Difficulty</span><div class="ticks">${diffs.map(d => tick_('f-diff', d, d, f.diff.has(d), `<small>${count('difficulty', d)}</small>`)).join('')}</div></div>`;
  if (rated) h += `<div class="field"><span class="lab">Hardness</span><div>${seg('f-hard', [['', 'Any', rated], ...HARD_STEPS.filter(t => hardCount(t)).map(t => [String(t), `Top ${100 - t}%`, hardCount(t)])], f.minHard ? String(f.minHard) : '')}
    <p class="fine field-note">Each question is ranked against the rest of its section by a difficulty judged on the question alone: its steps, abstraction and traps. Top 10% is the hardest tenth of your bank.${inSec.length - rated ? ` ${plural(inSec.length - rated, 'question')} not rated yet.` : ''}</p></div></div>`;
  if (hist.size) h += `<div class="field"><span class="lab">History</span>${seg('f-status', [['any', 'Any'], ['unseen', 'New to me', statusCount('unseen')], ['missed', 'Still missed', statusCount('missed')], ['ever', 'Ever missed', statusCount('ever')]], f.status)}</div>`;
  h += `<div class="field"><span class="lab">Skills</span><div><div class="row tight"><span>${f.skills.size ? plural(f.skills.size, 'skill') + ' chosen' : 'Any skill'}</span><button class="link" data-act="skills-toggle" aria-expanded="${!!S.skillsOpen}">${S.skillsOpen ? 'Hide the list' : 'Choose skills'}</button></div>
    ${S.skillsOpen ? `<div class="skill-list">${[...doms].map(([d, sk]) => `<div class="dom"><button class="dom-name" data-act="f-domain" data-v="${esc(d)}" title="Choose or clear every skill in ${esc(d)}">${esc(d)}</button>${[...sk].map(x => tick_('f-skill', x, x, f.skills.has(x), `<small>${count('skill', x)}</small>${accBadge(acc.skill.get(x))}`)).join('')}</div>`).join('')}</div>` : ''}</div></div>`;
  h += `<div class="field"><span class="lab">Mode</span><div class="modes" role="radiogroup">
      <button class="mode" role="radio" aria-checked="${!study}" data-act="f-mode" data-v="test"><b>Test</b><span>Timed like the real thing. You see your score and answers at the end.</span></button>
      <button class="mode" role="radio" aria-checked="${study}" data-act="f-mode" data-v="study"><b>Study</b><span>No clock pressure. Check each answer as you go and read why.</span></button></div></div>`;
  h += `<div class="go"><p class="match">${qs.length ? `${plural(qs.length, 'question')} match${qs.length === 1 ? 'es' : ''}` : 'No questions match these filters.'}${filtered ? ` <button class="link" data-act="clear-filters">Clear filters</button>` : ''}</p>
    ${qs.length ? `<div class="opts"><label for="m-count">Use <input class="num" id="m-count" type="number" min="1" max="${qs.length}" value="${n}"> of them</label>
      <label class="check" for="m-shuffle"><input type="checkbox" id="m-shuffle" ${S.form.shuffle ? 'checked' : ''}> Shuffle</label>
      ${qs.some(q => hardOf(q) >= 0) ? `<label class="check" for="m-hardest"><input type="checkbox" id="m-hardest" ${S.form.hardest ? 'checked' : ''}> Hardest first</label>` : ''}
      ${study ? '' : `<span class="check"><label class="check" for="m-timed"><input type="checkbox" id="m-timed" ${S.form.timed ? 'checked' : ''}> Timed</label><label for="m-min"><input class="num" id="m-min" type="number" min="1" value="${mins}" ${S.form.timed ? '' : 'disabled'}> min</label></span>`}</div>
    <button class="btn big" data-act="create">${study ? 'Start studying' : 'Start the test'}</button>` : ''}</div></div>`;

  {
    const rows = S.modules.map(m => {
      const mine = S.attempts.filter(a => a.moduleId === m.id);
      return { m, open: mine.find(a => !a.finishedAt), last: mine.filter(a => a.finishedAt).sort((a, b) => b.finishedAt - a.finishedAt)[0] };
    }).filter(r => !r.m.auto || r.open).sort((a, b) => !!b.open - !!a.open || b.m.createdAt - a.m.createdAt);
    if (rows.length) h += `<section class="block"><h2>Your modules</h2><div class="list">${rows.map(({ m, open, last }) => {
      const t = last && tally(last);
      const state = open ? `On question ${open.idx + 1} of ${open.qids.length}` : !t ? 'Not started' : t.n ? `Last score ${t.c}/${t.n}` : 'Nothing answered last time';
      return `<div class="li"><div class="li-main"><div class="li-title">${esc(m.name)}</div><div class="li-meta">${testsInBank().length > 1 && m.test ? `${TEST_SHORT[m.test]}, ` : ''}${plural(m.qids.length, 'question')}, ${m.mode === 'study' ? 'study' : m.seconds ? Math.round(m.seconds / 60) + ' min test' : 'untimed test'}, ${shortDate(m.createdAt)}. ${state}.</div></div>
        <div class="li-acts">${last ? `<button class="link" data-act="results" data-id="${last.id}">Results</button>` : ''}<button class="link danger" data-act="del-module" data-id="${m.id}">Delete</button>
        <button class="btn ${open ? '' : 'ghost'} small" data-act="${open ? 'resume' : 'start'}" data-id="${open ? open.id : m.id}">${open ? 'Resume' : !last ? 'Start' : m.mode === 'study' ? 'Study again' : 'Retake'}</button></div></div>`;
    }).join('')}</div></section>`;
  }
  return h;
}
// Modules name themselves after the filters that built them, for example "Hard Math, Linear functions".
function moduleName(qs) {
  const f = S.filter, sec = sectionOf(qs);
  const head = [testsInBank().length > 1 && curTest() ? TEST_SHORT[curTest()] : '', f.minHard ? `Top ${100 - f.minHard}%` : '', { unseen: 'New', missed: 'Still missed', ever: 'Ever missed' }[f.status], f.diff.size ? ['Easy', 'Medium', 'Hard'].filter(d => f.diff.has(d)).join(' and ') : '', sec === 'Mixed' ? 'Both sections' : sec].filter(Boolean).join(' ');
  const skills = [...new Set(qs.map(q => q.skill))];
  return head + (f.skills.size ? `, ${skills.length === 1 ? short(skills[0]) : plural(skills.length, 'skill')}` : '');
}

// ---------- Mistakes ----------
// Mistakes of one section only ('' = every section); shown as a control once mistakes span two sections.
const mistakeSecs = items => [...Object.keys(TAXONOMY), ...new Set(items.map(([q]) => q.section))].filter((sec, i, a) => a.indexOf(sec) === i && items.some(([q]) => q.section === sec));
function sectionPicker(items) {
  const secs = mistakeSecs(items);
  if (secs.length < 2) return '';
  const open = sec => items.filter(([q, r]) => (!sec || q.section === sec) && r.status !== 'cleared').length;
  return `<div class="test-pick"><span class="lab">Section</span>${seg('m-sec', [['', 'Both', open('')], ...secs.map(sec => [sec, sec, open(sec)])], S.mistakeSec)}</div>`;
}
function viewMistakes() {
  const rs = reviewState();
  const all = [...rs].map(([id, r]) => [S.questions.get(id), r]).filter(([q]) => q);
  if (!all.length) return `<h1 class="title">Mistakes</h1>${testPicker()}<p class="lede">Nothing here yet. Every question you get wrong lands here, comes back for review the next day, and clears after two right answers in a row.</p>`;
  if (S.mistakeSec && !mistakeSecs(all).includes(S.mistakeSec)) S.mistakeSec = '';
  const items = S.mistakeSec ? all.filter(([q]) => q.section === S.mistakeSec) : all;
  const due = items.filter(([, r]) => r.status === 'due'), later = items.filter(([, r]) => r.status === 'later'), cleared = items.filter(([, r]) => r.status === 'cleared');
  const open = [...due, ...later];
  const counts = Object.keys(REASONS).map(k => [k, open.filter(([, r]) => r.why?.reason === k).length]).filter(([, n]) => n);
  const untagged = open.filter(([, r]) => !r.why?.reason).length;
  // A reason filter that no open mistake in this section carries falls back to all.
  if (S.mistakeFilter && !(S.mistakeFilter === 'none' ? untagged : counts.some(([k]) => k === S.mistakeFilter))) S.mistakeFilter = '';
  const f = S.mistakeFilter, inSec = S.mistakeSec ? ` in ${S.mistakeSec}` : '';
  const show = list => list.filter(([, r]) => !f || (f === 'none' ? !r.why?.reason : r.why?.reason === f));
  const row = ([q, r]) => `<div class="li mistake ${r.why?.reason ? 'r-' + r.why.reason : ''}">
      <div class="li-main"><div class="li-title">${esc(short(q.skill))}${hardTag(q)}</div>
        <div class="li-meta">${esc([testsInBank().length > 1 ? (q.tests || []).map(t => TEST_SHORT[t]).join(' and ') : '', q.section, q.difficulty, q.source].filter(Boolean).join(', '))}</div>
        ${concepts(q) ? `<div class="li-meta">${concepts(q)}</div>` : ''}
        <div class="li-meta">Missed ${r.wrongs === 1 ? 'once' : `${r.wrongs} times`}, last answered ${shortDate(r.last)}.${r.streak ? ` Right ${r.streak === 1 ? 'once' : 'twice'} since.` : ''}</div>
        ${r.why ? `<p class="why-note"><mark class="r-${r.why.reason}">${esc(REASONS[r.why.reason] || '')}</mark>${r.why.note ? ` ${esc(r.why.note)}` : ''}</p>` : ''}</div>
      <div class="li-acts"><span class="when ${r.status}">${r.status === 'due' ? 'Due now' : r.status === 'later' ? `Back ${shortDate(r.due)}` : 'Cleared'}</span>${r.status === 'cleared' ? '' : `<button class="btn ghost small" data-act="practise-one" data-id="${q.id}">Practice</button>`}</div></div>`;
  let h = `<h1 class="title">Mistakes</h1>${testPicker()}${sectionPicker(all)}<p class="lede">${due.length ? `${plural(due.length, 'question')} due for review now${inSec}` : `Nothing is due right now${inSec}`}${later.length ? `, ${later.length} coming back later` : ''}${cleared.length ? `, ${cleared.length} cleared` : ''}.</p>`;
  if (due.length) h += `<div class="row"><button class="btn big" data-act="retest-due">Review the ${due.length} due now</button></div>`;
  if (counts.length) {
    const total = open.length;
    h += `<section class="block"><h2>Why you missed them</h2><div class="reason-bar" role="img" aria-label="Reasons">${counts.map(([k, n]) => `<i class="r-${k}" style="flex:${n}" title="${REASONS[k]}: ${n}"></i>`).join('')}${untagged ? `<i class="r-none" style="flex:${untagged}" title="No reason noted: ${untagged}"></i>` : ''}</div>
      <div class="reason-key">${seg('m-filter', [['', 'All', total], ...counts.map(([k, n]) => [k, REASONS[k], n]), ...(untagged ? [['none', 'No reason noted', untagged]] : [])], f || '')}</div></section>`;
  }
  if (show(due).length) h += `<section class="block"><h2>Due now</h2><div class="list">${show(due).map(row).join('')}</div></section>`;
  if (show(later).length) h += `<section class="block"><h2>Coming back later</h2><div class="list">${show(later).sort((a, b) => a[1].due - b[1].due).map(row).join('')}</div></section>`;
  if (cleared.length && !f) h += `<section class="block"><h2>Cleared</h2>${S.showCleared ? `<div class="list">${cleared.map(row).join('')}</div>` : `<button class="link" data-act="show-cleared">Show ${plural(cleared.length, 'cleared question')}</button>`}</section>`;
  h += `<p class="fine">In study mode, the app asks why you missed a question right after you check it. Your answer shows up here.</p>`;
  return h;
}

// ---------- Skills ----------
// Skills of a section in the official order, followed by any the bank has that the list does not know.
function skillTree(sec, qs) {
  const tree = new Map();
  for (const [d, sks] of Object.entries(TAXONOMY[sec] || {})) tree.set(d, [...sks]);
  for (const q of qs) {
    if (!tree.has(q.domain)) tree.set(q.domain, []);
    if (!tree.get(q.domain).includes(q.skill)) tree.get(q.domain).push(q.skill);
  }
  return [...tree].map(([d, sks]) => [d, sks.filter(k => qs.some(q => q.skill === k))]).filter(([, sks]) => sks.length);
}
// How a skill's questions sit in the section's hardness ranking: "4 in the top 10% of Math".
function hardestLine(qs) {
  const sc = qs.map(hardOf).filter(x => x >= 0);
  if (!sc.length) return '';
  const top = sc.filter(x => x >= 90).length;
  return top ? `${plural(top, 'question')} in the top 10% of ${qs[0].section}` : `hardest ranks above ${Math.max(...sc)}% of ${qs[0].section}`;
}
function hardestSection(all) {
  const top = all.filter(q => hardOf(q) >= 0).sort(byHardest).slice(0, 12);
  if (!top.length) return '';
  const hist = history();
  return `<section class="block hardest"><h2>Hardest questions</h2><p class="fine">The questions ranked hardest within their section of your bank. Build a whole set of them from Practice with the Hardness filter and “Hardest first”.</p>
    <div class="list">${top.map(q => `<div class="li"><span class="hard-big">${hardOf(q)}</span><div class="li-main"><div class="li-title">${esc(short(q.skill))}</div><div class="li-meta">${esc([q.section, q.domain].filter(Boolean).join(', '))}${hist.has(q.id) ? hist.get(q.id).last === false ? '. Missed last time' : '. Got it right last time' : ''}</div>${concepts(q) ? `<div class="li-meta">${concepts(q)}</div>` : ''}</div>
      <div class="li-acts"><button class="btn ghost small" data-act="practise-one" data-id="${q.id}">Practice</button></div></div>`).join('')}</div></section>`;
}
function viewSkills() {
  const all = bankQs(), acc = accuracy(), hist = history(), rs = reviewState();
  if (!all.length) return `<h1 class="title">Skills</h1><p class="lede">Add questions to your bank and answer a few, and every skill on the test shows up here with how you’re doing.</p>`;
  const still = all.filter(q => STATUS.missed(hist, q)).length, seen = all.filter(q => hist.has(q.id)).length;
  const time = S.attempts.reduce((t, a) => t + (a.elapsed || 0), 0);
  const fig = (v, l) => `<div><dd>${v}</dd><dt>${l}</dt></div>`;
  if (!S.skillSel || !all.some(q => q.skill === S.skillSel)) S.skillSel = weakSkills(acc)[0]?.[0] || all[0].skill;
  const tile = k => {
    const r = acc.skill.get(k), p = r ? adjOf(r) : null, step = p == null ? 'none' : `m${Math.min(4, Math.floor(p / 20))}`;
    return `<button class="tile ${step}" data-act="skill-sel" data-v="${esc(k)}" aria-pressed="${S.skillSel === k}" title="${esc(k)}${r ? `: ${p}% adjusted for hardness, ${r.c} of ${r.n} right` : ''}"><span class="t-name">${esc(short(k))}</span><span class="t-pc">${p == null ? 'New' : p + '%'}</span><span class="t-n">${r ? `${r.n} answered, ${pctOf(r)}% raw` : 'not tried'}</span></button>`;
  };
  const sections = [...new Set(all.map(q => q.section))].map(sec => {
    const qs = all.filter(q => q.section === sec), r = acc.section.get(sec);
    return `<section class="map-sec"><h2>${esc(sec)}<span>${r ? `${adjOf(r)}% adjusted, ${pctOf(r)}% raw, over ${plural(r.n, 'answer')}` : 'No answers yet'}</span></h2>
      <div class="map">${skillTree(sec, qs).map(([d, sks]) => `<div class="map-dom"><h3>${esc(d)}</h3>${sks.map(tile).join('')}</div>`).join('')}</div></section>`;
  }).join('');
  const k = S.skillSel, r = acc.skill.get(k), qs = all.filter(q => q.skill === k);
  const kSeen = qs.filter(q => hist.has(q.id)).length, kDue = qs.filter(q => rs.get(q.id) && rs.get(q.id).status !== 'cleared').length;
  const rules = [...new Set(qs.map(q => q.rationale?.rule).filter(Boolean))];
  const panel = `<aside class="panel" aria-live="polite"><p class="p-dom">${esc(qs[0].domain)}</p><h2>${esc(k)}</h2>
    ${r ? `<div class="p-big"><b>${adjOf(r)}%</b><span>adjusted for hardness; ${r.c} of ${r.n} right</span></div><div class="mtr"><i class="${level(adjOf(r))}" style="width:${adjOf(r)}%"></i></div>` : '<div class="p-big"><b>New</b><span>no answers yet</span></div>'}
    <dl class="p-facts"><div><dt>Seen</dt><dd>${kSeen} of ${qs.length} in your bank</dd></div><div><dt>Mistakes open</dt><dd>${kDue}</dd></div>${qs.some(q => hardOf(q) >= 0) ? `<div><dt>Hardness</dt><dd>${hardestLine(qs)}</dd></div>` : ''}</dl>
    ${rules.length ? `<h4>Rules from your question sets</h4>${rules.map(t => `<p class="rule">${esc(t)}</p>`).join('')}` : ''}
    <div class="row"><button class="btn" data-act="study-skill" data-v="${esc(k)}" ${qs.length ? '' : 'disabled'}>Study 5 new</button>${kDue ? `<button class="btn ghost" data-act="study-skill-missed" data-v="${esc(k)}">Review ${kDue} missed</button>` : ''}</div></aside>`;
  const finished = S.attempts.filter(a => a.finishedAt).sort((a, b) => b.finishedAt - a.finishedAt);
  return `<h1 class="title">Skills</h1>${testPicker()}
    ${acc.total.n ? `<dl class="figs">${fig(acc.total.n, 'Answers checked')}${fig(adjOf(acc.total) + '%', 'Adjusted for hardness')}${fig(pctOf(acc.total) + '%', 'Right, raw')}${fig(still, 'Still missed')}${fig(`${seen} of ${all.length}`, 'Bank questions seen')}${fig(fmtDuration(time), 'Time practicing')}</dl>
    <p class="fine">Adjusted for hardness: the share of your bank you’d be expected to get right, given which questions you answered and how hard each ranks. A miss on an easy question costs more than a miss on a hard one, and a hard question answered right counts for more than an easy one.</p>` : '<p class="lede">Answer some questions and your accuracy fills in here, skill by skill.</p>'}
    ${progressSection()}
    <div class="map-key"><span>Adjusted for hardness</span><span class="ramp"><i class="m0"></i><i class="m1"></i><i class="m2"></i><i class="m3"></i><i class="m4"></i></span><span>0 to 100%</span><span class="none-key"></span><span>Not tried</span></div>
    <div class="skills-layout"><div class="maps">${sections}</div>${panel}</div>
    ${hardestSection(all)}
    ${finished.length ? `<section class="block"><h2>Recent sessions</h2><div class="list">${finished.slice(0, 8).map(a => { const t = tally(a); return `<button class="li li-btn" data-act="results" data-id="${a.id}"><div class="li-main"><div class="li-title">${esc(a.name)}</div><div class="li-meta">${a.mode === 'study' ? 'Study' : 'Test'}, ${shortDate(a.finishedAt)}</div></div><span class="score-s">${t.n ? `${t.c}/${t.n}` : '—'}</span></button>`; }).join('')}</div></section>` : ''}`;
}

// ---------- progress over time ----------
// Every counted answer with the moment it was graded: when it was checked in a study session, else when the
// test was finished. Grouped by calendar day, for the test being studied for.
// S.prog narrows it: '' = everything, 'sec:Math', 'dom:<domain>' or 'skill:<skill>'.
function progMatch(sel = S.prog) {
  const i = sel.indexOf(':'), kind = sel.slice(0, i), v = sel.slice(i + 1);
  return kind === 'sec' ? q => q.section === v : kind === 'dom' ? q => q.domain === v : kind === 'skill' ? q => q.skill === v : () => true;
}
function dailyProgress(match = progMatch()) {
  const t = curTest(), days = new Map();
  for (const a of S.attempts.filter(a => a.finishedAt || a.mode === 'study')) {
    for (const q of counted(a)) {
      const g = grade(q, a);
      if (g === null || !forTest(q, t) || !match(q)) continue;
      const d = startOfDay(a.checkedAt?.[q.id] || a.finishedAt || a.startedAt);
      const r = days.get(d) || { d, n: 0, c: 0, a: [] };
      r.n++; if (g) r.c++; r.a.push({ h: hardFor(q), g });
      days.set(d, r);
    }
  }
  const list = [...days.values()].sort((x, y) => x.d - y.d), pool = bankQs().filter(match);
  // The trend is the score over the seven days ending on each day, so one short session doesn't swing it.
  // p and w are adjusted for hardness; pr and wr are the raw percents.
  for (const r of list) {
    let n = 0, c = 0, all = [];
    for (const o of list) if (o.d > r.d - 7 * DAY && o.d <= r.d) { n += o.n; c += o.c; all = all.concat(o.a); }
    r.wn = n; r.wc = c; r.wr = Math.round(100 * c / n); r.w = adjusted(all, pool);
    r.pr = Math.round(100 * r.c / r.n); r.p = adjusted(r.a, pool);
  }
  return list;
}
// The picker lists everything in the bank: each section, its domains and their skills, so one line can be followed.
function progPicker() {
  const all = bankQs(), opt = (v, label, pad = 0) => `<option value="${esc(v)}" ${v === S.prog ? 'selected' : ''}>${'\u2003'.repeat(pad)}${esc(label)}</option>`;
  const groups = [...new Set(all.map(q => q.section))].map(sec => `<optgroup label="${esc(sec)}">${opt(`sec:${sec}`, `All of ${sec}`)}${skillTree(sec, all.filter(q => q.section === sec)).map(([d, sks]) => opt(`dom:${d}`, d) + sks.map(k => opt(`skill:${k}`, k, 1)).join('')).join('')}</optgroup>`).join('');
  return `<label class="prog-pick"><span class="vh">Show progress in</span><select data-sel="prog">${opt('', 'Everything')}${groups}</select></label>`;
}
function progressSection() {
  if (!S.prog.startsWith('skill:') && !S.prog.startsWith('dom:') && !S.prog.startsWith('sec:')) S.prog = '';
  const days = dailyProgress(), head = `<div class="prog-head"><h2>Progress</h2>${progPicker()}</div>`;
  const what = S.prog ? S.prog.slice(S.prog.indexOf(':') + 1) : '';
  if (days.length < 2) {
    if (!days.length && !S.prog) return '';
    const msg = !days.length ? `No answers yet in ${esc(what)}.` : `${what ? `${esc(what)}: ` : ''}${days[0].c} of ${plural(days[0].n, 'answer')} right on ${dayLabel(days[0].d)}, ${days[0].p}% adjusted for hardness. The chart appears once you’ve practised on a second day.`;
    return `<section class="block progress">${head}<p class="fine">${msg}</p></section>`;
  }
  const first = days[0], last = days[days.length - 1];
  const change = last.w - first.w;
  const span = Math.round((last.d - first.d) / DAY);
  const recent = startOfDay(Date.now()) - last.d < 7 * DAY;
  const lede = `${what ? `${esc(what)}: ` : ''}${last.w}% adjusted for hardness ${recent ? 'this past week' : `in the week to ${shortDate(last.d)}`} (${last.wr}% raw), ${change === 0 ? 'the same as' : `${change > 0 ? 'up' : 'down'} ${Math.abs(change)} points from`} when you started${span >= 14 ? ` ${Math.round(span / 7)} weeks ${recent ? 'ago' : 'earlier'}` : ''}.`;
  return `<section class="block progress">${head}<p class="fine">${lede}</p>
    <div class="chart" data-chart="accuracy" role="img" aria-label="Score adjusted for hardness over time, by day"></div>
    <div class="chart-key"><span><i class="k-line"></i>Last 7 days, adjusted</span><span><i class="k-dot"></i>Each day, adjusted</span><span><i class="k-bar"></i>Answers that day, right in colour</span></div>
    <details class="chart-table"><summary>As a table</summary><table><thead><tr><th>Day</th><th>Answered</th><th>Right</th><th>Adjusted</th><th>Last 7 days</th></tr></thead><tbody>${days.slice().reverse().map(r => `<tr><td>${dayLabel(r.d)}</td><td>${r.n}</td><td>${r.c} (${r.pr}%)</td><td>${r.p}%</td><td>${r.w}%</td></tr>`).join('')}</tbody></table></details></section>`;
}
const dayLabel = t => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const CH = { days: null, obs: null };
// The chart is drawn with the real width of its box, so labels keep their size on a phone as well as a monitor.
function drawCharts() {
  const box = document.querySelector('[data-chart="accuracy"]');
  CH.obs?.disconnect(); CH.obs = null; CH.days = null;
  if (!box) return;
  CH.days = dailyProgress();
  const draw = () => { if (box.isConnected && box.clientWidth) box.innerHTML = accuracyChart(CH.days, box.clientWidth); };
  draw();
  CH.obs = new ResizeObserver(draw); CH.obs.observe(box);
}
function accuracyChart(days, W) {
  const narrow = W < 480;
  const H = narrow ? 230 : 260, L = 38, R = 14, T = 12, strip = 44, gap = 26, B = 24;
  const plotH = H - T - strip - gap - B, y0 = T + plotH, barTop = y0 + gap, barBot = barTop + strip;
  // One day of room at each end, so the first and last dots are not cut by the frame. The axis runs to today
  // while practice is recent, so a quiet week shows as a gap; after a longer break it ends at the last practice day.
  const today = startOfDay(Date.now()), lastD = days[days.length - 1].d;
  const t0 = days[0].d - DAY / 2, t1 = (today - lastD <= 14 * DAY ? today : lastD) + DAY / 2;
  const x = t => L + (W - L - R) * (t - t0) / (t1 - t0);
  const y = p => y0 - plotH * p / 100;
  const dayW = Math.max(3, Math.min(18, (W - L - R) * DAY / (t1 - t0) - 2));
  const maxN = Math.max(...days.map(r => r.n));
  const grid = [0, 25, 50, 75, 100].map(p => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(p)}" y2="${y(p)}"/><text class="ax" x="${L - 8}" y="${y(p) + 4}" text-anchor="end">${p}</text>`).join('');
  // Date labels: about one every 110 px, on day boundaries.
  const spanDays = (t1 - t0) / DAY, want = Math.max(2, Math.floor((W - L - R) / 110));
  const step = [1, 2, 3, 7, 14, 30, 60, 90, 180, 365].find(s => spanDays / s <= want) || 365;
  const ticks = [];
  for (let d = startOfDay(t1 - DAY / 2); d > t0; d -= step * DAY) ticks.unshift(d);
  const axis = ticks.map(d => `<text class="ax" x="${x(d)}" y="${H - 6}" text-anchor="middle">${shortDate(d)}</text>`).join('');
  const line = days.map((r, i) => `${i ? 'L' : 'M'}${x(r.d).toFixed(1)} ${y(r.w).toFixed(1)}`).join(' ');
  const dots = days.map(r => `<circle class="dot" cx="${x(r.d).toFixed(1)}" cy="${y(r.p).toFixed(1)}" r="4"/>`).join('');
  const bars = days.map(r => {
    const h = strip * r.n / maxN, hc = strip * r.c / maxN, xl = (x(r.d) - dayW / 2).toFixed(1);
    return `<rect class="bar" x="${xl}" y="${(barBot - h).toFixed(1)}" width="${dayW.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5"/><rect class="bar-c" x="${xl}" y="${(barBot - hc).toFixed(1)}" width="${dayW.toFixed(1)}" height="${hc.toFixed(1)}" rx="1.5"/>`;
  }).join('');
  const tops = `<text class="ax" x="${L - 8}" y="${barTop + 4}" text-anchor="end">${maxN}</text><line class="grid" x1="${L}" x2="${W - R}" y1="${barBot}" y2="${barBot}"/>`;
  // Hover targets: one invisible column per day, widest where days are sparse.
  const hits = days.map((r, i) => {
    const lo = i ? (x(days[i - 1].d) + x(r.d)) / 2 : L, hi = i < days.length - 1 ? (x(r.d) + x(days[i + 1].d)) / 2 : W - R;
    return `<rect class="hit" data-i="${i}" x="${lo.toFixed(1)}" y="${T}" width="${(hi - lo).toFixed(1)}" height="${barBot - T}"/>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${grid}${tops}${axis}
    <path class="trend" d="${line}"/>${dots}${bars}
    <g class="cursor" hidden><line x1="0" x2="0" y1="${T}" y2="${barBot}"/><circle r="6"/></g>${hits}</svg><div class="tip" hidden></div>`;
}
// Crosshair and tooltip: the nearest day under the pointer, and keyboard-free on touch (tap a column).
document.addEventListener('pointermove', chartHover);
document.addEventListener('pointerdown', chartHover);
document.addEventListener('pointerleave', e => { if (e.target.closest?.('.chart')) chartHide(); }, true);
function chartHide() {
  const box = document.querySelector('[data-chart="accuracy"]');
  if (!box) return;
  box.querySelector('.cursor')?.setAttribute('hidden', '');
  box.querySelector('.tip')?.setAttribute('hidden', '');
  box.querySelectorAll('.dot.on').forEach(d => d.classList.remove('on'));
}
function chartHover(e) {
  const box = e.target.closest?.('.chart');
  if (!box) { if (document.querySelector('.chart .tip:not([hidden])')) chartHide(); return; }
  const hit = e.target.closest('.hit');
  if (!hit || !CH.days) return;
  const r = CH.days[+hit.dataset.i], svg = box.querySelector('svg'), dot = svg.querySelectorAll('.dot')[+hit.dataset.i];
  const cx = +dot.getAttribute('cx'), cur = svg.querySelector('.cursor');
  cur.removeAttribute('hidden');
  cur.setAttribute('transform', `translate(${cx} 0)`);
  cur.querySelector('circle').setAttribute('cy', dot.getAttribute('cy'));
  svg.querySelectorAll('.dot.on').forEach(d => d.classList.remove('on')); dot.classList.add('on');
  const tip = box.querySelector('.tip');
  tip.innerHTML = `<b>${dayLabel(r.d)}</b><span>${r.c} of ${plural(r.n, 'answer')} right (${r.pr}%), ${r.p}% adjusted</span><span>Last 7 days: ${r.w}% adjusted, ${r.wc} of ${r.wn} right</span>`;
  tip.removeAttribute('hidden');
  const W = box.clientWidth, tw = tip.offsetWidth;
  tip.style.left = `${Math.max(0, Math.min(W - tw, cx - tw / 2))}px`;
}

// ---------- Question bank ----------
function viewBank() {
  const all = [...S.questions.values()];
  const sources = [...new Set(all.map(q => q.source))];
  const by = sec => all.filter(q => q.section === sec).length;
  const unlabelled = all.filter(q => !q.tests?.length);
  const testsOf = x => [...new Set(all.filter(q => q.source === x).flatMap(q => q.tests || []))].map(t => TESTS[t]).join(' and ');
  return `<h1 class="title">Question bank</h1>
    <p class="lede">${all.length ? `${plural(all.length, 'question')}: ${by('Reading and Writing')} Reading and Writing, ${by('Math')} Math.` : 'Your bank is empty.'}</p>
    ${testsInBank().length ? `<p class="fine">${testsInBank().map(t => `${TESTS[t]}: ${plural(all.filter(q => q.tests?.includes(t)).length, 'question')}`).join('. ')}.</p>` : ''}
    ${unlabelled.length ? `<section class="block"><h2>Which test are these from?</h2><p>${plural(unlabelled.length, 'question')} ${unlabelled.length === 1 ? 'doesn’t' : 'don’t'} say which test ${unlabelled.length === 1 ? 'it’s' : 'they’re'} from, so ${unlabelled.length === 1 ? 'it shows' : 'they show'} up for every test. Add the same PDFs again to label them from the file, or label them all at once:</p>
      <div class="row">${Object.entries(TESTS).map(([k, l]) => `<button class="btn ghost" data-act="label-test" data-v="${k}">${esc(l)}</button>`).join('')}</div></section>` : ''}
    <button class="drop" data-act="choose"><b>Add questions</b><span>Drop question bank PDFs or JSON question sets here, or click to choose files. A question you already have is updated, not added twice.</span></button>
    <p class="fine">Get PDFs from the <a href="https://satsuiteeducatorquestionbank.collegeboard.org/" target="_blank" rel="noopener">College Board question bank</a>: pick questions, press Export, choose “With correct answers and explanations”, then Download PDF.</p>
    ${sources.length ? `<section class="block"><h2>Files</h2><div class="list">${sources.map(x => `<div class="li"><div class="li-main"><div class="li-title" title="${esc(x)}">${esc(x)}</div><div class="li-meta">${[plural(all.filter(q => q.source === x).length, 'question'), testsOf(x)].filter(Boolean).join(', ')}</div></div><div class="li-acts"><button class="link danger" data-act="del-source" data-v="${esc(x)}">Remove</button></div></div>`).join('')}</div></section>` : ''}
    <section class="block"><h2>Backup</h2><div class="body">${saveHelp()}</div>${backupControls()}</section>`;
}

// ---------- test mode (Bluebook-style) ----------
function topBar(a, tools) {
  return `<div class="bb-top"><div class="bb-title">${esc(a.name)}<small>${esc(a.section || '')}</small></div>
    <div class="bb-timer">${S.cur ? `<span id="clock"></span><button data-act="clock">${S.clockHidden ? 'Show' : 'Hide'}</button>` : ''}</div>
    <div class="bb-tools">${tools || ''}</div></div>`;
}
function navGrid(a, cur) {
  return `<div class="grid">${a.qids.map((id, i) => `<button class="cell ${a.answers[id] ? 'done' : ''} ${a.marked[id] ? 'flag' : ''} ${i === cur ? 'cur' : ''}" data-act="goto" data-i="${i}">${i + 1}</button>`).join('')}</div>`;
}
const legend = `<div class="legend"><span><i class="lg-open"></i>Unanswered</span><span><i class="lg-done"></i>Answered</span><span><i class="lg-flag"></i>For review</span></div>`;
function viewTest() {
  const a = S.cur, qid = a.qids[a.idx], q = S.questions.get(qid), n = a.qids.length;
  const ans = a.answers[qid], struck = a.struck[qid] || [];
  let body;
  if (q.type === 'mc') {
    body = q.choices.map((c, i) => {
      const L = 'ABCD'[i], st = struck.includes(L);
      return `<div class="choice-row"><button class="choice ${ans === L ? 'sel' : ''} ${st ? 'struck' : ''}" data-act="pick" data-l="${L}"><span class="letter">${L}</span>${content(c)}</button>
        ${S.elim ? strikeBtn(L, st) : ''}</div>`;
    }).join('');
  } else {
    body = `<div class="spr"><input id="spr" maxlength="6" autocomplete="off" value="${esc(ans || '')}" aria-label="Your answer">
      <div class="prev">Answer preview: <span id="sprprev">${esc(ans || '')}</span></div>
      <p class="hint">Enter a whole number, decimal or fraction, such as 3.5 or 7/2. Up to 5 characters, or 6 with a minus sign.</p></div>`;
  }
  const tools = `${q.section === 'Math' ? mathTools() : ''}${blendTool(q)}<button data-act="exit">Save and exit</button>`;
  return `<div class="bb">${topBar(a, tools)}
    <div class="bb-body"><div class="pane"><div class="inner"><div class="qbar"><span class="qnum">${a.idx + 1}</span>
        <button class="mark ${a.marked[qid] ? 'on' : ''}" data-act="mark"><i class="flag"></i>${a.marked[qid] ? 'Marked for review' : 'Mark for review'}</button>
        ${q.type === 'mc' ? crossToggle() : ''}</div>
        <div class="stem">${content(q.stem)}</div>${body}</div></div></div>
    <div class="bb-bottom"><span></span><button class="bb-nav" data-act="nav">Question ${a.idx + 1} of ${n} ${S.nav ? '▾' : '▴'}</button>
      <div class="bb-go"><button class="btn ghost" data-act="back" ${a.idx ? '' : 'disabled'}>Back</button><button class="btn" data-act="next">Next</button></div>
      ${S.nav ? `<div class="pop"><h3>${esc(a.name)}</h3>${legend}${navGrid(a, a.idx)}<div class="foot"><button class="btn ghost" data-act="check">Go to the review page</button></div></div>` : ''}</div></div>`;
}
// Math questions get the College Board version of the Desmos calculator (opens in its own tab) and a formula panel.
const DESMOS = 'https://www.desmos.com/testing/cb-digital-sat/graphing';
const mathTools = () => `<a class="tool" href="${DESMOS}" target="_blank" rel="noopener" title="Opens the Desmos graphing calculator used on the digital SAT in a new tab">Calculator</a><button class="tool" data-act="ref" aria-expanded="${S.ref}">Reference</button>`;
// The standard geometry facts given on the test, written out as plain formulas.
const REFERENCE = [
  ['Area and circumference', [['Circle, area', 'A = πr<sup>2</sup>'], ['Circle, circumference', 'C = 2πr'], ['Rectangle', 'A = ℓw'], ['Triangle', 'A = ½bh']]],
  ['Right triangles', [['Pythagorean theorem', 'c<sup>2</sup> = a<sup>2</sup> + b<sup>2</sup>'], ['30°-60°-90° sides', 'x, x√3, 2x'], ['45°-45°-90° sides', 's, s, s√2']]],
  ['Volume', [['Rectangular box', 'V = ℓwh'], ['Cylinder', 'V = πr<sup>2</sup>h'], ['Sphere', 'V = ⁴⁄₃πr<sup>3</sup>'], ['Cone', 'V = ⅓πr<sup>2</sup>h'], ['Pyramid', 'V = ⅓ℓwh']]],
  ['Angles', [['Degrees of arc in a circle', '360'], ['Radians of arc in a circle', '2π'], ['Sum of the angles of a triangle', '180°']]],
];
function refSheet() {
  return `<aside class="ref" role="dialog" aria-label="Reference sheet"><div class="ref-head"><h3>Reference</h3><button class="link" data-act="ref">Close</button></div>
    ${REFERENCE.map(([title, rows]) => `<h4>${title}</h4><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`).join('')}
    <p class="ref-note">In the 30°-60°-90° triangle the sides are listed opposite 30°, 60° and 90°. In the 45°-45°-90° triangle the last side is the hypotenuse.</p></aside>`;
}
// Cross-out: the toggle shows a button beside each choice; right-clicking a choice does the same without the toggle.
const crossToggle = () => `<button class="cross ${S.elim ? 'on' : ''}" data-act="elim" aria-pressed="${S.elim}" title="Show a cross-out button beside each choice. You can also right-click a choice.">Cross out</button>`;
const strikeBtn = (L, st) => `<button class="strike ${st ? 'undo' : ''}" data-act="strike" data-l="${L}" title="${st ? 'Restore' : 'Cross out'} choice ${L}">${st ? 'Undo' : `<s>${L}</s>`}</button>`;

// ---------- study mode: one question, check it, see why, move on ----------
function viewStudy() {
  const a = S.cur, qid = a.qids[a.idx], q = S.questions.get(qid), n = a.qids.length;
  const v = a.answers[qid], done = !!a.checked[qid], g = done ? grade(q, a) : null, last = a.idx === n - 1;
  const seen = a.qids.filter(id => a.checked[id]), right = seen.filter(id => grade(S.questions.get(id), a) === true).length;
  const kind = S.modules.find(m => m.id === a.moduleId)?.kinds?.[qid];
  let body;
  if (q.type === 'mc') {
    body = `<div class="choices">${q.choices.map((c, i) => {
      const L = 'ABCD'[i], st = (a.struck[qid] || []).includes(L);
      const cls = !done ? (v === L ? 'sel' : '') : L === q.correct ? 'correct' : v === L && g === false ? 'wrong' : v === L ? 'sel' : '';
      // Once checked, a crossed-out choice stays crossed unless it turned out to be the answer.
      return `<div class="choice-row"><button class="choice ${cls} ${st && !(done && L === q.correct) ? 'struck' : ''}" data-act="pick" data-l="${L}" ${done ? 'disabled' : ''}><span class="letter">${L}</span>${content(c)}</button>${S.elim && !done ? strikeBtn(L, st) : ''}</div>`;
    }).join('')}</div>`;
  } else {
    body = `<div class="spr"><input id="spr" maxlength="6" autocomplete="off" value="${esc(v || '')}" ${done ? 'disabled' : ''} aria-label="Your answer">
      <span id="sprprev" hidden></span>${done ? '' : '<p class="hint">Enter a whole number, decimal or fraction, such as 3.5 or 7/2.</p>'}</div>`;
  }
  let feedback = '';
  if (done) {
    const key = q.correct ? ` The answer is ${esc(q.correct)}.` : '';
    const w = a.why?.[qid];
    feedback = `<div class="fb ${g === true ? 'ok' : g === false ? 'bad' : 'pend'}"><p class="fb-head">${g === true ? 'Right.' : g === false ? `Not this time.${key}` : 'Compare your answer with the explanation.'}</p>
      ${a.qtime?.[qid] ? `<p class="fb-time">You took ${fmtTime(a.qtime[qid])}.</p>` : ''}
      ${!q.correct ? `${content(q.answerImg)}<div class="row"><span>Did you get it?</span><button class="btn ghost small" data-act="s-self" data-v="1">Yes</button><button class="btn ghost small" data-act="s-self" data-v="0">No</button></div>` : ''}
      ${g === false ? `<div class="whybox"><p class="whyq">Why did you miss it?</p><div class="why-opts">${Object.entries(REASONS).map(([k, label]) => `<button class="why-opt r-${k}" aria-pressed="${w?.reason === k}" data-act="s-why" data-v="${k}">${label}</button>`).join('')}</div>
        <label class="fine" for="why-note">A note for next time (optional)</label><input id="why-note" class="why-note-in" value="${esc(w?.note || '')}" placeholder="What will you look for next time?" autocomplete="off"></div>` : ''}
      ${q.rationale ? `<div class="expl"><h4>Explanation</h4>${content(q.rationale)}</div>` : ''}</div>`;
  }
  const pct = k => `${100 * k / n}%`;
  return `<div class="focus"><header class="focus-bar"><div class="fb-title">${esc(a.name)}</div><span class="fine">${right} right, ${seen.length - right} missed</span><button class="link" data-act="exit">Save and exit</button><button class="btn ghost small" data-act="s-finish">End session</button></header>
    <div class="sprog" title="${right} right, ${seen.length - right} missed"><i class="r" style="width:${pct(right)}"></i><i class="w" style="width:${pct(seen.length - right)}"></i></div>
    <main class="study"><div class="s-meta"><b>Question ${a.idx + 1} of ${n}</b>${kind ? `<span class="kind ${kind}">${KIND_LABEL[kind]}</span>` : ''}<span>${esc([short(q.skill), q.difficulty].filter(Boolean).join(', '))}</span>${hardTag(q)}${done && concepts(q) ? `<span>${concepts(q)}</span>` : ''}</div>
      <div class="s-tools"><span class="s-clock"><span id="clock"></span><button class="link" data-act="clock">${S.clockHidden ? 'Show timer' : 'Hide timer'}</button></span><span class="s-right">${q.section === 'Math' ? mathTools() : ''}${blendTool(q)}${q.type === 'mc' && !done ? crossToggle() : ''}</span></div>
      <div class="stem">${content(q.stem)}</div>${body}${feedback}
      <div class="s-acts">${done ? `<button class="btn big" data-act="s-next">${last ? 'See how it went' : 'Next question'}</button>` : `<button class="btn big" data-act="s-check" ${v ? '' : 'disabled'}>Check answer</button>${last ? '' : '<button class="link" data-act="s-next">Skip for now</button>'}`}
        ${a.idx ? '<button class="link s-prev" data-act="back">Previous question</button>' : ''}</div></main></div>`;
}
function viewCheck() {
  const a = S.cur, blank = a.qids.filter(id => !a.answers[id]).length;
  return `<div class="bb">${topBar(a, `<button data-act="exit">Save and exit</button>`)}
    <div class="checkpage"><div class="box"><h2>Check your work</h2>
      <p>${blank ? `${plural(blank, 'question')} unanswered. ` : 'Every question is answered. '}Click a number to go back to it, or submit when you’re done.</p>
      <div class="panel-c">${legend}${navGrid(a, -1)}</div></div></div>
    <div class="bb-bottom"><span></span><span></span><div class="bb-go"><button class="btn ghost" data-act="goto" data-i="${a.qids.length - 1}">Back</button><button class="btn" data-act="submit">Submit</button></div></div></div>`;
}

// ---------- results and review ----------
function breakdown(a, key) {
  const m = new Map();
  for (const q of counted(a)) {
    const r = m.get(q[key]) || { n: 0, c: 0 };
    r.n++; if (grade(q, a) === true) r.c++;
    m.set(q[key], r);
  }
  return `<table class="bd">${[...m].map(([k, r]) => `<tr><td>${esc(short(k) || '—')}</td><td class="n">${r.c}/${r.n}</td><td class="b"><div class="mtr"><i class="${level(pctOf(r))}" style="width:${pctOf(r)}%"></i></div></td></tr>`).join('')}</table>`;
}
function verdict(g, v) {
  if (v == null || v === '') return ['skip', 'Skipped'];
  return g === true ? ['ok', 'Right'] : g === false ? ['bad', 'Missed'] : ['pend', 'Check'];
}
function viewResults() {
  const a = S.rev.attempt, t = tally(a), qs = attemptQs(a);
  const missed = counted(a).filter(q => grade(q, a) !== true).length;
  const mod = S.modules.find(m => m.id === a.moduleId);
  const others = S.attempts.filter(x => x.moduleId === a.moduleId && x.finishedAt).sort((x, y) => y.finishedAt - x.finishedAt);
  return `<button class="link back" data-act="go" data-v="practice">Back to Practice</button>
    <h1 class="title">${esc(a.name)}</h1><p class="lede">${new Date(a.finishedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}, ${fmtDuration(a.elapsed)}${a.seconds ? ` of ${fmtDuration(a.seconds)}` : ''}.</p>
    <div class="score"><b>${t.c}/${t.n}</b><span>${t.n ? pctOf({ c: t.c, n: t.n }) : 0}% right${a.mode === 'study' && t.n < qs.length ? `, ${qs.length - t.n} skipped` : ''}${t.p ? `, ${t.p} to check yourself` : ''}</span></div>
    <div class="row">${missed ? `<button class="btn" data-act="retake-missed">Practice the ${missed} missed</button>` : ''}${mod ? `<button class="btn ghost" data-act="start" data-id="${a.moduleId}">${a.mode === 'study' ? 'Study again' : 'Retake'}</button>` : ''}</div>
    ${others.length > 1 ? `<p class="fine">Earlier attempts: ${others.filter(x => x.id !== a.id).map(x => { const k = tally(x); return `<button class="link" data-act="results" data-id="${x.id}">${k.c}/${k.n} on ${shortDate(x.finishedAt)}</button>`; }).join(', ')}</p>` : ''}
    <section class="block"><h2>Questions</h2><div class="list">${qs.map((q, i) => {
      const [cls, word] = verdict(grade(q, a), a.answers[q.id]);
      return `<button class="li li-btn" data-act="review" data-i="${i}"><span class="qno">${i + 1}</span><span class="res ${cls}">${word}</span><div class="li-main"><div class="li-title">${esc(short(q.skill))}${hardTag(q)}</div><div class="li-meta">${esc([q.section, q.difficulty].filter(Boolean).join(', '))}${concepts(q) ? `. ${concepts(q)}` : ''}</div></div></button>`;
    }).join('')}</div></section>
    <div class="cols"><section class="block"><h2>By skill</h2>${breakdown(a, 'skill')}</section><section class="block"><h2>By domain</h2>${breakdown(a, 'domain')}</section></div>`;
}
function viewReview() {
  const a = S.rev.attempt, qs = attemptQs(a), i = S.rev.idx, q = qs[i];
  const v = a.answers[q.id], g = grade(q, a), [cls, word] = verdict(g, v);
  let body;
  if (q.type === 'mc') {
    body = `<div class="choices">${q.choices.map((c, k) => {
      const L = 'ABCD'[k];
      return `<div class="choice-row"><button class="choice ${L === q.correct ? 'correct' : v === L && g === false ? 'wrong' : v === L ? 'sel' : ''}" disabled><span class="letter">${L}</span>${content(c)}</button></div>`;
    }).join('')}</div>`;
  } else {
    body = `<p class="kv">Your answer: <b>${v ? esc(v) : '—'}</b></p>${q.correct ? `<p class="kv">Correct answer: <b>${esc(q.correct)}</b></p>` : ''}`;
  }
  const needSelf = !q.correct && v;
  return `<div class="focus"><header class="focus-bar"><div class="fb-title">${esc(a.name)}</div><span class="fine">Question ${i + 1} of ${qs.length}</span><button class="btn ghost small" data-act="to-results">Back to results</button></header>
    <main class="study"><div class="s-meta"><b class="res ${cls}">${word}</b><span>${esc([short(q.skill), q.difficulty].filter(Boolean).join(', '))}</span>${hardTag(q)}${concepts(q) ? `<span>${concepts(q)}</span>` : ''}</div>
      ${blendTool(q) ? `<div class="s-tools"><span></span><span class="s-right">${blendTool(q)}</span></div>` : ''}
      <div class="stem">${content(q.stem)}</div>${body}
      ${needSelf ? `${content(q.answerImg)}<div class="row"><span>The answer key couldn’t be read for this one. Did you get it?</span><button class="btn ghost small" data-act="self" data-v="1">Yes</button><button class="btn ghost small" data-act="self" data-v="0">No</button></div>` : ''}
      ${q.rationale ? `<div class="expl"><h4>Explanation</h4>${content(q.rationale)}</div>` : ''}
      <div class="s-acts"><button class="btn ghost" data-act="rev-go" data-d="-1" ${i ? '' : 'disabled'}>Previous</button><button class="btn" data-act="rev-go" data-d="1" ${i < qs.length - 1 ? '' : 'disabled'}>Next</button></div></main></div>`;
}

// ---------- confirmations ----------
// An in-page dialog, because the browser's confirm() is blocked when the app runs inside a preview frame.
// choose() offers several answers, the first being the main one, and resolves to its value, or null for Cancel.
function choose(text, options) {
  return new Promise(resolve => {
    const box = document.createElement('div');
    box.className = 'ask';
    const btns = options.map(([, label, cls], i) => `<button class="btn ${i ? 'ghost' : ''} ${cls || ''}" data-r="${i}">${esc(label)}</button>`).reverse().join('');
    box.innerHTML = `<div class="ask-card" role="alertdialog" aria-modal="true" aria-labelledby="ask-t"><p id="ask-t">${esc(text)}</p><div class="row end"><button class="btn ghost" data-r="-1">Cancel</button>${btns}</div></div>`;
    const done = r => { box.remove(); document.removeEventListener('keydown', key, true); resolve(r < 0 ? null : options[r][0]); };
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); done(-1); } };
    box.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) done(+b.dataset.r); else if (e.target === box) done(-1); });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(box);
    box.querySelector('[data-r="0"]').focus();
  });
}
const ask = (text, ok, danger = false) => choose(text, [[true, ok, danger ? 'danger' : '']]).then(v => v === true);

// ---------- actions ----------
function toggle(set, v) { set.has(v) ? set.delete(v) : set.add(v); }
function resetCounts() { S.form.count = null; S.form.minutes = null; }
async function studySet(qs, name, kinds) {
  if (!qs.length) return;
  await startAttempt(await createModule(qs, name, null, 'study', { auto: true, ...(kinds ? { kinds } : {}) }));
}
const A = {
  go: d => { S.view = d.v; render(); scrollTo(0, 0); },
  home: () => A.go({ v: 'home' }),
  choose: () => $('#file').click(),
  dismiss: () => { S.notice = ''; render(); },
  export: d => exportBackup(d.v === 'all'),

  // Account and Google Drive sync
  'drive-on': () => signIn(),
  'drive-now': () => { SY.wantLog = true; SY.offline = false; return tokenOk() ? syncNow(true) : resumeSync(); },
  'drive-off': () => signOut(),
  'drive-wipe': () => deleteAccountData(),
  'guest-ok': () => { LS.set('mb-guest-ok', '1'); render(); },

  // Practice
  'set-test': d => { S.test = d.v; LS.set('mb-test', d.v || null); S.filter.skills.clear(); S.skillSel = null; resetCounts(); render(); },
  'label-test': async d => {
    const qs = [...S.questions.values()].filter(q => !q.tests?.length);
    if (!await ask(`Mark ${plural(qs.length, 'question')} as ${TESTS[d.v]} questions?`, 'Mark them')) return;
    for (const [i, q] of qs.entries()) {
      if (i % 10 === 0) { S.busy = `Labelling question ${i + 1} of ${qs.length}`; render(); }
      S.questions.set(q.id, await saveQuestion({ ...q, tests: [d.v] }));
    }
    S.busy = ''; S.notice = `${plural(qs.length, 'question')} marked as ${TESTS[d.v]}.`; S.noticeErr = false; render();
  },
  'f-section': d => { S.filter.section = d.v; S.filter.skills.clear(); resetCounts(); render(); },
  'f-diff': d => { toggle(S.filter.diff, d.v); resetCounts(); render(); },
  'f-skill': d => { toggle(S.filter.skills, d.v); resetCounts(); render(); },
  'f-domain'(d) {
    const f = S.filter, skills = new Set(bankQs().filter(q => q.domain === d.v && (!f.section || q.section === f.section)).map(q => q.skill));
    const allOn = [...skills].every(s => f.skills.has(s));
    for (const s of skills) allOn ? f.skills.delete(s) : f.skills.add(s);
    resetCounts(); render();
  },
  'f-status': d => { S.filter.status = d.v; resetCounts(); render(); },
  'f-mode': d => { S.form.mode = d.v; render(); },
  'skills-toggle': () => { S.skillsOpen = !S.skillsOpen; render(); },
  'clear-filters'() { const f = S.filter; f.section = ''; f.diff.clear(); f.skills.clear(); f.status = 'any'; f.minHard = 0; resetCounts(); render(); },
  'f-hard': d => { S.filter.minHard = +d.v || 0; resetCounts(); render(); },
  async create() {
    let qs = matching();
    if (!qs.length) return;
    const n = Math.max(1, Math.min(+$('#m-count').value || qs.length, qs.length));
    if (S.form.shuffle) qs = shuffle(qs);
    if (S.form.hardest) qs = [...qs].sort(byHardest);   // after the shuffle, so equal scores land in a random order
    qs = qs.slice(0, n);
    const study = S.form.mode === 'study';
    const seconds = !study && S.form.timed ? Math.max(1, Math.round(+$('#m-min').value || defaultSeconds(qs) / 60)) * 60 : null;
    const m = await createModule(qs, moduleName(qs), seconds, S.form.mode);
    resetCounts(); S.notice = '';
    await startAttempt(m);
  },
  start: d => startAttempt(S.modules.find(m => m.id === d.id)),
  resume: d => openAttempt(S.attempts.find(a => a.id === d.id)),
  results: d => { S.rev = { attempt: S.attempts.find(a => a.id === d.id), idx: null }; S.view = 'results'; render(); scrollTo(0, 0); },
  async 'del-module'(d) {
    const m = S.modules.find(m => m.id === d.id);
    if (!await ask(`Delete “${m.name}”? The questions stay in your bank and your results still count toward Mistakes and Skills.`, 'Delete', true)) return;
    // Finished attempts are kept (hidden) so the history survives; only an unfinished one goes.
    for (const a of S.attempts.filter(a => a.moduleId === m.id && !a.finishedAt)) await del('attempts', a.id);
    await del('modules', m.id);
    S.attempts = S.attempts.filter(a => a.moduleId !== m.id || a.finishedAt);
    S.modules = S.modules.filter(x => x !== m);
    render();
  },
  async 'del-source'(d) {
    const qs = [...S.questions.values()].filter(q => q.source === d.v);
    if (!await ask(`Remove ${plural(qs.length, 'question')} from “${d.v}”? Modules that use them lose those questions.`, 'Remove', true)) return;
    for (const q of qs) { await del('questions', q.id); S.questions.delete(q.id); }
    render();
  },

  // Mistakes and Skills
  'retest-due'() { const rs = reviewState(), sec = S.mistakeSec; const qs = bankQs().filter(q => rs.get(q.id)?.status === 'due' && (!sec || q.section === sec)); studySet(shuffle(qs), `${sec ? `${sec} review` : 'Review'}, ${shortDate(Date.now())}`, Object.fromEntries(qs.map(q => [q.id, 'review']))); },
  'practise-one': d => { const q = S.questions.get(d.id); studySet([q], `Review: ${short(q.skill)}`, { [q.id]: 'review' }); },
  'm-filter': d => { S.mistakeFilter = d.v; render(); },
  'm-sec': d => { S.mistakeSec = d.v; render(); },
  'show-cleared': () => { S.showCleared = true; render(); },
  'skill-sel': d => { S.skillSel = d.v; render(); if (innerWidth < 980) $('.panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
  // Five questions from one skill, new ones first, then ones still missed, then ones already right.
  'study-skill'(d) {
    const h = history(), qs = bankQs().filter(q => q.skill === d.v);
    const pick = [...shuffle(qs.filter(q => STATUS.unseen(h, q))), ...shuffle(qs.filter(q => STATUS.missed(h, q))), ...shuffle(qs.filter(q => h.get(q.id)?.last === true))].slice(0, 5);
    studySet(pick, `Study: ${short(d.v)}`, Object.fromEntries(pick.map(q => [q.id, STATUS.unseen(h, q) ? 'new' : 'review'])));
  },
  'study-skill-missed'(d) {
    const rs = reviewState(), qs = bankQs().filter(q => q.skill === d.v && rs.get(q.id) && rs.get(q.id).status !== 'cleared');
    studySet(shuffle(qs), `Review: ${short(d.v)}`, Object.fromEntries(qs.map(q => [q.id, 'review'])));
  },

  // In a session
  pick(d) {
    const a = S.cur, id = a.qids[a.idx];
    if (a.checked?.[id]) return;
    a.answers[id] = a.answers[id] === d.l ? '' : d.l;
    a.struck[id] = (a.struck[id] || []).filter(l => l !== d.l);
    put('attempts', a); render();
  },
  strike(d) {
    const a = S.cur, id = a.qids[a.idx], s = new Set(a.struck[id] || []);
    if (a.checked?.[id]) return;
    toggle(s, d.l);
    if (s.has(d.l) && a.answers[id] === d.l) a.answers[id] = '';
    a.struck[id] = [...s];
    put('attempts', a); render();
  },
  elim: () => { S.elim = !S.elim; render(); },
  ref: () => { S.ref = !S.ref; render(); },
  's-check'() {
    const a = S.cur, id = a.qids[a.idx];
    if (!a.answers[id] || a.checked[id]) return;
    a.checked[id] = true;
    (a.checkedAt ||= {})[id] = Date.now();
    put('attempts', a); render();
  },
  's-why'(d) {
    const a = S.cur, id = a.qids[a.idx], w = (a.why ||= {})[id] || {};
    a.why[id] = { reason: w.reason === d.v ? '' : d.v, note: $('#why-note')?.value.trim() || w.note || '' };
    put('attempts', a); render();
  },
  's-next'() {
    const a = S.cur;
    saveWhyNote();
    if (a.idx < a.qids.length - 1) { a.idx++; put('attempts', a); render(); scrollTo(0, 0); }
    else A['s-finish']();
  },
  async 's-finish'() {
    const a = S.cur, left = a.qids.filter(id => !a.checked[id]).length;
    saveWhyNote();
    if (left && !await ask(`${plural(left, 'question')} not answered yet. End the session and see your results? Use “Save and exit” instead to come back to it later.`, 'End session')) return;
    submit();
  },
  's-self'(d) { const a = S.cur; a.self[a.qids[a.idx]] = d.v === '1'; put('attempts', a); render(); },
  mark() { const a = S.cur, id = a.qids[a.idx]; a.marked[id] = !a.marked[id]; put('attempts', a); render(); },
  clock: () => { S.clockHidden = !S.clockHidden; render(); },
  blend: () => { S.blend = !S.blend; LS.set('mb-blend', S.blend ? '1' : null); applyBlend(); render(); },
  nav: () => { S.nav = !S.nav; render(); },
  goto(d) { S.cur.idx = +d.i; S.nav = false; S.view = 'test'; render(); },
  back() { saveWhyNote(); if (S.cur.idx) { S.cur.idx--; S.nav = false; render(); if (S.view === 'study') scrollTo(0, 0); } },
  next() { const a = S.cur; S.nav = false; if (a.idx < a.qids.length - 1) a.idx++; else S.view = 'check'; render(); },
  check: () => { S.nav = false; S.view = 'check'; render(); },
  async submit() {
    const blank = S.cur.qids.filter(id => !S.cur.answers[id]).length;
    if (blank && !await ask(`${plural(blank, 'question')} unanswered. Submit anyway?`, 'Submit')) return;
    submit();
  },
  exit() { saveWhyNote(); leaveTest(); },

  // Results
  review(d) { S.rev.idx = +d.i; S.view = 'review'; render(); scrollTo(0, 0); },
  'rev-go'(d) { S.rev.idx += +d.d; render(); scrollTo(0, 0); },
  'to-results': () => { S.view = 'results'; render(); },
  async self(d) { const a = S.rev.attempt; a.self[attemptQs(a)[S.rev.idx].id] = d.v === '1'; await put('attempts', a); render(); },
  async 'retake-missed'() {
    const a = S.rev.attempt, qs = counted(a).filter(q => grade(q, a) !== true);
    const m = await createModule(qs, `${a.name.replace(/(, missed| — missed)$/, '')}, missed`, a.seconds ? defaultSeconds(qs) : null, a.mode, a.mode === 'study' ? { kinds: Object.fromEntries(qs.map(q => [q.id, 'review'])) } : {});
    await startAttempt(m);
  },
};
// The note under "Why did you miss it?" is kept when moving on.
function saveWhyNote() {
  const a = S.cur, el = $('#why-note');
  if (!a || !el) return;
  const id = a.qids[a.idx], w = (a.why ||= {})[id] || {};
  if (el.value.trim() !== (w.note || '')) { a.why[id] = { reason: w.reason || '', note: el.value.trim() }; put('attempts', a); }
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled && A[el.dataset.act]) A[el.dataset.act](el.dataset, el);
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'spr') {
    // Bluebook rule: digits, one slash or decimal point, optional leading minus; 5 characters, 6 if negative.
    let v = t.value.replace(/[^0-9./-]/g, '').replace(/(?!^)-/g, '');
    v = v.slice(0, v.startsWith('-') ? 6 : 5);
    t.value = v;
    S.cur.answers[S.cur.qids[S.cur.idx]] = v;
    $('#sprprev').textContent = v;
    const chk = $('[data-act=s-check]'); if (chk) chk.disabled = !v;
    put('attempts', S.cur);
  } else if (t.id === 'm-count') {
    S.form.count = +t.value || null;
    if (S.form.minutes == null && $('#m-min')) { const qs = matching(); $('#m-min').value = Math.round(defaultSeconds(qs.slice(0, Math.min(S.form.count ?? qs.length, qs.length))) / 60); }
  } else if (t.id === 'm-min') S.form.minutes = +t.value || null;
  else if (t.id === 'm-shuffle') S.form.shuffle = t.checked;
  else if (t.id === 'm-hardest') S.form.hardest = t.checked;
  else if (t.id === 'm-timed') { S.form.timed = t.checked; $('#m-min').disabled = !t.checked; }
});
document.addEventListener('change', e => {
  if (e.target.id === 'file') { handleFiles([...e.target.files]); e.target.value = ''; }
  if (e.target.dataset.sel === 'prog') {
    S.prog = e.target.value;
    const sec = e.target.closest('.progress');
    if (sec) { sec.outerHTML = progressSection(); drawCharts(); document.querySelector('.progress select')?.focus(); }
  }
});
// Files can be dropped anywhere outside a session.
const canDrop = () => SHELL.includes(S.view) && !S.offline;
document.addEventListener('dragover', e => { if (canDrop()) { e.preventDefault(); document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', e => {
  document.body.classList.remove('dragging');
  if (!canDrop()) return;
  e.preventDefault();
  handleFiles([...e.dataTransfer.files].filter(f => /\.(pdf|json|jsonl)$/i.test(f.name)));
});
// Right-click a choice to cross it out or restore it, in either mode.
document.addEventListener('contextmenu', e => {
  const el = e.target.closest('.choice[data-l]');
  if (!el || !S.cur || (S.view !== 'test' && S.view !== 'study') || el.disabled) return;
  e.preventDefault();
  A.strike({ l: el.dataset.l });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.ref) { S.ref = false; render(); } });
// Study mode keys: A-D pick a choice, Enter checks the answer and then moves on.
document.addEventListener('keydown', e => {
  if (S.view !== 'study' || !S.cur || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.ask')) return;
  if (e.target.id === 'why-note') { if (e.key === 'Enter') { e.preventDefault(); A['s-next'](); } return; }
  const a = S.cur, id = a.qids[a.idx], q = S.questions.get(id);
  if (e.key === 'Enter') { e.preventDefault(); a.checked[id] ? A['s-next']() : A['s-check'](); }
  else if (q.type === 'mc' && !a.checked[id] && /^[a-d]$/i.test(e.key)) { const L = e.key.toUpperCase(); if (a.answers[id] !== L) A.pick({ l: L }); }
});
window.addEventListener('beforeunload', () => { if (S.cur) put('attempts', S.cur); });

async function handleFiles(files) {
  if (!files.length || S.busy) return;
  const msgs = [];
  S.noticeErr = false;
  for (const f of files) {
    try {
      if (/\.jsonl$/i.test(f.name)) { msgs.push(await restoreBackup(f)); continue; }
      const isJson = /\.json$/i.test(f.name);
      if (!isJson && !window.pdfjsLib) throw new Error('the PDF reader could not be loaded; check your internet connection and reload');
      if (isJson && /"kind"\s*:\s*"module-builder-ratings"/.test((await f.slice(0, 200).text()))) { msgs.push(await applyRatings(f)); continue; }
      const set = isJson ? await importJsonSet(f) : null;
      const qs = set ? set.questions : await importPdf(f, (i, n) => { S.busy = `Reading ${f.name} — question ${i} of ${n}`; const p = $('#status-text'); if (p) p.textContent = S.busy; else render(); });
      if (!qs.length) { msgs.push(`${f.name}: no questions found. Is it a question bank export?`); S.noticeErr = true; continue; }
      let fresh = 0;
      for (const [i, q] of qs.entries()) {
        S.busy = `Saving ${f.name} — question ${i + 1} of ${qs.length}`;
        const p = $('#status-text'); if (p) p.textContent = S.busy;
        // A question already in the bank keeps its place and is updated, not duplicated.
        const old = S.questions.get(q.id);
        if (old) { q.addedAt = old.addedAt; q.seq = old.seq; q.tests = [...new Set([...(old.tests || []), ...(q.tests || [])])]; if (old.rating && !q.rating) q.rating = old.rating; } else fresh++;
        S.questions.set(q.id, await saveQuestion(q));
      }
      // A JSON set becomes a module straight away, in the set's own order (once, even if imported again): a study
      // session unless the set says mode 'test', which makes a timed, Bluebook-style module.
      let added = '';
      if (set) {
        const ids = qs.map(q => q.id).join();
        if (!S.modules.some(m => m.name === set.title && m.qids.join() === ids)) {
          const test = set.mode === 'test';
          await createModule(qs, set.title, test ? set.seconds || defaultSeconds(qs) : null, set.mode);
          added = test ? ' Test module added.' : ' Study module added.';
        }
      }
      const manual = qs.filter(q => !q.correct).length;
      msgs.push(`${set ? set.title : f.name}: ${fresh} new${qs.length - fresh ? `, ${qs.length - fresh} already in the bank (updated)` : ''}${manual ? ` (${manual} without a readable answer key; you mark those yourself)` : ''}.${added}`);
    } catch (err) {
      console.error(err);
      msgs.push(`${f.name}: could not be imported (${err.message}).`); S.noticeErr = true;
    }
  }
  S.busy = ''; S.notice = msgs.join(' ');
  render();
}

// ---------- image format ----------
// Question images are kept as lossless WebP where the browser can write it (Chrome and Edge): the same pixels at
// about a quarter of a PNG's size, which matters most when syncing. Other browsers keep PNG.
let webpP;
function losslessWebp() {
  return webpP ??= (async () => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 8;
      const g = c.getContext('2d');
      for (let i = 0; i < 64; i++) { g.fillStyle = `rgb(${i * 4},${255 - i * 3},${(i * 37) % 256})`; g.fillRect(i % 8, i >> 3, 1, 1); }
      const b = await new Promise(r => c.toBlob(r, 'image/webp', 1));
      if (b?.type !== 'image/webp') return false;
      const im = await createImageBitmap(b), k = document.createElement('canvas'); k.width = k.height = 8;
      const x = k.getContext('2d'); x.drawImage(im, 0, 0);
      const want = g.getImageData(0, 0, 8, 8).data, got = x.getImageData(0, 0, 8, 8).data;
      return want.every((v, i) => v === got[i]);
    } catch { return false; }
  })();
}
async function imageBlob(canvas) {
  if (await losslessWebp()) {
    const b = await new Promise(r => canvas.toBlob(r, 'image/webp', 1));
    if (b?.type === 'image/webp') return b;
  }
  return new Promise(r => canvas.toBlob(r, 'image/png'));
}
// A PNG from before WebP, rewritten as WebP if that comes out smaller. Anything else comes back as it is.
async function shrinkImage(blob) {
  if (blob.type !== 'image/png' || !await losslessWebp()) return blob;
  try {
    const im = await createImageBitmap(blob), c = document.createElement('canvas');
    c.width = im.width; c.height = im.height;
    c.getContext('2d').drawImage(im, 0, 0); im.close?.();
    const b = await imageBlob(c);
    return b.size < blob.size ? b : blob;
  } catch { return blob; }
}

// ---------- backup files ----------
// A backup is JSON Lines: a header line, then one line per question, module and attempt. One record per line keeps
// both writing and reading streamable, so a bank of hundreds of question images never has to sit in one string.
async function packQuestion(q) {
  if (q.kind === 'text') return q;
  let smaller = false;
  const enc = async c => {
    if (!c) return c;
    const orig = c.blob || await (await fetch(c.url)).blob(), blob = await shrinkImage(orig);
    if (blob !== orig) smaller = true;
    return { w: c.w, h: c.h, blob };
  };
  const p = { ...q, stem: await enc(q.stem), answerImg: await enc(q.answerImg), rationale: await enc(q.rationale), choices: await Promise.all(q.choices.map(enc)) };
  // In the browser the smaller images replace the stored ones, so each question is converted only once.
  if (smaller && backend === 'browser' && S.questions.get(q.id) === q) {
    for (const c of Object.values(cropsOf(q))) if (c?.url?.startsWith('blob:')) URL.revokeObjectURL(c.url);
    S.questions.set(q.id, await saveQuestion(structuredClone(p), true));
  }
  const data = async c => c && { w: c.w, h: c.h, data: await toDataUrl(c.blob) };
  return { ...p, stem: await data(p.stem), answerImg: await data(p.answerImg), rationale: await data(p.rationale), choices: await Promise.all(p.choices.map(data)) };
}
async function writeBackup(withQuestions, write) {
  await write(JSON.stringify({ app: 'module-builder', version: 2, contents: withQuestions ? 'everything' : 'results', exportedAt: new Date().toISOString() }) + '\n');
  if (withQuestions) {
    const qs = [...S.questions.values()];
    for (const [i, q] of qs.entries()) {
      if (i % 10 === 0) { S.busy = `Exporting question ${i + 1} of ${qs.length}`; const p = $('#status-text'); if (p) p.textContent = S.busy; }
      await write(JSON.stringify({ t: 'question', v: await packQuestion(q) }) + '\n');
    }
  }
  for (const m of S.modules) await write(JSON.stringify({ t: 'module', v: m }) + '\n');
  for (const a of S.attempts) await write(JSON.stringify({ t: 'attempt', v: a }) + '\n');
}
async function exportBackup(withQuestions) {
  if (S.busy) return;
  const name = `module-builder-${withQuestions ? 'everything' : 'results'}-${new Date().toISOString().slice(0, 10)}.jsonl`;
  S.busy = 'Preparing your backup'; S.notice = ''; render();
  try {
    if (window.showSaveFilePicker) {
      // Chrome and Edge: write straight to the chosen file, a line at a time.
      let handle;
      try { handle = await showSaveFilePicker({ suggestedName: name, types: [{ description: 'Module Builder backup', accept: { 'application/x-ndjson': ['.jsonl'] } }] }); }
      catch (err) { if (err.name === 'AbortError') { S.busy = ''; return render(); } throw err; }
      const out = await handle.createWritable();
      await writeBackup(withQuestions, s => out.write(s));
      await out.close();
    } else {
      const parts = [];
      await writeBackup(withQuestions, s => parts.push(s));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(parts, { type: 'application/x-ndjson' }));
      a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    S.notice = `Backup saved: ${withQuestions ? `${plural(S.questions.size, 'question')}, ` : ''}${plural(S.modules.length, 'module')} and ${plural(S.attempts.length, 'session')}.`; S.noticeErr = false;
  } catch (err) {
    console.error(err);
    S.notice = `The backup could not be saved (${err.message}).`; S.noticeErr = true;
  }
  S.busy = ''; render();
}
function fromDataUrl(u) {
  const [head, b64] = u.split(','), bin = atob(b64), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: /data:([^;]+)/.exec(head)[1] });
}
function unpackQuestion(q) {
  if (q.kind === 'text') return q;
  const dec = c => c && { w: c.w, h: c.h, blob: fromDataUrl(c.data) };
  return Object.assign(q, { stem: dec(q.stem), answerImg: dec(q.answerImg), rationale: dec(q.rationale), choices: q.choices.map(dec) });
}
// Merges a backup into the current bank: same ids are replaced, everything else is added.
async function restoreBackup(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  const n = { question: 0, module: 0, attempt: 0 };
  let buf = '', header = null;
  const handle = async line => {
    if (!line.trim()) return;
    const rec = JSON.parse(line);
    if (!header) {
      if (rec.app !== 'module-builder') throw new Error('this is not a Module Builder backup');
      header = rec; return;
    }
    if (rec.t === 'question') {
      const q = unpackQuestion(rec.v);
      S.questions.set(q.id, await saveQuestion(q));
      if (++n.question % 10 === 0) { S.busy = `Restoring question ${n.question}`; const p = $('#status-text'); if (p) p.textContent = S.busy; }
    } else if (rec.t === 'module' || rec.t === 'attempt') {
      const list = rec.t === 'module' ? S.modules : S.attempts, v = rec.v, i = list.findIndex(x => x.id === v.id);
      await put(rec.t + 's', v);
      if (i >= 0) list[i] = v; else list.push(v);
      n[rec.t]++;
    }
  };
  S.busy = 'Restoring your backup'; render();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); await handle(line); }
  }
  await handle(buf);
  if (!header) throw new Error('the file is empty');
  S.modules.sort((a, b) => a.createdAt - b.createdAt);
  return `Backup restored: ${n.question ? `${plural(n.question, 'question')}, ` : ''}${plural(n.module, 'module')} and ${plural(n.attempt, 'session')}.`;
}

// ---------- JSON question sets ----------
// Format: { module: { id, title, test, mode: 'study' | 'test', minutes }, rules: [{ id, text }], questions: [{ id, rule_id,
//   based_on, section, domain, skill, difficulty, type: 'multiple_choice' | 'student_produced', passage, prompt,
//   choices: [{ id, text }], answer, accepted_answers, explanation }] }
// See imports/practice-1-retest.json and docs/json-question-sets.md.
async function importJsonSet(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('it is not valid JSON'); }
  if (!Array.isArray(data?.questions) || !data.questions.length) throw new Error('it has no "questions" list');
  const info = data.module || {};
  const setId = String(info.id || file.name.replace(/\.json$/i, '')).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 30);
  const rules = new Map((data.rules || []).map(r => [r.id, r.text]));
  const addedAt = Date.now();
  const questions = data.questions.map((x, i) => {
    const mc = x.type === 'multiple_choice';
    if (mc && (x.choices || []).length !== 4) throw new Error(`question ${x.id} needs four choices`);
    if (mc && !/^[A-D]$/.test(x.answer)) throw new Error(`question ${x.id} needs an answer from A to D`);
    const sec = nos(x.section || '').toLowerCase().includes('math') ? 'Math' : 'Reading and Writing';
    return {
      id: `${setId}-${x.id ?? i}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64), kind: 'text', source: info.title || file.name,
      tests: [testOf(x.test || info.test)].filter(Boolean),
      section: sec, domain: canon(x.domain || ''), skill: canon(x.skill || ''), difficulty: x.difficulty ? canon(x.difficulty) : '',
      type: mc ? 'mc' : 'spr', correct: x.answer == null ? null : String(x.answer),
      accepted: mc ? [] : (x.accepted_answers || [x.answer]).map(String).filter(t => !isNaN(parseNum(t))),
      stem: { note: x.based_on || x.source || '', passage: x.passage || '', text: x.prompt || '' },
      choices: mc ? x.choices.map(c => ({ text: String(c.text) })) : [],
      answerImg: null, rationale: { text: x.explanation || '', rule: rules.get(x.rule_id) || '' },
      addedAt, seq: i,
    };
  });
  const minutes = +info.minutes || +info.suggested_time_minutes || 0;
  return { title: info.title || file.name.replace(/\.json$/i, ''), questions, mode: info.mode === 'test' ? 'test' : 'study', seconds: minutes ? Math.round(minutes * 60) : null };
}

// ---------- accounts and Google Drive sync ----------
// Signing in with Google is optional. A signed-in account gets its own space in this browser (its own IndexedDB
// database), so people sharing a computer don't see each other's progress; without an account the app uses the
// guest space. Run with server.py there is one space, the data folder.
// Each question, module and session of an account is also kept as one file in a hidden app folder of the
// person's own Drive (the drive.appdata scope lets the app see only the files it made). Each file is stamped
// with the time of its last change, and a sync keeps the newer side of every record. A deletion leaves an empty
// marker file behind, so the other devices delete it too. There is no server: Google gives the page an access
// token for an hour, and a new one takes a click (browsers only open the Google window after a click).
const GOOGLE_CLIENT_ID = '548353294594-dmf5g7imbda0qm1bop5hef0k03mb0s4q.apps.googleusercontent.com';
const GAPI = 'https://www.googleapis.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DRIVE_OK = !!GOOGLE_CLIENT_ID && !FRAMED;
const PREFIX = { questions: 'q', modules: 'm', attempts: 'a' }, STORE_OF = { q: 'questions', m: 'modules', a: 'attempts' };
const GAUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const SCOPES = `openid email profile ${DRIVE_SCOPE}`;
const SY = { on: false, user: null, token: '', exp: 0, ids: new Map(), remote: null, listedAt: 0, usage: null, running: null, again: false, fresh: false, timer: 0, msg: '', err: '', last: 0, bulk: false, hiding: false, offline: false, autoAt: 0, silentAt: 0, log: [], wantLog: false, curChanged: false };
// Site storage can be blocked, and then even reading it throws.
function store_(kind) { return { get: k => { try { return kind().getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? kind().removeItem(k) : kind().setItem(k, v); } catch {} } }; }
const LS = store_(() => localStorage);
// This device, as the other devices see it in the sync log.
const DEVICE = LS.get('mb-device') || (() => { const d = uid(); LS.set('mb-device', d); return d; })();
const DEVICE_NAME = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone or iPad' : /Android/.test(navigator.userAgent) ? 'Android phone' : /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'Windows PC' : /CrOS/.test(navigator.userAgent) ? 'Chromebook' : /Linux/.test(navigator.userAgent) ? 'Linux PC' : 'other device';
const tokenKey = () => `mb-drive-token-${SY.user?.id || ''}`;
function setToken(token, seconds) {
  SY.token = token; SY.exp = Date.now() + seconds * 1000;
  LS.set(tokenKey(), JSON.stringify({ token, exp: SY.exp }));
}
function loadToken() {
  try { const t = JSON.parse(LS.get(tokenKey())); if (t?.token && t.exp > Date.now()) { SY.token = t.token; SY.exp = t.exp; } } catch {}
}
function loadLog() { try { SY.log = JSON.parse(LS.get(`mb-synclog-${backend === 'server' ? 'server' : SPACE_DB}`) || '[]'); } catch { SY.log = []; } }
// Accounts with a space in this browser: Google user id -> { db, name, first, email, photo }.
function accounts() { try { return JSON.parse(LS.get('mb-accounts') || '{}'); } catch { return {}; } }
const saveAccounts = all => LS.set('mb-accounts', JSON.stringify(all));
const guestDb = () => LS.get('mb-guest-db') || 'module-builder-browser';
// The journal holds, per record, the time of the version this space has, and whether it still needs uploading.
let J = {};
const jKey = (db = SPACE_DB) => backend === 'server' ? 'mb-sync-server' : `mb-sync-${db}`;
const saveJournal = () => LS.set(jKey(), JSON.stringify(J));
function loadJournal() { try { J = JSON.parse(LS.get(jKey()) || '{}'); } catch { J = {}; } loadLog(); }
function touched(store, id, gone) {
  if (!DRIVE_OK) return;
  const k = `${PREFIX[store]}-${id}`, j = { t: Date.now(), up: 1 };
  if (J[k]?.r) j.r = J[k].r;   // which Drive version this change builds on
  if (gone) j.gone = 1;
  J[k] = j;
  saveJournal();
  if (SY.on && !SY.timer) SY.timer = setTimeout(() => { SY.timer = 0; syncNow(false); }, 10000);
}
const tokenOk = () => !!SY.token && Date.now() < SY.exp - 60e3;
const pendingCount = () => Object.values(J).filter(j => j.up).length;

// ----- spaces -----
async function readSpace() {
  if (backend === 'server') return api('GET', '/api/state');
  return { questions: await idb('questions', 'readonly', o => o.getAll()), modules: await idb('modules', 'readonly', o => o.getAll()), attempts: await idb('attempts', 'readonly', o => o.getAll()) };
}
function applyState(st) {
  for (const q of S.questions.values()) if (q.kind !== 'text') for (const c of Object.values(cropsOf(q))) if (c?.url?.startsWith('blob:')) URL.revokeObjectURL(c.url);
  S.questions = new Map();
  // Keep the order the questions had in their PDFs.
  for (const q of st.questions.sort((a, b) => a.addedAt - b.addedAt || a.seq - b.seq)) S.questions.set(q.id, hydrate(q));
  S.modules = st.modules.sort((a, b) => a.createdAt - b.createdAt);
  S.attempts = st.attempts;
  S.cur = null; S.rev = null;
}
async function closeSpace() {
  if (!bdbp) return;
  try { (await bdbp).close(); } catch {}
  bdbp = null;
}
const dropDb = name => new Promise(res => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => res(); });
async function openSpace(db) {
  await closeSpace();
  SPACE_DB = db;
  applyState(await readSpace());
  loadJournal();
  S.view = S.questions.size ? 'practice' : 'home';
}

// ----- Google -----
let gisP;
function loadGis() {
  return gisP ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => { gisP = null; rej(new Error('Google could not be reached')); };
    document.head.append(s);
  });
}
// Opens the Google window. Must run straight from a click.
function getToken(consent) {
  return new Promise((res, rej) => {
    if (!window.google?.accounts?.oauth2) { loadGis().catch(() => {}); return rej(new Error('Google sign-in is still loading. Try again in a moment')); }
    google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPES,
      prompt: consent ? 'select_account' : '', login_hint: SY.user?.email || undefined,
      callback: r => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        // Google lets people untick the Drive permission; without it there is nothing to sync to.
        if (google.accounts.oauth2.hasGrantedAllScopes?.(r, DRIVE_SCOPE) === false) return rej(new Error('Module Builder needs the permission to use its own folder in your Google Drive. Sign in again and leave that box ticked'));
        setToken(r.access_token, r.expires_in);
        res();
      },
      error_callback: e => rej(new Error(e.type === 'popup_closed' ? 'the Google window was closed' : e.type === 'popup_failed_to_open' ? 'the browser blocked the Google window' : e.message || e.type)),
    }).requestAccessToken();
  });
}
// Google can renew the sign-in without a window while the person is signed in to Google in this browser: a hidden
// frame asks with prompt=none, and callback.html hands the answer back. It needs the callback address registered
// with the Google client. Safari and Firefox keep Google's cookies out of frames, so there it fails quietly and
// the next click opens the Google window instead.
let silentP = null;
function silentToken() {
  if (!SY.on || !SY.user) return Promise.resolve(false);
  if (silentP) return silentP;
  return silentP = new Promise(res => {
    const nonce = uid(), f = document.createElement('iframe');
    const done = ok => { clearTimeout(tm); removeEventListener('message', onMsg); f.remove(); silentP = null; SY.silentAt = Date.now(); if (ok) syncMsg(''); res(ok); };
    const onMsg = e => {
      if (e.origin !== location.origin || e.source !== f.contentWindow || typeof e.data !== 'string' || !e.data.startsWith('mb-token:')) return;
      const p = new URLSearchParams(e.data.slice(9).replace(/^#/, ''));
      if (p.get('state') !== nonce) return;
      if (p.get('access_token') && +p.get('expires_in') > 120) { setToken(p.get('access_token'), +p.get('expires_in')); done(true); } else done(false);
    };
    addEventListener('message', onMsg);
    const tm = setTimeout(() => done(false), 12000);
    const u = new URL(GAUTH);
    for (const [k, v] of Object.entries({ client_id: GOOGLE_CLIENT_ID, redirect_uri: new URL('callback.html', location.href).href, response_type: 'token', scope: SCOPES, prompt: 'none', login_hint: SY.user.email || '', state: nonce, include_granted_scopes: 'true' })) u.searchParams.set(k, v);
    f.src = u.href; f.hidden = true; f.setAttribute('aria-hidden', 'true'); f.title = 'Google sign-in';
    document.body.append(f);
  });
}
async function gfetch(path, opt = {}, tries = 0) {
  if (!tokenOk()) throw Object.assign(new Error('signed out'), { auth: true });
  const r = await fetch(GAPI + path, { ...opt, headers: { ...opt.headers, Authorization: `Bearer ${SY.token}` } });
  if (r.status === 401) { SY.token = ''; LS.set(tokenKey(), null); throw Object.assign(new Error('signed out'), { auth: true }); }
  if ((r.status === 429 || r.status === 403 || r.status >= 500) && tries < 5) {
    await new Promise(res => setTimeout(res, 1000 * 2 ** tries + Math.random() * 500));
    return gfetch(path, opt, tries + 1);
  }
  if (!r.ok) throw new Error(`Google Drive answered ${r.status}`);
  return r;
}
async function driveList() {
  const out = new Map(), extra = [];
  let page = '', bytes = 0;
  do {
    const r = await (await gfetch(`/drive/v3/files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name,size,appProperties)${page ? '&pageToken=' + encodeURIComponent(page) : ''}`)).json();
    for (const f of r.files) {
      bytes += +f.size || 0;
      const k = f.name.replace(/\.json$/, ''), t = +f.appProperties?.t || 0, old = out.get(k);
      const me = { id: f.id, t, gone: f.appProperties?.gone === '1', dn: f.appProperties?.d === DEVICE ? '' : f.appProperties?.dn || '' };
      if (!old) out.set(k, me);
      else if (t > old.t) { extra.push(old.id); out.set(k, me); }
      else extra.push(f.id);
    }
    page = r.nextPageToken;
  } while (page);
  SY.usage = { files: out.size, bytes };
  SY.listedAt = Date.now();
  // Two devices once created the same file at the same moment: the older copies go, in the background.
  if (extra.length) pool(extra, id => gfetch(`/drive/v3/files/${id}`, { method: 'DELETE' }).catch(() => {}), '').catch(() => {});
  return out;
}
async function driveWrite(k, t, body, gone) {
  const id = SY.ids.get(k), meta = { appProperties: { t: String(t), gone: gone ? '1' : '0', d: DEVICE, dn: DEVICE_NAME } };
  if (!id) Object.assign(meta, { name: `${k}.json`, parents: ['appDataFolder'] });
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  form.append('file', new Blob([body], { type: 'application/json' }));
  // While the tab is closing, small uploads are marked to finish after it has gone.
  const r = await (await gfetch(`/upload/drive/v3/files${id ? '/' + id : ''}?uploadType=multipart&fields=id`, { method: id ? 'PATCH' : 'POST', body: form, keepalive: SY.hiding && body.length < 50000 })).json();
  SY.ids.set(k, r.id);
}

// ----- sync -----
// The journal entry of a record: t = time of the version this device has, r = the Drive stamp this device last
// matched it against, up = this device changed it since. A sync lists Drive, and for every record whose Drive stamp
// is not r, fetches Drive's copy and reconciles it with the local one before anything is uploaded. So a device
// never overwrites a change it has not seen, and a session worked on from two computers ends up with the answers
// from both. Deletions are markers (gone) and follow the same comparison.
function localRecord(k) {
  const store = STORE_OF[k[0]], id = k.slice(2);
  return { store, id, v: store === 'questions' ? S.questions.get(id) : S[store].find(x => x.id === id) };
}
// JSON with sorted keys, so two records can be compared regardless of the order their fields were set in.
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object' && !(v instanceof Blob)) return `{${Object.keys(v).sort().map(k => v[k] === undefined ? '' : `${JSON.stringify(k)}:${stable(v[k])}`).filter(Boolean).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
const minOf = (a, b) => a == null ? b : b == null ? a : Math.min(a, b);
const maxOf = (a, b) => a == null ? b : b == null ? a : Math.max(a, b);
// Two versions of one session become one that has everything either device recorded. Per question, a checked
// answer is final and beats an unchecked one; otherwise the later version wins. Times and positions take the
// further-along value. The later version supplies everything else.
function mergeAttempt(x, xt, y, yt) {
  const [L, E] = xt >= yt ? [x, y] : [y, x];
  const m = { ...E, ...L };
  m.answers = { ...E.answers, ...L.answers };
  for (const id of Object.keys(E.answers || {})) if (E.checked?.[id] && !L.checked?.[id]) m.answers[id] = E.answers[id];
  m.checked = { ...E.checked, ...L.checked };
  m.checkedAt = { ...L.checkedAt };
  for (const [id, t] of Object.entries(E.checkedAt || {})) m.checkedAt[id] = minOf(m.checkedAt[id], t);
  m.why = { ...E.why, ...L.why };
  m.self = { ...E.self, ...L.self };
  m.marked = { ...E.marked, ...L.marked };
  m.struck = { ...E.struck, ...L.struck };
  if (E.qtime || L.qtime) {
    m.qtime = { ...L.qtime };
    for (const [id, s] of Object.entries(E.qtime || {})) m.qtime[id] = maxOf(m.qtime[id], s);
  }
  m.elapsed = maxOf(E.elapsed, L.elapsed) || 0;
  m.remaining = minOf(E.remaining, L.remaining) ?? null;
  m.idx = maxOf(E.idx, L.idx) || 0;
  m.finishedAt = E.finishedAt && L.finishedAt ? Math.min(E.finishedAt, L.finishedAt) : L.finishedAt || E.finishedAt || null;
  return m;
}
// Questions: the later version, keeping every test label either side had. Modules: the later version.
function mergeRecord(store, x, xt, y, yt) {
  if (store === 'attempts') return mergeAttempt(x, xt, y, yt);
  const [L, E] = xt >= yt ? [x, y] : [y, x];
  if (store === 'questions') {
    const out = { ...L };
    if (E.tests?.length || L.tests?.length) out.tests = [...new Set([...(E.tests || []), ...(L.tests || [])])];
    const rating = [L.rating, E.rating].filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (rating) out.rating = rating;
    return out;
  }
  return L;
}
async function fetchRemote(r) { return (await gfetch(`/drive/v3/files/${r.id}?alt=media`)).json(); }
// Stores a record that came from Drive or a merge, and updates the screen's copy of it.
async function adopt(store, id, rec) {
  if (store === 'questions') {
    const old = S.questions.get(id);
    if (old && old.kind !== 'text') for (const c of Object.values(cropsOf(old))) if (c?.url?.startsWith('blob:')) URL.revokeObjectURL(c.url);
    S.questions.set(id, await saveQuestion(unpackQuestion(rec), true));
    return;
  }
  await put(store, rec, true);
  const i = S[store].findIndex(x => x.id === id);
  if (i >= 0) {
    // The session on screen keeps its identity, so the timer and the page keep working on the same object.
    if (store === 'attempts' && S.cur?.id === id) { Object.assign(S.cur, rec); SY.curChanged = true; } else S[store][i] = rec;
  } else S[store].push(rec);
}
async function dropLocal(store, id) {
  await del(store, id, true);
  if (store === 'questions') S.questions.delete(id); else S[store] = S[store].filter(x => x.id !== id);
  if (S.cur?.id === id) S.cur = null;
}
// Compares one record with Drive's copy and leaves the journal saying what, if anything, still needs uploading.
// n counts what happened, for the log.
async function reconcile(k, r, n) {
  const { store, id, v } = localRecord(k), j = J[k] || {};
  const remoteChanged = r && r.t !== j.r;
  if (!remoteChanged) {
    if (!r && v && !j.up) J[k] = { t: j.t || Date.now(), up: 1 };          // Drive lacks it: upload
    else if (!r && !v && j.gone) delete J[k];                                 // deleted on both sides
    else if (!r && !v) delete J[k];
    return;
  }
  if (r.gone) {
    if (v && j.up && !j.gone && j.t > r.t) { J[k] = { ...j, up: 1 }; return; }   // edited here after the delete elsewhere: keep
    if (v) { await dropLocal(store, id); n.removed++; }
    J[k] = { t: r.t, r: r.t, gone: 1 };
    return;
  }
  if (j.gone && j.up && j.t > r.t) { J[k] = { ...j, r: r.t }; return; }       // deleted here after the change elsewhere: delete
  if (!v) {
    await adopt(store, id, await fetchRemote(r));
    n.pulled[store]++; n.from.add(r.dn || '');
    J[k] = { t: r.t, r: r.t };
    return;
  }
  // Both have it. A question that was never synced here is taken to be the same question (same id); anything
  // else is fetched and merged.
  if (!j.up && !j.r && store === 'questions') { J[k] = { t: r.t, r: r.t }; return; }
  const theirs = await fetchRemote(r);
  const mine = store === 'questions' ? await packQuestion(v) : v;
  // Sessions are always merged: a union loses nothing, and it repairs copies that drifted apart in the past.
  const merged = j.up || !j.r || store === 'attempts' ? mergeRecord(store, mine, j.t || 0, theirs, r.t) : theirs;
  const same = stable(merged) === stable(theirs);
  if (stable(merged) !== stable(mine) || store !== 'questions') await adopt(store, id, merged);
  if (j.up && !same) n.merged++; else if (same) n.pulled[store]++, n.from.add(r.dn || '');
  J[k] = same ? { t: r.t, r: r.t } : { t: Math.max(Date.now(), r.t + 1), r: r.t, up: 1 };
}
async function pushOne(k, n) {
  const j = J[k];
  if (!j?.up) return;
  const { store, v } = localRecord(k);
  if (j.gone ? !SY.ids.has(k) : !v) { if (J[k] === j) { delete j.up; if (!v && !j.gone) delete J[k]; } return; }
  const t = j.t;
  await driveWrite(k, t, j.gone ? '{}' : JSON.stringify(store === 'questions' ? await packQuestion(v) : v), j.gone);
  if (J[k] === j) { delete j.up; j.r = t; }   // a change made during the upload stays queued
  n.pushed[store]++;
}
// Runs fn over items four at a time, with progress in the sync status. Every so often, newly downloaded
// questions are shown, unless the person is typing.
async function pool(items, fn, label, show) {
  let next = 0, done = 0;
  if (items.length > 5) SY.bulk = true;
  const work = async () => {
    while (next < items.length) {
      await fn(items[next++]);
      if (++done % 20 === 0) saveJournal();
      if (items.length > 5) syncMsg(`${label} ${done} of ${items.length}`);
      if (show && done % 50 === 0 && SHELL.includes(S.view) && !document.activeElement?.matches('input, textarea')) render();
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, work));
}
const counts = () => ({ pulled: { questions: 0, modules: 0, attempts: 0 }, pushed: { questions: 0, modules: 0, attempts: 0 }, merged: 0, removed: 0, from: new Set() });
const describe = (c, what) => Object.entries(c).filter(([, n]) => n).map(([s, n]) => plural(n, { questions: 'question', modules: 'module', attempts: 'session' }[s])).join(', ');
function syncLog(text, err) {
  SY.log.unshift({ t: Date.now(), text, err: !!err });
  SY.log = SY.log.slice(0, 30);
  LS.set(`mb-synclog-${backend === 'server' ? 'server' : SPACE_DB}`, JSON.stringify(SY.log));
  if (S.view === 'account') render();
}
// One sync: list Drive (a listing from the last 30 s is reused for the quick uploads after an answer), reconcile
// every record Drive changed and every record changed here, then upload what is pending.
// Resolves to the number of records uploaded.
function syncNow(fresh = true) {
  if (!SY.on) return Promise.resolve(0);
  if (SY.running) { SY.again = true; SY.fresh ||= fresh; return SY.running; }
  return SY.running = (async () => {
    const n = counts();
    let moved = 0;
    try {
      if (!tokenOk() && !(await silentToken())) return 0;
      SY.err = ''; syncMsg('Syncing');
      if (fresh || !SY.remote || Date.now() - SY.listedAt > 30e3) SY.remote = await driveList();
      const remote = SY.remote;
      SY.ids = new Map([...remote].map(([k, r]) => [k, r.id]));
      // Journals written before Drive stamps were kept: a synced record's stamp equalled its own time.
      for (const j of Object.values(J)) if (j.r === undefined && !j.up && j.t) j.r = j.t;
      const keys = new Set([...remote.keys(), ...Object.keys(J), ...[...S.questions.keys()].map(id => `q-${id}`), ...S.modules.map(m => `m-${m.id}`), ...S.attempts.map(a => `a-${a.id}`)]);
      const work = [...keys].filter(k => { const r = remote.get(k), j = J[k]; return (r ? r.t !== j?.r : true) && !(j && !r && j.up); });
      for (const p of 'qma') await pool(work.filter(k => k[0] === p), k => reconcile(k, remote.get(k), n), 'Comparing:', p === 'q');
      moved = Object.values(n.pulled).reduce((a, b) => a + b, 0) + n.removed;
      if (moved) S.modules.sort((a, b) => a.createdAt - b.createdAt);
      await pool(Object.keys(J).filter(k => J[k].up), k => pushOne(k, n), 'Uploading:');
      const pushed = Object.values(n.pushed).reduce((a, b) => a + b, 0);
      if (pushed) { for (const [k, j] of Object.entries(J)) if (!j.up && j.r && !remote.has(k)) remote.set(k, { id: SY.ids.get(k), t: j.r, gone: !!j.gone }); }
      if (pushed || moved) {
        const from = [...n.from].filter(Boolean), src = from.length === 1 ? ` from your ${from[0]}` : from.length > 1 ? ' from your other devices' : '';
        const parts = [];
        if (moved - n.removed) parts.push(`Downloaded ${describe(n.pulled)}${src}`);
        if (n.merged) parts.push(`merged ${plural(n.merged, 'session')} that changed on both devices`);
        if (n.removed) parts.push(`removed ${plural(n.removed, 'record')} deleted elsewhere`);
        if (pushed) parts.push(`uploaded ${describe(n.pushed)}`);
        syncLog(parts.join('; ').replace(/^./, c => c.toUpperCase()) + '.');
      } else if (SY.wantLog) syncLog(`Checked with Google Drive: everything matches (${plural(S.questions.size, 'question')}, ${plural(S.modules.length, 'module')}, ${plural(S.attempts.length, 'session')}).`);
      SY.wantLog = false;
      SY.last = Date.now(); SY.offline = false;
      return pushed;
    } catch (err) {
      if (err.auth) return 0;
      console.error(err);
      if (err instanceof TypeError) {
        // The request never reached Google: no connection, or something on the way blocking it.
        if (!SY.offline) syncLog('Google Drive could not be reached. Will try again.', true);
        SY.offline = true;
      } else {
        SY.err = err.message;
        syncLog(`Sync stopped: ${SY.err}.`, true);
      }
      return 0;
    } finally {
      saveJournal();
      SY.running = null; SY.bulk = false; syncMsg('');
      if ((moved && SHELL.includes(S.view)) || SY.curChanged) render();
      SY.curChanged = false;
      if (SY.again) { const f = SY.fresh; SY.again = SY.fresh = false; syncNow(f); }
    }
  })();
}
// One of ok, busy, paused, err: the colour of the dot by the account's picture.
function syncState() {
  if (SY.err) return 'err';
  if (SY.offline || !tokenOk()) return 'paused';
  return SY.msg || !SY.last ? 'busy' : 'ok';
}
function syncStatus() {
  if (SY.err) return `Sync stopped: ${SY.err}. Click to try again`;
  if (SY.offline) return 'Google Drive can’t be reached right now. Trying again every 2 minutes; click to try now';
  if (!tokenOk()) return 'Sync paused. Click to resume';
  return SY.msg || (SY.last ? 'Synced with Google Drive' : 'Connecting to Google Drive');
}
function syncMsg(m) {
  SY.msg = m;
  for (const el of document.querySelectorAll('.sync-text')) el.textContent = syncStatus();
  for (const el of document.querySelectorAll('.dot')) el.className = `dot ${syncState()}`;
}
const firstName = u => u.first || (u.name || u.email || '').split(/[\s@]/)[0];
function avatar(u, big) {
  const initial = esc((firstName(u)[0] || '?').toUpperCase());
  return `<span class="avatar ${big ? 'big' : ''}">${u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}<b>${initial}</b></span>`;
}
const PERSON = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="7" r="3.2"/><path d="M3.8 17c.9-3.2 3.3-4.8 6.2-4.8s5.3 1.6 6.2 4.8"/></svg>';
// The account button at the top of the sidebar, and in the top bar on phones.
function accountChip() {
  if (!DRIVE_OK) return '';
  const here = S.view === 'account' ? 'aria-current="page"' : '';
  if (!SY.user) return `<button class="acct" data-act="go" data-v="account" ${here}><span class="avatar empty">${PERSON}</span><span class="acct-t"><b>Sign in</b><small>Keep your progress everywhere</small></span></button>`;
  return `<button class="acct" data-act="go" data-v="account" ${here} title="${esc(SY.user.email)}"><span class="avatar-wrap">${avatar(SY.user)}<i class="dot ${syncState()}"></i></span><span class="acct-t"><b>${esc(firstName(SY.user))}</b><small class="sync-text">${esc(syncStatus())}</small></span></button>`;
}
function ago(t) {
  const s = (Date.now() - t) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : shortDate(t);
}
const MB = b => b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
function viewAccount() {
  if (!DRIVE_OK) return `<h1 class="title">Account</h1><p class="lede">Signing in isn’t available here. Open the app at <a href="https://iamraging123.github.io/module-builder/" target="_blank" rel="noopener">iamraging123.github.io/module-builder</a> to sign in.</p>`;
  const u = SY.user, sessions = S.attempts.filter(a => a.finishedAt).length;
  if (!u) return `<h1 class="title">Your account</h1>
    <p class="lede">Sign in with Google to keep your progress in your own Google Drive and pick it up on any computer.</p>
    <ul class="points"><li>Each Google account gets its own space, so people sharing a computer don’t see each other’s progress.</li>
      <li>Module Builder only sees the files it makes in your Drive, in a hidden app folder. Nothing goes to anyone else.</li>
      <li>Without an account, your progress stays in this browser.</li></ul>
    <div class="row"><button class="btn" data-act="drive-on">Sign in with Google</button></div>
    <p class="fine">The first time, Google may say it hasn’t verified this app. Press <b>Advanced</b>, then <b>Go to ModuleBuilder</b>. <a href="privacy.html" target="_blank" rel="noopener">Privacy and terms</a></p>`;
  const drive = SY.usage?.files ? ` Your Google Drive holds ${plural(SY.usage.files, 'file')}, ${MB(SY.usage.bytes)}.` : '';
  return `<div class="acct-head">${avatar(u, true)}<div><h1 class="title">${esc(u.name || firstName(u))}</h1><p class="fine">${esc(u.email)}</p></div></div>
    <section class="block"><h2>Sync</h2>
      <p class="sync-status"><i class="dot ${syncState()}"></i><span class="sync-text">${esc(syncStatus())}</span></p>
      <p class="fine">${SY.last ? `Last synced ${ago(SY.last)}. ` : ''}${pendingCount() ? `${plural(pendingCount(), 'change')} waiting to upload. ` : ''}${drive} This is your ${DEVICE_NAME}. Changes go to your Drive about ten seconds after you make them, and sign in with this same Google account on your other computers to see them there.</p>
      <div class="row"><button class="btn ghost" data-act="drive-now">Sync now</button></div>
      ${SY.log.length ? `<ul class="synclog">${SY.log.slice(0, 12).map(e => `<li class="${e.err ? 'err' : ''}"><time>${esc(ago(e.t))}</time>${esc(e.text)}</li>`).join('')}</ul>` : ''}</section>
    <section class="block"><h2>On this ${backend === 'server' ? 'computer' : 'browser'}</h2>
      <p>${plural(S.questions.size, 'question')}, ${plural(S.modules.length, 'module')} and ${plural(sessions, 'finished session')}${backend === 'server' ? ', in the data folder next to this app' : ''}.</p>${backupControls()}</section>
    <section class="block"><h2>Sign out</h2>
      <p>${backend === 'server' ? 'Signing out stops syncing. Everything stays in the data folder and in your Google Drive.' : 'On a shared computer, sign out when you’re done and remove your progress from this browser. It stays in your Google Drive.'}</p>
      <div class="row"><button class="btn ghost" data-act="drive-off">Sign out</button><button class="link danger" data-act="drive-wipe">Delete my data</button></div></section>`;
}
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('on'), 2600);
}
// Called when a session ends: send it to Drive now rather than in a few seconds, and say so.
async function afterSession() {
  if (!SY.on) return;
  await SY.running;
  if (await syncNow(false)) toast('Saved to Google Drive');
}

// ----- signing in and out -----
async function signIn() {
  try { await getToken(true); }
  catch (err) { S.notice = `Signing in with Google did not finish: ${err.message}.`; S.noticeErr = true; return render(); }
  let me;
  try { me = await (await gfetch('/oauth2/v3/userinfo')).json(); }
  catch (err) { SY.token = ''; S.notice = `Your Google account could not be read (${err.message}). Try again.`; S.noticeErr = true; return render(); }
  const id = me.sub, user = { name: me.name || '', first: me.given_name || '', email: me.email || '', photo: me.picture || '' };
  const all = accounts();
  if (backend === 'browser') {
    const known = all[id], guest = SPACE_DB;
    let choice = 'keep';
    if (S.questions.size || S.attempts.length) {
      const done = S.attempts.filter(a => a.finishedAt).length;
      choice = await choose(`This browser has ${plural(S.questions.size, 'question')} and ${plural(done, 'finished session')} from before you signed in. Add them to ${user.email || 'your account'}? If you keep them separate, they come back when you sign out.`, [['add', 'Add them to my account'], ['keep', 'Keep them separate']]);
      if (!choice) { SY.token = ''; return; }
    }
    if (choice === 'add' && !known) {
      // The guest space simply becomes the account's, sync history and all, and a new empty guest space starts.
      all[id] = { db: guest };
      LS.set('mb-guest-db', `module-builder-guest-${uid()}`);
    } else {
      all[id] = known || { db: `module-builder-u-${id}` };
      const carry = choice === 'add' ? { questions: [...S.questions.values()], modules: S.modules, attempts: S.attempts } : null;
      S.busy = 'Opening your account'; render();
      await openSpace(all[id].db);
      if (carry) {
        // This account already had a space here: copy the guest’s records into it, then empty the guest space.
        for (const q of carry.questions) S.questions.set(q.id, await saveQuestion(q));
        // A module both spaces have, such as a question set imported in each, is kept once.
        const same = new Map();
        for (const m of carry.modules) {
          const twin = S.modules.find(x => x.id !== m.id && x.name === m.name && x.qids.join() === m.qids.join());
          if (twin) same.set(m.id, twin.id);
        }
        carry.modules = carry.modules.filter(m => !same.has(m.id));
        carry.attempts = carry.attempts.map(a => same.has(a.moduleId) ? { ...a, moduleId: same.get(a.moduleId) } : a);
        for (const store of ['modules', 'attempts']) for (const v of carry[store]) {
          await put(store, v);
          const i = S[store].findIndex(x => x.id === v.id);
          if (i >= 0) S[store][i] = v; else S[store].push(v);
        }
        S.modules.sort((a, b) => a.createdAt - b.createdAt);
        await dropDb(guest); LS.set(jKey(guest), null);
        LS.set('mb-guest-db', `module-builder-guest-${uid()}`);
      }
      S.busy = '';
    }
  } else {
    all[id] = {};
  }
  Object.assign(all[id], user);
  saveAccounts(all);
  LS.set('mb-active', id);
  SY.user = { id, ...user }; SY.on = true; SY.err = ''; SY.last = 0; SY.remote = null;
  setToken(SY.token, Math.round((SY.exp - Date.now()) / 1000));
  loadLog();
  S.notice = 'Signed in. Your progress now syncs with your Google Drive.'; S.noticeErr = false;
  render();
  syncNow(true);
}
// Signing out on a shared computer should leave nothing behind, so removing this browser's copy is the default.
async function signOut() {
  const u = SY.user, local = backend === 'browser';
  if (tokenOk() && pendingCount()) {
    S.busy = 'Saving your last changes to Google Drive'; render();
    await SY.running; await syncNow(false);
    S.busy = ''; render();
  }
  const left = pendingCount();
  const unsaved = left ? ` ${plural(left, 'change')} ${left === 1 ? 'hasn’t' : 'haven’t'} reached your Google Drive yet${tokenOk() ? '' : ' (press Sync now first)'}, and removing would lose ${left === 1 ? 'it' : 'them'}.` : '';
  const choice = local
    ? await choose(`Sign out of ${u.email}? On a shared computer, remove your progress from this browser so the next person can’t see it. It stays in your Google Drive.${unsaved}`, [['remove', 'Remove from this browser', left ? 'danger' : ''], ['keep', 'Keep a copy here']])
    : (await ask(`Sign out of ${u.email}? Your progress stays in the data folder and in your Google Drive, but stops syncing.`, 'Sign out')) && 'keep';
  if (!choice) return;
  await leaveAccount(choice === 'remove');
  S.notice = choice === 'remove' ? 'Signed out, and your progress was removed from this browser.' : 'Signed out.'; S.noticeErr = false;
  render();
}
async function leaveAccount(remove) {
  const u = SY.user, all = accounts();
  clearTimeout(SY.timer); SY.timer = 0;
  await SY.running;
  LS.set(tokenKey(), null);
  Object.assign(SY, { on: false, user: null, token: '', exp: 0, ids: new Map(), remote: null, usage: null, err: '', msg: '', last: 0, log: [] });
  LS.set('mb-active', null);
  if (backend === 'browser') {
    if (remove && all[u.id]) { await closeSpace(); await dropDb(all[u.id].db); LS.set(jKey(all[u.id].db), null); delete all[u.id]; saveAccounts(all); }
    await openSpace(guestDb());
  } else {
    J = {}; saveJournal();
  }
}
// Deletes the account's copy in Google Drive and, in the browser, this browser's copy too.
async function deleteAccountData() {
  const local = backend === 'browser';
  if (!await ask(`Delete your Module Builder data from Google Drive${local ? ' and from this browser' : ''}? This can’t be undone. Export a backup first if you want a copy.${local ? '' : ' The data folder on this computer is kept.'} Other computers that are still signed in would upload their copy again, so sign out there first.`, 'Delete my data', true)) return;
  try {
    if (!tokenOk()) await getToken(false);
    clearTimeout(SY.timer); SY.timer = 0;
    await SY.running;
    const files = [...(await driveList()).values()];
    S.busy = 'Deleting your data from Google Drive'; render();
    await pool(files, f => gfetch(`/drive/v3/files/${f.id}`, { method: 'DELETE' }).catch(err => { if (!/404/.test(err.message)) throw err; }), 'Deleting:');
    await leaveAccount(local);
    S.notice = `Your data was deleted from Google Drive${local ? ' and this browser' : ''}, and you are signed out.`; S.noticeErr = false;
  } catch (err) {
    S.notice = `Could not delete everything from Google Drive (${err.message}). Try again.`; S.noticeErr = true;
  }
  S.busy = ''; render();
}
// Asking for a new token opens a window, so it waits for a click rather than popping up by itself.
async function resumeSync() {
  try { await getToken(false); }
  catch (err) { SY.err = err.message; syncMsg(''); return; }
  syncNow(true);
}
// At boot: which space to open, and whether an account is signed in.
function startAccounts() {
  if (!DRIVE_OK) return;
  // Before accounts had their own spaces (October 2026), one journal served the single browser space, and the
  // sign-in was a flag. That browser space is the guest space now; signing in offers to add it to the account.
  const old = LS.get('mb-sync-browser');
  if (old != null) { LS.set('mb-sync-module-builder-browser', old); LS.set('mb-sync-browser', null); }
  for (const k of ['mb-drive', 'mb-drive-email']) LS.set(k, null);
  const id = LS.get('mb-active'), acc = id && accounts()[id];
  if (!acc) { LS.set('mb-active', null); return; }
  SY.user = { id, ...acc }; SY.on = true;
  if (backend === 'browser') SPACE_DB = acc.db;
  loadToken();
  loadGis().catch(() => {});
}
// Every two minutes: renew the sign-in quietly before it runs out, and check Drive for changes from elsewhere.
setInterval(async () => {
  if (!SY.on || document.hidden) return;
  if ((!SY.token || SY.exp - Date.now() < 10 * 60e3) && Date.now() - SY.silentAt > 5 * 60e3) await silentToken();
  if (tokenOk()) syncNow(true);
}, 120e3);
document.addEventListener('visibilitychange', () => {
  if (!SY.on) return;
  // Leaving the tab sends what's waiting, with uploads allowed to finish after it; coming back fetches what changed elsewhere.
  SY.hiding = document.hidden;
  if (document.hidden) { if (tokenOk() && pendingCount()) syncNow(false); }
  else syncNow(true);
});
addEventListener('pagehide', () => { SY.hiding = true; if (SY.on && tokenOk() && pendingCount()) syncNow(false); });
addEventListener('online', () => { if (SY.on) syncNow(true); });
addEventListener('beforeunload', e => { if (SY.bulk) { e.preventDefault(); e.returnValue = ''; } });
// When the sign-in has run out and could not be renewed quietly, a click on a page outside a session opens the
// Google window (browsers only allow it from a click), at most once every five minutes.
document.addEventListener('click', e => {
  if (!SY.on || tokenOk() || Date.now() - SY.autoAt < 5 * 60e3 || !SHELL.includes(S.view) || e.target.closest('[data-act^="drive-"]')) return;
  SY.autoAt = Date.now(); resumeSync();
}, true);

// ---------- one-time migration ----------
// The first version kept everything in this browser's IndexedDB. Move it into the on-disk database.
async function migrateBrowserStore() {
  const NAME = 'sat-module-builder';
  if (!indexedDB.databases || !(await indexedDB.databases()).some(d => d.name === NAME)) return;
  const idb = await new Promise((res, rej) => { const r = indexedDB.open(NAME); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = store => new Promise((res, rej) => {
    if (!idb.objectStoreNames.contains(store)) return res([]);
    const r = idb.transaction(store).objectStore(store).getAll();
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  try {
    const qs = (await all('questions')).filter(q => !S.questions.has(q.id) && q.stem && q.stem.blob);
    for (const [i, q] of qs.entries()) {
      S.busy = `Moving saved questions into the database — ${i + 1} of ${qs.length}`; render();
      S.questions.set(q.id, await saveQuestion(q));
    }
    for (const [store, list] of [['modules', S.modules], ['attempts', S.attempts]]) {
      for (const v of await all(store)) if (!list.some(x => x.id === v.id)) { await api('PUT', `/api/${store}/${v.id}`, v); list.push(v); }
    }
    idb.close();
    indexedDB.deleteDatabase(NAME);
    if (qs.length) S.notice = `${plural(qs.length, 'question')} moved from this browser into the database.`;
  } catch (err) {
    console.error(err);
    idb.close();
  }
  S.busy = ''; render();
}

// ---------- boot ----------
(async () => {
  render();
  let st = null;
  try {
    // Only a copy running on this computer has the local server to ask.
    st = LOCAL ? await api('GET', '/api/state') : null;
  } catch (err) {
    if (LOCAL) { console.error(err); S.offline = true; }
  }
  if (!st && !S.offline) {
    backend = 'browser';
    SPACE_DB = guestDb();
    // Ask the browser not to clear this site's storage when space runs low.
    navigator.storage?.persist?.().catch(() => {});
  }
  S.blend = LS.get('mb-blend') === '1'; applyBlend();
  if (!S.offline) {
    startAccounts();   // may switch to the signed-in account's space
    S.test = LS.get('mb-test') || '';
    if (backend === 'browser') st = await readSpace();
    applyState(st);
    loadJournal();
    noteDiskEdits();
  }
  if (S.questions.size) S.view = 'practice';
  render();
  if (SY.on) syncNow(true);
  if (backend === 'server' && !S.offline) await migrateBrowserStore();
  // Dev hook: index.html?load=a.pdf,b.pdf imports files served next to the page.
  const load = new URLSearchParams(location.search).get('load');
  if (load) {
    const files = [];
    for (const u of load.split(',')) files.push(new File([await (await fetch(u)).blob()], u.split('/').pop()));
    await handleFiles(files);
  }
})();
