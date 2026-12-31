/* tg-copy mini app — static page, talks to the GitHub API with a token the user pastes once.
   No secret is ever served: the token lives in this browser's localStorage only. */

'use strict';

/* ---------- config ---------- */
var LS = 'tgcopy.cfg.v1';
var DEFAULT_CFG = {
  api: 'https://api.github.com',
  repo: 'helhariry3-bot/tg-copy',
  path: 'queue.json',
  branch: 'main',
  token: '',
  previewWorker: '',
  previewPath: 'preview.json'
};

var cfg = loadCfg();
var DRAFT_LS = 'tgcopy.draft.v1';
function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT_LS) || '{}') || {}; } catch (e) { return {}; } }

var state = {
  draft: loadDraft(),
  view: 'telegram',
  tab: 'telegram',
  data: null,      // queue document as stored
  sha: null,       // blob sha for writes
  missing: false,  // queue file does not exist yet
  loading: false,
  error: null,     // {kind, text}
  detailId: null,
  qFilter: 'all', qLimit: 40,   // فلتر الطابور: كله ولا الفاشل/المحجوب بس
  types: { telegram: ['video'], web: [] },
  repoDests: [],   // وجهات البوت زي ما هي في الريبو (destinations.json)
  pvKey: null,        // الشاشة اللي المعاينة جت منها (telegram/web) — عشان النوع والوجهة ما يضيعوش
  pvDetail: null      // فهرس لينك في شاشة «تفاصيل» جوه المعاينة (null = قايمة المعاينة)
};
// آخر تاب كان فيه — لازم بعد تعريف state
try {
  var _lastTab = localStorage.getItem('tgcopy.tab');
  if (_lastTab && ['telegram', 'sites', 'queue', 'search', 'filters', 'ledger'].indexOf(_lastTab) > -1) {
    state.view = _lastTab; state.tab = _lastTab;
  }
} catch (e) { }

function loadCfg() {
  try {
    var raw = localStorage.getItem(LS);
    if (!raw) return Object.assign({}, DEFAULT_CFG);
    return Object.assign({}, DEFAULT_CFG, JSON.parse(raw));
  } catch (e) { return Object.assign({}, DEFAULT_CFG); }
}
function saveCfg() { localStorage.setItem(LS, JSON.stringify(cfg)); }
function configured() { return !!(cfg.token && cfg.repo && cfg.path); }

/* ---------- helpers ---------- */
function q(s, r) { return (r || document).querySelector(s); }
function qa(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
// قيمة جوّه onclick: السلسلة بتعدّي HTML (بيفكّ الكيانات) وبعدها JS، فلازم الاقتباس
// يتهرب بشرطة مائلة — من غيرها قيمة فيها ' تكسر السلسلة وتنفّذ كود، والتوكن في
// localStorage على نفس الصفحة.
function jsq(v) {
  return esc(String(v == null ? '' : v)).replace(/\\/g, '\\\\').replace(/&#39;/g, "\\'");
}
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function num(v) { return isNum(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : null); }

var UNKNOWN = 'مش متسجل';
function fmtSize(b) {
  if (typeof b === 'string' && b.trim() && !isFinite(+b)) return b.trim();
  var n = num(b);
  if (n == null || n <= 0) return 'الحجم مش معروف';
  var mb = n / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' جيجا';
  if (mb >= 1) return mb.toFixed(1) + ' ميجا';
  return Math.max(1, Math.round(n / 1024)) + ' كيلو';
}
var STATE_AR = {
  queued: 'مستني', running: 'بينزل', downloading: 'بينزل',
  done: 'اترفع', uploaded: 'اترفع', failed: 'فشل', blocked: 'محجوب'
};
/* الوجهة اللي الحساب بيبني عليها — أي «اترفع» على غيرها بيتقال صريح */
var PUBLISH_TARGET = '-1006013300556';
function noMedia(l) {
  var e = String((l && l.error) || '');
  return e.indexOf('مش فيها ملف أو فيديو') > -1 || e.indexOf('مفيش ميديا') > -1;
}
function mediaOf(l) {
  var m = String((l && l.media) || '').toLowerCase();
  if (m) return m;
  var pv = SRC_NAMES.media[String((l && l.url) || '')];
  if (pv) return pv;
  var ty = String((l && l.type) || '').toLowerCase();
  if (ty === 'images' || ty === 'image') return 'photo';
  if (ty === 'doc') return 'document';
  if (['video', 'photo', 'document', 'audio'].indexOf(ty) > -1) return ty;
  return '';
}
function mediaLabel(l) {
  var m = mediaOf(l);
  return m === 'video' ? 'فيديو' : m === 'photo' ? 'صور' : m === 'document' ? 'ملف' : m === 'audio' ? 'صوت' : '';
}

function stateLabel(l) {
  var a = stateAr(l && l.state);
  var d = String((l && l.destination) || '');
  if (noMedia(l) && (a === 'فشل' || a === 'محجوب')) return 'مفيهوش حاجة تتنقل';
  if (a === 'اترفع' && d && d !== PUBLISH_TARGET) return 'اترفع في ' + destName(d);
  return a;
}

function stateAr(s) { return STATE_AR[String(s || '').toLowerCase()] || (s ? String(s) : UNKNOWN); }
function stateClass(s) {
  var a = stateAr(s);
  if (a === 'بينزل') return 'dl';
  if (a === 'اترفع') return 'up';
  if (a === 'فشل') return 'fail';
  if (a === 'محجوب') return 'skip';
  return 'wait';
}
function typeIcon(t) {
  if (t === 'photo') t = 'images';
  if (t === 'document') t = 'doc';
  if (t === 'audio') return '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>';
  if (t === 'doc') return '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z"/><path d="M14 3v5h5"/></svg>';
  if (t === 'images') return '<svg viewBox="0 0 24 24"><rect x="7" y="3" width="14" height="12" rx="2.5"/><circle cx="11.5" cy="7.5" r="1.4"/><path d="M8 13l3.5-3.5 3 3 2-1.5 3 2.5"/><path d="M17 18.5A3.5 3.5 0 0113.5 21H6a3 3 0 01-3-3v-7.5A3.5 3.5 0 016.5 7"/></svg>';
  if (t === 'image') return '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 4 4 3-2 4 3"/></svg>';
  return '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3V9z"/></svg>';
}
function typeLabel(t) {
  var m = { video: 'فيديو', audio: 'صوت', doc: 'PDF', images: 'صور', image: 'صور', photo: 'صور', document: 'ملفات وPDF', text: 'نص' };
  return m[t] || '—';
}

/* مفاتيح أنواع المصادر لازم تطابق اللي channel_scan.py بيعدّه بالظبط:
   video · photo · document · text · other. الشاشة في مسار اللينكات بتستخدم
   images/doc، فبنترجم هنا. من غير الترجم دي «صور» بترجع صفر لأن السكانر
   بيعدّها photo ومش بيلاقي images. */
function normSrcType(t) {
  var m = { video: 'video', videos: 'video', 'فيديو': 'video',
            images: 'photo', image: 'photo', photo: 'photo', photos: 'photo', img: 'photo', 'صور': 'photo', 'صورة': 'photo',
            doc: 'document', document: 'document', documents: 'document', pdf: 'document', 'ملفات': 'document',
            audio: 'document', 'صوت': 'document',
            text: 'text', 'نص': 'text', other: 'other' };
  return m[String(t || '').trim().toLowerCase()] || 'video';
}
function srcTypeLabel(t) {
  var m = { video: 'فيديو', photo: 'صور', document: 'ملفات وPDF', text: 'نص', other: 'تاني' };
  return m[normSrcType(t)] || '—';
}

/* اسم مختصر للسطر: رقم البوست لو تليجرام، وإلا اسم الموقع */
/* بصمة اللينك زي السيرفر بالظبط (queue_cli.url_key) — عشان التحذير يطابق اللي هيحصل فعلًا */
function urlKeyOf(u) {
  var s = String(u || '').trim();
  var m = s.match(/t\.me\/c\/(\d+)\/(\d+)/);
  if (m) return 'tg:' + m[1] + ':' + m[2];
  m = s.match(/tiktok\.com\/@[^\/]+\/video\/(\d+)/);
  if (m) return 'tt:' + m[1];
  return 'url:' + s.split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
}
/* نفس اللينك مكتوب بشكلين — بـhttps:// ومن غيرها، أو بـwww. — لازم يتطابق.
   السيرفر بيخزّن اللينك زي ما المستخدم كتبه، فالمقارنة الخام على نص اللينك
   كانت بتخلّي نفس البوست يتضاف مرتين، وبتخلّي اللي اترفع يتقال عليه «مش مسجّل». */
function normUrlKey(u) {
  var k = String(u == null ? '' : u).trim().split('?')[0].split('#')[0].replace(/\/+$/, '').toLowerCase();
  return k.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');
}
function sameUrl(a, b) {
  if (!a || !b) return false;
  if (urlKeyOf(a) === urlKeyOf(b)) return true;
  return normUrlKey(a) === normUrlKey(b);
}

function rowLabel(u) {
  var s = String(u || '');
  var m = s.match(/t\.me\/(?:c\/)?[^\/]+\/(\d+)/);
  if (m) return '#' + m[1];
  return shortUrl(s);
}
function shortUrl(u) {
  try {
    var x = new URL(u);
    var p = x.pathname.replace(/\/+$/, '');
    return (x.host + p).replace(/^www\./, '');
  } catch (e) { return String(u || ''); }
}
function hostOf(u) {
  try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; }
}
function sourceOf(u) {
  var h = hostOf(u).toLowerCase();
  return (h === 't.me' || h === 'telegram.me' || h === 'telegram.dog') ? 'telegram' : 'web';
}

/* ---------- تحليل اللينك: بوست ولا قناة ولا دعوة ----------
   البوست بيتعمل مرة واحدة. القناة بتتسجل مصدر ثابت ينسخ من ورا لقدام.
   التحليل هنا محلي (من غير سيرفر) عشان الصفحة تقول السبب فورًا قبل أي طلب. */
var TG_HOST_RE = /(^|\.)(t\.me|telegram\.me|telegram\.dog|telegram\.space)$/i;
var TG_NAME_RE = /^[A-Za-z0-9_]{4,32}$/;
var TG_RESERVED = ['addstickers', 'share', 'proxy', 'socks', 'addemoji', 'contact', 'setlanguage', 'login', 'confirmphone', 'bg', 'invoice', 'giftcode', 'boost', 'nft'];

function parseLink(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return { kind: 'empty' };
  if (s.charAt(0) === '@' && TG_NAME_RE.test(s.slice(1))) {
    return { kind: 'channel', handle: '@' + s.slice(1), url: 'https://t.me/' + s.slice(1), label: 't.me/' + s.slice(1) };
  }
  var looksUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/|$)/i.test(s);
  if (!looksUrl) return { kind: 'invalid', reason: 'ده مش لينك — لازم يبدأ بـ https:// أو يكون t.me/…' };
  var u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : 'https://' + s); }
  catch (e) { return { kind: 'invalid', reason: 'ده مش لينك' }; }
  var host = String(u.hostname || '').toLowerCase();
  if (!TG_HOST_RE.test(host)) return { kind: 'web', url: u.href, label: shortUrl(s) };
  var seg = u.pathname.split('/').filter(Boolean);
  if (!seg.length) return { kind: 'invalid', reason: 'لينك تليجرام من غير اسم قناة' };
  var first = seg[0].toLowerCase();
  if (first.charAt(0) === '+' || first === 'joinchat') {
    var invHash = (first === 'joinchat') ? String(seg[1] || '') : String(seg[0] || '').slice(1);
    if (!/^[A-Za-z0-9_-]{8,}$/.test(invHash)) {
      return { kind: 'invalid', label: 't.me/' + seg[0], reason: 'لينك دعوة ناقص — لازم t.me/+هاش (٨ حروف على الأقل)' };
    }
    return {
      kind: 'channel', invite: true, url: 'https://t.me/+' + invHash, label: 't.me/+' + invHash,
      reason: 'لينك دعوة — بيتسجل كمصدر عادي، بشرط إن حساب تليجرام اللي في الأسرار يكون عضو في القناة'
    };
  }
  if (first === 's' && seg[1] && TG_NAME_RE.test(seg[1])) {
    return { kind: 'channel', handle: '@' + seg[1], url: 'https://t.me/' + seg[1], label: 't.me/' + seg[1], web: true };
  }
  if (first === 'c') {
    if (seg[1] && /^\d+$/.test(seg[1]) && seg[2] && /^\d+$/.test(seg[2])) {
      return { kind: 'post', chat: '-100' + seg[1], post: +seg[2], label: 't.me/c/' + seg[1] + '/' + seg[2] };
    }
    if (seg[1] && /^\d+$/.test(seg[1])) return { kind: 'channel', chat: '-100' + seg[1], label: 't.me/c/' + seg[1] };
    return { kind: 'invalid', label: 't.me/c/…', reason: 'لينك داخلي ناقص — لازم t.me/c/رقم القناة/رقم البوست للبوست، أو t.me/c/رقم القناة للقناة' };
  }
  if (TG_RESERVED.indexOf(first) >= 0) {
    return { kind: 'invalid', label: 't.me/' + seg[0], reason: 'ده لينك إعداد جوه تليجرام مش لينك قناة أو بوست' };
  }
  if (seg[1] && /^\d+$/.test(seg[1])) {
    return { kind: 'post', handle: '@' + seg[0], post: +seg[1], label: 't.me/' + seg[0] + '/' + seg[1] };
  }
  if (TG_NAME_RE.test(seg[0])) {
    return { kind: 'channel', handle: '@' + seg[0], url: 'https://t.me/' + seg[0], label: 't.me/' + seg[0] };
  }
  return { kind: 'invalid', label: 't.me/…', reason: 'اسم القناة في اللينك مش مقروء — لازم حروف إنجليزي وأرقام و _ (من ٤ لـ٣٢)' };
}

function linkKindText(p) {
  if (p.kind === 'post') return 'بوست';
  if (p.kind === 'channel') return 'قناة';
  if (p.kind === 'web') return 'موقع';
  if (p.kind === 'invite') return 'مرفوض';
  return 'مرفوض';
}
function linkKindClass(p) {
  if (p.kind === 'post') return 'up';
  if (p.kind === 'channel') return 'dl';
  if (p.kind === 'web') return 'wait';
  return 'bad';
}
function parsedLines() {
  return draftLines().map(function (u) { var p = parseLink(u); p.raw = u; return p; });
}

function b64encode(str) {
  var bytes = new TextEncoder().encode(str), bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function b64decode(b64) {
  var bin = atob(String(b64).replace(/\s/g, ''));
  var bytes = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/* ---------- GitHub API ---------- */
/* فوق ١ ميجا الـcontents API بيرجّع content فاضي — بنجيبه من الـblob */
async function fillBlob(body) {
  if (!body || body.content || !body.sha || body.encoding !== 'none') return body;
  var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/git/blobs/' + body.sha, { headers: ghHeaders(), cache: 'no-store' });
  var b = await r.json().catch(function () { return null; });
  if (!r.ok || !b) throw ghError(r, b);
  body.content = b.content;
  return body;
}
function ghHeaders() {
  return {
    'Authorization': 'Bearer ' + cfg.token,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}
function ghError(r, body) {
  var msg = (body && (body.message || body.error)) || ('HTTP ' + r.status);
  if (r.status === 401) return { kind: 'auth', text: 'التوكن مرفوض من جيت هاب. اعمله جديد وحطه تاني.' };
  if (r.status === 403) return { kind: 'perm', text: 'التوكن مالوش صلاحية على الريبو (' + msg + ').' };
  if (r.status === 404) return { kind: 'missing', text: 'الريبو أو الملف مش موجود (' + cfg.repo + ' / ' + cfg.path + ').' };
  if (r.status === 409) return { kind: 'conflict', text: 'الملف اتغيّر في نفس اللحظة. جرّب تاني.' };
  return { kind: 'http', text: msg };
}

function emptyQueue() {
  return { updated_at: 0, seq: 0, jobs: [] };
}

/* جيت هاب بيرجّع 404 للاتنين: الملف مش موجود، أو التوكن مش شايف الريبو أصلاً.
   فلو القراءة رجّعت 404 بنسأل على الريبو نفسه قبل ما نقول "الاتصال شغال". */
async function repoVisible() {
  var r, body;
  try {
    r = await fetch(cfg.api + '/repos/' + cfg.repo, { headers: ghHeaders(), cache: 'no-store' });
  } catch (e) {
    return { ok: false, error: { kind: 'net', text: 'مش قادر أوصل لجيت هاب. اتأكد من النت وجرّب تاني.' } };
  }
  if (r.ok) return { ok: true };
  body = await r.json().catch(function () { return null; });
  if (r.status === 404) return { ok: false, error: { kind: 'norepo', text: 'التوكن مش شايف الريبو ' + cfg.repo + '. اتأكد إنه من الحساب اللي عليه الريبو، وإنه عامل عليه صلاحية Contents (لو التوكن fine-grained لازم تختار الريبو بالاسم).' } };
  return { ok: false, error: ghError(r, body) };
}

/* 304 = الملف ما اتغيرش: ما بيتحسبش من حد الطلبات ولا بيتنزل تاني */
var ETAG = {};
async function ghCached(url) {
  var h = ghHeaders(), c = ETAG[url];
  if (c && c.auth === cfg.token) h['If-None-Match'] = c.etag;
  var r = await fetch(url, { headers: h, cache: 'no-store' });
  if (r.status === 304 && c) return { ok: true, status: 200, json: async function () { return Object.assign({}, c.body); } };
  if (!r.ok) return r;
  var body = await fillBlob(await r.json()), tag = r.headers.get('ETag');
  if (tag) ETAG[url] = { etag: tag, body: body, auth: cfg.token };
  return { ok: true, status: r.status, json: async function () { return Object.assign({}, body); } };
}

async function readQueue() {
  var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + cfg.path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(cfg.branch);
  var r = await ghCached(url);
  if (r.status === 404) {
    var repo = await repoVisible();
    if (!repo.ok) throw repo.error;
    state.sha = null; state.missing = true; return emptyQueue();
  }
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  body = await fillBlob(body);
  if (!body || !body.content) throw { kind: 'shape', text: 'الملف موجود بس مش مقروء كملف JSON.' };
  state.sha = body.sha;
  state.missing = false;
  var text = b64decode(body.content);
  var json;
  try { json = JSON.parse(text); }
  catch (e) { throw { kind: 'json', text: 'الملف ' + cfg.path + ' مش JSON صالح. مش هكتب عليه.' }; }
  return normalizeQueue(json);
}

/* ---------- الفلاتر (filters.json) ---------- */
var FILTERS_PATH = 'filters.json';
var FILTERS = { loaded: false, busy: false, data: null, err: null, missing: false };

var DEST_NAMES = {
  '-1006013300556': 'قناة النشر',
  '-1005999085355': 'My_Fav',
  '-1005678284638': 'أرشيف النسخ',
  '-1006087976536': 'طلبات النسخ'
};
function destOverrides() {
  try { return JSON.parse(localStorage.getItem('tgcopy.destnames') || '{}') || {}; } catch (e) { return {}; }
}
/* أسماء الوجهات الصح محفوظة في الريبو (dest-aliases.json) — مش على الجهاز بس،
   فأي جهاز بيفتح الصفحة بيشوف الاسم الصح. */
var ALIAS = { data: null, sha: null, loaded: false, busy: false };
async function loadAliases(force) {
  if (!configured()) { ALIAS.loaded = true; return; }
  if (ALIAS.busy || (ALIAS.loaded && !force)) return;
  ALIAS.busy = true;
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/dest-aliases.json?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now(), { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404) { ALIAS.data = {}; ALIAS.sha = null; }
    else {
      var body = await r.json();
      body = await fillBlob(body);
      ALIAS.data = JSON.parse(b64decode(body.content)) || {};
      ALIAS.sha = body.sha || null;
    }
    Object.keys(ALIAS.data || {}).forEach(function (k) { DEST_NAMES[String(k)] = ALIAS.data[k]; });
  } catch (e) { /* مش حرج */ }
  ALIAS.busy = false; ALIAS.loaded = true;
}
async function saveAlias(id, name) {
  if (!configured()) return;
  await loadAliases(false);
  var doc = (ALIAS.data && typeof ALIAS.data === 'object') ? ALIAS.data : {};
  doc[String(id)] = name;
  var payload = { message: 'aliases: ' + id + ' = ' + name, content: b64encode(JSON.stringify(doc, null, 2)), branch: cfg.branch };
  if (ALIAS.sha) payload.sha = ALIAS.sha;
  var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/dest-aliases.json', {
    method: 'PUT',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
    body: JSON.stringify(payload)
  });
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  ALIAS.data = doc;
  ALIAS.sha = body && body.content ? body.content.sha : ALIAS.sha;
}
function destName(t) {
  var k = String(t || '');
  var ov = destOverrides();
  return ov[k] || DEST_NAMES[k] || k || '؟';
}
async function renameDest(id) {
  if (!id) return;
  var cur = destName(id);
  var n = window.prompt('اسم الوجهة الصح زي ما هو في تليجرام:', cur);
  if (n == null) return;
  n = String(n).trim();
  if (!n || n === cur) return;
  var m = destOverrides();
  m[String(id)] = n;
  try { localStorage.setItem('tgcopy.destnames', JSON.stringify(m)); } catch (e) { }
  DEST_NAMES[String(id)] = n;
  renderCompose(); try { renderFixedSources(); } catch (e) { }
  if (!configured()) { toast('اسم الوجهة بقى: ' + n); return; }
  busy(true);
  try {
    await saveAlias(id, n);
    toast('اسم الوجهة بقى: ' + n + ' — اتحفظ في الريبو لكل الأجهزة');
  } catch (e) {
    toast('اتغيّر على الجهاز ده بس — الحفظ في الريبو فشل: ' + ((e && e.text) || 'خطأ'));
  } finally { busy(false); }
}

async function loadFilters(force) {
  if (!configured()) { FILTERS.loaded = true; FILTERS.data = null; return; }
  if (FILTERS.busy) return;
  if (FILTERS.loaded && !force) return;
  FILTERS.busy = true;
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + FILTERS_PATH + '?ref=' + encodeURIComponent(cfg.branch);
    var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404) { FILTERS.data = null; FILTERS.missing = true; FILTERS.err = null; }
    else {
      var body = await r.json().catch(function () { return null; });
      if (!r.ok) throw ghError(r, body);
      body = await fillBlob(body);
      FILTERS.data = JSON.parse(b64decode(body.content));
      FILTERS.missing = false; FILTERS.err = null;
    }
  } catch (e) {
    FILTERS.err = (e && e.text) ? e.text : 'مش قادر أقرا ملف الفلاتر.';
  }
  FILTERS.busy = false; FILTERS.loaded = true;
  if (state.view === 'filters') renderFilters();
}

function condText(when) {
  var parts = [];
  (when && when.tags || []).forEach(function (t) { parts.push('هاشتاج <bdi dir="rtl">#' + esc(t) + '</bdi>'); });
  if (when && when.source) parts.push('المصدر <bdi dir="ltr">' + esc(when.source) + '</bdi>');
  if (when && when.type) parts.push('النوع ' + ({ video: 'فيديو', images: 'صور', audio: 'صوت', doc: 'ملف' }[when.type] || when.type));
  return parts.join(' + ') || 'أي حاجة';
}

function targetState(d, tgt) {
  var st = (d && d.targets_status) || {};
  var k = String(tgt || '');
  if (!k) return null;
  var v = st[k];
  if (!v) return { ok: null, title: '' };
  return { ok: v.ok === true ? true : (v.ok === false ? false : null), title: v.title || '', reason: v.reason || '' };
}

function catTarget(d, cat) {
  var cats = (d && d.categories) || {};
  var k = String(cat || '');
  for (var name in cats) {
    if (String(name).trim() === k.trim()) {
      var v = cats[name];
      if (typeof v === 'string') return v;
      return (v && v.target) || '';
    }
  }
  return '';
}

function renderFilters() {
  var box = q('#filtersBox');
  if (!box) return;
  if (!configured()) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>الفلاتر</label></div>' +
      '<p class="note" style="margin:0">ظبّط الريبو والتوكن الأول من شاشة الإعداد.</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="openSetup()">افتح الإعداد</button></div>';
    return;
  }
  if (!FILTERS.loaded) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>الفلاتر</label></div>' +
      '<p class="note" style="margin:0">بقرا ملف الفلاتر…</p></div>';
    loadFilters();
    return;
  }
  if (FILTERS.err) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>الفلاتر</label></div>' +
      '<p class="note" style="margin:0;color:#8f2318">' + esc(FILTERS.err) + '</p>' +
      '<button class="mini" style="margin-top:10px" onclick="loadFilters(true)">جرّب تاني</button></div>';
    return;
  }

  var d = FILTERS.data || {};
  var on = !!d.enabled;
  var policy = String(d.unregistered || 'default').toLowerCase();
  var cats = d.categories && typeof d.categories === 'object' ? d.categories : {};
  var srcs = d.sources && typeof d.sources === 'object' ? d.sources : {};
  var rules = Array.isArray(d.rules) ? d.rules : [];
  var catNames = Object.keys(cats);
  var srcNames = Object.keys(srcs);

  var head = '<div class="card"><div class="card-h"><label>الفلاتر</label>' +
    '<span class="st ' + (on ? 'st-ok' : 'st-off') + '">' + (on ? 'شغالة' : 'مقفولة') + '</span></div>' +
    '<div class="meta"><span>' + (on ? 'التوجيه بيشتغل بالترتيب' : 'مفيش توجيه — كل حاجة بتروح الوجهة الأساسية') + '</span></div>' +
    '<div class="meta" style="margin-top:6px"><i>·</i><span>الوجهة الأساسية: <b>' + esc(destName(d.default_target)) + '</b></span></div>' +
    '<div class="meta" style="margin-top:6px"><i>·</i><span>المصدر غير المسجل: <b>' +
      (policy === 'wait' ? 'يستنى وجهة' : 'يروح الافتراضية') + '</b></span></div>' +
    '<button class="mini" style="margin-top:10px" onclick="loadFilters(true)">حدّث</button></div>';

  // قسم ١ — المصادر ونوعياتها
  var srcRows = srcNames.map(function (k) {
    var e = srcs[k] || {};
    var cat = typeof e === 'string' ? e : (e.category || '');
    var tgt = catTarget(d, cat);
    var general = !String(cat).trim() || ['عام', 'بدون', 'none', 'general'].indexOf(String(cat).trim()) >= 0;
    return '<article class="job">' +
      '<div class="job-top"><span class="tico"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2"><circle cx="12" cy="12" r="8"/><path d="M4 12h16"/></svg></span>' +
        '<div class="job-main"><b><bdi dir="ltr">' + esc(k) + '</bdi></b></div>' +
        '<span class="st ' + (general || !tgt ? 'st-off' : 'st-ok') + '">' + esc(cat || 'بدون نوعية') + '</span></div>' +
      '<div class="meta"><span>→ ' + (general ? 'مفيش نقل تلقائي' : esc(destName(tgt))) + '</span></div>' +
      '</article>';
  }).join('');
  var srcSection = '<div class="card"><div class="card-h"><label>المصادر ونوعياتها</label><span class="hint">' + srcNames.length + '</span></div>' +
    (srcNames.length ? '<div class="steps">' + srcRows + '</div>'
      : '<p class="note" style="margin:0">مفيش مصادر لها قاعدة توجيه في الفلاتر — كلها بتروح الوجهة الأساسية. (ده مالوش علاقة بقايمة المصادر اللي فوق.)</p>') + '</div>';

  // قسم ٢ — النوعيات ووجهاتها
  var catRows = catNames.map(function (k) {
    var v = cats[k];
    var tgt = typeof v === 'string' ? v : ((v && v.target) || '');
    var q2 = typeof v === 'object' && v ? (v.quality || '') : '';
    var general = !String(tgt).trim();
    var ts = targetState(d, tgt);
    var unsure = !general && ts && ts.ok === false;
    return '<article class="job' + (unsure ? ' fail' : '') + '">' +
      '<div class="job-top"><span class="tico"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2"><path d="M3 7h18v13H3z"/><path d="M8 7V4h8v3"/></svg></span>' +
        '<div class="job-main"><b>' + esc(k) + '</b></div>' +
        '<span class="st ' + (general ? 'st-off' : (unsure ? 'st-off' : 'st-ok')) + '">' + (general ? 'مفيش وجهة' : esc(destName(tgt))) + '</span></div>' +
      (q2 ? '<div class="meta"><span>الجودة: ' + esc(q2) + '</span></div>' : '') +
      (unsure ? '<p class="srcline" style="color:#8f2318">⚠️ وجهة غير مؤكدة — ' + esc(ts.reason || 'الحساب مش أدمن فيها') + '</p>' : '') +
      '</article>';
  }).join('');
  var catSection = '<div class="card"><div class="card-h"><label>النوعيات ووجهاتها</label><span class="hint">' + catNames.length + '</span></div>' +
    (catNames.length ? '<div class="steps">' + catRows + '</div>'
      : '<p class="note" style="margin:0">مفيش نوعيات لسه.</p>') + '</div>';

  // قسم ٣ — قواعد الهاشتاج/النوع
  var ruleRows = rules.slice().sort(function (a, b) { return (num(a.priority) || 0) - (num(b.priority) || 0); }).map(function (r) {
    return '<article class="job' + (r.enabled === false ? ' fail' : '') + '">' +
      '<div class="job-top"><span class="tico"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg></span>' +
        '<div class="job-main"><b>' + condText(r.when) + '</b></div>' +
        '<span class="st ' + (r.enabled === false ? 'st-off' : 'st-ok') + '">' + (r.enabled === false ? 'مقفولة' : 'شغالة') + '</span></div>' +
      '<div class="meta"><span>→ ' + esc(destName(r.target)) + '</span><i>·</i><span>أولوية ' + esc(String(num(r.priority) || 0)) + '</span>' +
        '<i>·</i><span>طابق ' + (num(r.matched) || 0) + '</span></div></article>';
  }).join('');
  var ruleSection = rules.length
    ? '<div class="card"><div class="card-h"><label>قواعد الهاشتاج والنوع</label><span class="hint">' + rules.length + '</span></div><div class="steps">' + ruleRows + '</div></div>'
    : '';

  var foot = '<div class="card"><p class="note" style="margin:0">الترتيب: وجهة صريحة من المستخدم ← هاشتاج ← المصدر/النوعية ← قاعدة النوع ← الوجهة الأساسية.</p>' +
    '<p class="note" style="margin:8px 0 0">⚠️ تعديل أي قاعدة أو نوعية بيأثر على المهام اللي في الطابور — التوجيه بيحصل وقت التشغيل مش وقت الإضافة.</p>' +
    '<p class="note" style="margin:8px 0 0">التعديل دلوقتي من ملف <b>filters.json</b> في الريبو.</p></div>';

  box.innerHTML = head + srcSection + catSection + ruleSection + foot;
}

/* ---------- السجل (ledger.json) ---------- */
var LEDGER_PATH = 'ledger.json';
var LEDGER = { loaded: false, busy: false, data: null, err: null, filter: 'all', at: 0 };

async function loadLedger(force) {
  if (!configured()) { LEDGER.loaded = true; LEDGER.data = null; return; }
  if (LEDGER.busy) return;
  if (LEDGER.loaded && !force) return;
  LEDGER.busy = true;
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + LEDGER_PATH + '?ref=' + encodeURIComponent(cfg.branch);
    var r = await ghCached(url);
    if (r.status === 404) { LEDGER.data = { entries: [] }; LEDGER.err = null; }
    else {
      var body = await r.json().catch(function () { return null; });
      if (!r.ok) throw ghError(r, body);
      body = await fillBlob(body);
      LEDGER.data = JSON.parse(b64decode(body.content));
      LEDGER.err = null;
    }
  } catch (e) {
    LEDGER.err = (e && e.text) ? e.text : 'مش قادر أقرا السجل.';
  }
  LEDGER.busy = false; LEDGER.loaded = true; LEDGER.at = Date.now();
  if (state.view === 'ledger') renderLedger();
  if (state.view === 'ops') renderOps();
  renderParseCard();          // التحذير في خانة اللزق محتاج السجل
}

function ledgerDoneKeys() {
  var m = {};
  ((LEDGER.data && LEDGER.data.entries) || []).forEach(function (e) {
    if (e.state !== 'done') return;
    m[urlKeyOf(e.url)] = 1;
    m[normUrlKey(e.url)] = 1;      // نفس اللينك بشكل تاني (بـhttps:// أو بـwww)
  });
  return m;
}
function doneNoLedger() {
  if (!LEDGER.loaded || !LEDGER.data) return [];
  var m = ledgerDoneKeys();
  return links().filter(function (l) {
    return stateAr(l.state) === 'اترفع' && !m[urlKeyOf(l.url)] && !m[normUrlKey(l.url)];
  });
}
function ledgerNoMedia(e) { return /مش فيها ملف|مفيهوش حاجة/.test(String((e && e.detail) || '')); }
function ledgerFailCount() {
  return ((LEDGER.data && LEDGER.data.entries) || []).filter(function (e) {
    return e.state === 'failed' && !ledgerNoMedia(e);
  }).length;
}
function ledgerFilter(e) {
  var removed = !!e.removed_at;
  if (LEDGER.filter === 'done') return e.state === 'done' && !removed;
  if (LEDGER.filter === 'failed') return e.state === 'failed' && !ledgerNoMedia(e);
  if (LEDGER.filter === 'empty') return e.state === 'failed' && ledgerNoMedia(e);
  if (LEDGER.filter === 'removed') return e.state === 'done' && removed;
  return true;
}
function openLedgerFailed() { pushNav(); state.view = 'ledger'; state.tab = 'ledger'; LEDGER.filter = 'failed'; render(); }

function setLSearch(v) {
  LEDGER.search = v;
  renderLedger();
  var el = q('#lSearch');
  if (el) { el.focus(); try { el.setSelectionRange(v.length, v.length); } catch (e) { } }
}
function setLedgerFilter(f) { LEDGER.filter = f; renderLedger(); }

function renderLedger() {
  var box = q('#ledgerBox');
  if (!box) return;
  if (!configured()) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>السجل</label></div>' +
      '<p class="note" style="margin:0">ظبّط الريبو والتوكن الأول من شاشة الإعداد.</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="openSetup()">افتح الإعداد</button></div>';
    return;
  }
  if (!LEDGER.loaded) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>السجل</label></div>' +
      '<p class="note" style="margin:0">بقرا السجل…</p></div>';
    loadLedger();
    return;
  }
  if (LEDGER.err) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>السجل</label></div>' +
      '<p class="note" style="margin:0;color:#8f2318">' + esc(LEDGER.err) + '</p>' +
      '<button class="mini" style="margin-top:10px" onclick="loadLedger(true)">جرّب تاني</button></div>';
    return;
  }

  var all = ((LEDGER.data && LEDGER.data.entries) || []).slice().reverse();
  var done = all.filter(function (e) { return e.state === 'done' && !e.removed_at; }).length;
  var failed = all.filter(function (e) { return e.state === 'failed' && !ledgerNoMedia(e); }).length;
  var emptyL = all.filter(function (e) { return e.state === 'failed' && ledgerNoMedia(e); }).length;
  var removed = all.filter(function (e) { return e.state === 'done' && e.removed_at; }).length;
  var ls = String(LEDGER.search || '').trim().toLowerCase();
  var rows = all.filter(ledgerFilter).filter(function (e) {
    if (!ls) return true;
    var hay = (String(e.url || '') + ' ' + destName(e.target) + ' ' + String(e.target_title || '') + ' ' + String(e.detail || '')).toLowerCase();
    return hay.indexOf(ls) > -1;
  });

  var chips = [['all', 'الكل', all.length], ['done', 'اتنفذ', done],
               ['failed', 'فشل', failed], ['empty', 'مفيهوش حاجة', emptyL], ['removed', 'اتنفذ واتشال', removed]]
    .map(function (c) {
      return '<button class="mini' + (LEDGER.filter === c[0] ? ' pri' : '') + '" style="margin:0 0 6px 6px" onclick="setLedgerFilter(\'' + c[0] + '\')">' +
        esc(c[1]) + ' <b>' + c[2] + '</b></button>';
    }).join('');

  var list = rows.map(function (e) {
    var st = e.state === 'done' ? (e.removed_at ? 'اتنفذ واتشال' : 'اتنفذ') : (e.state === 'failed' ? 'فشل' : 'مستني');
    var cls = e.state === 'done' ? (e.removed_at ? 'st-off' : 'st-ok') : (e.state === 'failed' ? 'st-off' : 'st-off');
    var link = e.post_link ? '<a class="run-link" href="' + esc(e.post_link) + '" target="_blank" rel="noopener">البوست</a>' : '';
    return '<article class="job' + (e.state === 'failed' ? ' fail' : '') + '">' +
      '<div class="job-top"><span class="tico"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:currentColor;fill:none;stroke-width:2">' +
        (e.state === 'failed' ? '<path d="M6 6l12 12M18 6L6 18"/>' : '<path d="M5 12l4 4 10-10"/>') +
        '</svg></span>' +
        '<div class="job-main"><b>' + esc(shortUrl(e.url)) + '</b></div>' +
        '<span class="st ' + cls + '">' + esc(st) + '</span></div>' +
      '<div class="meta"><span>' + esc(fmtWhen(e.at)) + '</span><i>·</i><span>' + esc(destName(e.target)) + '</span>' +
        (e.quality ? '<i>·</i><span>' + esc(e.quality) + '</span>' : '') +
        (e.reacted ? '<i>·</i><span>✓ معلّم</span>' : '') +
        (link ? '<i>·</i>' + link : '') + '</div>' +
      (e.detail ? '<p class="srcline">' + esc(e.detail) + '</p>' : '') +
      '</article>';
  }).join('');

  box.innerHTML = '<div class="card"><div class="card-h"><label>السجل</label>' +
    '<button class="mini" onclick="loadLedger(true)">حدّث</button></div>' +
    '<div style="margin-top:6px">' + chips + '</div>' +
    '<input id="lSearch" class="srchin" dir="auto" placeholder="دوّر برقم البوست أو اللينك أو الوجهة" value="' + esc(LEDGER.search || '') + '" oninput="setLSearch(this.value)" style="margin-top:8px"></div>' +
    (rows.length ? '<div class="card"><div class="card-h"><label>اللي اتنشر</label><span class="hint">' + rows.length + '</span></div>' +
      '<div class="steps">' + list + '</div></div>'
      : '<div class="card"><p class="note" style="margin:0">مفيش عناصر في الفلتر ده.</p></div>');
}

function normalizeQueue(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return emptyQueue();
  if (!Array.isArray(json.jobs)) json.jobs = [];
  if (!isNum(json.seq)) json.seq = json.jobs.reduce(function (m, j) { return Math.max(m, num(j && j.seq) || 0); }, 0);
  if (!isNum(json.updated_at)) json.updated_at = 0;
  return json;
}

async function writeQueue(mutate, message) {
  for (var attempt = 0; attempt < 2; attempt++) {
    var current = await readQueue();
    var next = mutate(current);
    var payload = {
      message: message || 'queue update from mini app',
      content: b64encode(JSON.stringify(next, null, 2)),
      branch: cfg.branch
    };
    if (state.sha) payload.sha = state.sha;
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/' + cfg.path.split('/').map(encodeURIComponent).join('/'), {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify(payload)
    });
    var body = await r.json().catch(function () { return null; });
    if (r.status === 409 && attempt === 0) continue; // re-read and retry once
    if (!r.ok) throw ghError(r, body);
    state.sha = body && body.content ? body.content.sha : null;
    state.missing = false;
    state.data = next;
    return next;
  }
  throw { kind: 'conflict', text: 'الملف بيتغيّر باستمرار. جرّب تاني بعد لحظة.' };
}

async function dispatch(jobId) {
  var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/dispatches', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
    body: JSON.stringify({ event_type: 'copy', client_payload: { job_id: jobId, source: 'mini-app' } })
  });
  if (r.status === 204 || r.ok) return true;
  var body = await r.json().catch(function () { return null; });
  throw ghError(r, body);
}

/* ---------- data accessors ---------- */
var MAP_STATE = { queued: 'queued', running: 'downloading', done: 'uploaded', failed: 'failed', blocked: 'blocked' };

function toUI(j) {
  var d = (j && typeof j.detail === 'object' && j.detail) ? j.detail : {};
  // بعض المهام القديمة detail بتاعها نص مش كائن — السبب كان بيضيع تمامًا في الشاشة
  var dtext = (j && typeof j.detail === 'string') ? j.detail : '';
  return {
    id: j.id,
    seq: j.seq,
    url: j.url || '',
    type: j.type || d.type || null,
    destination: (j.target && j.target !== 'me') ? j.target : (d.destination || null),
    size_bytes: j.size,
    quality: j.quality || null,
    state: MAP_STATE[String(j.state || '').toLowerCase()] || j.state,
    raw_state: j.state,
    attempts: j.attempts,
    executor: j.executor,
    error_class: j.error_class,
    // v5zb: السبب الحقيقي في d.detail كان بيضيع — الشاشة كانت بتعرض العنوان بس
    error: (function () {
      var a = String(d.error || dtext || '').trim();
      var b = String(d.detail || '').trim();
      if (a && b && b.indexOf(a) === -1) return a + ' — ' + b;
      return a || b || null;
    })(),
    created_at: j.created_at,
    updated_at: j.updated_at,
    items_total: d.items_total,
    items_done: d.items_done,
    items_skipped: d.items_skipped,
    resume_item: d.resume_item,
    run_url: j.run_url || null,
    items: Array.isArray(d.items) ? d.items : null,
    // أوقات الخطوات (السيرفر بيكتبها في ملف الطابور؛ المش متسجل بيفضل null)
    dispatched_at: j.dispatched_at || d.dispatched_at || null,
    started_at: j.started_at || d.started_at || null,
    fetch_started_at: j.fetch_started_at || d.fetch_started_at || null,
    fetch_finished_at: j.fetch_finished_at || d.fetch_finished_at || null,
    finished_at: j.finished_at || d.finished_at || null,
    step: j.step || d.step || null,
    // تفاصيل البوست المصدر (إكس): الحساب · التاريخ · لينك البوست · الكابشن
    meta: (j.meta && typeof j.meta === 'object') ? j.meta : null
  };
}
function jobs() { return (state.data && state.data.jobs) || []; }
function links() { return jobs().map(toUI); }
function jobById(id) { return jobs().filter(function (j) { return j.id === id; })[0] || null; }
function paused() {
  // الأصل هو queue.json — الرانر بيحترمه (copy.yml سطر 422). الـlocalStorage
  // بقى نسخة للعرض بس، عشان الصفحة كانت بتقول «موقوف» والسيرفر بيكمّل.
  var d = state.data;
  if (d && d.settings && typeof d.settings.paused === 'boolean') return d.settings.paused;
  try { return localStorage.getItem('tgcopy.paused') === '1'; } catch (e) { return false; }
}
function runState() {
  if (links().some(function (l) { return stateAr(l.state) === 'بينزل'; })) return 'running';
  if (paused()) return 'stopped';
  return 'idle';
}
function queuedCount() { return links().filter(function (l) { return stateAr(l.state) === 'مستني'; }).length; }
/* ---------- مزامنة الوجهات مع البوت ----------
   البوت هو الأصل، ومفيش اتصال مباشر بالموبايل. الصفحة بتكتب طلب مزامنة في
   الريبو، والبوت في دورته (كل دقيقتين) بيرفع destinations.json، والصفحة بتقرأه. */
var SYNC_REQ_PATH = 'sync-request.json';
var SYNC_DESTS_PATH = 'destinations.json';

async function requestSync(force) {
  if (!configured()) return;
  try {
    var last = parseInt(localStorage.getItem('tgcopy.syncReq') || '0', 10) || 0;
    var now = Math.floor(Date.now() / 1000);
    if (!force && now - last < 600) return;    // تلقائي كل ١٠ دقايق، والزرار في أي وقت
    localStorage.setItem('tgcopy.syncReq', String(now));
    var base = cfg.api + '/repos/' + cfg.repo + '/contents/' + SYNC_REQ_PATH;
    var r = await fetch(base + '?ref=' + encodeURIComponent(cfg.branch), { headers: ghHeaders(), cache: 'no-store' });
    var body = (r.status === 404) ? null : await r.json().catch(function () { return null; });
    var payload = { message: 'sync request from mini app', content: b64encode(JSON.stringify({ ts: now })), branch: cfg.branch };
    if (body && body.sha) payload.sha = body.sha;
    await fetch(base, {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify(payload)
    });
  } catch (e) { /* المزامنة مش حرجة — الصفحة بتشتغل من غيرها */ }
}

async function loadRepoDests(noRender) {
  if (!configured()) return;
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + SYNC_DESTS_PATH + '?ref=' + encodeURIComponent(cfg.branch);
    var r = await ghCached(url);
    if (!r.ok) { state.repoDests = []; return; }
    var body = await r.json();
    body = await fillBlob(body);
    var doc = JSON.parse(b64decode(body.content));
    state.repoDests = (doc && Array.isArray(doc.dests)) ? doc.dests : [];
    // أسماء الوجهات من الريبو — من غيرها القايمة كانت أرقام ومش بيلاقي «Dance»
    state.repoDests.forEach(function (d) {
      if (d && d.id != null && d.name) DEST_NAMES[String(d.id)] = String(d.name);
    });
  } catch (e) { state.repoDests = []; }
  if (!noRender && (state.view === 'telegram' || state.view === 'sites')) { try { renderCompose(); } catch (e) { } }
}

function destinations() {
  var seen = {}, out = [];
  links().forEach(function (l) {
    var name = destinationName(l);
    if (!name) return;
    var key = String(name);
    if (seen[key]) return;
    seen[key] = 1;
    out.push(key);
  });
  try {
    var saved = JSON.parse(localStorage.getItem('tgcopy.dests') || '[]');
    saved.forEach(function (d) {
      if (!d || seen[String(d)]) return;
      seen[String(d)] = 1; out.push(String(d));
    });
  } catch (e) { }
  (state.repoDests || []).forEach(function (d) {          // وجهات البوت من الريبو
    var v = d && (d.id != null ? String(d.id) : null);
    if (!v || seen[String(v)]) return;
    seen[String(v)] = 1; out.push(String(v));
  });
  return out;
}
/* خيارات قايمة الوجهة: القيمة آيدي، والاسم بيبان جنبها.
   وجهات البوت بتيجي من الريبو بأسمائها، والباقي زي ما هو. */
function destOptionsHtml() {
  var seen = {}, out = [];
  (state.repoDests || []).forEach(function (d) {
    if (!d || d.id == null) return;
    var v = String(d.id);
    if (seen[v]) return;
    seen[v] = 1;
    out.push('<option value="' + esc(v) + '" label="' + esc(d.name || '') + '">' + esc(d.name || '') + '</option>');
  });
  destinations().forEach(function (d) {
    if (seen[String(d)]) return;
    seen[String(d)] = 1;
    var nm = destName(d);
    out.push('<option value="' + esc(String(d)) + '"' + (nm && nm !== String(d) ? ' label="' + esc(nm) + '"' : '') + '></option>');
  });
  return out.join('');
}

function counters(l) {
  var total = num(l.items_total), done = num(l.items_done), skipped = num(l.items_skipped);
  var remaining = (total != null && done != null) ? Math.max(0, total - done - (skipped || 0)) : null;
  return { total: total, done: done, skipped: skipped, remaining: remaining };
}
function destinationName(l) {
  var d = l.destination;
  if (!d) return null;
  return typeof d === 'string' ? d : (d.name || d.id || null);
}

/* ---------- rendering ---------- */
function render() {
  var vb = q('#verBadge');
  if (vb) vb.textContent = PAGE_VER;
  q('#hdrTitle').textContent = (state.view === 'queue' ? 'الطابور'
    : state.view === 'detail' ? 'تفاصيل اللينك'
    : state.view === 'setup' ? 'الإعداد'
    : state.view === 'search' ? 'بحث صور'
    : state.view === 'filters' ? 'الفلاتر'
    : state.view === 'ops' ? 'تشغيل'
    : state.view === 'ledger' ? 'السجل'
    : state.view === 'preview' ? (state.pvDetail != null ? 'تفاصيل' : 'معاينة')
    : state.view === 'sites' ? 'مواقع' : 'الرئيسية');
  var sub = '';
  if (state.view === 'queue') {
    var rs = runState();
    sub = links().length ? (links().length + ' بوست في الطابور · ' + (rs === 'running' ? 'واحد بينزل دلوقتي' : (rs === 'stopped' ? 'الإرسال موقوف' : (queuedCount() + ' مستنيين التشغيل')))) : 'الطابور فاضي';
  }
  if (state.view === 'detail') sub = 'من الطابور';
  if (state.view === 'search') sub = 'دوّر بكلمة أو بالصورة، ونزّل على تليجرام';
  if (state.view === 'preview') sub = 'شوف اللي هينزل قبل ما تدخّله';
  if (state.view === 'filters') sub = 'شرط ← وجهة';
  if (state.view === 'ledger') sub = 'إيه اللي اتنشر فعلًا';
  if (state.view === 'ops') sub = 'السجل الحي · الأخطاء · ملفات السيرفر · الدروس · الإصلاحات';
  if (state.view === 'telegram' || state.view === 'sites') sub = state.view === 'telegram' ? '' : 'أي لينك من بره';
  q('#hdrSub').textContent = sub;

  var isSub = (state.view === 'queue' || state.view === 'detail' || state.view === 'setup');
  var hideFoot = (state.view === 'setup' || state.view === 'search' || state.view === 'preview' || state.view === 'filters' || state.view === 'ledger' || state.view === 'queue' || state.view === 'ops');
  if (q('#footBtn')) q('#footBtn').style.display = hideFoot ? 'none' : 'block';
  if (q('#footSub')) q('#footSub').style.display = hideFoot ? 'none' : 'block';
  q('#qbtn').style.display = (isSub || !configured()) ? 'none' : 'flex';
  q('#tabs').style.display = (state.view === 'detail' || state.view === 'setup') ? 'none' : 'grid';
  // البادج اللي جنب «الطابور» = المستني فعلًا. الفاشل كان بيتحسب معاهم وكان بيوهم إن فيه شغل مستني.
  q('#qcount').textContent = String(queuedCount());
  var badN = links().filter(function (l) { var a = stateAr(l.state); return (a === 'فشل' || a === 'محجوب') && !noMedia(l); }).length;
  var qf = q('#qfail');
  if (qf) { qf.textContent = 'فشل ' + badN; qf.hidden = badN === 0; }
  q('#qbtn').style.display = (isSub || !configured()) ? 'none' : 'flex';

  try {
    if (['telegram', 'sites', 'queue', 'search', 'filters', 'ledger', 'ops'].indexOf(state.view) > -1) localStorage.setItem('tgcopy.tab', state.view);
  } catch (e) { }
  qa('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === state.tab && state.view === state.tab); });
  qa('.view').forEach(function (v) { v.classList.remove('on'); });
  var v = q('#view-' + state.view);
  if (v) v.classList.add('on');

  if (state.view === 'telegram' || state.view === 'sites') renderCompose();
  if (state.view === 'telegram') renderFixedSources();
  if (state.view === 'queue') renderQueue();
  if (state.view === 'detail') renderDetail();
  if (state.view === 'setup') renderSetup();
  if (state.view === 'preview') renderPreview();
  if (state.view === 'search') renderSearch();
  if (state.view === 'filters') renderFilters();
  if (state.view === 'ledger') renderLedger();
  renderFoot();
  syncFoot();
}


function savePvCfg() {
  cfg.previewWorker = (q('#cfgPvWorker') ? q('#cfgPvWorker').value.trim() : '');
  cfg.previewPath = (q('#cfgPvPath') ? q('#cfgPvPath').value.trim() : 'preview.json') || 'preview.json';
  saveCfg();
  toast('إعداد المعاينة اتحفظ');
  renderSetup();
}

function saveImgKeys() {
  var k = imgKeys();
  var v = function (id) { var el = q('#' + id); return el ? el.value.trim() : ''; };
  k.pexels = v('kPexels');
  k.openverseId = v('kOvId');
  k.openverseSecret = v('kOvSecret');
  setImgKeys(k);
  toast('المفاتيح اتحفظت');
  renderSetup();
}


/* ---------- حالة كل مصدر: الأرقام بتيجي من ملف الطابور نفسه (sources) ---------- */
function sourcesMap() {
  var d = state.data || {};
  var src = d.sources;
  if (!src || typeof src !== 'object') return null;
  return src;
}

function sourceKeyFromUrl(u) {
  try {
    var url = new URL(u);
    var host = url.hostname.toLowerCase();
    if (/(^|\.)t\.me$|(^|\.)telegram\.me$/.test(host)) {
      var seg = url.pathname.split('/').filter(Boolean);
      return seg[0] ? '@' + seg[0] : host;
    }
    return host.replace(/^www\./, '');
  } catch (e) { return null; }
}

function toDate(v) {
  if (v == null || v === '') return null;
  var str = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(str)) {
    var n = Number(str);
    if (n < 1e11) n = n * 1000;            // ثواني (10 خانات) → مللي
    var dn = new Date(n);
    return isNaN(dn.getTime()) ? null : dn;
  }
  var d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
function fmtWhenShort(iso) {
  if (!iso) return null;
  var d = toDate(iso);
  if (!d) return null;
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function renderSourcesCard() {
  var src = sourcesMap();
  if (!src) {
    return '<div class="card">' +
      '<div class="card-h"><label>حالة المصادر</label><span class="hint">من ملف الطابور</span></div>' +
      '<p class="note" style="margin:0">ملف الطابور مفيهوش جزء `sources` لحد دلوقتي، فمفيش أرقام متسجلة. الصفحة مش بتحسبها بنفسها عشان ما تظهرش أرقام مش حقيقية.</p>' +
    '</div>';
  }
  var keys = Object.keys(src);
  var rows = keys.map(function (k) {
    var v = src[k] || {};
    var done = num(v.done), rem = num(v.remaining), bad = num(v.failed), last = fmtWhenShort(v.last_done_at || v.updated_at);
    var lc = liveCounts({ handle: String(k).replace(/^@/, ''), chat: qKeyChat(k) });
    if (lc) { bad = lc.failed; rem = lc.queued; if (lc.done) done = lc.done; }
    return '<li class="row"><span class="ava blue">' + esc(String(k).replace(/^@/, '').slice(0, 1).toUpperCase()) + '</span>' +
      '<div class="row-main"><b>' + esc(k) + '</b>' +
        '<span>نزل ' + (done == null ? '—' : done) + ' · مستني في الطابور ' + (rem == null ? '—' : rem) + ' · فشل ' + (bad == null ? '—' : bad) + ' · آخر تنزيل ' + (last || '—') + '</span></div>' +
      '<span class="pill">' + (num(v.jobs) == null ? '—' : num(v.jobs) + ' لينك') + '</span></li>';
  }).join('');
  return '<div class="card">' +
    '<div class="card-h"><label>حالة المصادر</label><span class="hint">من ملف الطابور</span></div>' +
    (rows ? '<ul class="rows">' + rows + '</ul>' : '<p class="note" style="margin:0">مفيش مصادر متسجلة في الملف.</p>') +
    '<p class="note">الأرقام دي بيكتبها السيرفر في ملف الطابور (sources). اللي مش متسجل بيظهر «—».</p>' +
  '</div>';
}


/* ---------- المصادر الثابتة (sources.json) ----------
   التعريف هنا، والأرقام في queue.json.sources (السيرفر بيكتبها من الطابور).
   الصفحة بتعرض أرقام السيرفر زي ما هي ومش بتحسب أرقام من عندها. */
var SRC_PATH = 'fixed-sources.json';
var SRC = { loaded: false, busy: false, data: null, err: null, missing: false, sha: null, confirm: null };

function emptySources() { return { version: 1, updated_at: 0, defaults: { per_run: 50 }, sources: [] }; }
function srcDoc() { return SRC.data || emptySources(); }
function srcList() { return (srcDoc().sources || []).filter(function (x) { return x && x.id; }); }
function perRun() { var n = num(srcDoc().defaults && srcDoc().defaults.per_run); return (n && n > 0) ? n : 50; }

async function readSources() {
  var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + SRC_PATH + '?ref=' + encodeURIComponent(cfg.branch);
  var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) { SRC.sha = null; SRC.missing = true; SRC.data = emptySources(); return SRC.data; }
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  body = await fillBlob(body);
  if (!body || !body.content) throw { kind: 'shape', text: 'ملف المصادر مش مقروء كملف JSON.' };
  SRC.sha = body.sha; SRC.missing = false;
  var json;
  try { json = JSON.parse(b64decode(body.content)); }
  catch (e) { throw { kind: 'json', text: 'ملف ' + SRC_PATH + ' مش JSON صالح. مش هكتب عليه.' }; }
  if (!json || typeof json !== 'object') json = emptySources();
  if (!Array.isArray(json.sources)) json.sources = [];
  if (!json.defaults || typeof json.defaults !== 'object') json.defaults = { per_run: 50 };
  SRC.data = json;
  return json;
}

async function writeSources(mutate, message) {
  for (var attempt = 0; attempt < 2; attempt++) {
    var current = await readSources();
    var next = mutate(current) || current;
    next.version = next.version || 1;
    next.updated_at = Math.floor(Date.now() / 1000);
    var payload = {
      message: message || 'sources update from mini app',
      content: b64encode(JSON.stringify(next, null, 2)),
      branch: cfg.branch
    };
    if (SRC.sha) payload.sha = SRC.sha;
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/' + SRC_PATH, {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify(payload)
    });
    var body = await r.json().catch(function () { return null; });
    if (r.status === 409 && attempt === 0) continue;
    if (!r.ok) throw ghError(r, body);
    SRC.sha = body && body.content ? body.content.sha : null;
    SRC.missing = false;
    SRC.data = next;
    return next;
  }
  throw { kind: 'conflict', text: 'ملف المصادر بيتغيّر باستمرار. جرّب تاني بعد لحظة.' };
}

async function loadSources(force) {
  if (!configured()) { SRC.loaded = true; SRC.data = emptySources(); return; }
  if (SRC.busy) return;
  if (SRC.loaded && !force) return;
  SRC.busy = true;
  try { await readSources(); SRC.err = null; }
  catch (e) { SRC.err = (e && e.text) ? e.text : 'مش قادر أقرا ملف المصادر.'; }
  SRC.busy = false; SRC.loaded = true;
  renderFixedSources();
}

/* أرقام المصدر من ردّ السيرفر: بندوّر على المفتاح اللي السيرفر بيكتبه */
function srcCounters(x) {
  var m = sourcesMap();
  if (!m) return null;
  var keys = [];
  if (x.handle) { keys.push(x.handle); keys.push(String(x.handle).replace(/^@/, '')); }
  if (x.chat) { keys.push(x.chat); keys.push(String(x.chat).replace(/^-100/, '')); }
  if (x.url) keys.push(sourceKeyFromUrl(x.url));
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k && m[k] && typeof m[k] === 'object') return m[k];
  }
  return null;
}

/* المصدر اللي اللينك بتاعه بيخص — عشان نعرض اسمه ووجهته الحالية */
function sourceForUrl(u) {
  var list = (SRC.data && SRC.data.sources) || [];
  var s = String(u || '');
  for (var i = 0; i < list.length; i++) {
    var x = list[i], keys = [];
    if (x.handle) keys.push(String(x.handle).replace(/^@/, ''));
    if (x.chat) keys.push(String(x.chat).replace(/^-100/, ''));
    if (x.chat_id) keys.push(String(x.chat_id).replace(/^-100/, ''));
    for (var k = 0; k < keys.length; k++) {
      if (keys[k] && s.indexOf('/' + keys[k] + '/') > -1) return x;
    }
  }
  return null;
}

/* أرقام المصدر: جوب المصادر بيكتبها في fixed-sources.json نفسه.
   لو مش مكتوبة، بنقع على ردّ السيرفر في queue.json.sources. */
/* أرقام المصدر محسوبة من الطابور نفسه — مش من ملف بيتكتب مرة في آخر الدورة.
   قبل كده كانت بتفضل قديمة بين الدورات (تقول فاضل 1776 وفيه 94 مستني فعلًا). */
function qKeyChat(k) {
  var raw = String(k || '').replace(/^@/, '');
  var m = /^c(\d+)$/.exec(raw);
  if (m) return '-100' + m[1];
  if (/^\d{6,}$/.test(raw)) return '-100' + raw;
  return '';
}

/* فهرس واحد للطابور: جزء من الرابط ← اللينكات، بدل لفّة كاملة لكل مصدر */
var IDX = { data: null, map: null };
function linksFor(keys) {
  if (IDX.data !== state.data || !IDX.map) {
    var map = new Map();
    links().forEach(function (l) {
      new Set(String(l.url || '').split('/').slice(1, -1)).forEach(function (seg) {
        if (!map.has(seg)) map.set(seg, []);
        map.get(seg).push(l);
      });
    });
    IDX = { data: state.data, map: map };
  }
  var out = new Set();
  keys.forEach(function (k) { (IDX.map.get(k.slice(1, -1)) || []).forEach(function (l) { out.add(l); }); });
  return Array.from(out);
}

function liveFailCount(x) {
  var keys = [];
  if (x.handle) keys.push('/' + String(x.handle).replace(/^@/, '') + '/');
  if (x.chat) keys.push('/' + String(x.chat).replace(/^-100/, '') + '/');
  if (!keys.length) return 0;
  return linksFor(keys).filter(function (l) {
    var a = stateAr(l.state);
    return (a === 'فشل' || a === 'محجوب') && !noMedia(l);
  }).length;
}
function liveCounts(x) {
  var keys = [];
  if (x.handle) keys.push('/' + String(x.handle).replace(/^@/, '') + '/');
  if (x.chat) keys.push('/' + String(x.chat).replace(/^-100/, '') + '/');
  if (x.chat_id) keys.push('/' + String(x.chat_id).replace(/^-100/, '') + '/');
  if (!keys.length) return null;
  var done = 0, failed = 0, queued = 0, last = null, other = {}, otherN = 0;
  var want = String(x.target || '').trim();
  linksFor(keys).forEach(function (l) {
    var st = stateAr(l.state);
    if (st === 'اترفع') {
      // «اتنشر» معناها اتنشر في الوجهة المتفق عليها — اللي راح وجهة تانية بيتحسب لوحده
      var t = String(l.destination || '').trim();
      if (want && t && t !== want) { other[t] = (other[t] || 0) + 1; otherN++; }
      else done++;
      if (!last || String(l.updated_at || '') > last) last = l.updated_at || null;
    }
    else if (st === 'فشل' || st === 'محجوب') failed++;
    else if (st === 'مستني' || st === 'بينزل') queued++;
  });
  return { done: done, failed: failed, queued: queued, last: last, other: other, otherN: otherN };
}

function nextRunLine(x, rt, doneAll) {
  var per = num(x.per_run) || perRun();
  var rem = rt ? rt.remaining : null;
  if (doneAll) return '<p class="srcline" style="margin:6px 0 0">المصدر معلّم «خلص» — مش هينزل حاجة لحد ما ترجّعه شغال.</p>';
  if (rem === 0) return '<p class="srcline" style="margin:6px 0 0">مفيش باقي في القناة — الدورة الجاية مش هتلاقي حاجة.</p>';
  var n = (rem == null) ? per : Math.min(per, rem);
  return '<p class="srcline" style="margin:6px 0 0">الدورة الجاية: <b>' + n + '</b> ملف → ' + esc(destText(x.target)) +
    (rem != null && n < per ? ' (ده اللي فاضل)' : '') + '</p>';
}
function srcRuntime(x) {
  var live = liveCounts(x);
  var matched = num(x.matched);
  if (live && (live.done || live.failed || live.queued || live.otherN)) {
    return {
      done: live.done, failed: live.failed, queued: live.queued,
      other: live.other || {}, otherN: live.otherN || 0,
      remaining: (matched != null) ? Math.max(0, matched - live.done - live.failed - live.queued) : null,
      matched: matched,
      last: live.last || x.last_run_at || null, live: true
    };
  }
  if (x && (x.done != null || x.remaining != null)) {
    return { done: num(x.done), remaining: num(x.remaining), failed: num(x.failed), queued: null, matched: matched, last: x.last_run_at || null, live: false };
  }
  var c = srcCounters(x);
  if (!c) return null;
  return { done: num(c.done), remaining: num(c.remaining), failed: num(c.failed), queued: null, matched: null, last: c.last_done_at || c.updated_at || null, live: false };
}

async function takeAllSource(id) {
  busy(true);
  try {
    await writeSources(function (doc) {
      (doc.sources || []).forEach(function (x) {
        if (x.id !== id) return;
        x.types = ALL_MEDIA.slice();
        x.updated_at = new Date().toISOString();
      });
      return doc;
    }, 'sources: take all types ' + id);
    renderFixedSources();
    toast('المصدر بقى ياخد كل حاجة — من الدورة الجاية');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

async function resumeSource(id) {
  busy(true);
  try {
    await writeSources(function (doc) {
      (doc.sources || []).forEach(function (x) {
        if (x.id !== id) return;
        x.finished = false;
        x.finished_at = null;
        x.remaining = null;
        x.last_error = null;
        x.updated_at = new Date().toISOString();
      });
      return doc;
    }, 'sources: resume ' + id);
    renderFixedSources();
    toast('المصدر رجع شغال — هيتعدّد في الدورة الجاية');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

function srcLang(x) { return (x && (x.lang || x.language)) || null; }
function srcTime(x) { return (x && (x.window || x.schedule || x.time)) || null; }
function capModeText(m) {
  if (m === 'o') return 'نفس نص البوست';
  if (m === 'n') return 'بدون نص';
  if (m === 'c') return 'التعليق اللي كتبته';
  if (m === 'f') return 'تعليق الوجهة الثابت';
  if (m === 'm') return 'نص البوست + تعليقي';
  return 'مش متسجل';
}
function destText(t) { return t ? destName(t) : 'مش متحددة'; }

function srcKv(label, value, onclick, ltr) {
  var v = '<b dir="' + (ltr ? 'ltr' : 'rtl') + '" style="text-align:' + (ltr ? 'left' : 'right') + '">' + esc(value) + '</b>';
  if (onclick) {
    v = '<button class="mini" style="height:36px;padding:0 12px;font-size:13.5px;max-width:210px;overflow:hidden;text-overflow:ellipsis" onclick="' + onclick + '">' +
      esc(value) + ' ›</button>';
  }
  return '<div class="kv"><span>' + esc(label) + '</span>' + v + '</div>';
}

/* ---------- آخر دورات التشغيل: من GitHub Actions نفسها ----------
   الأرقام بتيجي من الملف بعد ما الدورة تخلص، فمن غير ده مفيش حاجة تقول
   إن الدورة شغالة ولا وصلت لفين. ده بيقرا الدورات نفسها ويعرض حالتها. */
var RUNS = { loaded: false, busy: false, items: null, err: null, timer: null };

function runStatusText(st, concl) {
  if (st === 'queued' || st === 'waiting' || st === 'pending') return 'في الطابور';
  if (st === 'in_progress') return 'شغالة دلوقتي';
  if (st === 'completed') {
    if (concl === 'success') return 'نجحت';
    if (concl === 'failure') return 'فشلت';
    if (concl === 'cancelled') return 'اتلغت';
    if (concl === 'skipped') return 'اتخطت';
    return concl || 'خلصت';
  }
  return st || '؟';
}
function runMark(st, concl) {
  if (st !== 'completed') return '…';
  return concl === 'success' ? '✓' : '!';
}
function fmtDur(a, b) {
  var s = Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000));
  if (!isFinite(s)) return null;
  if (s < 60) return s + ' ث';
  var m = Math.floor(s / 60), r = s % 60;
  return m + ' د' + (r ? ' ' + r + ' ث' : '');
}
async function loadRuns(force) {
  if (!configured()) { RUNS.loaded = true; RUNS.items = []; return; }
  if (RUNS.busy) return;
  if (RUNS.loaded && !force) return;
  RUNS.busy = true;
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/actions/workflows/sources.yml/runs?per_page=6&branch=' + encodeURIComponent(cfg.branch);
    var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
    var body = await r.json().catch(function () { return null; });
    if (!r.ok) throw ghError(r, body);
    RUNS.items = (body && body.workflow_runs) || [];
    RUNS.err = null;
  } catch (e) {
    RUNS.err = (e && e.text) || 'مش قادر أقرا دورات التشغيل.';
  }
  RUNS.busy = false;
  RUNS.loaded = true;
  renderFixedSources();
  scheduleRunsRefresh();
}
function scheduleRunsRefresh() {
  if (RUNS.timer) { clearTimeout(RUNS.timer); RUNS.timer = null; }
  var live = (RUNS.items || []).some(function (x) { return x && x.status !== 'completed'; });
  if (!live || !q('#fixedSources')) return;
  RUNS.timer = setTimeout(function () { loadRuns(true); }, 20000);
}
function runsCard() {
  if (!configured()) return '';
  if (RUNS.err) {
    return '<div class="card"><div class="card-h"><label>آخر الدورات</label></div>' +
      '<p class="note" style="margin:0;color:#8f2318">' + esc(RUNS.err) + '</p>' +
      '<button class="mini" style="margin-top:10px" onclick="loadRuns(true)">جرّب تاني</button></div>';
  }
  if (!RUNS.loaded) {
    loadRuns();
    return '<div class="card"><div class="card-h"><label>آخر الدورات</label></div><p class="note" style="margin:0">بقرا آخر الدورات…</p></div>';
  }
  var items = RUNS.items || [];
  if (!items.length) {
    return '<div class="card"><div class="card-h"><label>آخر الدورات</label></div><p class="note" style="margin:0">مفيش دورة اتشغلت لسه.</p></div>';
  }
  var rows = items.map(function (x) {
    var liveRun = x.status !== 'completed';
    var dur = fmtDur(x.created_at, liveRun ? new Date().toISOString() : x.updated_at);
    return '<li class="row"><span class="ava blue">' + runMark(x.status, x.conclusion) + '</span>' +
      '<div class="row-main"><b>دورة ' + esc(String(x.run_number || '؟')) + ' — ' + esc(runStatusText(x.status, x.conclusion)) + '</b>' +
        '<span>' + esc(fmtWhenShort(x.created_at) || '—') + (dur ? ' · ' + (liveRun ? 'شغالة من ' : 'خدت ') + esc(dur) : '') + '</span></div>' +
      '<a class="pill" href="' + esc(x.html_url || '#') + '" target="_blank" rel="noopener">اللوج</a></li>';
  }).join('');
  var live = items.some(function (x) { return x.status !== 'completed'; });
  return '<div class="card"><div class="card-h"><label>آخر الدورات</label><span class="hint">' +
      (live ? 'شغالة — بيتحدّث لوحده' : 'آخر ' + items.length) + '</span></div>' +
    '<ul class="rows">' + rows + '</ul>' +
    '<div class="sheet-acts" style="margin-top:6px"><button class="btn ghost" onclick="loadRuns(true)">حدّث</button></div></div>';
}

/* ---------- مفتاح الأمان: dry_run ----------
   لو defaults.dry_run=true في fixed-sources.json، fixed_sources.py بيحوّل أي دورة
   لفحص بس حتى لو الوركفلو ناداه من غير --dry-run. المفتاح ده مش كان ليه زرار. */
function dryFlag() {
  var d = (srcDoc().defaults || {});
  return d.dry_run === true;
}
async function setDry(v) {
  busy(true);
  try {
    await writeSources(function (doc) {
      if (!doc.defaults || typeof doc.defaults !== 'object') doc.defaults = { per_run: 50 };
      if (v) { doc.defaults.dry_run = true; } else { delete doc.defaults.dry_run; }
      return doc;
    }, v ? 'sources: dry_run on (فحص بس)' : 'sources: dry_run off (نسخ فعلي)');
    renderFixedSources();
    toast(v ? 'رجع فحص بس — مفيش نسخ ولا كتابة' : 'النسخ الفعلي شغال دلوقتي');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

var SRC_NAMES = { map: {}, media: {}, loaded: false, busy: false };
async function loadSrcNames() {
  if (SRC_NAMES.loaded || SRC_NAMES.busy || !configured()) return;
  SRC_NAMES.busy = true;
  try {
    var doc = await readPreviewFile();
    var m = {}, mt = {};
    ((doc && doc.items) || []).forEach(function (it) {
      if (!it) return;
      var c = it.counts || {};
      var kind = (c.videos > 0) ? 'video' : ((c.images > 0) ? 'photo' : ((c.pdfs > 0 || c.documents > 0 || c.audio > 0) ? 'document' : ''));
      if (kind && it.url) mt[String(it.url)] = kind;
      if (!it.title) return;
      var t = String(it.url || '');
      var mc = /t\.me\/c\/(\d+)\//.exec(t); if (mc) m['c' + mc[1]] = it.title;
      var mh = /t\.me\/([A-Za-z0-9_]+)/.exec(t); if (mh) m[mh[1].replace(/^@/, '')] = it.title;
    });
    SRC_NAMES.map = m;
    SRC_NAMES.media = mt;
  } catch (e) { /* الاسم مش حرج — بيفضل اليوزر */ }
  SRC_NAMES.loaded = true; SRC_NAMES.busy = false;
  if (state.view === 'telegram' || state.view === 'queue') renderFixedSources();
}
function srcTitle(x) {
  if (x && x.title) return x.title;
  var h = String((x && x.handle) || '').replace(/^@/, '');
  if (h && SRC_NAMES.map[h]) return SRC_NAMES.map[h];
  var c = String((x && x.chat) || '').replace(/^-100/, '');
  if (c && SRC_NAMES.map['c' + c]) return SRC_NAMES.map['c' + c];
  return null;
}

function renderFixedSources() {
  var el = q('#fixedSources');   // الكارت بقى في شاشة الطابور، مش جوه تاب تليجرام
  if (!el) return;
  var head = '<div class="card-h"><label>المصادر الثابتة</label><span class="hint">' + srcList().length + '</span></div>';
  if (!configured()) {
    el.innerHTML = '<div class="card">' + head + '<p class="note" style="margin:0">ظبّط الريبو والتوكن الأول من شاشة الإعداد.</p></div>';
    return;
  }
  if (!SRC.loaded) {
    el.innerHTML = '<div class="card">' + head + '<p class="note" style="margin:0">بقرا المصادر…</p></div>';
    loadSources();
    return;
  }
  if (SRC.err) {
    el.innerHTML = '<div class="card">' + head + '<p class="note" style="margin:0;color:#8f2318">' + esc(SRC.err) + '</p>' +
      '<button class="mini" style="margin-top:10px" onclick="loadSources(true)">جرّب تاني</button></div>';
    return;
  }
  var list = srcList();
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') { renderRun(true); return; }
  var opened = qa('details[data-k]', el).filter(function (d) { return d.open; }).map(function (d) { return d.dataset.k; });
  var openAttr = function (k, force) { return (force || opened.indexOf(k) > -1) ? ' open' : ''; };
  var rows = list.map(function (x) {
    var rt = srcRuntime(x);
    var on = x.enabled !== false;
    var doneAll = !!x.finished;
    var name = srcTitle(x) || x.handle || x.chat || x.url || 'مصدر';
    if (!srcTitle(x)) loadSrcNames();
    var numId = String(x.chat_id || (x.chat && /^-?\d+$/.test(String(x.chat)) ? x.chat : '') || '');
    var handleTxt = x.handle || (x.chat && !numId ? String(x.chat) : '');
    // الاسم فوق، وتحته الرقم واليوزر — وما نكررش اللي هو أصلًا مكتوب فوق
    var idLine = [handleTxt, numId].filter(function (v) { return v && v !== name; }).join(' · ');
    var typeTxt = (x.types && x.types.length)
      ? (ALL_MEDIA.every(function (t) { return x.types.indexOf(t) > -1; }) ? 'كل حاجة' : x.types.map(function (t) { return srcTypeLabel(t); }).join(' · '))
      : 'كل حاجة';
    var cDone = rt ? rt.done : null, cRem = rt ? rt.remaining : null, cFail = rt ? rt.failed : null;
    var cWait = rt ? rt.queued : null;
    var cLast = rt ? fmtWhenShort(rt.last) : null;
    var counters = rt
      ? '<div class="cnts" style="flex-wrap:wrap;margin-top:8px">' +
          '<span class="ct d">اتنشر ' + (cDone == null ? '—' : cDone) + '</span>' +
          '<span class="ct">مستني ' + (cWait == null ? '—' : cWait) + '</span>' +
          '<span class="ct' + (cFail ? ' f' : '') + '">فشل ' + (cFail == null ? '—' : cFail) + '</span>' +
          (rt && rt.otherN ? '<span class="ct f">في وجهة قديمة ' + rt.otherN + '</span>' : '') +
          '<span class="ct' + (cRem === 0 ? '' : ' z') + '">باقي في القناة ' + (cRem == null ? '—' : cRem) + '</span>' +
          (cLast ? '<span class="ct">آخر دورة ' + esc(cLast) + '</span>' : '') + '</div>' +
          (rt.live && rt.matched != null
            ? '<p class="srcline" style="margin:6px 0 0">من الطابور لحظة الفتح. مجموع القناة ' + rt.matched + ' = اتنشر ' + (cDone == null ? '—' : cDone) + ' + مستني ' + (cWait == null ? '—' : cWait) + ' + فشل ' + (cFail == null ? '—' : cFail) + ' + باقي ' + (cRem == null ? '—' : cRem) + '.</p>'
            : (rt.live ? '<p class="srcline" style="margin:6px 0 0">من الطابور لحظة الفتح. مجموع القناة لسه مش متسجل، فمفيش «باقي» يتحسب.</p>' : '')) +
          (rt && rt.otherN
            ? '<p class="srcline" style="margin:6px 0 0;color:#8f2318">' + rt.otherN + ' نسخة اتنشرت في ' +
              esc(Object.keys(rt.other).map(function (t) { return destName(t) + ' (' + rt.other[t] + ')'; }).join(' · ')) +
              ' قبل ما الوجهة تتصلح — مش في قناتك الحالية، ومسجلة «اتنشر» في السجل.</p>'
            : '')
      : '<p class="srcline" style="margin:8px 0 0">لسه مفيش أرقام للمصدر ده — بتظهر أول ما دورة تخلص.</p>';
    var confirm = SRC.confirm === x.id;
    var stTxt = doneAll ? 'خلص' : (on ? 'مفعّل' : 'موقوف');
    var stCls = doneAll ? 'dl' : (on ? 'up' : 'wait');
    return '<article class="job' + ((on || doneAll) ? '' : ' fail') + '">' +
      '<div class="job-top"><span class="tico">' + typeIcon((x.types && x.types[0]) || 'video') + '</span>' +
        '<div class="job-main"><b dir="ltr" style="text-align:left;white-space:normal;word-break:break-all">' + esc(name) + '</b>' +
          '<span class="url" style="white-space:normal;word-break:break-all">' + esc((idLine ? idLine + ' · ' : '') + typeTxt + ' · ' + destText(x.target)) + '</span></div>' +
        '<span class="st ' + stCls + '">' + stTxt + '</span></div>' +
      counters +
      nextRunLine(x, rt, doneAll) +
      (x.last_error ? '<p class="srcline" style="color:#8f2318;margin:6px 0 0">⚠️ آخر خطأ: ' + esc(x.last_error) +
        (x.last_error_at ? ' (' + esc(fmtWhenShort(x.last_error_at)) + ')' : '') + '</p>' : '') +
      '<div class="acts">' +
        '<button class="btn sm ghost" onclick="runSource(\'' + jsq(x.id) + '\', true)">معاينة</button>' +
        (doneAll
          ? '<button class="btn sm ghost" onclick="resumeSource(\'' + jsq(x.id) + '\')">رجّع شغال</button>'
          : '<button class="btn sm" onclick="runSource(\'' + jsq(x.id) + '\', false)">ابدأ</button>') +
      '</div>' +
      '<details data-k="' + esc(x.id) + '"' + openAttr(x.id, confirm) + '><summary>تفاصيل وإعداد</summary>' +
      '<div style="margin-top:6px">' +
        srcKv('الوجهة', destText(x.target), 'openSrc(\'' + esc(x.id) + '\')') +
        ((x.types && x.types.length && !ALL_MEDIA.every(function (t) { return x.types.indexOf(t) > -1; }))
          ? '<div style="margin:8px 0"><button class="btn sm ghost" onclick="takeAllSource(\'' + jsq(x.id) + '\')">خليه ياخد كل حاجة (فيديو · صور · ملفات)</button></div>'
          : '') +
        srcKv('التعليق', capModeText(x.caption_mode) + (x.caption ? ' · ' + x.caption : ''), 'openSrc(\'' + esc(x.id) + '\')') +
        srcKv('الرياكشن', x.reaction || 'بدون', 'openSrc(\'' + esc(x.id) + '\')') +
        srcKv('اللغة', srcLang(x) || 'مش متسجلة في ملف المصدر') +
        srcKv('التوقيت', srcTime(x) || 'مجدول من الريبو (كل ٣ ساعات)') +
        srcKv('كل دورة', (num(x.per_run) || perRun()) + ' ملف', 'openSrc(\'' + esc(x.id) + '\')') +
      '</div>' +
      '<div class="acts" style="flex-wrap:wrap">' +
        (doneAll ? '' : '<button class="btn sm ghost" onclick="toggleSource(\'' + jsq(x.id) + '\')">' + (on ? 'إيقاف المصدر' : 'تفعيل المصدر') + '</button>') +
        (confirm
          ? '<button class="btn sm danger" onclick="removeSource(\'' + jsq(x.id) + '\', true)">أكّد الشيل</button>' +
            '<button class="btn sm ghost" onclick="removeSource(\'' + jsq(x.id) + '\', false)">إلغاء</button>'
          : '<button class="btn sm ghost" onclick="removeSource(\'' + jsq(x.id) + '\', false)">شيل</button>') +
      '</div></details>' +
    '</article>';
  }).join('');
  // مصادر موجودة في الطابور ومش متسجلة في القائمة — من غيرها «فشل» فوق بيطلع صفر في الكروت
  var reg = {};
  list.forEach(function (x) {
    if (x.handle) reg['@' + String(x.handle).replace(/^@/, '')] = 1;
    if (x.chat) {
      var dg = String(x.chat).replace(/^-100/, '');
      reg['@' + dg] = 1;
      reg['@c' + dg] = 1;        // الطابور بيكتب القناة الخاصة بصيغة @c<رقم>
    }
  });
  var qsrc = sourcesMap() || {};
  var extra = Object.keys(qsrc).filter(function (k) { return !reg[k]; });
  var extraCard = extra.length
    ? '<div class="card" style="margin-top:10px"><div class="card-h"><label>مصادر في الطابور مش متسجلة في القائمة</label><span class="hint">' + extra.length + '</span></div>' +
      '<div class="steps">' + extra.map(function (k) {
        var v = qsrc[k] || {};
        var lc = liveCounts({ handle: String(k).replace(/^@/, ''), chat: qKeyChat(k) }) || {};
        var badHere = liveFailCount({ handle: String(k).replace(/^@/, ''), chat: qKeyChat(k) });
        return '<div class="row"><div class="row-main"><b dir="ltr">' + esc(k) + '</b>' +
          '<span>لينكات ' + (num(v.jobs) == null ? '—' : num(v.jobs)) + ' · اتنشر ' + (lc.done || 0) + ' · مستني ' + (lc.queued || 0) + ' · فشل ' + badHere + '</span></div></div>';
      }).join('') + '</div>' +
      '<p class="note" style="margin:8px 0 0">دي لينكات دخلت الطابور من غير ما القناة تتسجل كمصدر ثابت، فمفيش دورة بتمسحها لوحدها. عشان تبقى مصدر دائم، ضيفها من «الصق لينكات».</p></div>'
    : '';
  el.innerHTML = '<div class="card-h" style="margin:14px 0 0"><label><b>المصادر</b></label><span class="hint">' + list.length + '</span></div>' +
    (dryFlag() ? '<p class="note" style="color:#8f2318">مفتاح الأمان شغال: «ابدأ» بيفحص بس ومش بينسخ.</p>' : '') +
    (list.length ? '<div class="steps">' + rows + '</div>'
      : '<div class="card"><p class="note" style="margin:0">مفيش مصادر ثابتة لسه. ضيف قناة من «الصق لينكات» تحت.</p></div>') +
    extraCard +
    '<details data-k="_global"' + openAttr('_global') + '><summary>إعداد المصادر وآخر الدورات</summary><div class="card">' +
    '<label class="fld" style="margin:0 0 2px"><span>عدد الملفات الافتراضي في الدورة</span>' +
      '<input id="perRunInput" dir="ltr" inputmode="numeric" value="' + esc(String(perRun())) + '" onchange="setPerRun(this.value)"></label>' +
    '<div class="kv" style="margin-top:8px"><span>النسخ الفعلي</span>' +
      (dryFlag()
        ? '<button class="mini" onclick="setDry(false)">فعّله</button>'
        : '<button class="mini" onclick="setDry(true)">وقّفه (فحص بس)</button>') +
    '</div>' +
    (dryFlag()
      ? '<p class="note" style="margin:6px 0 0;color:#8f2318">مفتاح الأمان شغال: كل الدورات فحص بس — مفيش نسخ ولا كتابة، حتى لو دُست «ابدأ».</p>'
      : '<p class="note" style="margin:6px 0 0">النسخ الفعلي شغال: «ابدأ» بينسخ ويرفع على وجهة المصدر.</p>') +
    '<p class="note" style="margin:0">كل مصدر ليه صفوفه: الوجهة والتعليق والرياكشن وعدد الملفات — اضغط على أي صف تعدّله. الأرقام وآخر خطأ بيكتبهم جوب المصادر في fixed-sources.json.</p>' +
    '</div>' + runsCard() +
    '<button class="mini" onclick="openSetup()">الإعدادات (الريبو والتوكن)</button></details>';
  renderRun(true);
}

/* ---------- تشغيل مصدر واحد: معاينة (dry) أو دورة حقيقية ---------- */
async function runSource(id, dry) {
  if (!configured()) { openSetup(); return; }
  var sx = srcList().filter(function (s) { return s.id === id; })[0];
  if (sx && sx.finished && !dry) {
    toast('المصدر ده معلّم «خلص» — دوس «رجّع شغال» الأول');
    return;
  }
  busy(true);
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/actions/workflows/sources.yml/dispatches', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify({ ref: cfg.branch, inputs: { only: id, dry_run: dry ? 'true' : 'false' } })
    });
    if (r.status === 204 || r.ok) {
      toast(dry ? 'اتشغلت معاينة — مفيش نسخ ولا كتابة. النتيجة في تاب «معاينة»' : 'اتشغلت دورة للمصدر — النتيجة هتظهر في العدّاد');
      if (dry) setTimeout(function () { if (state.view !== 'detail') setTab('preview'); }, 1800);
      // الدورة بتظهر في جيت هاب بعد ثانية أو اتنين — بنسأل مرتين عشان كارت
      // «آخر الدورات» ما يفضلش قديم بعد ما تدوس الزرار.
      setTimeout(function () { loadRuns(true); }, 2500);
      setTimeout(function () { loadRuns(true); }, 9000);
      // العدّاد وكارت المصدر بيقروا من queue.json — من غير السحب ده الصفحة كانت بتفضل
      // تقول «اتنشر 0» بعد ما الدورة تشتغل، وده بيوهم إن التشغيل فشل
      setTimeout(refreshQueueSoon, 4500);
      setTimeout(refreshQueueSoon, 14000);
      return;
    }
    var b = await r.json().catch(function () { return null; });
    if (r.status === 404) throw { text: 'مش لاقي جوب sources على الفرع ' + cfg.branch + ' — اتأكد إنه اترفع' };
    if (r.status === 403) throw { text: 'التوكن مالوش صلاحية تشغيل الجوبات (Actions: write)' };
    throw ghError(r, b);
  } catch (e) {
    toast((e && e.text) || 'التشغيل مشتغلش');
  } finally { busy(false); }
}

/* تحديث هادي كل ٤٠ ثانية: من غير ما تقفل شيت أو تقاطع كتابة، ومن غير ما تلفّ وتعيد الرسم لو مفيش جديد */
var AUTO = { t: null, last: '', at: 0, slow: 0 };
function autoTick() {
  if (document.visibilityState !== 'visible') return;
  if (document.body.classList.contains('sheetOn')) return;
  if (['telegram', 'sites', 'queue', 'ledger'].indexOf(state.view) === -1) return;
  if (/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) return;
  if (state.loading) return;
  var every = (BULK.at && !BULK.done) ? 15000 : (state.data && runState() === 'running' ? 20000 : 40000);
  if (Date.now() - AUTO.at < every - 1000) return;
  AUTO.at = Date.now();
  load(false, true);
  if (Date.now() - AUTO.slow >= 60000) {
    AUTO.slow = Date.now();
    loadLedger(true);
    if (state.view === 'telegram') loadSources(true).then(renderFixedSources);
  }
}
function onReturn() {
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - AUTO.at > 5000) AUTO.at = 0;
  autoTick();
  if (BULK.at && !BULK.done) pollBulk();
  checkNewVersion();
}
/* نسخة أحدث على السيرفر؟ افتحها من غير ما تستنى الكاش */
async function checkNewVersion() {
  try {
    var r = await fetch(location.pathname + '?check=' + Date.now(), { cache: 'no-store' });
    var m = r.ok && (await r.text()).match(/app\.js\?v=([\w.]+)/);
    if (!m || m[1] === PAGE_VER) return;
    var u = new URL(location.href);
    if (u.searchParams.get('v') === m[1]) return;      // جربناها قبل كده — من غير لفّة
    if (/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) return;
    u.searchParams.set('v', m[1]);
    location.replace(u.toString());
  } catch (e) { }
}
function startAuto() {
  if (AUTO.t) return;
  AUTO.t = setInterval(autoTick, 5000);
  AUTO.at = Date.now();
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
  restoreBulk();
  checkNewVersion();
}

function refreshQueueSoon() {
  if (!configured()) return;
  if (document.body.classList.contains('sheetOn')) return;   // المستخدم بيكتب — منقاطعوش
  load(false);
}

/* اختيار أنواع الملفات في شيت المصدر */
var ALL_MEDIA = ['video', 'photo', 'document'];
var srcTypesSel = ALL_MEDIA.slice();
var SRC_TYPES = [['video', 'فيديو'], ['photo', 'صور'], ['document', 'ملفات وPDF'], ['text', 'نص']];
function renderSrcTypes() {
  var el = q('#srcTypes');
  if (!el) return;
  el.innerHTML = SRC_TYPES.map(function (t) {
    var on = srcTypesSel.indexOf(t[0]) >= 0;
    return '<button class="chip' + (on ? ' on' : '') + '" onclick="toggleSrcType(\'' + t[0] + '\')">' + t[1] + '</button>';
  }).join('');
}
function toggleSrcType(t) {
  var i = srcTypesSel.indexOf(t);
  if (i >= 0) {
    if (srcTypesSel.length === 1) { toast('لازم نوع واحد على الأقل'); return; }
    srcTypesSel.splice(i, 1);
  } else { srcTypesSel.push(t); }
  renderSrcTypes();
}

/* ---------- شيت إعداد المصدر ---------- */
var srcEdit = null;
/* ---------- التعليق مربوط بالوجهة زي البوت ----------
   في البوت التعليق المثبت بيتحفظ لكل وجهة على حدة. الشاشة كانت بتحفظه على
   المصدر، فلو نفس الوجهة ليها كذا مصدر تتكتب كذا مرة. دلوقتي بيتحفظ في
   doc.captions مفتاحه الوجهة، وبيتكتب على المصدر كمان عشان جوب المصادر
   يفضل شغال زي ما هو. */
var CAPS_PATH = 'captions.json';
var CAPS = { data: null, sha: null, loaded: false, busy: false };

async function loadCaps(force) {
  if (!configured()) { CAPS.loaded = true; return; }
  if (CAPS.busy || (CAPS.loaded && !force)) return;
  CAPS.busy = true;
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + CAPS_PATH + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now();
    var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
    if (r.status === 404) { CAPS.data = null; CAPS.sha = null; }
    else {
      var body = await r.json();
      body = await fillBlob(body);
      CAPS.data = JSON.parse(b64decode(body.content));
      CAPS.sha = body.sha || null;
    }
  } catch (e) { /* مش حرج */ }
  CAPS.busy = false; CAPS.loaded = true;
}

async function writeCaps(dest, mode, text) {
  if (!configured()) return;
  await loadCaps();
  var doc = (CAPS.data && typeof CAPS.data === 'object') ? CAPS.data : { general: '', dests: {}, history: {} };
  doc.dests = (doc.dests && typeof doc.dests === 'object') ? doc.dests : {};
  var k = String(dest || '');
  if (!k) return;
  if (!text && mode !== 'o') delete doc.dests[k];
  else doc.dests[k] = { mode: mode, text: text || '' };
  var payload = {
    message: 'captions: ' + k + ' from mini app',
    content: b64encode(JSON.stringify(doc, null, 2)),
    branch: cfg.branch
  };
  if (CAPS.sha) payload.sha = CAPS.sha;
  var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/' + CAPS_PATH, {
    method: 'PUT',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
    body: JSON.stringify(payload)
  });
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  CAPS.data = doc;
  CAPS.sha = body && body.content ? body.content.sha : CAPS.sha;
}

/* التعليق: الأولوية لملف البوت (captions.json)، بعده ملف الشاشة، بعده تعليق المصدر */
function captionFor(target, x) {
  var k = String(target || '');
  var bot = CAPS.data && CAPS.data.dests && CAPS.data.dests[k];
  if (bot && (bot.text || bot.mode === 'o')) return { mode: bot.mode === 'o' ? 'o' : 'n', text: bot.text || '', src: 'bot' };
  var c = destCaptions()[k];
  if (c && typeof c === 'object') return { mode: c.mode === 'o' ? 'o' : 'n', text: c.text || '', src: 'app' };
  if (x && (x.caption || x.caption_mode)) return { mode: x.caption_mode === 'o' ? 'o' : 'n', text: x.caption || '', src: 'src' };
  return { mode: 'n', text: '', src: '' };
}

function destCaptions() {
  var d = srcDoc().captions;
  return (d && typeof d === 'object') ? d : {};
}
function capWarn() {
  var fld = q('#srcCaption'), hint = q('#srcCapHint'), on = q('#srcCapMode .chip.on');
  if (!fld || !hint) return;
  var m = on ? on.dataset.m : '';
  var txt = String(fld.value || '').trim();
  if (m === 'n' && txt) {
    hint.textContent = 'الوضع «بدون نص»: التعليق المحفوظ ده (' + txt.length + ' حرف) مش هيتنشر. دوس «تعليقي اللي تحت» لو عايزه ينزل.';
    hint.style.color = 'var(--bad)';
  } else {
    hint.textContent = capModeText(m);
    hint.style.color = '';
  }
}
function loadCaptionFor(target) {
  target = resolveDestName(target || '');
  var x = srcList().filter(function (s) { return s.id === srcEdit; })[0] || {};
  var c = captionFor(target, x);
  var fld = q('#srcCaption');
  if (fld) {
    fld.value = c.text;
    fld.oninput = function () {
      var on = q('#srcCapMode .chip.on');
      if (this.value.trim() && on && on.dataset.m === 'n') pickCapMode('c');
      capWarn();
    };
  }
  pickCapMode(c.mode);
  capWarn();
  var lbl = q('#srcCapDest');
  if (lbl) {
    // الآيدي بيتعرض في bdi عشان علامة السالب ما تقفزش في وسط الكلام العربي
    lbl.textContent = target
      ? ('تعليق الوجهة المختارة فوق' + (c.src === 'bot' ? ' — من البوت' : c.src === 'app' ? ' — محفوظ من الشاشة' : c.src === 'src' ? ' — من إعداد المصدر' : ' — مفيش تعليق محفوظ'))
      : 'التعليق — اختار الوجهة الأول';
  }
}

async function openSrc(id) {
  var x = srcList().filter(function (s) { return s.id === id; })[0];
  if (!x) return;
  srcEdit = id;
  // أسماء الوجهات بتيجي من destinations.json — من غير التحميل ده القايمة فاضية
  // والاسم اللي بيكتبه كان بيتحفظ كنص بدل الآيدي
  try { await loadRepoDests(); } catch (e) { }
  q('#srcTitle').textContent = x.handle || x.chat || x.url || 'إعداد المصدر';
  q('#srcTitle').setAttribute('dir', 'auto');
  q('#srcTarget').value = x.target ? (DEST_NAMES[String(x.target)] || x.target) : '';
  q('#srcTarget').setAttribute('dir', 'auto');

  q('#srcReaction').value = x.reaction || '';
  q('#srcPerRun').value = String(num(x.per_run) || perRun());
  srcTypesSel = ((x.types && x.types.length) ? x.types : ['video']).map(normSrcType);
  renderSrcTypes();
  q('#destList2').innerHTML = destOptionsHtml();
  q('#srcEmojis').innerHTML = ['🔥', '❤️', '👍', '😍', '🎉', '👌'].map(function (e) {
    return '<button class="mini" style="height:34px;padding:0 10px" onclick="setReaction(\'' + e + '\')">' + e + '</button>';
  }).join('');
  loadCaps().then(function () { loadCaptionFor(q('#srcTarget') ? q('#srcTarget').value.trim() : (x.target || '')); });
  loadCaptionFor(x.target || '');
  q('#srcWrap').classList.add('on');
  document.body.classList.add('sheetOn');
}
function pickCapMode(m) {
  qa('#srcCapMode .chip').forEach(function (c) { c.classList.toggle('on', c.dataset.m === m); });
  capWarn();
}
function setReaction(e) { q('#srcReaction').value = e; }
function closeSrc() { q('#srcWrap').classList.remove('on'); document.body.classList.remove('sheetOn'); srcEdit = null; }

async function saveSrc() {
  var id = srcEdit;
  if (!id) return;
  var rawTarget = q('#srcTarget').value.trim();
  var target = resolveDestName(rawTarget);
  if (rawTarget && target === rawTarget && !/^-?\d+$/.test(target) && !/^@/.test(target)) {
    toast('الوجهة «' + rawTarget + '» مش معروفة للصفحة. اختارها من القايمة اللي بتظهر وانت بتكتب، أو الصق الآيدي (-100…)');
    return;
  }
  if (target) rememberDest(target);   // وجهة المصدر تتحفظ في قايمة الوجهات زي وجهات الطابور
  var caption = q('#srcCaption').value.trim();
  var reaction = q('#srcReaction').value.trim();
  var per = parseInt(String(q('#srcPerRun').value || '').replace(/[^0-9]/g, ''), 10);
  var onChip = q('#srcCapMode .chip.on');
  var mode = onChip ? onChip.dataset.m : 'n';
  closeSrc();
  busy(true);
  try {
    await writeSources(function (doc) {
      (doc.sources || []).forEach(function (x) {
        if (x.id !== id) return;
        x.target = target || null;
        x.caption_mode = mode;
        x.caption = caption || null;
        if (target) {
          doc.captions = (doc.captions && typeof doc.captions === 'object') ? doc.captions : {};
          doc.captions[String(target)] = { mode: mode, text: caption || '' };
        }
        x.reaction = reaction || null;
        x.types = srcTypesSel.slice();
        if (per > 0) x.per_run = Math.min(per, 200);
        x.updated_at = new Date().toISOString();
      });
      return doc;
    }, 'sources: edit ' + id);
    if (target) { try { await writeCaps(target, mode, caption); } catch (e) { toast('التعليق مش اتحفظ في ملف البوت — المصدر اتحفظ'); } }
    renderFixedSources();
    toast('إعداد المصدر اتحفظ');
  } catch (e) {
    toast((e && e.text) || 'مش اتحفظ');
  } finally { busy(false); }
}

async function setPerRun(v) {
  var n = parseInt(String(v || '').replace(/[^0-9]/g, ''), 10);
  if (!n || n < 1) { toast('الرقم لازم يكون ١ على الأقل'); renderFixedSources(); return; }
  if (n > 200) n = 200;
  busy(true);
  try {
    await writeSources(function (doc) { doc.defaults = doc.defaults || {}; doc.defaults.per_run = n; return doc; }, 'sources: per_run ' + n);
    renderFixedSources();
    toast('كل دورة بقت ' + n + ' ملف');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

async function toggleSource(id) {
  busy(true);
  try {
    var now = null;
    await writeSources(function (doc) {
      (doc.sources || []).forEach(function (x) {
        if (x.id === id) { x.enabled = (x.enabled === false); x.updated_at = new Date().toISOString(); now = x.enabled; }
      });
      return doc;
    }, 'sources: toggle ' + id);
    renderFixedSources();
    toast(now ? 'المصدر رجع شغال' : 'المصدر اتوقف — اللي ابتدى بيكمّل');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

async function removeSource(id, confirm) {
  if (!confirm) { SRC.confirm = id; renderFixedSources(); return; }
  busy(true);
  try {
    await writeSources(function (doc) {
      doc.sources = (doc.sources || []).filter(function (x) { return x.id !== id; });
      return doc;
    }, 'sources: remove ' + id);
    SRC.confirm = null;
    renderFixedSources();
    toast('المصدر اتشال من القايمة');
  } catch (e) { toast((e && e.text) || 'مش اتحفظ'); }
  finally { busy(false); }
}

async function addSourcesFrom(parsed, type, dest) {
  var added = [], dup = 0;
  var newTypes = type ? [normSrcType(type)] : ALL_MEDIA.slice();
  var tkey = function (arr) { return (arr && arr.length ? arr : ALL_MEDIA).slice().sort().join(','); };
  await writeSources(function (doc) {
    doc.sources = doc.sources || [];
    parsed.forEach(function (p) {
      // نفس القناة مرتين مسموحة لو النوع مختلف (فيديو لوحده، وصور لوحدها)
      var exists = doc.sources.some(function (x) {
        var same = x && ((p.handle && x.handle === p.handle) || (p.chat && x.chat === p.chat) || (p.url && x.url === p.url));
        if (!same) return false;
        return tkey(x.types) === tkey(newTypes);
      });
      if (exists) { dup++; return; }
      doc.sources.push({
        id: 'src-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        kind: 'channel',
        url: p.url || (p.handle ? 'https://t.me/' + String(p.handle).replace(/^@/, '') : null),
        handle: p.handle || null,
        chat: p.chat || null,
        types: newTypes.slice(),
        target: dest || null,
        per_run: perRun(),
        enabled: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      });
      added.push(p.handle || p.chat);
    });
    return doc;
  }, 'sources: add ' + parsed.length + ' channel(s) from mini app');
  return { added: added.length, dup: dup };
}

var PAGE_VER = 'v6i';
/* v3m: تنزيل كل ملفات الريبو — بيتبني في المتصفح من شجرة الريبو
   (الطريقة القديمة كانت بتحوّل لسيرفر تاني مش بيسمح للمتصفح، فكانت بتفشل دايمًا) */
var CRC_TBL = (function () {
  var t = new Int32Array(256);
  for (var n = 0; n < 256; n++) {
    var c = n;
    for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(u8) {
  var c = -1;
  for (var i = 0; i < u8.length; i++) c = CRC_TBL[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function makeZip(entries) {
  function u16(v) { return [v & 255, (v >>> 8) & 255]; }
  function u32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }
  var d = new Date();
  var dTime = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
  var dDate = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
  var parts = [], central = [], off = 0;
  entries.forEach(function (e) {
    var nb = new TextEncoder().encode(e.name);
    var crc = crc32(e.data), n = e.data.length;
    parts.push(new Uint8Array([].concat([80, 75, 3, 4], u16(20), u16(0), u16(0), u16(dTime), u16(dDate),
      u32(crc), u32(n), u32(n), u16(nb.length), u16(0))), nb, e.data);
    central.push(new Uint8Array([].concat([80, 75, 1, 2], u16(20), u16(20), u16(0), u16(0), u16(dTime), u16(dDate),
      u32(crc), u32(n), u32(n), u16(nb.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off))), nb);
    off += 30 + nb.length + n;
  });
  var cSize = central.reduce(function (a, b) { return a + b.length; }, 0);
  var end = new Uint8Array([].concat([80, 75, 5, 6], u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(cSize), u32(off), u16(0)));
  return new Blob(parts.concat(central, [end]), { type: 'application/zip' });
}
async function grabRepo() {
  var base = cfg.api + '/repos/' + cfg.repo;
  try {
    toast('بيجهّز الأرشيف…');
    var tr = await fetch(base + '/git/trees/' + encodeURIComponent(cfg.branch) + '?recursive=1',
      { headers: ghHeaders(), cache: 'no-store' });
    var tj = await tr.json().catch(function () { return null; });
    if (!tr.ok || !tj) { toast('مش قادر أقرا الريبو: ' + (tj && tj.message ? tj.message : tr.status)); return; }
    var blobs = (tj.tree || []).filter(function (n) { return n.type === 'blob'; });
    if (!blobs.length) { toast('مفيش ملفات في الريبو'); return; }
    var entries = [];
    var P = 6;
    for (var i0 = 0; i0 < blobs.length; i0 += P) {
      var grp = blobs.slice(i0, i0 + P);
      var res = await Promise.all(grp.map(async function (nb) {
        try {
          var br = await fetch(base + '/git/blobs/' + nb.sha, { headers: ghHeaders(), cache: 'no-store' });
          if (!br.ok) return null;
          var bj = await br.json();
          var raw = atob(String(bj.content || '').replace(/\s/g, ''));
          var u8 = new Uint8Array(raw.length);
          for (var k = 0; k < raw.length; k++) u8[k] = raw.charCodeAt(k);
          return { name: nb.path, data: u8 };
        } catch (e) { return null; }
      }));
      res.forEach(function (r) { if (r) entries.push(r); });
    }
    if (!entries.length) { toast('مش قادر أنزّل أي ملف من الريبو'); return; }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(makeZip(entries));
    a.download = String(cfg.repo).replace('/', '-') + '.zip';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    toast('اتنزّل ' + entries.length + ' ملف');
  } catch (e) {
    toast('فشل التنزيل: ' + (e && e.message ? e.message : 'خطأ'));
  }
}

/* v3i: تنزيل ملف من الريبو للجهاز (بالتوكن المحفوظ في المتصفح) */
async function grabFile(path) {
  path = path || '.github/workflows/copy.yml';
  try {
    var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + path.split('/').map(encodeURIComponent).join('/') +
              '?ref=' + encodeURIComponent(cfg.branch);
    var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
    var j = await r.json().catch(function () { return null; });
    if (!r.ok || !j) { toast('مش قادر أقرا الملف: ' + (j && j.message ? j.message : r.status)); return; }
    var bin = atob(String(j.content || '').replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var text = new TextDecoder('utf-8').decode(bytes);
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = path.split('/').pop();
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    toast('اتنزّل: ' + path.split('/').pop());
  } catch (e) {
    toast('فشل التنزيل');
  }
}

function renderSetup() {
  var box = q('#setupBox');
  box.innerHTML =
    '<div class="card">' +
      '<div class="card-h"><label>ربط الصفحة بالطابور</label></div>' +
      '<p class="note" style="margin:0 0 10px">التوكن بيتحفظ في المتصفح ده بس، ومش بيتبعت لأي حد غير جيت هاب.</p>' +
      '<label class="fld"><span>الريبو</span><input id="cfgRepo" dir="ltr" value="' + esc(cfg.repo) + '"></label>' +
      '<label class="fld"><span>مسار ملف الطابور</span><input id="cfgPath" dir="ltr" value="' + esc(cfg.path) + '"></label>' +
      '<label class="fld"><span>الفرع</span><input id="cfgBranch" dir="ltr" value="' + esc(cfg.branch) + '"></label>' +
      '<label class="fld"><span>التوكن (repo scope)</span><input id="cfgToken" dir="ltr" type="password" placeholder="ghp_…" value="' + esc(cfg.token) + '"></label>' +
      '<div class="sheet-acts" style="margin-top:4px">' +
        '<button class="btn" onclick="saveSetup()">حفظ واختبار</button>' +
        '<button class="btn ghost" onclick="clearToken()">امسح التوكن</button>' +
      '</div>' +
      '<div class="sheet-acts" style="margin-top:8px">' +
        '<button class="btn ghost" onclick="grabRepo()">نزّل ملفات الريبو</button>' +
      '</div>' +
      '<p class="note" id="verLine" style="margin:6px 0 0">نسخة الصفحة: ' + PAGE_VER + '</p>' +
      '<p class="note">التوكن محتاج صلاحية Contents: read/write على الريبو ده عشان يقرأ ويكتب ملف الطابور، وصلاحية Actions: write لو عايز يشغّل الـworkflow.</p>' +
    '</div>' +
    '<div class="card">' +
      '<div class="card-h"><label>حالة الاتصال</label></div>' +
      '<p class="note" style="margin:0">' + esc(connectionText()) + '</p>' +
    '</div>' +
    opsCard() +
    '<div class="card">' +
      '<div class="card-h"><label>مفاتيح بحث الصور (اختياري)</label></div>' +
      '<p class="note" style="margin:0 0 10px">ويكيميديا كومنز ومكتبة الكونجرس وناسا شغالين من غير أي مفتاح. المفاتيح دي بتزوّد مصادر، وبتتحفظ في المتصفح ده بس.</p>' +
      '<label class="fld"><span>مفتاح بيكسيلز</span><input id="kPexels" dir="ltr" placeholder="اختياري" value="' + esc(imgKeys().pexels || '') + '"></label>' +
      '<label class="fld"><span>Openverse client id</span><input id="kOvId" dir="ltr" placeholder="اختياري" value="' + esc(imgKeys().openverseId || '') + '"></label>' +
      '<label class="fld"><span>Openverse client secret</span><input id="kOvSecret" dir="ltr" type="password" placeholder="اختياري" value="' + esc(imgKeys().openverseSecret || '') + '"></label>' +
      '<div class="sheet-acts" style="margin-top:4px"><button class="btn ghost" onclick="saveImgKeys()">حفظ المفاتيح</button></div>' +
    '</div>' +
    renderSourcesCard() +
    '<div class="card">' +
      '<div class="card-h"><label>المعاينة</label></div>' +
      '<p class="note" style="margin:0 0 10px">سايبها فاضية = المعاينة بتمشي على GitHub Actions (أبطأ، بس من غير أي إعداد). لو حطيت رابط Worker بتبقى فورية.</p>' +
      '<label class="fld"><span>رابط الـWorker (اختياري)</span><input id="cfgPvWorker" dir="ltr" placeholder="https://preview.xxx.workers.dev" value="' + esc(cfg.previewWorker || '') + '"></label>' +
      '<label class="fld"><span>مسار ملف المعاينة</span><input id="cfgPvPath" dir="ltr" value="' + esc(cfg.previewPath || 'preview.json') + '"></label>' +
      '<div class="sheet-acts" style="margin-top:4px"><button class="btn ghost" onclick="savePvCfg()">حفظ إعداد المعاينة</button></div>' +
    '</div>';
  setTimeout(function () { try { opsLoad(false); } catch (e) { } }, 0);
}

function connectionText() {
  if (!configured()) return 'مفيش توكن محفوظ. الصفحة هتقول "مش متظبط" في كل حاجة لحد ما تحطه.';
  if (state.loading) return 'بيتأكد من الاتصال…';
  if (state.error) return state.error.text;
  if (state.missing) return 'الاتصال شغال، وملف الطابور لسه مش موجود. أول لينك هيعمله.';
  return 'الاتصال شغال، والطابور مقروء (' + links().length + ' لينك).';
}


/* ---------- المسودة: اللينك والوجهة بيفضلوا موجودين مهما اتغيّر النوع أو اتعاد الرسم ---------- */
function draftKey() { return state.view === 'telegram' ? 'telegram' : 'web'; }
/* v20261230R: وقت المعاينة state.view بتبقى 'preview'، فـdraftKey كانت ترجّع
   'web' — يعني النوع والوجهة بتضيع والمهمة تروح لقناة النشر. المفتاح بيتقفل
   على الشاشة اللي المعاينة جت منها. */
function activeKey() {
  return (state.view === 'preview' && state.pvKey) ? state.pvKey : draftKey();
}
/* التابين بيرسموا نفس الـids، فالبحث لازم يكون جوه كارت التاب الظاهر مش في الصفحة كلها */
function composeRoot() { return q(state.view === 'telegram' ? '#composeBox' : '#composeBoxWeb'); }
function cq(sel) { var r = composeRoot(); return r ? q(sel, r) : null; }
function curDraft() {
  var k = activeKey();
  if (!state.draft[k] || typeof state.draft[k] !== 'object') state.draft[k] = { paste: '', dest: '' };
  if (typeof state.draft[k].paste !== 'string') state.draft[k].paste = '';
  if (typeof state.draft[k].dest !== 'string') state.draft[k].dest = '';
  return state.draft[k];
}
function saveDraft() { try { localStorage.setItem(DRAFT_LS, JSON.stringify(state.draft)); } catch (e) { } }
function clearDraft(key) { state.draft[key || activeKey()] = { paste: '', dest: '' }; saveDraft(); }
function draftLines() { return curDraft().paste.split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }

function onRange(el) {
  var d = curDraft();
  var v = String(el.value || '').replace(/[^0-9]/g, '');
  if (el.id === 'rangeFrom') d.from = v ? parseInt(v, 10) : null;
  else d.to = v ? parseInt(v, 10) : null;
  if (d.from && d.to && d.to < d.from) d.to = d.from;
  saveDraft();
}

/* لو كتب اسم وجهة معروفة، بنحوّله لرقمها بدل ما يتبعت اسم مش معروف للبوت */
function resolveDestName(v) {
  var t = String(v || '').trim();
  if (!t) return '';
  if (/^-?\d+$/.test(t) || /^@/.test(t)) return t;
  var hit = '';
  Object.keys(DEST_NAMES).forEach(function (id) {
    if (String(DEST_NAMES[id]).trim().toLowerCase() === t.toLowerCase()) hit = id;
  });
  return hit || t;
}

function pickDest(id) {
  var d = curDraft();
  d.dest = (String(d.dest || '') === String(id)) ? '' : String(id);
  saveDraft();
  renderCompose();
  toast(d.dest ? ('الوجهة: ' + destName(d.dest)) : 'الوجهة الافتراضية');
}

function destNowText() {
  var d = curDraft();
  var v = String(d.dest || '').trim();
  if (!v) return 'الوجهة: الافتراضية (اللي متسجلة في البوت)';
  var nm = DEST_NAMES[String(v)];
  return 'الوجهة اللي هتتبعت عليها: ' + (nm ? (nm + ' (' + v + ')') : v) + (/^-?\d+$/.test(v) ? ' — رقم قناة' : '');
}
function renderDestNow() {
  var el = cq('#destNow');
  if (el) el.textContent = destNowText();
}
function onDraft(kind, val) {
  var d = curDraft();
  d[kind] = val;
  saveDraft();
  if (kind === 'paste') updatePasteCount();
  if (kind === 'dest') renderDestNow();
  renderTypeHint();
  renderParseCard();
  renderFoot();
}
function updatePasteCount() {
  var el = cq('#pasteCount');
  if (!el) return;
  var n = draftLines().length;
  el.textContent = n + (n === 1 ? ' لينك' : ' لينكات');
}
function renderTypeHint() {
  var el = cq('#typeHint');
  if (!el) return;
  var t = state.types[state.view === 'telegram' ? 'telegram' : 'web'][0];
  var n = draftLines().length;
  el.textContent = n ? ('اللينكات دي هتتنزل كـ: ' + typeLabel(t)) : 'اختار النوع، واللينكات بتفضل زي ما هي';
}
function chipHtml(types) {
  return [['video', 'فيديو'], ['images', 'صور'], ['doc', 'PDF'], ['audio', 'صوت']].map(function (t) {
    var on = types.indexOf(t[0]) >= 0;
    return '<button class="chip' + (on ? ' on' : '') + '" onclick="toggleType(\'' + t[0] + '\')">' + typeIcon(t[0]) + t[1] + '</button>';
  }).join('');
}
/* تغيير النوع بيحدّث الشرائح والسطر بس — مش بيعيد بناء الخانة */
function renderChips() {
  var row = cq('#chipsRow');
  if (row) row.innerHTML = chipHtml(state.types[state.view === 'telegram' ? 'telegram' : 'web']);
  renderTypeHint();
  renderParseCard();
}

/* لينك البوست بأي شكل من صوره (t.me/c رقم/بوست مالوش url جاهز في التحليل) */
function postUrlOf(p) {
  if (p && p.url) return p.url;
  if (p && p.chat && p.post) return 'https://t.me/c/' + String(p.chat).replace(/^-100/, '') + '/' + p.post;
  if (p && p.handle && p.post) return 'https://t.me/' + String(p.handle).replace(/^@/, '') + '/' + p.post;
  return '';
}

/* السطر ده اتعمل قبل كده؟ بنبص في الطابور وفي السجل — قبل ما يتبعت أي طلب */
function dupInfo(p) {
  if (p.kind === 'channel') {
    var reg = sourceForUrl(p.url) || null;
    if (!reg && p.handle) {
      var list = (SRC.data && SRC.data.sources) || [];
      for (var i = 0; i < list.length; i++) {
        var h = String(list[i].handle || '').replace(/^@/, '').toLowerCase();
        if (h && h === String(p.handle).replace(/^@/, '').toLowerCase()) { reg = list[i]; break; }
      }
    }
    if (!reg && p.chat) {
      var l2 = (SRC.data && SRC.data.sources) || [];
      for (var k = 0; k < l2.length; k++) {
        if (String(l2[k].chat || '') === String(p.chat) || String(l2[k].chat_id || '') === String(p.chat)) { reg = l2[k]; break; }
      }
    }
    if (reg) return { kind: 'src', text: 'المصدر ده متسجل بالفعل في المصادر الثابتة (' + (reg.title || reg.handle || reg.chat) + ') — بينزل لوحده كل دورة' };
    return null;
  }
  if (p.kind !== 'post') return null;
  var key = postUrlOf(p);
  var q = links().filter(function (l) { return sameUrl(l.url, key); })[0];
  if (q) {
    var st = stateAr(q.state);
    if (st === 'اترفع') return { kind: 'led', text: 'اللينك ده اتنزّل قبل كده ✓' };
    if (st === 'فشل') return { kind: 'q', text: 'اللينك ده فشل قبل كده — لو دخّلته تاني هيتعاد مرة' };
    if (st === 'محجوب') return { kind: 'q', text: 'اللينك ده محجوب قبل كده — مش هينزل' };
    return { kind: 'q', text: 'اللينك ده لسه في الطابور — حالته: ' + st };
  }
  var ent = ((LEDGER.data && LEDGER.data.entries) || []).filter(function (e) { return sameUrl(e.url, key); })[0];
  if (ent) {
    return { kind: 'led', text: ent.state === 'done' ? 'اللينك ده اتنزّل قبل كده ✓' : 'اللينك ده فشل قبل كده — لو دخل تاني هيتعاد' };
  }
  return null;
}

/* كارت «اللي هيحصل»: كل سطر ونوعه والسبب لو اترفض — قبل أي طلب للسيرفر */
/* ---------- لينك بيوصّل لحساب مش فيديو: نعرّفه ونعرض نزّل الحساب ---------- */
function profileOf(u) {
  // v5y: البروفايل الصريح بس. أي لينك فيه جزء زيادة بعد اسم الحساب
  // (photo/123 · reel/abc · shorts/abc · posts/123 · videos/123 · permalink.php)
  // هو عنصر واحد مش حساب — وقبل كده كان بيطلع زرار «نزّل الحساب كله»
  // ويبعت لينك البروفايل، فالباك-إند ما يشوفش إنه كان عنصر واحد.
  var s = String(u || '').trim();
  if (!s) return null;
  // لينكات تيك توك المختصرة: مش باين منها اسم حساب، والباك-إند بيحلّها.
  if (/^https?:\/\/(vm|vt)\.tiktok\.com\//i.test(s) || /^https?:\/\/(www\.)?tiktok\.com\/t\//i.test(s)) {
    return { handle: '', platform: 'tiktok', url: s, short: true };
  }
  var m;
  m = s.match(/tiktok\.com\/@([A-Za-z0-9._]+)\/?(?:[?#].*)?$/i);
  if (m) return { handle: m[1], platform: 'tiktok', url: profileUrl('tiktok', m[1]) };
  m = s.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/media)?\/?(?:[?#].*)?$/i);
  if (m && !/^(home|i|search|explore|hashtag|settings|intent|messages|notifications|compose|share)$/i.test(m[1])) return { handle: m[1], platform: 'twitter', url: profileUrl('twitter', m[1]) };
  m = s.match(/instagram\.com\/([A-Za-z0-9._]+)\/?(?:[?#].*)?$/i);
  if (m) return { handle: m[1], platform: 'instagram', url: profileUrl('instagram', m[1]) };
  m = s.match(/youtube\.com\/(?:@|c\/|user\/)([A-Za-z0-9._-]+)(?:\/(?:videos|shorts))?\/?(?:[?#].*)?$/i);
  if (m) return { handle: m[1], platform: 'youtube', url: profileUrl('youtube', m[1]) };
  m = s.match(/facebook\.com\/([A-Za-z0-9._-]+)(?:\/videos)?\/?(?:[?#].*)?$/i);
  // v5z: أسماء مش صفحات (watch/reel/share/groups/videos) وأي *.php = عنصر واحد مش حساب
  if (m && !/\.php$/i.test(m[1]) && !/^(watch|reel|reels|share|groups|videos|photo|story)$/i.test(m[1])) {
    return { handle: m[1], platform: 'facebook', url: profileUrl('facebook', m[1]) };
  }
  return null;
}
function profileUrl(plat, h) {
  if (plat === 'twitter') return 'https://x.com/' + h;
  if (plat === 'tiktok') return 'https://www.tiktok.com/@' + h;
  if (plat === 'instagram') return 'https://www.instagram.com/' + h;
  if (plat === 'youtube') return 'https://www.youtube.com/@' + h;
  if (plat === 'facebook') return 'https://www.facebook.com/' + h;
  return '';
}
/* من سبب الفشل: «اللينك بيوصّل لحساب مش فيديو (@x)» */
function accountFromError(err, url) {
  var t = String(err || '');
  if (!/حساب/.test(t)) return null;
  var m = t.match(/@([A-Za-z0-9._]{2,})/);
  if (!m) return null;
  var p = profileOf(url) || {};
  var plat = p.platform || (/tiktok/i.test(String(url)) ? 'tiktok' : /instagram/i.test(String(url)) ? 'instagram' : /youtu/i.test(String(url)) ? 'youtube' : /facebook/i.test(String(url)) ? 'facebook' : '');
  if (!plat) return null;
  return { handle: m[1], platform: plat, url: profileUrl(plat, m[1]) };
}
function askBulkShort(url, target) {
  state.bulkAsk = { url: String(url || ''), target: String(target || '') };
  render();
}
function cancelBulkShort() {
  state.bulkAsk = null;
  render();
}
function startBulkShort() {
  var a = state.bulkAsk || {};
  state.bulkAsk = null;
  if (!a.url) return;
  downloadBulk(a.url, a.target || '');
}
function accountBtnHtml(url, err, target) {
  // زرار «نزّل الحساب كله» يظهر بس لما اللينك نفسه حساب (فيه @اسم).
  // قبل كده كنا بنستنتج الحساب من نص الخطأ، فلينك فيديو فشل كان بيعرض
  // «نزّل الحساب كله» — وده مش اللي هو عايزه.
  var a = profileOf(url);
  if (a && a.short) {
    var ask = state.bulkAsk;
    if (ask && ask.url === a.url) {
      return '<p class="note" style="margin:8px 0 0;color:#0e5f8a">ده لينك مختصر، فمش باين منه هو حساب ولا فيديو.<br>' +
          'لو طلع حساب: هيتنزّل كل فيديوهاته وكل واحد يتبعت على الوجهة. لو طلع فيديو: هيتنزّل الفيديو لوحده.</p>' +
        '<button class="btn sm" style="margin-top:8px" onclick="startBulkShort()">✅ أكمل ونزّل</button>' +
        '<button class="btn sm ghost" style="margin-top:8px" onclick="cancelBulkShort()">✖️ إلغاء</button>';
    }
    return '<button class="btn sm" style="margin-top:8px" onclick="askBulkShort(\'' + jsq(a.url) + '\',\'' + jsq(target || '') + '\')">' +
        'نزّل اللي في اللينك (حساب أو فيديو)</button>' +
      '<p class="note" style="margin:6px 0 0">ده لينك تيك توك مختصر، فمش باين منه اسم الحساب — التشغيل بيحلّه الأول، ولو طلع حساب بينزّل كل فيديوهاته، ولو طلع فيديو واحد بينزّل الفيديو.' +
      (target ? ' الوجهة: ' + esc(destName(target)) : ' الوجهة: الأساسية') + '.</p>' +
      '<button class="btn sm ghost" style="margin-top:8px" onclick="downloadAccount(\'' + jsq(a.url) + '\',\'' + jsq(target || '') + '\')">' +
        'أو ضيف اللي فيه للطابور بس</button>';
  }
  if (!a) {
    var guess = accountFromError(err, url);
    if (guess) return '<p class="note" style="margin:8px 0 0">الخطأ بيقول إن اللينك وصّل لحساب <bdi dir="ltr">@' + esc(guess.handle) + '</bdi> مش لفيديو. افتح الفيديو في تيك توك، دوس «مشاركة» ← «نسخ الرابط»، والصق اللينك الصح.</p>';
    return '';
  }
  return '<button class="btn sm" style="margin-top:8px" onclick="downloadBulk(\'' + jsq(a.url) + '\',\'' + jsq(target || '') + '\')">' +
      'نزّل الحساب (@' + esc(a.handle) + ') كله وابعته</button>' +
    '<p class="note" style="margin:6px 0 0">تشغيل واحد: بيسرد الحساب، وبعدين بينزّل كل فيديو ويبعته على الوجهة فورًا' +
    (target ? ' (' + esc(destName(target)) + ')' : ' (الوجهة الأساسية)') +
    '، بفاصل ٥–١٥ ثانية بين فيديو والتاني. اللي اتنشر قبل كده بيتخطى.</p>' +
    '<button class="btn sm ghost" style="margin-top:8px" onclick="downloadAccount(\'' + jsq(a.url) + '\',\'' + jsq(target || '') + '\')">' +
      'أو ضيفهم للطابور بس (@' + esc(a.handle) + ')</button>' +
    '<p class="note" style="margin:6px 0 0">الطابور بيمشي مهمة واحدة في كل تشغيل — أبطأ، بس بيديك سيطرة على كل فيديو.</p>' +
    (BULK.last && BULK.last.state && !/^(done|done_with_failures|stopped|failed)$/.test(String(BULK.last.state))
      ? '<p class="note" style="margin:6px 0 0;color:#0e5f8a">شغال دلوقتي: ' + esc(String(BULK.last.done || 0)) + ' من ' + esc(String(BULK.last.total || 0)) + '</p>'
      : '');
}
var ACCT = { at: 0, before: null, url: '', busy: false, done: false };
var BULK = { at: 0, url: '', busy: false, done: false, last: null, runId: null };
async function bulkStatus() {
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/contents/bulk-status.json?ref=' + encodeURIComponent(cfg.branch), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) return null;
    var b = await r.json();
    b = await fillBlob(b);
    if (!b || !b.content) return null;
    var bin = atob(String(b.content).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch (e) { return null; }
}
async function findBulkRun() {
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/actions/workflows/bulk.yml/runs?per_page=8&branch=' + encodeURIComponent(cfg.branch), { headers: ghHeaders(), cache: 'no-store' });
    var body = await r.json().catch(function () { return null; });
    var runs = (body && body.workflow_runs) || [];
    for (var i = 0; i < runs.length; i++) {
      var t = new Date(runs[i].created_at || 0).getTime();
      if (t >= BULK.at - 60000) return runs[i];
    }
  } catch (e) { /* المتابعة مش حرجة */ }
  return null;
}
/* المتابعة بتتحفظ، فتحديث الصفحة أو قفلها ما بيضيّعهاش */
function saveBulk() {
  try {
    if (BULK.done) localStorage.removeItem('tgcopy.bulk');
    else localStorage.setItem('tgcopy.bulk', JSON.stringify({ at: BULK.at, url: BULK.url, runId: BULK.runId }));
  } catch (e) { }
}
function restoreBulk() {
  try {
    var b = JSON.parse(localStorage.getItem('tgcopy.bulk') || 'null');
    if (b && b.at && Date.now() - b.at < 6 * 3600000) { BULK.at = b.at; BULK.url = b.url; BULK.runId = b.runId; pollBulk(); }
  } catch (e) { }
}
async function pollBulk() {
  if (!BULK.at || BULK.busy || BULK.done) return;
  BULK.busy = true;
  try {
    // معرّف التشغيل هو اللي بيحدد الحالة — مش الوقت. من غيره الصفحة تقدر
    // تعرض نتيجة تشغيل قديم خلص من دقايق.
    if (!BULK.runId) {
      var run0 = await findBulkRun();
      if (run0) BULK.runId = String(run0.id);
      else { return; }
    }
    var st = await bulkStatus();
    if (st && String(st.run_id || '') === String(BULK.runId)) {
      BULK.last = st;
      if (/^(done|done_with_failures|stopped|failed)$/.test(String(st.state || ''))) {
        BULK.done = true;
        await load(false);
        toast('خلص: ' + (st.done || 0) + ' اتنشر · ' + (st.failed || 0) + ' فشل · ' + (st.skipped || 0) + ' اتخطى من ' + (st.total || 0));
        return;
      }
      await load(false);
      toast('شغال: ' + (st.done || 0) + ' من ' + (st.total || 0));
      return;
    }
    var run = await findBulkRun();
    if (run && String(run.id) === String(BULK.runId) && run.status === 'completed') {
      BULK.done = true;
      await load(false);
      toast(run.conclusion === 'success' ? 'التشغيل خلص — شوف السجل' : 'التشغيل خلص وفيه فشل — التفاصيل في صفحة التشغيل');
      return;
    }
  } catch (e) { /* المتابعة مش حرجة */ }
  finally {
    BULK.busy = false;
    saveBulk();
    clearTimeout(BULK.timer);
    if (!BULK.done && Date.now() - BULK.at < 6 * 3600000) BULK.timer = setTimeout(pollBulk, 10000);
  }
}
async function downloadBulk(profUrl, target) {
  if (!configured()) { openSetup(); return; }
  busy(true);
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/actions/workflows/bulk.yml/dispatches', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify({ ref: cfg.branch, inputs: { link: profUrl, target: String(target || ''), max: '0', quality: 'best', gap: '5-15', session: 'auto' } })
    });
    if (r.status === 404) throw { text: 'ملف bulk.yml مش في الريبو — ارفعه الأول' };
    if (!(r.status === 204 || r.ok)) throw ghError(r, await r.json().catch(function () { return null; }));
    BULK.at = Date.now(); BULK.url = profUrl; BULK.done = false; BULK.last = null; BULK.runId = null;
    saveBulk();
    toast('التشغيل اتبعت — بينزّل الحساب كله ويبعته في نفس التشغيل');
    setTimeout(pollBulk, 20000);
  } catch (e) {
    toast((e && e.text) || 'التشغيل مشتغلش');
  } finally { busy(false); }
}
async function pollAccount() {
  if (!ACCT.at || ACCT.busy || ACCT.done) return;
  ACCT.busy = true;
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/actions/workflows/account.yml/runs?event=workflow_dispatch&per_page=10&branch=' + encodeURIComponent(cfg.branch), { headers: ghHeaders(), cache: 'no-store' });
    var body = await r.json().catch(function () { return null; });
    var runs = (body && body.workflow_runs) || [];
    if (!ACCT.runId) {
      var mine = runs.filter(function (x) { return new Date(x.created_at).getTime() >= ACCT.at - 60000; });
      if (mine.length) ACCT.runId = mine[mine.length - 1].id;
    }
    var run = runs.filter(function (x) { return x.id === ACCT.runId; })[0];
    if (!run || run.status !== 'completed') return;
    ACCT.done = true;
    await load(false);
    var added = links().length - ACCT.before;
    if (run.conclusion !== 'success') toast('المراجعة فشلت على السيرفر — التفاصيل في صفحة التشغيل');
    else toast(added > 0 ? ('المراجعة خلصت: اتضاف ' + added + ' للطابور') : 'المراجعة خلصت ومفيش إضافة جديدة — السبب في سجل التشغيل');
  } catch (e) { /* المتابعة مش حرجة */ }
  finally {
    ACCT.busy = false;
    if (!ACCT.done && Date.now() - ACCT.at < 20 * 60000) { clearTimeout(ACCT.timer); ACCT.timer = setTimeout(pollAccount, 15000); }
  }
}

async function downloadAccount(profUrl, target) {
  if (!configured()) { openSetup(); return; }
  busy(true);
  try {
    var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/actions/workflows/account.yml/dispatches', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify({ ref: cfg.branch, inputs: { link: profUrl, max: '30', target: String(target || ''), session: 'auto' } })
    });
    if (r.status === 404) throw { text: 'ملف account.yml مش في الريبو — ارفعه الأول' };
    if (!(r.status === 204 || r.ok)) throw ghError(r, await r.json().catch(function () { return null; }));
    ACCT.before = links().length;
    ACCT.at = Date.now();
    ACCT.done = false; ACCT.runId = null;
    ACCT.url = profUrl;
    toast('المراجعة اتبعتت — بتاخد دقيقة، وهقولك نتيجتها');
    setTimeout(pollAccount, 8000);
  } catch (e) {
    toast((e && e.text) || 'مراجعة الحساب مشتغلتش');
  } finally { busy(false); }
}

function renderParseCard() {
  var el = cq('#parseCard');
  if (!el) return;
  var isTg = state.view === 'telegram';
  var list = parsedLines();
  var type = state.types[isTg ? 'telegram' : 'web'][0] || null;
  var dest = (curDraft().dest || '').trim();
  var destTxt = dest ? destName(dest) : 'الوجهة الأساسية';
  if (!list.length) {
    el.innerHTML = '<div class="card"><div class="card-h"><label>اللي هيحصل في اللينكات دي</label><span class="hint">لسه مفيش لينكات</span></div>' +
      '<p class="note" style="margin:0">' + (isTg
        ? 'الصق بوست (t.me/اسم/رقم) أو قناة (t.me/اسم). البوست بيتعمل مرة واحدة، والقناة بتتسجل مصدر ثابت بينسخ منها من ورا لقدام.'
        : 'الصق لينك أي موقع (فيديو، صور، ملف). اللينك بيتعمل مرة واحدة على الوجهة اللي تحت.') + '</p></div>';
    return;
  }
  if (!LEDGER.loaded && configured()) loadLedger(false);
  var rows = list.map(function (p) {
    var dup = dupInfo(p);
    var sub;
    if (p.kind === 'channel') {
      sub = (p.invite ? 'مصدر ثابت (لينك دعوة) · ' : 'مصدر ثابت · ') +
        (type ? typeLabel(type) : 'النوع لسه') + ' · الوجهة: ' + esc(destTxt) +
        (p.chat ? ' · قناة داخلية ' + esc(p.chat) : '') +
        (p.invite ? ' · ' + esc(p.reason) : '');
    } else if (p.kind === 'post') {
      sub = 'بوست مرة واحدة · ' + (type ? typeLabel(type) : 'النوع لسه') + ' · الوجهة: ' + esc(destTxt);
    } else if (p.kind === 'web') {
      var prof = profileOf(p.raw);
      sub = prof
        ? (prof.short
            ? 'لينك مختصر — بيتحل لحساب أو فيديو · الوجهة: ' + esc(destTxt) + '<br>' + accountBtnHtml(p.raw, '', dest)
            : 'حساب مش فيديو (' + esc(prof.handle) + ') · الوجهة: ' + esc(destTxt) + '<br>' + accountBtnHtml(p.raw, '', dest))
        : 'لينك موقع · ' + (type ? typeLabel(type) : 'النوع لسه') + ' · الوجهة: ' + esc(destTxt);
    } else {
      sub = esc(p.reason || 'مرفوض');
    }
    if (dup) sub += '<br><span style="color:' + (dup.kind === 'src' ? '#8a6d1f' : '#0e7d5a') + '">' +
      (dup.kind === 'src' ? '⚠︎ ' : '') + esc(dup.text) + '</span>';
    var mark = (p.kind === 'post') ? '↗' : (p.kind === 'channel' || profileOf(p.raw) ? '≡' : '!');
    return '<li class="row"><span class="ava blue">' + mark + '</span>' +
      '<div class="row-main"><b dir="ltr" style="text-align:left;white-space:normal;word-break:break-all">' + esc(p.label || p.raw) + '</b>' +
        '<span style="white-space:normal;overflow:visible;text-overflow:clip;line-height:1.55' +
        ((p.kind === 'invalid') ? ';color:#8f2318' : '') + '">' + sub + '</span></div>' +
      '<span class="st ' + linkKindClass(p) + '">' + linkKindText(p) + '</span></li>';
  }).join('');
  var chans = list.filter(function (p) { return p.kind === 'channel'; }).length;
  var badN = list.filter(function (p) { return p.kind === 'invalid'; }).length;
  var posts = list.length - chans - badN;
  el.innerHTML = '<div class="card"><div class="card-h"><label>اللي هيحصل في اللينكات دي</label><span class="hint">' +
      posts + ' بوست · ' + chans + ' قناة' + (badN ? ' · ' + badN + ' مرفوض' : '') + '</span></div>' +
    '<p class="note" style="margin:0 0 8px">كل سطر هنا بيبقى مهمة في الطابور. الطابور بينزّل الفيديو ويبعته على الوجهة المكتوبة جنبه. مفيش حاجة بتتنزّل قبل ما تدوس «أضف للطابور» تحت.</p>' +
    '<ul class="rows">' + rows + '</ul>' +
    '<button class="btn sm ghost" style="margin-top:8px" onclick="setTab(\'queue\')">افتح الطابور وشوف المهام</button>' +
    (chans ? '<p class="note">القناة بتتسجل في «المصادر الثابتة» — هتلاقيها في الشاشة الرئيسية، وبتنزل على وجهتها كل دورة لحد ما توقفها.</p>' : '') +
    (badN ? '<p class="note" style="color:#8f2318">السطر المرفوض بيفضل في الخانة ومش بيدخل الطابور.</p>' : '') +
    '</div>';
}

function renderCompose() {
  var isTg = state.view === 'telegram';
  var types = state.types[isTg ? 'telegram' : 'web'];
  var chips = chipHtml(types);
  var d = curDraft();

  var dests = destinations();
  var destOpts = destOptionsHtml();
  var destChips = (dests || []).map(function (id) {
    var on = String(d.dest || '') === String(id);
    return '<button class="chip' + (on ? ' on' : '') + '" onclick="pickDest(\'' + jsq(String(id)) + '\')">' + esc(destName(id)) + '</button>' +
      (on ? '<button class="mini" style="margin:0 0 0 4px" title="صحّح الاسم" onclick="renameDest(\'' + jsq(String(id)) + '\')">✎</button>' : '');
  }).join('');
  var destField = (destChips ? '<div class="chips" style="flex-wrap:wrap;gap:6px;margin-bottom:8px">' + destChips + '</div>' : '') +
    '<label class="fld"><span>أو اكتب وجهة تانية</span>' +
    '<input id="destInput" dir="auto" oninput="onDraft(\'dest\', resolveDestName(this.value))" value="' + esc(d.dest ? (DEST_NAMES[String(d.dest)] || d.dest) : '') + '" placeholder="' + (dests.length ? esc(destName(dests[0])) : 'اسم القناة أو المجموعة') + '">' +
    '</label>' +
    '<p class="note" id="destNow" style="margin:6px 0 0">' + destNowText() + '</p>' +
    '<button class="mini" style="margin-top:6px" onclick="refreshDests()">حدّث الوجهات</button>';

  var sourcesHtml = '';

  var target = isTg ? '#composeBox' : '#composeBoxWeb';
  q(target).innerHTML =
    '<div class="card">' +
      '<div class="card-h"><label>الصق اللينكات</label><span class="hint">كل لينك في سطر</span></div>' +
      '<textarea id="pasteBox" dir="ltr" spellcheck="false" oninput="onDraft(\'paste\', this.value)" placeholder="https://…">' + esc(d.paste || '') + '</textarea>' +
      '<div class="paste-foot"><span class="cnt" id="pasteCount">0 لينك</span>' +
        '<button class="mini pri" onclick="pasteFromClipboard()">لزق من الحافظة</button></div>' +
      '<p class="srcline" id="typeHint" style="margin:6px 0 0"></p>' +
    '</div>' +
    '<div id="parseCard"></div>' +
    '<div class="card"><div class="card-h"><label>نوع الملفات</label><span class="hint">اختار نوع أو أكتر — كل نوع بيبقى مهمة لوحده</span></div>' +
      '<div class="chips" id="chipsRow">' + chips + '</div></div>' +
    // «المدى» مالهاش معنى في تبويب المواقع (مفيش ترتيب بوستات) — بتظهر في تليجرام بس
    (isTg ? '<div class="card"><div class="card-h"><label>المدى</label><span class="hint">ترتيب الأحدث: ١ = الأحدث</span></div>' +
      '<div class="range-row">' +
        '<label class="fld"><span>من رقم</span><input id="rangeFrom" dir="ltr" inputmode="numeric" placeholder="١" value="' + esc(String(d.from || '')) + '" oninput="onRange(this)"></label>' +
        '<label class="fld"><span>لرقم</span><input id="rangeTo" dir="ltr" inputmode="numeric" placeholder="الآخر" value="' + esc(String(d.to || '')) + '" oninput="onRange(this)"></label>' +
      '</div>' +
      '<p class="note" style="margin:6px 0 0">سيبتها فاضية = الكل. حطّيت رقم واحد بس = من الرقم ده لآخره.</p></div>' : '') +
    '<div class="card"><div class="card-h"><label>الوجهة</label>' +
      '<button class="mini pri" onclick="openDest(null,\'draft\')">اختار من الليستة (' + ((dests || []).length) + ')</button></div>' + destField + '</div>' +
    (d.dest ? '<div class="card"><div class="card-h"><label>تعليق الوجهة</label><span class="hint">اللي هينزل مع كل بوست</span></div>' + captionEditorHtml(d.dest) + '</div>' : '') +
    '<div class="card">' + capsScreenHtml() + '</div>' +
    '<div class="card">' + chLinkBoxHtml() + '</div>' +
    sourcesHtml;

  renderRun(isTg);
  updatePasteCount();
  renderTypeHint();
  renderParseCard();
  var ta = cq('#pasteBox');
  ta.addEventListener('input', function () {
    var n = ta.value.split('\n').filter(function (l) { return l.trim(); }).length;
    q('#pasteCount').textContent = n + (n === 1 ? ' لينك' : ' لينكات');
    renderFoot();
  });
}

var CMP_CAP = { mode: 'c', dest: '' };
/* رابط البوست ← رابط القناة: t.me/c/<رقم>/<بوست> → t.me/c/<رقم>، و@اسم → t.me/اسم */
function channelLinkOf(u) {
  var t = String(u || '').trim();
  if (!t) return null;
  var m = t.match(/t(?:elegram)?\.(?:me|dog)\/c\/(\d+)(?:\/\d+)?/i);
  if (m) return { link: 'https://t.me/c/' + m[1], kind: 'قناة خاصة',
    note: 'اللينك ده بيفتح القناة لأعضائها بس. لينك يتفتح لأي حد لازم يكون دعوة (t.me/+…).' };
  m = t.match(/t(?:elegram)?\.(?:me|dog)\/([A-Za-z0-9_]{4,})(?:\/\d+)?/i);
  if (m && !/^(joinchat|c|s)$/i.test(m[1])) return { link: 'https://t.me/' + m[1], kind: 'قناة عامة', note: '' };
  m = t.match(/^@([A-Za-z0-9_]{4,})$/);
  if (m) return { link: 'https://t.me/' + m[1], kind: 'قناة عامة', note: '' };
  return null;
}
function chLinkOutHtml(v) {
  var t = String(v || '').trim();
  if (!t) return '';
  var r = channelLinkOf(t);
  if (!r) return '<p class="note" style="color:var(--bad);margin:6px 0 0">مش عارف أطلّع قناة من اللينك ده. الصق رابط بوست من تليجرام.</p>';
  return '<p class="note" style="margin:6px 0 0">' + esc(r.kind) + '</p>' +
    '<div class="paste-foot" style="margin-top:4px"><span class="cnt" dir="ltr" style="font-size:15px;font-weight:700">' + esc(r.link) + '</span>' +
    '<button class="mini pri" onclick="copyChLink()">انسخ</button></div>' +
    (r.note ? '<p class="note" style="margin:6px 0 0">' + esc(r.note) + '</p>' : '');
}
function chLinkBoxHtml() {
  var v = String((state.chLink || {}).v || '');
  return '<details class="iss" open style="margin-top:0"><summary style="cursor:pointer;font-weight:700">رابط بوست ← رابط قناة</summary>' +
    '<label class="fld" style="margin-top:8px"><span>الصق رابط البوست</span>' +
    '<input id="chLinkIn" dir="ltr" value="' + esc(v) + '" placeholder="https://t.me/c/3776927628/5590 أو @name" oninput="onChLink(this.value)"></label>' +
    '<div id="chLinkOut">' + chLinkOutHtml(v) + '</div></details>';
}
function onChLink(v) {
  state.chLink = { v: String(v || '') };
  var el = cq('#chLinkOut');
  if (el) el.innerHTML = chLinkOutHtml(v);
}
async function copyChLink() {
  var v = (cq('#chLinkIn') || {}).value || '';
  var r = channelLinkOf(v);
  if (!r) return;
  try { await navigator.clipboard.writeText(r.link); toast('اتنسخ: ' + r.link); }
  catch (e) { toast('انسخه من السطر: ' + r.link); }
}
/* شاشة كل التعليقات: كل وجهة وتعليقها — زي شاشة التعليقات في البوت */
function capsScreenHtml() {
  if (configured() && !CAPS.loaded) loadCaps(false);
  if (configured() && !ALIAS.loaded) loadAliases(false);
  var doc = CAPS.data || {};
  var dests = (destinations() || []).map(String);
  Object.keys(doc.dests || {}).forEach(function (k) { if (dests.indexOf(String(k)) < 0) dests.push(String(k)); });
  var rows = dests.map(function (k) {
    var c = captionFor(k, {});
    var txt = c.text || '';
    return '<div style="margin:0 0 12px;border-top:1px solid var(--line);padding-top:8px">' +
      '<div class="card-h" style="margin:0 0 6px"><label>' + esc(destName(k)) + '</label>' +
        '<span class="hint">' + (txt ? (txt.length + ' حرف') : 'مفيش تعليق خاص') + '</span></div>' +
      '<textarea class="capbox" dir="auto" style="min-height:64px" placeholder="تعليق ' + esc(destName(k)) + '">' + esc(txt) + '</textarea>' +
      '<div class="paste-foot" style="margin-top:4px"><span class="cnt" dir="ltr">' + esc(k) + '</span>' +
      '<button class="mini pri" onclick="saveCapRow(this)" data-dest="' + esc(k) + '">حفظ</button></div></div>';
  }).join('');
  return '<details class="iss" open style="margin-top:10px"><summary style="cursor:pointer;font-weight:700">كل تعليقات الوجهات (' + dests.length + ')</summary>' +
    '<p class="note" style="margin:8px 0 0">سيب الخانة فاضية = مفيش تعليق خاص بالوجهة دي، والبوت يستخدم تعليق البوست الأصلي.</p>' +
    '<div style="margin-top:8px">' + (rows || '<p class="note">مفيش وجهات متسجلة لسه.</p>') + '</div></details>';
}
async function saveCapRow(btn) {
  var dest = btn.getAttribute('data-dest') || '';
  var wrap = btn.closest('div').parentNode;
  var ta = wrap ? wrap.querySelector('textarea.capbox') : null;
  var text = ta ? String(ta.value || '').trim() : '';
  if (!dest) { toast('مش عارف الوجهة'); return; }
  busy(true);
  try {
    await writeCaps(dest, text ? 'c' : 'n', text);
    toast(text ? ('تعليق ' + destName(dest) + ' اتحفظ') : ('اتشال تعليق ' + destName(dest) + ' — هيرجع لتعليق البوست'));
    renderCompose();
  } catch (e) { toast((e && e.text) || 'التعليق مش اتحفظ'); }
  finally { busy(false); }
}
function captionEditorHtml(dest) {
  var k = resolveDestName(dest || '');
  if (!k) return '';
  var c = captionFor(k, {});
  if (CMP_CAP.dest !== k) { CMP_CAP.dest = k; CMP_CAP.mode = (c.mode === 'n' && !c.text) ? 'n' : 'c'; }
  var mode = CMP_CAP.mode;
  return '<div class="chips" style="margin:0 0 8px">' +
      '<button class="chip' + (mode !== 'n' ? ' on' : '') + '" onclick="setCmpCapMode(\'c\')">تعليقي</button>' +
      '<button class="chip' + (mode === 'n' ? ' on' : '') + '" onclick="setCmpCapMode(\'n\')">بدون نص</button>' +
    '</div>' +
    '<textarea id="cmpCap" dir="auto" style="min-height:92px" placeholder="التعليق اللي هينزل مع كل بوست على ' + esc(destName(k)) + '">' + esc(c.text || '') + '</textarea>' +
    '<div class="paste-foot" style="margin-top:6px"><span class="cnt">' + esc(destName(k)) + '</span>' +
      '<button class="mini pri" onclick="saveCmpCap()">حفظ التعليق</button></div>';
}
function setCmpCapMode(m) {
  CMP_CAP.mode = m;
  var d = curDraft();
  renderCompose();
  var el = q('#cmpCap'); if (el) { el.focus(); }
  if (m === 'n') { var t = q('#cmpCap'); if (t) t.value = ''; }
  void d;
}
async function saveCmpCap() {
  var dest = resolveDestName((curDraft().dest || ''));
  var el = q('#cmpCap');
  if (!dest) { toast('اختار الوجهة الأول'); return; }
  var text = el ? el.value.trim() : '';
  // نص مكتوب = «تعليقي» حتى لو الوضع كان «بدون نص» (زي شيت المصدر)
  var mode = text ? 'c' : 'n';
  busy(true);
  try {
    await writeCaps(dest, mode, text);
    toast('تعليق ' + destName(dest) + ' اتحفظ');
    renderParseCard();
  } catch (e) { toast((e && e.text) || 'التعليق مش اتحفظ'); }
  finally { busy(false); }
}

function issuesBlock(failed, ledgerBad) {
  var noLed = doneNoLedger().length;
  var items = [];
  if (failed) items.push('<button class="mini" style="color:var(--bad)" onclick="openQueue(&#39;bad&#39;)">' + failed + ' فشل أو محجوب في الطابور</button>');
  if (ledgerBad) items.push('<button class="mini" style="color:var(--bad)" onclick="openLedgerFailed()">' + ledgerBad + ' فشل في السجل</button>');
  if (noLed) items.push('<button class="mini" style="color:var(--bad)" onclick="openNoLedger()">' + noLed + ' اترفعوا من غير ما يتسجلوا</button>');
  if (!items.length) return '';
  var total = (failed || 0) + (ledgerBad || 0) + noLed;
  return '<details class="iss" style="margin-top:8px"><summary style="color:var(--bad);cursor:pointer">' +
    items.length + ' حاجات محتاجة مراجعة (' + total + ')</summary>' +
    '<div class="acts" style="flex-wrap:wrap;margin-top:6px">' + items.join('') + '</div></details>';
}
function openNoLedger() { pushNav(); state.view = 'queue'; state.tab = 'queue'; state.qFilter = 'noledger'; state.qLimit = 40; render(); }

function todayLine() {
  var now = new Date(), y = now.getFullYear(), mo = now.getMonth(), d = now.getDate();
  var isToday = function (v) { var t = toDate(v); return !!t && t.getFullYear() === y && t.getMonth() === mo && t.getDate() === d; };
  var bad = 0;
  links().forEach(function (l) {
    if (!isToday(l.updated_at || l.finished_at)) return;
    var a = stateAr(l.state);
    if ((a === 'فشل' || a === 'محجوب') && !noMedia(l)) bad++;
  });
  var ledDone = ((LEDGER.data && LEDGER.data.entries) || []).filter(function (e) {
    return isToday(e.at) && e.state === 'done' && !e.removed_at;
  }).length;
  var last = ((RUNS.items || [])[0] || {}).created_at || null;
  var parts = ['اتنشر <b>' + ledDone + '</b>', 'فشل <b' + (bad ? ' class="bad"' : '') + '>' + bad + '</b>'];
  if (last) parts.push('آخر دورة ' + esc(fmtWhenShort(last)));
  return 'النهاردة: ' + parts.join(' · ');
}

function renderRun(isTg) {
  var el = q('#runCard');
  if (!el) return;
  if (!isTg || !configured()) { el.innerHTML = ''; return; }
  if (!RUNS.loaded) loadRuns();
  var all = links();
  var running = all.filter(function (l) { return stateAr(l.state) === 'بينزل'; });
  var runs = (RUNS.items || []).filter(function (x) { return x && x.status !== 'completed'; });
  var failed = all.filter(function (l) { var a = stateAr(l.state); return (a === 'فشل' || a === 'محجوب') && !noMedia(l); }).length;
  if (!LEDGER.loaded) loadLedger();
  var ledgerBad = ledgerFailCount();
  var items = running.map(function (l) {
    var c = counters(l), dn = destinationName(l);
    var has = c.total > 0 && c.done != null;
    return '<div class="run-item" onclick="openDetail(\'' + jsq(l.id) + '\')"><b dir="auto">' + esc(shortUrl(l.url)) + '</b>' +
      '<p class="note" style="margin:0">' + (has ? c.done + ' من ' + c.total : 'بينزل، العدد لسه مش متسجل') + (dn ? ' · ' + esc(destName(dn)) : '') + '</p>' +
      (has ? '<div class="bar"><i style="width:' + Math.min(100, Math.round(c.done / c.total * 100)) + '%"></i></div>' : '') + '</div>';
  }).join('') + runs.map(function (x) {
    return '<div class="run-item"><b>دورة مصادر ' + esc(String(x.run_number || '')) + ': ' + esc(runStatusText(x.status, x.conclusion)) + '</b> ' +
      '<a href="' + esc(x.html_url || '#') + '" target="_blank" rel="noopener">اللوج</a></div>';
  }).join('');
  var title = items ? 'شغال دلوقتي'
    : state.error ? 'مش قادر أقرا الطابور'
    : !state.data ? 'بقرا الطابور…'
    : RUNS.err ? 'الطابور هادي، بس حالة المصادر مش معروفة'
    : !RUNS.loaded ? 'بقرا دورات المصادر…'
    : 'مفيش حاجة شغالة';
  var n = queuedCount();
  var todayDone = 0;
  (function () {
    var now = new Date();
    ((LEDGER.data && LEDGER.data.entries) || []).forEach(function (e) {
      var t = toDate(e.at);
      if (e.state === 'done' && !e.removed_at && t && t.toDateString() === now.toDateString()) todayDone++;
    });
  })();
  el.innerHTML = '<div class="card"><div class="run-top"><b>' + title + '</b>' +
    '<button class="stop' + (paused() ? ' on' : '') + '" onclick="toggleRun()">' + (paused() ? 'تشغيل الإرسال' : 'وقف الإرسال') + '</button></div>' +
    items +
    '<div class="numrow">' +
      '<button class="numb" onclick="openQueue(\'wait\')"><b>' + n + '</b><span>مستني</span></button>' +
      '<button class="numb' + (failed ? ' bad' : '') + '" onclick="openQueue(\'bad\')"><b>' + failed + '</b><span>مشاكل</span></button>' +
      '<button class="numb" onclick="openQueue(\'done\')"><b>' + todayDone + '</b><span>اتنشر النهاردة</span></button>' +
    '</div>' +
    (paused() ? '<p class="note" style="margin:8px 0 0">الإرسال موقوف — المهام اللي تحت مستنية، واللي شغال دلوقتي بيكمّل.</p>' : '') +
    (state.error ? '<p class="note" style="color:#8f2318">' + esc(state.error.text || 'خطأ') + '</p><button class="mini" onclick="load(false)">جرّب تاني</button> <button class="mini" onclick="openSetup()">الإعدادات</button>' : '') +
    '</div>';
}

function syncFoot() {
  var f = q('.foot'), w = q('#pasteWrap');
  var hide = ['setup', 'search', 'preview', 'filters', 'ledger'].indexOf(state.view) > -1 ||
    (state.view === 'telegram' && w && !w.open);
  if (f) f.style.display = hide ? 'none' : '';
}

function renderFoot() {
  var btn = q('#footBtn'), sub = q('#footSub'), add = q('#footAdd');
  if (add) {
    var compose = (state.view === 'telegram' || state.view === 'sites');
    add.hidden = !compose;
    add.className = 'btn ghost';   // العرض على قد النص؛ لو طويل بينزل سطر لوحده لوحده
  }
  if (state.view === 'setup') { btn.textContent = 'حفظ واختبار'; btn.className = 'btn'; sub.textContent = 'التوكن بيتحفظ في المتصفح بس'; return; }
  if (state.view === 'detail') {
    var l = links().filter(function (x) { return x.id === state.detailId; })[0];
    btn.textContent = 'رجوع للطابور';
    btn.className = 'btn';
    sub.textContent = l ? (stateLabel(l) + ' · ' + fmtSize(l.size_bytes)) : '';
    return;
  }
  if (state.view === 'queue') {
    var doneCount = links().filter(function (x) { return stateAr(x.state) === 'اترفع'; }).length;
    btn.textContent = doneCount ? ('امسح اللي خلص (' + doneCount + ')') : 'مفيش حاجة خلصت';
    btn.className = 'btn ghost';
    sub.textContent = 'المسح بيشيل السطور من الطابور، مش بيمسح الملفات';
    return;
  }
  btn.textContent = 'معاينة';
  btn.className = 'btn';
  var n = draftLines().length;
  var t = state.types[state.view === 'telegram' ? 'telegram' : 'web'];
  var pl = parsedLines();
  var chans = pl.filter(function (p) { return p.kind === 'channel'; }).length;
  var badN = pl.filter(function (p) { return p.kind === 'invalid'; }).length;
  var posts = pl.length - chans - badN;
  if (add) {
    add.textContent = chans
      ? (posts ? 'أضف (' + posts + ' بوست · ' + chans + ' قناة)' : (chans === 1 ? 'أضف المصدر' : 'أضف المصادر'))
      : 'أضف للطابور';
  }
  sub.textContent = n + (n === 1 ? ' لينك' : ' لينكات') +
    (chans ? ' · ' + chans + (chans === 1 ? ' قناة مصدر ثابت' : ' قنوات مصادر ثابتة') : '') +
    (badN ? ' · ' + badN + ' مرفوض' : '') +
    ' · نوع: ' + (t.length ? t.map(function (x) { return typeLabel(x); }).join(' · ') : 'مش محدد');
}

/* v20261231A: السبب الخام (main/second/ChatWriteForbidden…) مش مفهوم.
   بنترجمه لجملة بالبلدي + خطوة عملية، والخام بيفضل تحت في سطر صغير. */
function errClassAr(c) {
  var k = String(c || '').toLowerCase();
  if (k === 'copy') return 'وقت النسخ';
  if (k === 'executor') return 'وقت التنفيذ';
  if (k === 'session') return 'الجلسة';
  if (k === 'fetch') return 'وقت التنزيل';
  if (k === 'scan') return 'وقت الفحص';
  return 'نوع مش معروف';
}

function humanReason(raw) {
  var t = String(raw || '').toLowerCase();
  var has = function () { for (var i = 0; i < arguments.length; i++) if (t.indexOf(String(arguments[i]).toLowerCase()) > -1) return true; return false; };
  if (!raw) return { title: 'السبب مش متسجل', fix: '' };
  if (has('مفيش جلسة شايفة')) return {
    title: 'مفيش حساب واحد يقدر يقرا القناة ويبعت في الوجهة في نفس الوقت',
    fix: 'خلي حساب واحد يعمل الاتنين: إما تضيفه أدمن في قناة الوجهة، أو تدخّله القناة اللي فيها الفيديوهات.'
  };
  if (has('chatwriteforbidden', 'chatadminrequired', 'not enough rights', 'مش قادر يكتب')) return {
    title: 'الحساب مش قادر يكتب في قناة الوجهة',
    fix: 'اتأكد إنه أدمن فيها ومعه صلاحية Post Messages.'
  };
  if (has('cannot find any entity', 'could not find the input entity', 'entity')) return {
    title: 'البوت مش لاقي القناة بالرقم اللي متسجل عندها',
    fix: 'سجّل الوجهة باسمها (@) بدل رقمها.'
  };
  if (has('مش فيها ملف أو فيديو', 'no media')) return {
    title: 'البوست ده مفيهوش فيديو ولا صورة ولا ملف — نص بس',
    fix: 'مفيش حاجة تتنقل منه، فمش عطل.'
  };
  if (has('floodwait', 'flood wait', 'too many requests')) return {
    title: 'تليجرام موقّف الطلبات مؤقتًا (Flood)',
    fix: 'استنى المدة المكتوبة في التفاصيل وجرّب بعدها.'
  };
  if (has('timeout', 'اتقطع', 'timed out')) return {
    title: 'النسخ أخد وقت أطول من المسموح',
    fix: 'جرّب تاني؛ ولو اتكرر على نفس الفيديو، ممكن يتقسّم.'
  };
  if (has('unauthorized', 'auth key', 'جلسة مش مسجّلة')) return {
    title: 'الجلسة بقت مسجّلة خروج',
    fix: 'الجلسة محتاجة تسجيل دخول جديد.'
  };
  if (has('private', 'channel_private', 'invite')) return {
    title: 'القناة خاصة ومش مسموح بالوصول',
    fix: 'لازم الحساب يكون عضو أو مأدمن قبل النسخ.'
  };
  return { title: raw, fix: '' };
}

function renderQueue() {
  var box = q('#queueBox');
  if (state.error && !state.data) {
    box.innerHTML = '<div class="card"><p class="note" style="margin:0;color:#8f2318">' + esc(state.error.text) + '</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="openSetup()">افتح الإعداد</button></div>';
    return;
  }
  if (!links().length) {
    box.innerHTML =
      '<div class="card"><div class="card-h"><label>الطابور</label></div>' +
      '<p class="note" style="margin:0">' + (state.missing ? 'ملف الطابور لسه مش موجود في الريبو. أول لينك هيعمله.' : 'الطابور فاضي.') + '</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="q(\'#pasteWrap\').open=true;setTab(\'telegram\')">روح للينكات</button></div>';
    
    return;
  }
  var chain = '<div class="chain"><span class="chain-lbl-in">التنفيذ</span>' +
    '<span class="chain-i">تليجرام</span><span class="chain-ar">←</span>' +
    '<span class="chain-i">جيت هاب</span><span class="chain-ar">←</span>' +
    '<span class="chain-i off">البديل (لسه)</span></div>';

  var allL = links();
  var isBad = function (l) { var s = stateAr(l.state); return (s === 'فشل' || s === 'محجوب') && !noMedia(l); };
  var badN = allL.filter(isBad).length;
  var emptyN = allL.filter(function (l) { return noMedia(l) && (stateAr(l.state) === 'فشل' || stateAr(l.state) === 'محجوب'); }).length;
  var noLed = doneNoLedger();
  var noLedKeys = {};
  noLed.forEach(function (l) { noLedKeys[urlKeyOf(l.url)] = 1; });
  var runN = allL.filter(function (l) { return stateAr(l.state) === 'بينزل'; }).length;
  var waitOnlyN = allL.filter(function (l) { return stateAr(l.state) === 'مستني'; }).length;
  var doneOnlyN = allL.filter(function (l) { return stateAr(l.state) === 'اترفع'; }).length;
  // الافتراضي: المشاكل لو فيه، وإلا المستني. «كله» اختيار صريح.
  if (state.qFilter === 'all' && !state.qFilterSet) state.qFilter = badN ? 'bad' : (waitOnlyN ? 'wait' : 'done');
  var pool0 = (state.qFilter === 'bad') ? allL.filter(isBad)
    : (state.qFilter === 'wait') ? allL.filter(function (l) { return stateAr(l.state) === 'مستني'; })
    : (state.qFilter === 'run') ? allL.filter(function (l) { return stateAr(l.state) === 'بينزل'; })
    : (state.qFilter === 'done') ? allL.filter(function (l) { return stateAr(l.state) === 'اترفع'; })
    : (state.qFilter === 'noledger') ? noLed
    : (state.qFilter === 'empty') ? allL.filter(function (l) { var a = stateAr(l.state); return noMedia(l) && (a === 'فشل' || a === 'محجوب'); })
    : allL.slice();
  var qq = String(state.qSearch || '').trim().toLowerCase();
  var pool = qq ? pool0.filter(function (l) {
    var hay = (String(l.url || '') + ' ' + destinationName(l) + ' ' + String(l.target || '') + ' ' + String(l.error || '')).toLowerCase();
    return hay.indexOf(qq) > -1;
  }) : pool0;
  pool.sort(function (x, y) {
    var rx = isBad(x) ? 0 : 1, ry = isBad(y) ? 0 : 1;
    if (rx !== ry) return rx - ry;
    return (num(y.seq) || 0) - (num(x.seq) || 0);
  });
  var lim = num(state.qLimit) || 40;
  var shown = pool.slice(0, lim);
  var waitN = allL.filter(function (l) { var a = stateAr(l.state); return a === 'مستني' || a === 'بينزل'; }).length;
  var doneN = allL.filter(function (l) { return stateAr(l.state) === 'اترفع'; }).length;
  var byDest = {};
  allL.forEach(function (l) {
    if (stateAr(l.state) !== 'اترفع') return;
    var d = String(l.destination || 'مش متسجلة');
    byDest[d] = (byDest[d] || 0) + 1;
  });
  var destLine = Object.keys(byDest).map(function (d) { return byDest[d] + ' في ' + destName(d); }).join(' · ');
  var bar = '<div class="qflt">' +
      '<button class="qfl' + (state.qFilter === 'bad' ? ' on' : '') + '" onclick="setQFilter(&#39;bad&#39;)">مشاكل <b>' + badN + '</b></button>' +
      '<button class="qfl' + (state.qFilter === 'wait' ? ' on' : '') + '" onclick="setQFilter(&#39;wait&#39;)">مستني <b>' + waitOnlyN + '</b></button>' +
      '<button class="qfl' + (state.qFilter === 'run' ? ' on' : '') + '" onclick="setQFilter(&#39;run&#39;)">شغال <b>' + runN + '</b></button>' +
      '<button class="qfl' + (state.qFilter === 'done' ? ' on' : '') + '" onclick="setQFilter(&#39;done&#39;)">خلص <b>' + doneOnlyN + '</b></button>' +
    '</div>' +
    '<input id="qSearch" class="srchin" dir="auto" placeholder="دوّر برقم البوست أو اللينك أو الوجهة" value="' + esc(state.qSearch || '') + '" oninput="setQSearch(this.value)">' +
    (noLed.length ? '<p class="note" style="margin:0 0 8px"><a href="#" onclick="setQFilter(&#39;noledger&#39;);return false" style="color:var(--bad)">' + noLed.length + ' اترفعوا من غير ما يتسجلوا</a></p>' : '') +
    (state.qFilter === 'all' ? '' : '') +
    (state.qFilter === 'bad' && badN
      ? '<div class="qbulk"><button class="btn sm" onclick="retryAllFailed()">رجّع الفاشل كله (' + badN + ') بوجهة المصدر الصح</button>' +
        '<span class="qbulk-t">بيرجّعهم مستنيين بوجهة المصدر الحالية، وبعدها يبدأ التشغيل لوحده.</span></div>'
      : '') +
    (state.qFilter === 'bad' && !badN ? '<p class="note center" style="margin:0 0 10px">مفيش حاجة فاشلة أو محجوبة دلوقتي.</p>' : '') +
    (state.qFilter === 'noledger' ? '<p class="note center" style="margin:0 0 10px">اللينكات دي الطابور بيقول عليها «اترفع»، ومفيش ليها أي سطر في السجل — يعني مش متحقق منها. الغلط في المنفّذ اللي مش بيسجّلها، مش في الصفحة.</p>' : '');
  var rows = shown.map(function (l) {
    var c = counters(l);
    var dname = destinationName(l);
    var failed = stateAr(l.state) === 'فشل';
    var reason = l.error || l.error_class || null;
    var srcObj = sourceForUrl(l.url);
    var srcName = srcObj ? (srcObj.title || srcObj.handle || srcObj.chat || '') : '';
    return '<details class="qrow' + (failed ? ' qfail' : '') + '"' + (failed ? ' open' : '') + '>' +
      '<summary><span class="tico">' + typeIcon(mediaOf(l) || l.type) + '</span>' +
        '<b class="qurl">' + (mediaLabel(l) ? '<span class="qtype">' + mediaLabel(l) + '</span> ' : '') + esc(rowLabel(l.url)) + '</b>' +
        '<span class="qsrc">' + esc(srcName || 'مصدر مش متسجل') + '</span>' +
        '<span class="st ' + stateClass(l.state) + '">' + esc(stateLabel(l)) + '</span>' +
        (noLedKeys[urlKeyOf(l.url)] ? '<span class="qtype" style="color:var(--bad)">مش مسجّل</span>' : '') + '</summary>' +
      '<div class="qbody">' +
      // تفاصيل البوست المصدر (إكس مثلًا): الحساب · التاريخ · لينك البوست · الكابشن
      ((l.meta && (l.meta.account || l.meta.post_url || l.meta.caption || l.meta.date))
        ? '<div class="xmeta">' +
            (l.meta.account ? '<span class="qtype">𝕏 ' + esc(l.meta.account) + '</span>' : '') +
            (l.meta.date ? '<span class="xdate">' + esc(l.meta.date) + '</span>' : '') +
            (l.meta.post_url ? '<a class="run-link" href="' + esc(l.meta.post_url) + '" target="_blank" rel="noopener">البوست الأصلي</a>' : '') +
            '<div class="xcap">' + (l.meta.caption ? esc(l.meta.caption) : '<span class="note" style="margin:0">بدون كابشن</span>') + '</div>' +
          '</div>'
        : '') +
      '<div class="meta"><span class="u">' + esc(l.url || '') + '</span><i>·</i><span>الوجهة: ' + esc(destText(l.destination)) + '</span><i>·</i><span>' + fmtSize(l.size_bytes) + '</span><i>·</i><span>' + esc(l.executor || 'المنفّذ لسه') + '</span>' +
        (l.run_url ? '<i>·</i><a class="run-link" href="' + esc(l.run_url) + '" target="_blank" rel="noopener">التشغيل</a>' : '') + '</div>' +
      (failed ? '' :
      '<div class="mid">' +
        '<div class="cnt-line"><span class="cnt-lbl">العدّاد</span>' +
          '<span class="cnt-i">اتنشر <b>' + (c.done == null ? '—' : c.done) + '</b></span>' +
          '<span class="cnt-i">اتخطى <b>' + (c.skipped == null ? '—' : c.skipped) + '</b></span>' +
          '<span class="cnt-i' + (failed ? ' bad' : '') + '">فاضل <b>' + (c.remaining == null ? '—' : c.remaining) + '</b></span>' +
        '</div>' +
        ((c.done == null && c.skipped == null && c.remaining == null)
          ? '<span class="resume-t">الأرقام دي بيتكتبها المنفّذ في ملف الطابور بعد ما يشتغل على اللينك — مش الصفحة.</span>'
          : '') +
        '<span class="resume-t">' + (num(l.resume_item) != null ? 'هيكمّل من عنصر <b>' + num(l.resume_item) + '</b>' : 'مش متسجل هيكمّل منين') + '</span>' +
      '</div>') +
      (failed ? (function () {
        var hr = humanReason(reason);
        return '<p class="err"><svg viewBox="0 0 24 24"><path d="M12 8v5M12 17h.01"/><circle cx="12" cy="12" r="9"/></svg>' + esc(hr.title) + '</p>' +
          (hr.fix ? '<p class="fixline"><b>اعمل إيه:</b> ' + esc(hr.fix) + '</p>' : '') +
          (reason && hr.title !== reason ? '<p class="srcline">التفاصيل: ' + esc(reason) + '</p>' : '');
      })() : '') +
      '<div class="acts g2">' +
        (failed
          ? '<button class="btn sm" onclick="act(\'' + jsq(l.id) + '\',\'retry\')">جرّب تاني</button>'
          : '<button class="btn sm" onclick="act(\'' + jsq(l.id) + '\',\'first\')">قدّم</button>') +
        '<button class="btn sm ghost" onclick="act(\'' + jsq(l.id) + '\',\'remove\')">شيل</button>' +
        '<button class="btn sm ghost" onclick="previewUrl(\'' + jsq(String(l.url || '').replace(/'/g, '')) + '\')">معاينة</button>' +
        '<button class="btn sm ghost" onclick="openDest(\'' + jsq(l.id) + '\')">غيّر الوجهة</button>' +
      '</div>' +
      (dname ? '<p class="srcline">الوجهة: ' + esc(dname) + '</p>' : '') +
    '</div></details>';
  }).join('');

  var doneN = allL.filter(function (l) { return stateAr(l.state) === 'اترفع'; }).length;
  box.innerHTML = bar + chain + '<div class="card qcard">' + rows + '</div>' +
    (pool.length > shown.length ? '<button class="mini" style="margin:10px auto;display:block" onclick="moreQ()">اعرض ' + (pool.length - shown.length) + ' كمان</button>' : '') +
    (doneN && state.qFilter === 'done' ? '<button class="btn ghost" style="margin:14px 0 0" onclick="clearDone()">امسح اللي خلص (' + doneN + ')</button>' +
             '<p class="note center" style="margin:6px 0 0">المسح بيشيل السطور من الطابور، مش بيمسح الملفات</p>' : '') +
    '<p class="note center">الأرقام دي متسجلة في ملف الطابور نفسه. اللي مش متسجل بيظهر «—» مش صفر.</p>';
  
}

function renderDetail() {
  var l = links().filter(function (x) { return x.id === state.detailId; })[0];
  var box = q('#detailBox');
  if (!l) { box.innerHTML = '<div class="card"><p class="note" style="margin:0">اللينك مش موجود في الطابور.</p></div>'; return; }
  var c = counters(l);
  var items = Array.isArray(l.items) ? l.items : null;
  var itemRows = items ? items.map(function (it) {
    return '<li class="it"><span class="n">' + esc(it.index != null ? it.index : '—') + '</span>' +
      '<div class="it-main"><b>' + esc(it.title || it.name || 'عنصر') + '</b>' +
      (it.note ? '<span>' + esc(it.note) + '</span>' : '') + '</div>' +
      '<span class="st ' + stateClass(it.state) + '">' + stateAr(it.state) + '</span></li>';
  }).join('') : '';

  var isBad2 = stateAr(l.state) === 'فشل' || stateAr(l.state) === 'محجوب';
  var errCard = l.error
    ? '<div class="card"><div class="card-h"><label>السبب</label></div>' +
      '<p class="note" style="margin:0;color:#8f2318;white-space:pre-wrap">' + esc(l.error) + (l.error_class ? ' · ' + esc(errClassAr(l.error_class)) : '') + '</p>' +
      accountBtnHtml(l.url, l.error, l.destination || l.target || '') + '</div>'
    : '';
  box.innerHTML =
    '<div class="card"><div class="job-top"><span class="tico">' + typeIcon(l.type) + '</span>' +
      '<div class="job-main"><b>' + esc(shortUrl(l.url)) + '</b><span class="url">' + esc(l.url) + '</span></div>' +
      '<span class="st ' + stateClass(l.state) + '">' + esc(stateLabel(l)) + '</span></div>' +
      '<div class="meta"><span>النوع: ' + esc(mediaLabel(l) || typeLabel(l.type)) + '</span><i>·</i><span>' + fmtSize(l.size_bytes) + '</span><i>·</i><span>الوجهة: ' + esc(destText(l.destination)) + '</span><i>·</i><span>' + esc(l.executor || 'المنفّذ لسه') + '</span></div>' +
      '<div class="meta"><span>محاولات: ' + (num(l.attempts) == null ? '—' : num(l.attempts)) + '</span><i>·</i><span>اتضاف: ' + esc(fmtWhen(l.created_at)) + '</span>' +
      (l.run_url ? '<i>·</i><a class="run-link" href="' + esc(l.run_url) + '" target="_blank" rel="noopener">افتح التشغيل</a>' : '') + '</div>' +
    '</div>' +
    (isBad2 ? errCard : '') +
    (isBad2 || (c.done == null && c.skipped == null && c.remaining == null) ? '' :
    '<div class="stats3">' +
      '<div class="s3 d"><b>' + (c.done == null ? '—' : c.done) + '</b><span>خلص</span></div>' +
      '<div class="s3 s"><b>' + (c.skipped == null ? '—' : c.skipped) + '</b><span>اتخطى</span></div>' +
      '<div class="s3 f"><b>' + (c.remaining == null ? '—' : c.remaining) + '</b><span>فاضل</span></div>' +
    '</div>') +
    jobTimeline(l) +
    '<div class="card"><div class="resume-line" style="margin:0;font-size:12px">' +
      (num(l.resume_item) != null ? 'هيكمّل من عنصر <b>' + num(l.resume_item) + '</b>' : 'نقطة الاستئناف ' + UNKNOWN) +
      '</div><p class="note">العدّاد ونقطة الاستئناف بيتكتبوا من المنفّذ في ملف الطابور. الصفحة بتعرضهم زي ما هما.</p></div>' +
    '<div class="card"><div class="card-h"><label>العناصر</label><span class="hint">' + (items ? (items.length + ' متسجلين') : 'مش متسجلة') + '</span></div>' +
      (items ? '<ul class="items">' + itemRows + '</ul>' : '<p class="note" style="margin:0">المنفّذ مش بيسجّل عناصر لكل لينك لحد دلوقتي، فمفيش قايمة هنا.</p>') +
    '</div>' +
    (isBad2 ? '' : errCard);
}

/* سطر زمني للينك في الطابور — أوقات من ملف الطابور، والمش متسجل بيظهر «—» */
function jobTimeline(l) {
  // آخر خطوة: «اترفع» لما ينشر فعلًا، و«وقف» لما يفشل — قبل كده كانت بتقول اترفع على لينك فاشل
  var bad = stateAr(l.state) === 'فشل' || stateAr(l.state) === 'محجوب';
  // لينك رجع الطابور بعد محاولة فاشلة: الخطوات اللي فاتت بتاعة المحاولة القديمة
  var retry = String(l.step || '').indexOf('إعادة') > -1 || (stateAr(l.state) === 'مستني' && num(l.attempts) > 1);
  var lastLbl = bad ? 'وقف' : (retry ? 'اترفع قبل كده' : stateLabel(l));
  var defs = [['dispatched_at', 'اتبعت'], ['started_at', 'بدأ'], ['fetch_finished_at', 'نزل'], ['finished_at', lastLbl]];
  var any = defs.some(function (x) { return l[x[0]]; });
  var rows = defs.map(function (x) {
    var at = l[x[0]];
    var isLast = (x[0] === 'finished_at');
    var cls = at ? (isLast && bad ? 'fail' : 'done') : 'wait';
    return '<div class="step ' + cls + '"><span class="sdot"></span><b>' + x[1] + '</b>' +
      '<span class="stime">' + (at ? fmtWhen(at) : '—') + '</span></div>';
  }).join('');
  return '<div class="card"><div class="card-h"><label>سجل اللينك</label><span class="hint">' + (retry ? 'محاولة سابقة — اللينك رجع الطابور' : 'من ملف الطابور') + '</span></div>' +
    '<div class="steps">' + rows + '</div>' +
    (l.step ? '<p class="srcline">الخطوة الحالية: ' + esc(['failed','done','queued','running','blocked'].indexOf(String(l.step).toLowerCase()) > -1 ? stateAr(l.step) : l.step) + '</p>' : '') +
    (any ? '' : '<p class="note" style="margin:8px 0 0">المنفّذ مش بيسجّل أوقات الخطوات للينك ده لحد دلوقتي، فكله «—». الصفحة مش بتخمّن.</p>') +
    '</div>';
}

/* ---------- actions ---------- */
function setTab(t) {
  if (state.view !== t) pushNav();
  state.tab = t;
  state.view = t;
  state.error = null;
  // السجل من غير تحديث كان بيعرض قراءة قديمة — يعني اللي اتنشر بعد آخر قراءة مش موجود
  if (t === 'ledger' && (!LEDGER.at || Date.now() - LEDGER.at > 20000)) loadLedger(true);
  if (t !== 'ops') opsStopTimer();
  render();
}
function openQueue(f) { pushNav(); state.qFilter = f || 'all'; state.qFilterSet = !!f; state.qLimit = 40; state.view = 'queue'; render(); }
function setQSearch(v) {
  state.qSearch = v;
  renderQueue();
  var el = q('#qSearch');
  if (el) { el.focus(); try { el.setSelectionRange(v.length, v.length); } catch (e) { } }
}
function setQFilter(f) { state.qFilter = f; state.qFilterSet = true; state.qLimit = 40; render(); }
function moreQ() { state.qLimit = (num(state.qLimit) || 40) + 40; renderQueue(); }
function openSetup() { pushNav(); state.view = 'setup'; render(); }
function openDetail(id) { pushNav(); state.detailId = id; state.view = 'detail'; render(); }
/* ---------- سجل التنقّل: الرجوع بيرجّع للشاشة اللي قبلها بالظبط ---------- */
var NAV = [];
function navSnap() { return { view: state.view, tab: state.tab, detailId: state.detailId, pvDetail: state.pvDetail }; }
function navApply(s) { state.view = s.view; state.tab = s.tab; state.detailId = s.detailId; state.pvDetail = s.pvDetail; }
function pushNav() {
  NAV.push(navSnap());
  try { history.pushState({ n: NAV.length }, ''); } catch (e) { }
}
function back() {
  if (NAV.length) { navApply(NAV.pop()); render(); return; }
  if (window.Telegram && Telegram.WebApp) Telegram.WebApp.close();
  else if (history.length > 1) history.back();
}
window.addEventListener('popstate', function () {
  if (NAV.length) { navApply(NAV.pop()); render(); }
});
function toggleType(t) {
  var key = state.view === 'telegram' ? 'telegram' : 'web';
  var cur = (state.types[key] || []).slice();
  var at = cur.indexOf(t);
  if (at >= 0) {
    if (cur.length === 1) { toast('لازم نوع واحد على الأقل'); return; }  // مينفعش صفر
    cur.splice(at, 1);
  } else {
    cur.push(t);
  }
  state.types[key] = cur;
  renderChips();   // بحدّث الشرائح والسطر بس — الخانة واللينك بيفضلوا زي ما هم
  renderFoot();
}

async function pasteFromClipboard() {
  try {
    var txt = await navigator.clipboard.readText();
    if (!txt) return;
    var d = curDraft();
    d.paste = (d.paste ? d.paste.replace(/\s*$/, '\n') : '') + txt.trim();
    saveDraft();
    renderCompose();
  } catch (e) { toast('المتصفح مش سامح بالقراءة من الحافظة. الصق بإيدك.'); }
}

function saveSetup() {
  cfg.repo = q('#cfgRepo').value.trim();
  cfg.path = q('#cfgPath').value.trim();
  cfg.branch = q('#cfgBranch').value.trim() || 'main';
  cfg.token = q('#cfgToken').value.trim();
  saveCfg();
  state.error = null;
  load(true).then(function () {
    toast(configured() ? 'اتحفظ' : 'التوكن فاضي');
  });
}
function clearToken() {
  cfg.token = '';
  saveCfg();
  state.data = null;
  openSetup();
  toast('التوكن اتشال من المتصفح');
}

function newId() {
  return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

async function addLinks() {
  if (!configured()) { openSetup(); return; }
  var lines = draftLines();
  if (!lines.length) { toast('مفيش لينكات في الصندوق'); return; }
  var isTg = state.view === 'telegram';
  var typeList = (state.types[isTg ? 'telegram' : 'web'] || []).slice();
  if (!typeList.length) typeList = [null];
  var type = typeList[0] || null;
  var d = curDraft();
  var dest = (d.dest || '').trim();
  var rangeFrom = num(d.from), rangeTo = num(d.to);
  var parsed = parsedLines();
  var okPosts = parsed.filter(function (p) { return p.kind === 'post' || p.kind === 'web'; });
  var okChans = parsed.filter(function (p) { return p.kind === 'channel'; });
  var bad = parsed.filter(function (p) { return p.kind !== 'post' && p.kind !== 'web' && p.kind !== 'channel'; });

  if (!okPosts.length && !okChans.length) {
    toast('مفيش لينك مقبول: ' + ((bad[0] && bad[0].reason) || 'راجع السطور'));
    renderParseCard();
    return;
  }

  var addedIds = [], dup = 0, srcAdded = 0, srcDup = 0;
  busy(true);
  try {
    if (okPosts.length) {
      await writeQueue(function (doc) {
        doc.jobs = doc.jobs || [];
        var seq = isNum(doc.seq) ? doc.seq : 0;
        okPosts.forEach(function (p) {
          var u = p.raw;
          // نوع لكل مهمة: النوعين المختارين = مهمتين لنفس اللينك
          typeList.forEach(function (ty) {
            var exists = doc.jobs.some(function (j) {
              var jd = (j.detail && typeof j.detail === 'object') ? j.detail : {};
              return sameUrl(j.url, u) && (j.target || jd.destination || 'me') === (dest || 'me')
                && (j.type || null) === (ty || null) && j.state !== 'failed';
            });
            if (exists) { dup++; return; }
            seq += 1;
            var id = 'j' + seq;
            doc.jobs.push({
              id: id,
              seq: seq,
              url: u,
              size: null,
              quality: null,
              state: 'queued',
              attempts: 0,
              executor: null,
              error_class: null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              run_url: null,
              type: ty,
              target: dest || 'me',
              detail: {
                type: ty, destination: dest || null, source: sourceOf(u), kind: p.kind,
                range_from: rangeFrom, range_to: rangeTo
              }
            });
            addedIds.push(id);
          });
        });
        doc.seq = seq;
        doc.updated_at = Math.floor(Date.now() / 1000);
        return doc;
      }, 'queue: add ' + okPosts.length + ' link(s) from mini app');
    }

    if (okChans.length) {
      var res = await addSourcesFrom(okChans, type, dest);
      srcAdded = res.added; srcDup = res.dup;
    }

    // السطور المرفوضة بتفضل في الخانة عشان يشوف سببها، والمقبولة بتتشال
    if (bad.length) { d.paste = bad.map(function (p) { return p.raw; }).join('\n'); saveDraft(); }
    else clearDraft();
    if (dest) rememberDest(dest);

    var dispatched = 0;
    if (addedIds.length && !paused()) {
      for (var i = 0; i < addedIds.length; i++) {
        try { await dispatch(addedIds[i]); dispatched++; }
        catch (e) { toast('اتضاف، بس التشغيل مشتغلش: ' + (e.text || 'خطأ')); break; }
      }
    }
    await load(false);
    await loadSources(true);
    if (addedIds.length) { pushNav(); state.view = 'queue'; }
    render();
    var msg = [];
    if (addedIds.length) msg.push(addedIds.length + (addedIds.length === 1 ? ' بوست دخل الطابور' : ' بوست دخلوا الطابور'));
    if (srcAdded) msg.push(srcAdded + (srcAdded === 1 ? ' قناة اتسجلت مصدر ثابت' : ' قنوات اتسجلوا مصادر ثابتة'));
    if (srcDup) msg.push(srcDup + ' مصدر كان متسجل');
    if (dup) msg.push(dup + ' بوست كان موجود');
    if (bad.length) msg.push(bad.length + ' سطر مرفوض — السبب في كارت «اللي هيحصل»');
    toast(msg.length ? msg.join(' · ') : 'مفيش حاجة اتضافت');
  } catch (e) {
    state.error = e; render(); toast(e.text || 'حصل خطأ');
  } finally { busy(false); }
}

async function toggleRun() {
  var wasPaused = paused();
  var nowPaused = !wasPaused;
  busy(true);
  try {
    if (configured()) {
      await writeQueue(function (doc) {
        doc.settings = (doc.settings && typeof doc.settings === 'object') ? doc.settings : {};
        doc.settings.paused = nowPaused;
        return doc;
      }, nowPaused ? 'queue: pause sending' : 'queue: resume sending');
    }
    try { localStorage.setItem('tgcopy.paused', nowPaused ? '1' : '0'); } catch (e) { }
    if (!nowPaused && queuedCount()) {
      var oldest = links().filter(function (l) { return stateAr(l.state) === 'مستني'; }).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); })[0];
      if (oldest) { try { await dispatch(oldest.id); } catch (e) { toast('الإرسال رجع، بس النداء فشل: ' + (e.text || 'خطأ')); } }
    }
    toast(nowPaused ? 'الإرسال وقف — اللي شغال دلوقتي هيكمّل' : 'الإرسال رجع شغال');
  } catch (e) {
    toast('مش قادر أوقف الإرسال على السيرفر: ' + ((e && e.text) || 'خطأ'));
  } finally { busy(false); }
  render();
}

async function act(id, action, extra) {
  if (!configured()) { openSetup(); return; }
  if (action === 'remove') {
    var cur = links().filter(function (l) { return l.id === id; })[0];
    if (cur && stateAr(cur.state) === 'بينزل') {
      toast('اللينك بيتنزل دلوقتي. استنى يخلص أو اقفله من الـ Actions الأول.');
      return;
    }
  }
  busy(true);
  try {
    await writeQueue(function (doc) {
      doc.jobs = doc.jobs || [];
      var i = doc.jobs.findIndex(function (j) { return j.id === id; });
      if (i < 0) return doc;
      var job = doc.jobs[i];
      if (action === 'remove') { doc.jobs.splice(i, 1); return doc; }
      if (action === 'first') {
        doc.jobs.splice(i, 1);
        doc.jobs.unshift(job);
        doc.jobs.forEach(function (j, idx) { j.seq = idx + 1; });
        doc.seq = doc.jobs.length;
        return doc;
      }
      if (action === 'retry') {
        // الوجهة كانت متخزنة جوه المهمة — لو المصدر وجهته اتغيرت، الإعادة القديمة بتفشل تاني
        var src = sourceForUrl(job.url);
        if (src && src.target) { job.target = src.target; job.target_explicit = true; }
        job.attempts = (parseInt(job.attempts, 10) || 0) + 1;
        job.state = 'queued';
        job.step = 'إعادة محاولة';
        job.error_class = null;
        job.updated_at = new Date().toISOString();
        if (job.detail && typeof job.detail === 'object') delete job.detail.error;
        return doc;
      }
      if (action === 'dest') {
        job.detail = (job.detail && typeof job.detail === 'object') ? job.detail : {};
        job.detail.destination = extra || null;
        job.target = extra || 'me';
        job.updated_at = new Date().toISOString();
        return doc;
      }
      return doc;
    }, 'queue: ' + action + ' ' + id);
    if (action === 'retry' && !paused()) { try { await dispatch(id); } catch (e) { } }
    if (action === 'dest' && extra) rememberDest(extra);
    await load(false);
    toast(action === 'remove' ? 'اتشال من الطابور' : (action === 'retry' ? 'رجع مستني' : (action === 'dest' ? 'الوجهة اتحددت' : 'اتقدّم')));
  } catch (e) { state.error = e; render(); toast(e.text || 'حصل خطأ'); }
  finally { busy(false); }
}

async function retryAllFailed() {
  if (!configured()) { openSetup(); return; }
  var bad = links().filter(function (l) { var a = stateAr(l.state); return a === 'فشل' || a === 'محجوب'; });
  if (!bad.length) { toast('مفيش حاجة فاشلة'); return; }
  if (!window.confirm('أرجّع ' + bad.length + ' لينك للطابور بوجهة المصدر الحالية؟')) return;
  busy(true);
  var n = 0;
  try {
    await writeQueue(function (doc) {
      (doc.jobs || []).forEach(function (j) {
        if (String(j.state) !== 'failed' && String(j.state) !== 'blocked') return;
        var src = sourceForUrl(j.url);
        if (src && src.target) { j.target = src.target; j.target_explicit = true; }
        j.attempts = (parseInt(j.attempts, 10) || 0) + 1;
        j.state = 'queued';
        j.step = 'إعادة محاولة';
        j.error_class = null;
        j.updated_at = new Date().toISOString();
        if (j.detail && typeof j.detail === 'object') delete j.detail.error;
        n++;
      });
      doc.updated_at = Math.floor(Date.now() / 1000);
      return doc;
    }, 'queue: retry all failed from mini app');
    if (!paused()) { try { await dispatch(); } catch (e) { } }
    await load(false);
    toast(n + ' لينك رجع للطابور');
  } catch (e) { state.error = e; render(); toast(e.text || 'حصل خطأ'); }
  finally { busy(false); }
}

async function clearDone() {
  if (!configured()) { openSetup(); return; }
  var doneN = jobs().filter(function (j) { return String(j.state) === 'done'; }).length;
  if (!window.confirm('هتشيل ' + doneN + ' سطر خلصوا من الطابور. الملفات اللي نزلت مش هتتأثر، وكل واحد فيهم ليه سطر في السجل. تكمل؟')) return;
  busy(true);
  try {
    var n = 0;
    await writeQueue(function (doc) {
      var before = (doc.jobs || []).length;
      doc.jobs = (doc.jobs || []).filter(function (j) { return String(j.state) !== 'done'; });
      n = before - doc.jobs.length;
      doc.updated_at = Math.floor(Date.now() / 1000);
      return doc;
    }, 'queue: clear done from mini app');
    await load(false);
    toast(n + ' سطر اتشال');
  } catch (e) { state.error = e; render(); toast(e.text || 'حصل خطأ'); }
  finally { busy(false); }
}

function rememberDest(d) {
  try {
    var arr = JSON.parse(localStorage.getItem('tgcopy.dests') || '[]');
    if (arr.indexOf(d) < 0) arr.push(d);
    localStorage.setItem('tgcopy.dests', JSON.stringify(arr.slice(-20)));
  } catch (e) { }
}

function busy(on) {
  state.loading = on;
  document.body.classList.toggle('busy', on);
}

/* destination sheet */
var destTarget = null;
var destMode = 'job';
function openDest(id, mode) {
  destMode = mode || 'job';
  destTarget = id || null;
  document.body.classList.add('sheetOn');
  var list = destinations();
  var l = links().filter(function (x) { return x.id === destTarget; })[0];
  var current = destMode === 'draft' ? String(curDraft().dest || '') : (l ? destinationName(l) : null);
  q('#destSheetList').innerHTML = list.length ? list.map(function (d) {
    var nm = destLabelOf(d);
    return '<li class="dest-row' + (d === current ? ' on' : '') + '" onclick="pickDestRow(this)" data-v="' + esc(d) + '"><span class="rd"></span><div class="row-main"><b dir="ltr" style="text-align:left">' + esc(d) + '</b>' +
      (nm ? '<span class="m">' + esc(nm) + '</span>' : '') + '</div></li>';
  }).join('') : '<li class="dest-row" style="cursor:default"><div class="row-main"><b>مفيش وجهات متسجلة</b><span class="m">اكتب واحدة جديدة تحت</span></div></li>';
  q('#destInput2').value = current || '';
  q('#destWrap').classList.add('on');
}
function destLabelOf(v) {
  var nm = '';
  (state.repoDests || []).forEach(function (d) {
    if (d && d.id != null && String(d.id) === String(v) && d.name) nm = d.name;
  });
  return nm;
}
function pickDestRow(el) {
  qa('#destSheetList .dest-row').forEach(function (r) { r.classList.remove('on'); });
  el.classList.add('on');
  q('#destInput2').value = el.dataset.v || '';
}
function closeDest() { q('#destWrap').classList.remove('on'); document.body.classList.remove('sheetOn'); }
async function saveDest() {
  var v = q('#destInput2').value.trim();
  var mode = destMode;
  closeDest();
  if (mode === 'draft') {
    if (!v) { toast('اختار وجهة أو اكتبها'); return; }
    var d = curDraft();
    d.dest = resolveDestName(v);
    saveDraft();
    renderCompose();
    toast('الوجهة: ' + destName(d.dest));
    return;
  }
  if (!destTarget) return;
  if (!v) { toast('اكتب اسم الوجهة'); return; }
  await act(destTarget, 'dest', v);
}

/* toast */
var tt;
function toast(msg) {
  var t = q('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(tt);
  tt = setTimeout(function () { t.classList.remove('on'); }, 2600);
}

/* load */
var LOADING = false;
async function load(showToast, silent) {
  if (!configured()) { state.view = 'setup'; render(); return; }
  if (silent && LOADING) return;
  LOADING = true;
  var before = state.sha + '|' + JSON.stringify(state.repoDests), had = state.data, changed = true;
  if (!silent) { busy(true); state.error = null; }
  try {
    requestSync();
    var both = await Promise.all([readQueue(), loadRepoDests(true)]);
    changed = !had || !!state.error || before !== state.sha + '|' + JSON.stringify(state.repoDests);
    if (changed) state.data = both[0];
    state.error = null;
  } catch (e) {
    if (!silent) { state.error = e; state.data = null; }   // التحديث الصامت ما يمسحش الشاشة
    else changed = false;
  } finally {
    LOADING = false;
    if (!silent) busy(false);
    if (!silent || changed) render();
  }
  if (showToast && !state.error) toast('الاتصال شغال');
  startAuto();
}
async function refreshDests() {
  toast('بطلب تحديث الوجهات…');
  await requestSync(true);
  setTimeout(function () { load(false, true); }, 30000);
}


/* ساعة بالثواني 07:27:05 — لأوقات الخطوات */
function fmtClock(iso) {
  if (!iso) return null;
  var d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/* date with latin digits, Cairo time: 29/12 06:06 */
function fmtWhen(iso) {
  if (!iso) return UNKNOWN;
  var d = toDate(iso);
  if (!d) return UNKNOWN;
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  var dd = p(d.getDate()), mo = p(d.getMonth() + 1), hh = p(d.getHours()), mi = p(d.getMinutes());
  return dd + '/' + mo + ' ' + hh + ':' + mi;
}


/* ---------- بحث الصور: مصادر مجانية بدون مفتاح، ومزوّدين بمفتاح لو اتحط ---------- */
var KEYS_LS = 'tgcopy.keys.v1';
function imgKeys() { try { return JSON.parse(localStorage.getItem(KEYS_LS) || '{}') || {}; } catch (e) { return {}; } }
function setImgKeys(k) { try { localStorage.setItem(KEYS_LS, JSON.stringify(k)); } catch (e) { } }

var S = { q: '', items: [], busy: false, from: null, tried: [], picked: null, rev: '', msg: '' };

function norm(thumb, full, title, provider) {
  return { thumb: thumb || '', full: full || thumb || '', title: title || '', provider: provider };
}

async function pvPexels(q) {
  var k = imgKeys().pexels; if (!k) return null;
  var r = await fetch('https://api.pexels.com/v1/search?query=' + encodeURIComponent(q) + '&per_page=24', { headers: { Authorization: k } });
  if (!r.ok) throw { text: 'بيكسيلز رد ' + r.status };
  var j = await r.json();
  return (j.photos || []).map(function (p) { return norm(p.src.small, p.src.original, p.alt, 'بيكسيلز'); });
}

var _ovTok = null, _ovExp = 0;
async function openverseToken() {
  var k = imgKeys();
  if (!k.openverseId || !k.openverseSecret) return null;
  if (_ovTok && Date.now() < _ovExp) return _ovTok;
  var body = 'client_id=' + encodeURIComponent(k.openverseId) + '&client_secret=' + encodeURIComponent(k.openverseSecret) + '&grant_type=client_credentials';
  var r = await fetch('https://api.openverse.org/v1/auth_tokens/token/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body });
  if (!r.ok) throw { text: 'توكن Openverse مرفوض (' + r.status + ')' };
  var j = await r.json();
  _ovTok = j.access_token; _ovExp = Date.now() + ((j.expires_in || 3600) - 60) * 1000;
  return _ovTok;
}
async function pvOpenverse(q) {
  var t = await openverseToken(); if (!t) return null;
  var r = await fetch('https://api.openverse.org/v1/images/?q=' + encodeURIComponent(q) + '&page_size=24', { headers: { Authorization: 'Bearer ' + t } });
  if (!r.ok) throw { text: 'Openverse رد ' + r.status };
  var j = await r.json();
  return (j.results || []).map(function (x) { return norm(x.thumbnail, x.url, x.title, 'Openverse'); });
}

async function pvCommons(q) {
  var u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrsearch=' +
    encodeURIComponent(q) + '&gsrnamespace=6&gsrlimit=24&prop=imageinfo&iiprop=url&iiurlwidth=200';
  var r = await fetch(u);
  if (!r.ok) throw { text: 'كومنز رد ' + r.status };
  var j = await r.json();
  var pages = (j.query && j.query.pages) ? j.query.pages : {};
  var out = [];
  Object.keys(pages).forEach(function (k) {
    var p = pages[k], ii = (p.imageinfo && p.imageinfo[0]) || null;
    if (!ii) return;
    if (/\.(svg|tif|tiff|pdf|webm|ogv|djvu|gif)$/i.test(ii.url || '')) return;
    var full = String(ii.url || '').replace(/\?utm_[^#]*$/, '');
    out.push(norm(ii.thumburl || ii.url, full, String(p.title || '').replace(/^File:/, ''), 'ويكيميديا كومنز'));
  });
  return out;
}

async function pvLoc(q) {
  var r = await fetch('https://www.loc.gov/photos/?q=' + encodeURIComponent(q) + '&fo=json&c=24');
  if (!r.ok) throw { text: 'مكتبة الكونجرس ردت ' + r.status };
  var j = await r.json();
  return (j.results || []).map(function (x) { return norm(x.image_url, x.image_url, x.title, 'مكتبة الكونجرس'); })
    .filter(function (x) { return x.thumb; });
}

async function pvNasa(q) {
  var r = await fetch('https://images-api.nasa.gov/search?q=' + encodeURIComponent(q) + '&media_type=image');
  if (!r.ok) throw { text: 'ناسا ردت ' + r.status };
  var j = await r.json();
  var it = (j.collection && j.collection.items) || [];
  return it.slice(0, 24).map(function (x) {
    var d = (x.data && x.data[0]) || {}, l = (x.links && x.links[0]) || {};
    return norm(l.href, l.href, d.title, 'ناسا');
  }).filter(function (x) { return x.thumb; });
}

function providerList() {
  var k = imgKeys();
  return [
    { id: 'pexels', name: 'بيكسيلز', has: !!k.pexels, why: 'محتاج مفتاح مجاني', fn: pvPexels },
    { id: 'openverse', name: 'Openverse', has: !!(k.openverseId && k.openverseSecret), why: 'محتاج مفتاح مجاني', fn: pvOpenverse },
    { id: 'commons', name: 'ويكيميديا كومنز', has: true, fn: pvCommons },
    { id: 'loc', name: 'مكتبة الكونجرس', has: true, fn: pvLoc },
    { id: 'nasa', name: 'ناسا', has: true, fn: pvNasa }
  ];
}

async function searchImages() {
  var inp = q('#sInput');
  var qq = inp ? inp.value.trim() : '';
  if (!qq) { toast('اكتب كلمة الأول'); return; }
  S.q = qq; S.items = []; S.busy = true; S.from = null; S.tried = []; S.msg = ''; S.picked = null;
  renderSearch();
  var list = providerList().filter(function (p) { return p.has; });
  for (var i = 0; i < list.length; i++) {
    try {
      var items = await list[i].fn(qq);
      S.tried.push({ name: list[i].name, n: items ? items.length : 0, ok: true });
      if (items && items.length) { S.items = items; S.from = list[i].name; break; }
    } catch (e) {
      S.tried.push({ name: list[i].name, n: 0, ok: false, why: (e && e.text) || 'مش رادّ' });
    }
  }
  S.busy = false;
  if (!S.items.length) S.msg = 'مفيش نتايج من أي مصدر. جرّب كلمة تانية أو بالإنجليزي.';
  renderSearch();
}

function pickImg(i) {
  S.picked = (i === null || i === undefined) ? null : i;
  renderSearch();
  var sc = q('#scroll');
  if (sc) sc.scrollTop = 0;
}

async function addImageJob(url, provider) {
  if (!configured()) { openSetup(); return; }
  busy(true);
  var id = null, dup = false;
  try {
    await writeQueue(function (doc) {
      doc.jobs = doc.jobs || [];
      var seq = isNum(doc.seq) ? doc.seq : 0;
      var exists = doc.jobs.some(function (j) {
        var d = (j.detail && typeof j.detail === 'object') ? j.detail : {};
        return sameUrl(j.url, url) && (j.target || d.destination || 'me') === 'me' && j.state !== 'failed';
      });
      if (exists) { dup = true; return doc; }
      seq += 1; id = 'j' + seq;
      doc.jobs.push({
        id: id, seq: seq, url: url, size: null, quality: null,
        state: 'queued', attempts: 0, executor: null, error_class: null,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        run_url: null, type: 'images', target: 'me',
        detail: { type: 'images', destination: null, source: 'search', provider: provider || null }
      });
      doc.seq = seq;
      doc.updated_at = Math.floor(Date.now() / 1000);
      return doc;
    }, 'queue: add image from search');
    if (id && !paused()) { try { await dispatch(id); } catch (e) { toast('اتضافت، بس التشغيل مشتغلش: ' + (e.text || 'خطأ')); } }
    await load(false);
    toast(dup ? 'الصورة دي في الطابور خلاص' : 'الصورة دخلت الطابور');
    render();
  } catch (e) { state.error = e; render(); toast(e.text || 'حصل خطأ'); }
  finally { busy(false); }
}

function reverseOpen(where) {
  var inp = q('#sRev');
  var u = inp ? inp.value.trim() : '';
  if (!/^https?:\/\//i.test(u)) { toast('حط لينك صورة الأول'); return; }
  var enc = encodeURIComponent(u);
  var target = '';
  if (where === 'google') target = 'https://lens.google.com/uploadbyurl?url=' + enc;
  if (where === 'yandex') target = 'https://yandex.com/images/search?rpt=imageview&url=' + enc;
  if (where === 'tineye') target = 'https://tineye.com/search?url=' + enc;
  if (target) window.open(target, '_blank', 'noopener');
}

function renderSearch() {
  var box = q('#searchBox');
  if (!box) return;
  var provs = providerList();
  var chips = provs.map(function (p) {
    return '<span class="' + (p.has ? 'on' : 'off') + '">' + esc(p.name) + (p.has ? '' : ' · ' + esc(p.why)) + '</span>';
  }).join('');

  var cells = S.items.map(function (it, i) {
    return '<button class="cell" onclick="pickImg(' + i + ')">' +
      '<img src="' + esc(it.thumb) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
      '<span class="pvd">' + esc(it.provider) + '</span></button>';
  }).join('');

  var status = '';
  if (S.busy) status = 'بيدوّر في المصادر…';
  else if (S.from) status = 'النتايج من ' + esc(S.from) + ' · ' + S.items.length + ' صورة';
  else if (S.msg) status = esc(S.msg);
  else if (S.tried.length) status = 'مفيش نتايج.';

  var prev = '';
  if (S.picked !== null && S.items[S.picked]) {
    var it = S.items[S.picked];
    prev = '<div class="card">' +
      '<div class="card-h"><label>الصورة اللي اخترتها</label>' +
      '<button class="icon-btn" onclick="pickImg(null)" aria-label="قفل"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>' +
      '<img class="pvw" src="' + esc(it.full) + '" alt="" referrerpolicy="no-referrer">' +
      '<p class="note" style="margin:8px 0 0">' + esc(it.title || 'بدون عنوان') + ' · ' + esc(it.provider) + '</p>' +
      '<div class="sheet-acts" style="margin-top:8px">' +
        '<button class="btn" onclick="addImageJob(\'' + jsq(it.full) + '\',\'' + jsq(it.provider) + '\')">نزّلها على تليجرام</button>' +
        '<button class="btn ghost" onclick="reverseOpen(\'google\')">بحث عكسي</button>' +
      '</div>' +
      '<p class="note" style="margin:8px 0 0">التحميل بيمشي على نفس الطابور: السيرفر هو اللي بيسحبها وبيبعتلك على تليجرام.</p>' +
    '</div>';
  }

  box.innerHTML = prev +
    '<div class="card">' +
      '<div class="card-h"><label>بحث بالكلمة</label></div>' +
      '<div class="srch"><input id="sInput" dir="auto" placeholder="اكتب كلمة… مثال: قط أو Cairo" value="' + esc(S.q) + '">' +
        '<button class="go" onclick="searchImages()">دوّر</button></div>' +
      '<div class="prov">' + chips + '</div>' +
      '<p class="srcline">' + status + '</p>' +
      (S.tried.length && !S.items.length ? '<p class="srcline">' + S.tried.map(function (t) { return esc(t.name) + (t.ok ? ' (' + t.n + ')' : ' — ' + esc(t.why)); }).join(' · ') + '</p>' : '') +
      (cells ? '<div class="imgrid">' + cells + '</div>' : '') +
      '<p class="note" style="margin:8px 0 0">المصغّرات صغيرة عشان الداتا. الصورة بتتحمّل بحجمها الأصلي على السيرفر مش على الموبايل.</p>' +
    '</div>' +
    '<div class="card">' +
      '<div class="card-h"><label>بحث عكسي</label></div>' +
      '<p class="note" style="margin:0 0 8px">حط لينك صورة، وهنفتحه في محرك بحث عكسي. رفع صورة من الموبايل مباشرة محتاج سيرفر، فبنفتح جوجل لينس للرفع.</p>' +
      '<label class="fld"><span>لينك الصورة</span><input id="sRev" dir="ltr" placeholder="https://…" value="' + esc(S.rev) + '"></label>' +
      '<div class="sheet-acts" style="margin-top:4px">' +
        '<button class="btn ghost" onclick="reverseOpen(\'google\')">جوجل لينس</button>' +
        '<button class="btn ghost" onclick="reverseOpen(\'yandex\')">يانداكس</button>' +
      '</div>' +
      '<div class="sheet-acts" style="margin-top:8px">' +
        '<button class="btn ghost" onclick="window.open(\'https://lens.google.com/\',\'_blank\',\'noopener\')">ارفع صورة من الموبايل</button>' +
      '</div>' +
    '</div>';
}


/* ---------- معاينة قبل التنزيل (تاب مواقع) ----------
   مسار ١: Worker URL في الإعداد ← رد فوري.
   مسار ٢: dispatch لـworkflow اسمه preview، والسيرفر يكتب preview.json، والصفحة بتعمل poll.
   مفيش أي كتابة في الطابور قبل ما المستخدم يوافق. */
var P = { busy: false, items: [], err: null, t0: 0, timer: null, ticker: null, mode: null, done: false };

function pvCfg() { return { worker: (cfg.previewWorker || '').replace(/\/$/, ''), path: cfg.previewPath || 'preview.json' }; }

function stopPreviewTimers() {
  if (P.timer) { clearInterval(P.timer); P.timer = null; }
  if (P.ticker) { clearInterval(P.ticker); P.ticker = null; }
}

function previewRequestId() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

async function readPreviewFile() {
  var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + pvCfg().path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(cfg.branch) + '&t=' + Date.now();
  var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) return { items: [] };
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  body = await fillBlob(body);
  if (!body || !body.content) return { items: [] };
  var txt = b64decode(body.content);   // UTF-8: atob لوحده بيخرّب العربي
  try { return JSON.parse(txt); } catch (e) { return { items: [] }; }
}

async function dispatchPreview(item, scan) {
  var r = await fetch(cfg.api + '/repos/' + cfg.repo + '/dispatches', {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
    body: JSON.stringify({
      event_type: 'preview',
      client_payload: {
        request_id: item.id,
        url: item.url,
        source: sourceOf(item.url),          // telegram | web
        needs_session: /(^|\.)t\.me$|(^|\.)telegram\.me$/i.test(hostOf(item.url)), // القنوات المحمية بتتقرا بجلسة تليجرام
        scan: (scan || item.scan || 'partial'),   // partial = آخر ٢٠٠ رسالة (سريع) · all = عدّ القناة كلها
        kind: parseLink(item.url).kind,           // post | channel | web — عشان السيرفر يفرّق
        from: item.from == null ? null : item.from,
        to: item.to == null ? null : item.to,
        requested_at: new Date().toISOString()
      }
    })
  });
  if (r.status === 204 || r.ok) return true;
  var body = await r.json().catch(function () { return null; });
  throw ghError(r, body);
}

/* السطر اللي عليه المؤشر جوه خانة اللينكات (0 لو مفيش مؤشر على سطر فيه لينك) */
function cursorLineIdx() {
  var ta = cq('#pasteBox');
  var raw = ta && typeof ta.value === 'string' ? ta.value.split('\n') : [];
  if (!ta || !raw.length) return 0;
  var pos = (typeof ta.selectionStart === 'number') ? ta.selectionStart : 0;
  var upto = ta.value.slice(0, pos).split('\n').length - 1;
  var n = 0, target = 0;
  for (var i = 0; i < raw.length; i++) {
    if (raw[i].trim()) { if (i === upto) target = n; n++; }
  }
  return target;
}

async function runPreviewFor(urls, one) {
  stopPreviewTimers();
  P.busy = true; P.err = null; P.done = false; P.t0 = Date.now(); P.mode = pvCfg().worker ? 'worker' : 'actions';
  P.one = one || null;
  P.items = urls.map(function (u) { return { id: previewRequestId(), url: u, state: 'pending', data: null, error: null }; });
  render();
  P.ticker = setInterval(function () { if (state.view === 'preview') renderPreviewStatus(); }, 1000);
  if (P.mode === 'worker') { await runWorkerPreviews(); }
  else { await runActionsPreviews(); }
}

/* معاينة سطر واحد. onlyIdx فاضي = السطر اللي عليه المؤشر. */
async function startPreview(onlyIdx, noPush) {
  if (!configured()) { openSetup(); return; }
  state.pvKey = draftKey();        // نفتكر الشاشة قبل ما state.view تتغيّر
  var all = draftLines();
  if (!all.length) { toast('مفيش لينكات في الصندوق'); return; }
  var badP = all.map(parseLink).filter(function (p) { return p.kind === 'invalid'; });
  if (badP.length) { toast('فيه سطر مرفوض: ' + (badP[0].reason || 'راجع السطور')); return; }

  var idx = (typeof onlyIdx === 'number') ? onlyIdx : cursorLineIdx();
  if (idx < 0 || idx >= all.length) idx = 0;
  var pk = parseLink(all[idx]);
  if (pk.kind === 'channel') {
    toast('ده لينك قناة مش بوست — القناة بتتسجل مصدر ثابت من «أضف»، والمعاينة بتشتغل على بوست واحد');
    return;
  }
  if (pk.kind === 'invite' || pk.kind === 'invalid') { toast(pk.reason || 'اللينك مرفوض'); return; }
  var one = all.length > 1 ? { idx: idx, total: all.length } : null;
  if (!noPush) pushNav();
  state.view = 'preview';
  await runPreviewFor([all[idx]], one);
}

/* أسهم التنقّل بين اللينكات في شاشة المعاينة */
function pvStep(d) {
  if (!P.one) return;
  var n = P.one.total;
  var i = (P.one.idx + d + n) % n;
  startPreview(i, true);
}

/* معاينة لينك واحد من الطابور */
async function previewUrl(url) {
  if (!configured()) { openSetup(); return; }
  if (!url) { toast('اللينك مش موجود'); return; }
  pushNav();
  state.pvKey = null;              // جاي من الطابور مش من خانة — مفيش نوع/وجهة تتحفظ
  state.view = 'preview';
  await runPreviewFor([url], null);
}

async function runWorkerPreviews() {
  var base = pvCfg().worker;
  for (var i = 0; i < P.items.length; i++) {
    var it = P.items[i];
    it.state = 'running'; render();
    try {
      var r = await fetch(base + '/preview?url=' + encodeURIComponent(it.url), { cache: 'no-store' });
      var j = await r.json();
      if (!r.ok || j.error) throw { text: (j && j.message) || (j && j.error) || ('رد ' + r.status) };
      it.data = j; it.state = 'done';
    } catch (e) { it.state = 'failed'; it.error = (e && e.text) || 'المعاينة فشلت'; }
    render();
  }
  P.busy = false; P.done = true; stopPreviewTimers(); render();
}

async function runActionsPreviews() {
  // 1) اطلب معاينة لكل لينك (سريعة: آخر ٢٠٠ رسالة)
  for (var i = 0; i < P.items.length; i++) {
    P.items[i].t0 = Date.now();
    P.items[i].dispatchedAt = new Date().toISOString();
    try { await dispatchPreview(P.items[i], 'partial'); P.items[i].state = 'queued'; }
    catch (e) { P.items[i].state = 'failed'; P.items[i].error = (e && e.text) || 'الطلب مشتغلش'; }
  }
  render();
  startPoll();
}

/* مهلة العدّ: المعاينة العادية دقيقتين ونص، والعدّ الكامل ١٠ دقايق. */
var PV_LIMIT_MS = 150000, PV_FULL_MS = 600000;
function pvDeadline(it) { return (it.t0 || P.t0 || Date.now()) + (it.scan === 'all' ? PV_FULL_MS : PV_LIMIT_MS); }

function stopPoll() { if (P.timer) { clearInterval(P.timer); P.timer = null; } }

function startPoll() {
  stopPoll();
  P.timer = setInterval(pollPreviews, 2000);   // كل ثانيتين: الفشل يبان بسرعة مش بعد المهلة
}

async function pollPreviews() {
  // 1) مهلة لكل لينك على حدة
  var changed = false;
  P.items.forEach(function (it) {
    if (it.state === 'done' || it.state === 'failed') return;
    if (Date.now() > pvDeadline(it)) {
      it.state = 'failed';
      it.error = it.error || (it.hit && it.hit.error) || (it.scan === 'all' ? 'العدّ الكامل خد وقت أطول من المتوقع — جرّب تاني' : 'المعاينة خدت وقت أطول من المتوقع');
      changed = true;
    }
  });

  // 2) اقرا preview.json
  var doc;
  try { doc = await readPreviewFile(); }
  catch (e) { P.err = e.text || 'مش قادر أقرأ ملف المعاينة'; render(); return; }

  var items = (doc && doc.items) || [];
  P.items.forEach(function (it) {
    if (it.state === 'done' || it.state === 'failed') return;
    var hit = items.filter(function (x) { return x.request_id === it.id; })[0] ||
      items.filter(function (x) { return x.url === it.url && (it.scan === 'all' ? x.scan === 'all' : x.scan !== 'all'); })
        .sort(function (a, b) { return (b.seq || 0) - (a.seq || 0); })[0];
    if (!hit) return;
    if (hit.state === 'done') { it.data = hit; it.state = 'done'; changed = true; }
    else if (hit.state === 'failed') { it.state = 'failed'; it.error = hit.error || 'المعاينة فشلت'; it.hit = hit; changed = true; }
    else {
      it.hit = hit;                                  // أوقات الخطوات بتوصل قبل ما العنصر يخلص
      if (it.state !== 'running') { it.state = 'running'; changed = true; }
      var sc = num(hit.scanned);
      if (sc != null && sc !== it.scanned) { it.scanned = sc; changed = true; }
      var ra = num(hit.retry_after);
      if (ra != null && ra > 0) { it.retryUntil = Date.now() + ra * 1000; changed = true; }
      var prev = it.data;                       // الأرقام التقريبية القديمة تفضل معروضة وهي بيعد
      if (prev && !it.prevCounts) it.prevCounts = (prev.counts || null);
    }
  });
  if (changed) render();
  var allDone = P.items.every(function (it) { return it.state === 'done' || it.state === 'failed'; });
  if (allDone) { stopPoll(); P.busy = false; P.done = true; render(); }
}

/* ---------- سجل خطوات المعاينة: من أوقات السيرفر، مفيش تخمين ---------- */
function pvStamp(it, k) {
  var d = it.data || {}, h = it.hit || {};
  var v = d[k] || h[k] || null;
  if (!v && k === 'dispatched_at') v = it.dispatchedAt || null;
  return v;
}

function pvSteps(it) {
  return [
    ['dispatched_at', 'اتبعت الطلب'],
    ['started_at', 'السيرفر بدأ'],
    ['fetch_started_at', 'بيقرا الصفحة'],
    ['fetch_finished_at', 'خلص القراءة'],
    ['finished_at', 'خلص']
  ].map(function (x) { return { key: x[0], label: x[1], at: pvStamp(it, x[0]) }; });
}

function pvLogHtml(it, idx) {
  var steps = pvSteps(it);
  var done = it.state === 'done', failed = it.state === 'failed';
  var curIdx = -1;
  if (!done && !failed) {
    for (var i = 0; i < steps.length; i++) { if (!steps[i].at) { curIdx = i; break; } }
  }
  if (failed && curIdx === -1) curIdx = steps.length - 1;   // فشل بعد آخر خطوة مسجلة
  // لو الرد نفسه جه من السيرفر يبقى السيرفر بدأ وقرا، حتى لو الأوقات مش مكتوبة في الرد
  var serverReached = (done || failed) && !!(it.data || it.hit);
  var rows = steps.map(function (st, i) {
    var byServer = serverReached && i >= 1 && i <= 3;
    var cls = (i === curIdx) ? (failed ? 'fail' : 'cur') : (st.at ? 'done' : (byServer ? 'done' : 'wait'));
    var t = st.at ? fmtClock(st.at) : ((done || byServer) ? '—' : '');
    var extra = '';
    if (i === curIdx) {
      if (failed) extra = '';   // السبب بيتكتب مرة واحدة تحت السجل
      else {
        var base = (steps[i - 1] && steps[i - 1].at) || it.dispatchedAt || null;
        var secs = base ? Math.round((Date.now() - new Date(base).getTime()) / 1000) : null;
        if (secs != null && secs > 45) extra = '<i class="stuck">واقف من ' + secs + ' ثانية</i>';
      }
    }
    return '<div class="step ' + cls + '"><span class="sdot"></span><b>' + st.label + '</b>' +
      '<span class="stime">' + t + '</span>' + extra + '</div>';
  }).join('');

  var note = '';
  if (failed) note += '<p class="err">السبب: ' + esc(it.error || 'فشل') + '</p>' + accountBtnHtml(it.url, it.error, (curDraft().dest || ''));
  if (serverReached && !steps[2].at) note += '<p class="note" style="margin:6px 0 0">الرد جه من السيرفر، بس الأوقات مش متسجلة فيه — اللي مالوش وقت معروض «—».</p>';
  if (!done && !failed && !steps[1].at) {
    var s2 = it.dispatchedAt ? Math.round((Date.now() - new Date(it.dispatchedAt).getTime()) / 1000) : null;
    if (s2 != null && s2 > 45) note += '<p class="note" style="color:#8f2318;margin:8px 0 0">مفيش أي رد من السيرفر من ' + s2 + ' ثانية. غالبًا الـworkflow «preview» مش منشور أو الطلب مش واصل. جرّب تحديث الصفحة، ولو اتكرر راجع «إعداد المعاينة».</p>';
  }
  if (done && !steps[1].at) note += '<p class="note" style="margin:8px 0 0">الرد ده مجاش فيه أوقات الخطوات، فالمسجل هو اللي عنده وقت بس («—» = مش متسجل).</p>';

  return '<div class="steps">' + rows + '</div>' + note;
}

/* الرقم تقريبي؟ (note من السيرفر بيقول آخر ٢٠٠، أو فلاج صريح) */
function pvApproximate(it) {
  var d = it.data || {};
  if (it.scan === 'all' || d.scan === 'all') return false;
  if (d.approximate === true || d.partial === true || d.limited === true) return true;
  var n = String(d.note || '');
  return /(آخر\s*٢٠٠|آخر\s*200|last\s*200|أول\s*٢٠٠)/i.test(n);
}

function pvWaitLeft(it) {
  if (it.retryUntil && it.retryUntil > Date.now()) return Math.ceil((it.retryUntil - Date.now()) / 1000);
  return 0;
}

function pvElapsedFor(it) { return Math.max(0, Math.round((Date.now() - (it.t0 || P.t0 || Date.now())) / 1000)); }

function pvScanLine(it) {
  if (!it) return '';
  var secs = pvElapsedFor(it);
  if (it.state === 'running' || it.state === 'queued') {
    if (it.scan === 'all') {
      var wait = pvWaitLeft(it);
      if (wait > 0) return (sourceOf(it.url) === 'telegram' ? 'تليجرام' : 'المصدر') + ' حظر مؤقت · فاضل ' + wait + ' ثانية وبيكمّل لوحده';
      return 'بيعد كل القناة… ' + secs + ' ثانية' + (num(it.scanned) != null ? ' · عدّ ' + num(it.scanned) + ' رسالة لحد دلوقتي' : '');
    }
    return '';
  }
  if (it.state === 'done' && it.scan === 'all') return 'العدّ الكامل خلص في ' + secs + ' ثانية';
  return '';
}

/* «عدّ الكل»: نفس اللينك بمسح كامل، مهلة أطول، والأرقام التقريبية تفضل ظاهرة */
async function countAll(idx) {
  var it = P.items[idx];
  if (!it || it.state === 'running') return;
  it.prevCounts = (it.data && it.data.counts) || it.prevCounts || null;
  it.scan = 'all'; it.state = 'queued'; it.error = null; it.scanned = null; it.retryUntil = 0;
  it.id = previewRequestId(); it.t0 = Date.now();
  P.busy = true; P.done = false; P.err = null;
  render();

  if (P.mode === 'worker') {
    try {
      var r = await fetch(pvCfg().worker + '/preview?url=' + encodeURIComponent(it.url) + '&scan=all', { cache: 'no-store' });
      var j = await r.json();
      if (!r.ok || j.error) throw { text: (j && j.message) || (j && j.error) || ('رد ' + r.status) };
      it.data = j; it.state = 'done';
    } catch (e) { it.state = 'failed'; it.error = (e && e.text) || 'العدّ فشل'; }
    P.busy = false; P.done = true; render();
    return;
  }

  try { await dispatchPreview(it, 'all'); it.state = 'running'; render(); startPoll(); }
  catch (e) { it.state = 'failed'; it.error = (e && e.text) || 'الطلب مشتغلش'; P.busy = false; P.done = true; render(); }
}

function pvElapsed() {
  if (!P.t0) return 0;
  return Math.max(0, Math.round((Date.now() - P.t0) / 1000));
}

function pvCounts(d) {
  var c = (d && d.counts) || {};
  return [
    ['صور', c.images], ['فيديو', c.videos], ['PDF', c.pdfs], ['صوت', c.audio]
  ];
}

function pvClockText() {
  if (P.busy) return 'بيحضر… ' + pvElapsed() + ' ثانية';
  if (!P.done) return '';
  var anyOk = P.items.some(function (it) { return it.state === 'done'; });
  return (anyOk ? 'خلص في ' : 'وقف بعد ') + pvElapsed() + ' ثانية';
}

function renderPreviewStatus() {
  var el = q('#pvClock');
  if (el) el.textContent = pvClockText();
  P.items.forEach(function (it, idx) {
    var s2 = q('#pvScan' + idx);
    if (s2) s2.textContent = pvScanLine(it);
  });
  P.items.forEach(function (it, idx) {
    if (it.state === 'done' || it.state === 'failed') return;
    var w = q('#pvLogWrap' + idx);
    if (w) w.innerHTML = pvLogHtml(it, idx);
  });
  if (state.pvDetail != null) {
    var sd = q('#pvScanDetail'), dit = P.items[state.pvDetail];
    if (sd && dit) sd.textContent = pvScanLine(dit);
    var wd = q('#pvLogWrapD');
    if (wd && dit) wd.innerHTML = pvLogHtml(dit, 'D');
  }
}

function openPvDetail(idx) { pushNav(); state.pvDetail = idx; render(); }
function closePvDetail() { back(); }

/* شاشة «تفاصيل»: كل اللي عندنا عن المصدر + «عدّ الكل» بالتقدّم. مفيش عدّ تلقائي. */
function renderPvDetail(box) {
  var idx = state.pvDetail;
  var it = P.items[idx];
  if (!it) { state.pvDetail = null; renderPreview(); return; }
  var d = it.data || {};
  var scanning = it.state === 'running' || it.state === 'queued';
  var counts = scanning ? (it.prevCounts || d.counts || null) : (d.counts || it.prevCounts || null);
  var cells = pvCounts({ counts: counts }).map(function (c) {
    return '<span class="ct">' + c[0] + ' ' + (num(c[1]) == null ? '—' : num(c[1])) + '</span>';
  }).join('');
  var via = d.via || d.source_path;
  var rows = [
    ['الرابط', esc(it.url)],
    ['المصدر', sourceOf(it.url) === 'telegram' ? 'تليجرام' : 'موقع'],
    ['القراءة', via === 'session' ? 'بجلسة تليجرام' : via === 'http' ? 'قراءة عادية' : '—'],
    ['العنوان', d.title ? esc(d.title) : '—'],
    ['الطلب', d.requested_at ? fmtWhen(d.requested_at) : '—'],
    ['العدّ', it.scan === 'all' ? (scanning ? 'شغال دلوقتي' : 'كامل') : 'سريع (آخر ٢٠٠)'],
    ['الرسايل الممسوحة', num(it.scanned) != null ? String(num(it.scanned)) : '—']
  ].map(function (r) {
    var rtl = /[\u0600-\u06FF]/.test(r[1]);
    return '<div class="kv"><span>' + r[0] + '</span><b' + (rtl ? ' dir="rtl"' : '') + '>' + r[1] + '</b></div>';
  }).join('');

  var acts = scanning
    ? '<p class="note" style="margin:8px 0 0">العدّ الكامل شغال. ممكن تسيبه يكمل، أو ترجع للمعاينة.</p>'
    : '<div class="sheet-acts" style="margin-top:10px"><button class="btn" onclick="countAll(' + idx + ')">' +
      (it.scan === 'all' ? 'إعادة العدّ' : 'عدّ الكل') + '</button>' +
      '<button class="btn ghost" onclick="closePvDetail()">رجوع</button></div>';

  box.innerHTML =
    '<div class="card">' +
      '<div class="card-h"><label>تفاصيل المصدر</label><span class="hint">' + (it.scan === 'all' ? 'عدّ كامل' : 'سريع') + '</span></div>' +
      '<p class="srcline" id="pvScanDetail">' + esc(pvScanLine(it)) + '</p>' +
      '<div class="cnts" style="margin:8px 0">' + cells + '</div>' +
      '<div id="pvLogWrapD">' + pvLogHtml(it, 'D') + '</div>' +
      (d.note ? '<p class="note" style="margin:8px 0 0">' + esc(d.note) + '</p>' : '') +
      acts +
    '</div>' +
    '<div class="card"><div class="card-h"><label>بيانات</label></div>' + rows + '</div>' +
    '<div class="sheet-acts" style="margin-top:10px"><button class="btn ghost" onclick="closePvDetail()">رجوع للمعاينة</button></div>';
}

function renderPreview() {
  var box = q('#previewBox');
  if (!box) return;
  if (state.pvDetail != null) { renderPvDetail(box); return; }
  var oneBar = (P.one && P.one.total > 1)
    ? '<div class="card pvone"><div class="pvone-row">' +
        '<button class="btn sm ghost" onclick="pvStep(-1)">‹ السطر اللي قبله</button>' +
        '<b>معاينة السطر ' + (P.one.idx + 1) + ' من ' + P.one.total + '</b>' +
        '<button class="btn sm ghost" onclick="pvStep(1)">السطر اللي بعده ›</button>' +
      '</div></div>'
    : '';
  var head = oneBar + '<div class="card">' +
    '<div class="card-h"><label>معاينة قبل التنزيل</label><span class="hint">' + (P.mode === 'worker' ? 'فورية (Worker)' : 'عبر GitHub Actions') + '</span></div>' +
    '<p class="srcline" id="pvClock">' + pvClockText() + '</p>' +
    '<p class="note" style="margin:6px 0 0">المعاينة بتقرا الصفحة وبتعدّ اللي فيها. مفيش أي ملف بيتنزّل، ومفيش حاجة بتدخل الطابور قبل ما توافق.</p>' +
    (P.err ? '<p class="note" style="color:#8f2318;margin:8px 0 0">' + esc(P.err) + '</p>' : '') +
  '</div>';

  var rows = P.items.map(function (it, idx) {
    var d = it.data || {};
    var via = (it.data && (it.data.via || it.data.source_path)) || null;
    var stateTxt = it.state === 'done'
      ? ('جاهزة' + (via === 'session' ? ' · بجلسة تليجرام' : (via === 'http' ? ' · قراءة عادية' : '')) + (it.scan === 'all' ? ' · عدّ كامل' : ''))
      : it.state === 'failed' ? 'فشلت'
      : it.state === 'running' ? (it.scan === 'all' ? 'بيعد' : 'بيحضر')
      : it.state === 'pending' ? 'في الانتظار'
      : (it.scan === 'all' ? 'بيعد' : 'بيحضر');
    var cls = it.state === 'done' ? 'up' : it.state === 'failed' ? 'fail' : 'wait';
    var counts = it.state === 'done' ? pvCounts(d).map(function (c) {
      return '<span class="ct">' + c[0] + ' ' + (num(c[1]) == null ? '—' : num(c[1])) + '</span>';
    }).join('') : '';
    var thumbs = (d.thumbs || []).map(function (t, i) {
      return '<button class="cell" onclick="pvPick(' + idx + ',' + i + ')"><img src="' + esc(t) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>';
    }).join('');
    var vids = (d.videos || []).filter(function (v) { return v && v.url; }).slice(0, 3).map(function (v) {
      var meta = [];
      if (v.duration) meta.push('مدة ' + Math.round(v.duration) + ' ث');
      if (v.size) meta.push(fmtSize(v.size));
      if (!meta.length) meta.push('الحجم والمدة مش متاحين');
      var vn = String(v.title || shortUrl(v.url)).replace(/^File:/, '');
      return '<p class="srcline">فيديو: ' + esc(vn) + ' · ' + esc(meta.join(' · ')) + '</p>';
    }).join('');
    return '<div class="card">' +
      '<div class="job-top"><span class="tico">' + typeIcon((state.types[activeKey()] || [])[0] || 'video') + '</span>' +
        '<div class="job-main"><b>' + esc(shortUrl(it.url)) + '</b><span class="url">' + esc(it.url) + '</span></div>' +
        '<span class="st ' + cls + '">' + stateTxt + '</span></div>' +
      '<p class="srcline" id="pvScan' + idx + '">' + esc(pvScanLine(it)) + '</p>' +
      '<div id="pvLogWrap' + idx + '">' + pvLogHtml(it, idx) + '</div>' +
      (it.state !== 'done' && it.prevCounts
        ? '<div class="cnts" style="margin:4px 0;opacity:.55">' + pvCounts({ counts: it.prevCounts }).map(function (c) {
            return '<span class="ct">' + c[0] + ' ' + (num(c[1]) == null ? '—' : num(c[1])) + '</span>';
          }).join('') + '</div><p class="note" style="margin:0 0 6px">الأرقام دي تقريبية (آخر ٢٠٠) — العدّ الكامل شغال</p>'
        : '') +
      (it.state === 'done'
        ? (d.title ? '<p class="note" style="margin:2px 0 8px">' + esc(d.title) + '</p>' : '') +
          '<div class="cnts" style="margin:6px 0">' + counts + '</div>' +
          (pvApproximate(it) || it.scan === 'all'
            ? '<div class="sheet-acts" style="margin:6px 0 10px"><button class="btn ghost" onclick="openPvDetail(' + idx + ')">تفاصيل</button></div>'
            : '') +
          vids +
          (thumbs ? '<div class="imgrid">' + thumbs + '</div>' : '<p class="srcline">مفيش صور مصغّرة في الصفحة دي.</p>') +
          (pvApproximate(it) ? '<p class="note" style="margin:8px 0 0">الرقم ده من آخر ٢٠٠ رسالة. «تفاصيل» فيها العدّ الكامل وتوزيع الأنواع.</p>' : (d.note ? '<p class="note" style="margin:8px 0 0">' + esc(d.note) + '</p>' : ''))
        : '') +
    '</div>';
  }).join('');

  var anyDone = P.items.some(function (it) { return it.state === 'done' || (it.scan === 'all' && it.prevCounts); });
  var acts = '<div class="sheet-acts" style="margin-top:10px">' +
    (anyDone ? '<button class="btn" onclick="approvePreview()">دخّل الطابور</button>' : '') +
    '<button class="btn ghost" onclick="cancelPreview()">إلغاء</button></div>' +
    (P.done && !anyDone ? '<div class="sheet-acts" style="margin-top:8px"><button class="btn ghost" onclick="addWithoutPreview()">دخّل الطابور من غير معاينة</button></div>' : '');

  box.innerHTML = head + rows + acts;
}

function pvPick(idx, i) {
  var it = P.items[idx];
  if (!it || !it.data || !it.data.thumbs) return;
  var url = it.data.thumbs[i];
  if (!url) return;
  window.open('https://lens.google.com/uploadbyurl?url=' + encodeURIComponent(url), '_blank', 'noopener');
}

async function approvePreview() {
  // لينك بيعدّ كل حاجة لسه مسموح يدخل الطابور بأرقامه التقريبية لو حب
  var ready = P.items.filter(function (it) { return it.state === 'done' || (it.scan === 'all' && it.prevCounts); });
  if (!ready.length) { toast('مفيش معاينة جاهزة'); return; }
  var type = state.types[activeKey()][0] || null;
  var dest = (curDraft().dest || '').trim();
  busy(true);
  var addedIds = [], dup = 0;
  try {
    await writeQueue(function (doc) {
      doc.jobs = doc.jobs || [];
      var seq = isNum(doc.seq) ? doc.seq : 0;
      ready.forEach(function (it) {
        var exists = doc.jobs.some(function (j) {
          var d = (j.detail && typeof j.detail === 'object') ? j.detail : {};
          return sameUrl(j.url, it.url) && (j.target || d.destination || 'me') === (dest || 'me') && j.state !== 'failed';
        });
        if (exists) { dup++; return; }
        seq += 1;
        var id = 'j' + seq;
        doc.jobs.push({
          id: id, seq: seq, url: it.url, size: null, quality: null,
          state: 'queued', attempts: 0, executor: null, error_class: null,
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          run_url: null, type: type, target: dest || 'me',
          detail: { type: type, destination: dest || null, source: sourceOf(it.url), preview: { counts: (it.data && it.data.counts) || null, title: (it.data && it.data.title) || null } }
        });
        addedIds.push(id);
      });
      doc.seq = seq;
      doc.updated_at = Math.floor(Date.now() / 1000);
      return doc;
    }, 'queue: add previewed links from mini app');
    var dispatched = 0;
    if (addedIds.length && !paused()) {
      for (var i = 0; i < addedIds.length; i++) {
        try { await dispatch(addedIds[i]); dispatched++; }
        catch (e) { toast('اتضاف، بس التشغيل مشتغلش: ' + (e.text || 'خطأ')); break; }
      }
    }
    if (dest) rememberDest(dest);
    clearDraft(state.pvKey || activeKey());   // v180: المسودة اللي المعاينة جت منها، مش مسودة المواقع
    await load(false);
    stopPreviewTimers();
    pushNav();
    state.view = 'queue';
    render();
    toast(addedIds.length + ' لينك دخل الطابور' + (dup ? ' · ' + dup + ' كانوا موجودين' : '') + (addedIds.length ? (dispatched ? ' · التشغيل اتنادى' : ' · مستني التشغيل') : ''));
  } catch (e) { state.error = e; render(); toast(e.text || 'حصل خطأ'); }
  finally { busy(false); }
}

async function addWithoutPreview() {
  stopPreviewTimers();
  await addLinks();   // نفس مسار الإضافة القديم، بيسأل عن النوع والوجهة من المسودة
}

function cancelPreview() {
  stopPreviewTimers();
  P.busy = false; P.done = false; P.items = []; P.err = null; P.t0 = 0;
  if (NAV.length) { navApply(NAV.pop()); } else { state.view = 'sites'; }
  render();
}

/* footer button router */
function footAction() {
  if (state.view === 'setup') return saveSetup();
  if (state.view === 'detail') { return back(); }
  if (state.view === 'queue') return clearDone();
  return startPreview();   // التابين بيبدأوا بمعاينة، والكتابة في الطابور بعد الموافقة
}

/* boot */
function boot() {
  try { history.replaceState({ n: 0 }, ''); } catch (e) { }
  q('#footBtn').onclick = footAction;
  if (q('#footAdd')) q('#footAdd').onclick = addLinks;
  if (window.Telegram && window.Telegram.WebApp) {
    try {
      Telegram.WebApp.ready();
      Telegram.WebApp.expand();
      Telegram.WebApp.BackButton.onClick(back);
      Telegram.WebApp.BackButton.show();
      if (Telegram.WebApp.colorScheme === 'dark') document.documentElement.classList.add('dark');
    } catch (e) { }
  }
  // v20261230d: لينك مباشر للإعداد — ?setup=1 بيفتح شاشة التوكن على طول
  try { if (new URLSearchParams(location.search).get('setup') === '1') { state.view = 'setup'; render(); return; } } catch (e) { }
  if (!configured()) { state.view = 'setup'; render(); return; }
  if (((state.draft.telegram || {}).paste || '').trim()) q('#pasteWrap').open = true;
  load(false);
}

document.addEventListener('DOMContentLoaded', boot);

/* ================= v5za: التشغيل والحصة =================
   شاشة الإعداد فيها قسم بيقرأ الـworkflows من جيت هاب، ويوقف/يشغّل أي واحد،
   وبيعدّل جدول الـcron من غير أي ملفات. كل النداءات بتروح على نفس التوكن
   اللي في المتصفح: Actions:write للإيقاف والتشغيل، Contents:write لملفات الجدول. */

var OPS = { wf: null, runs: null, busy: '', err: '', cron: null, pending: null };

function opsCard() {
  return '<div class="card">' +
    '<div class="card-h"><label>التشغيل والحصة</label></div>' +
    '<p class="note" style="margin:0 0 8px">كل تشغيل بيتحسب دقيقة على الأقل. الجداول المتكررة هي اللي بتاكل الحصة، مش النسخ نفسه.</p>' +
    '<div id="opsBox"><p class="note">بيقرأ من جيت هاب…</p></div>' +
  '</div>' +
  '<div class="card">' +
    '<div class="card-h"><label>ملفات الريبو</label></div>' +
    '<p class="note" style="margin:0 0 8px">اقرأ أي ملف من الريبو هنا (وانسخه لو محتاج تبعته)، أو ارفع ملف من الموبايل على مساره.</p>' +
    '<label class="fld"><span>مسار الملف في الريبو</span><input id="opsFilePath" dir="ltr" placeholder=".github/workflows/inbox.yml"></label>' +
    '<div class="sheet-acts">' +
      '<button class="btn ghost" onclick="opsReadPath()">اقرأ الملف</button>' +
    '</div>' +
    '<textarea id="opsFileText" dir="ltr" rows="8" style="width:100%;margin-top:8px;font-family:monospace;font-size:12px" placeholder="محتوى الملف هيظهر هنا…"></textarea>' +
    '<div class="sheet-acts" style="margin-top:8px">' +
      '<label class="btn ghost" style="text-align:center;cursor:pointer">' +
        'اختار ملف من الموبايل' +
        '<input id="opsUpload" type="file" style="display:none" onchange="opsUploadPicked(this)">' +
      '</label>' +
    '</div>' +
    '<p class="note" id="opsUploadNote" style="margin:6px 0 0"></p>' +
    '<div class="sheet-acts"><button class="btn" onclick="opsUploadDo()">ارفع على المسار اللي فوق</button></div>' +
  '</div>';
}

var OPS_UPLOAD = null;
function opsUploadPicked(inp) {
  OPS_UPLOAD = inp.files && inp.files[0] ? inp.files[0] : null;
  var n = q('#opsUploadNote');
  if (n) n.textContent = OPS_UPLOAD ? ('اتختار: ' + OPS_UPLOAD.name + ' (' + Math.round(OPS_UPLOAD.size / 1024) + ' كيلو)') : '';
}

async function opsReadPath() {
  var path = (q('#opsFilePath').value || '').trim();
  if (!path) { toast('اكتب مسار الملف'); return; }
  var t = q('#opsFileText');
  t.value = 'بيقرأ…';
  try {
    var f = await opsReadFile(path);
    t.value = f.text || '';
    if (!f.text) toast('الملف فاضي أو مش نص');
  } catch (e) {
    t.value = '';
    toast((e && e.text) ? e.text : 'مش قادر أقرأ الملف');
  }
}

async function opsUploadDo() {
  var path = (q('#opsFilePath').value || '').trim();
  if (!path) { toast('اكتب مسار الملف في الريبو'); return; }
  if (!OPS_UPLOAD) { toast('اختار ملف من الموبايل الأول'); return; }
  var note = q('#opsUploadNote');
  try {
    var text = await OPS_UPLOAD.text();
    var sha = null;
    try { var cur = await opsReadFile(path); sha = cur.sha; } catch (e) { sha = null; }
    var body = { message: 'رفع ' + path + ' (من صفحة tg-copy)', content: btoa(unescape(encodeURIComponent(text))), branch: cfg.branch || 'main' };
    if (sha) body.sha = sha;
    await opsCall('/contents/' + path.split('/').map(encodeURIComponent).join('/'), { method: 'PUT', body: body });
    if (note) note.textContent = 'اترفع: ' + path;
    toast('اترفع');
  } catch (e) {
    var msg = (e && e.text) ? e.text : 'فشل الرفع. التوكن محتاج Contents: write.';
    if (note) note.textContent = msg;
    toast(msg);
  }
}

function opsApi(path) { return cfg.api + '/repos/' + cfg.repo + path; }

async function opsCall(path, opts) {
  var o = opts || {};
  var h = ghHeaders();
  if (o.body) h['Content-Type'] = 'application/json';
  var r = await fetch(opsApi(path), { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined, cache: 'no-store' });
  var b = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, b);
  return b;
}

function opsDur(ms) {
  var m = Math.round(ms / 60000);
  return m < 1 ? 'أقل من دقيقة' : (m + ' دقيقة');
}

async function opsLoad(force) {
  if (!configured()) { OPS.err = 'مفيش توكن محفوظ. حط التوكن فوق الأول.'; opsRender(); return; }
  if (OPS.wf && !force) { opsRender(); return; }
  OPS.err = '';
  try {
    var wf = await opsCall('/actions/workflows?per_page=100');
    OPS.wf = (wf && wf.workflows) || [];
    var runs = await opsCall('/actions/runs?per_page=50');
    OPS.runs = (runs && runs.workflow_runs) || [];
  } catch (e) {
    OPS.err = e && e.text ? e.text : 'مش قادر أقرأ التشغيلات.';
  }
  opsRender();
}

function opsMinutes() {
  var total = 0, n = 0;
  (OPS.runs || []).forEach(function (r) {
    if (!r.run_started_at || !r.updated_at) return;
    var a = Date.parse(r.run_started_at), b = Date.parse(r.updated_at);
    if (!isFinite(a) || !isFinite(b) || b < a) return;
    total += (b - a); n++;
  });
  return { ms: total, n: n };
}

function opsFmtDate(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('ar-EG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function opsRender() {
  var box = q('#opsBox');
  if (!box) return;
  if (OPS.err) { box.innerHTML = '<p class="note" style="color:#8f2318">' + esc(OPS.err) + '</p>' +
      '<div class="sheet-acts"><button class="btn ghost" onclick="opsLoad(true)">جرّب تاني</button></div>'; return; }
  if (!OPS.wf) { box.innerHTML = '<p class="note">بيقرأ من جيت هاب…</p>'; return; }

  var m = opsMinutes();
  var html = '<p class="note" style="margin:0 0 8px">آخر ' + m.n + ' تشغيل: مجموع ' + esc(opsDur(m.ms)) + ' تقريبًا. الحصة الشهرية ١٢ دولار compute.</p>';
  html += '<div class="ops-list">';
  OPS.wf.forEach(function (w) {
    var off = w.state === 'disabled_manually' || w.state === 'disabled_inactivity';
    html += '<div class="ops-row">' +
      '<div class="ops-name">' + esc(w.name || w.path) + '<span class="ops-chip ' + (off ? 'off' : 'on') + '">' + (off ? 'موقوف' : 'شغال') + '</span></div>' +
      '<div class="ops-acts">' +
        (off
          ? '<button class="mini" onclick="opsToggle(\'' + esc(w.id) + '\',false)">فعّله</button>'
          : '<button class="mini" onclick="opsToggle(\'' + esc(w.id) + '\',true)">وقفه</button>') +
        '<button class="mini" onclick="opsRun(\'' + esc(w.id) + '\')">تشغيل الآن</button>' +
      '</div>' +
    '</div>';
  });
  html += '</div>';

  // الجدول
  html += '<div class="card-h" style="margin-top:12px"><label>جداول التشغيل (cron)</label></div>';
  if (!OPS.cron) {
    html += '<p class="note" style="margin:0 0 8px">بيقرأ جداول الملفات اللي بتشتغل بالدقيقة.</p>' +
      '<div class="sheet-acts"><button class="btn ghost" onclick="opsLoadCron()">اقرأ الجداول</button></div>';
  } else {
    OPS.cron.forEach(function (f, i) {
      html += '<div class="ops-row"><div class="ops-name">' + esc(f.path.split('/').pop()) + '<span class="ops-cron">' + esc(f.crons.join(' · ') || 'مفيش جدول') + '</span></div></div>';
    });
    html += '<label class="fld" style="margin-top:8px"><span>الجدول الجديد</span>' +
      '<select id="opsPreset">' +
        '<option value="0 5-21 * * *">كل ساعة في ساعات النهار (٧ص–١١م)</option>' +
        '<option value="*/30 5-21 * * *">كل ٣٠ دقيقة في ساعات النهار</option>' +
        '<option value="0 * * * *">كل ساعة على مدار اليوم</option>' +
        '<option value="23 */3 * * *">كل ٣ ساعات</option>' +
        '<option value="*/10 * * * *">كل ١٠ دقايق</option>' +
        '<option value="*/5 * * * *">كل ٥ دقايق</option>' +
      '</select></label>' +
      '<div class="sheet-acts"><button class="btn ghost" onclick="opsPreviewCron()">اعرض الفرق</button></div>';
    if (OPS.pending) {
      html += '<div class="ops-diff">' + OPS.pending.map(function (x) {
        return '<div class="ops-file">' + esc(x.path.split('/').pop()) + '</div>' +
          '<div class="ops-old">- ' + esc(x.old) + '</div><div class="ops-new">+ ' + esc(x.next) + '</div>';
      }).join('') + '</div>' +
      '<div class="sheet-acts"><button class="btn" onclick="opsApplyCron()">طبّق الجدول</button>' +
      '<button class="btn ghost" onclick="opsCancelCron()">إلغاء</button></div>';
    }
  }
  box.innerHTML = html;
}

async function opsToggle(id, disable) {
  if (OPS.busy) return;
  OPS.busy = id; OPS.err = '';
  try {
    await opsCall('/actions/workflows/' + encodeURIComponent(id) + (disable ? '/disable' : '/enable'), { method: 'PUT' });
    toast(disable ? 'اتوقف' : 'اتشغّل');
    OPS.wf = null; await opsLoad(true);
  } catch (e) {
    OPS.err = (e && e.text) ? e.text : 'فشل التغيير. التوكن محتاج صلاحية Actions: write.';
    OPS.busy = ''; opsRender();
    return;
  }
  OPS.busy = '';
}

async function opsRun(id) {
  if (OPS.busy) return;
  OPS.busy = id;
  try {
    await opsCall('/actions/workflows/' + encodeURIComponent(id) + '/dispatches', { method: 'POST', body: { ref: cfg.branch || 'main' } });
    toast('اتطلق تشغيل جديد');
  } catch (e) {
    OPS.err = (e && e.text) ? e.text : 'مش قادر أطلق تشغيل.';
  }
  OPS.busy = ''; opsRender();
}

var OPS_FILES = ['.github/workflows/inbox.yml', '.github/workflows/cleanup.yml'];

async function opsReadFile(path) {
  var r = await fetch(opsApi('/contents/' + path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(cfg.branch || 'main')), { headers: ghHeaders(), cache: 'no-store' });
  var b = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, b);
  var txt = '';
  if (b && b.content && b.encoding === 'base64') {
    var bin = atob(String(b.content).replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    txt = new TextDecoder('utf-8').decode(bytes);
  }
  return { path: path, text: txt, sha: b && b.sha };
}

function opsCrons(text) {
  var out = [], re = /cron:\s*["']([^"']+)["']/g, m;
  while ((m = re.exec(text))) out.push(m[1].trim());
  return out;
}

async function opsLoadCron() {
  OPS.err = ''; OPS.cron = null;
  try {
    var arr = [];
    for (var i = 0; i < OPS_FILES.length; i++) {
      var f = await opsReadFile(OPS_FILES[i]);
      arr.push({ path: f.path, text: f.text, sha: f.sha, crons: opsCrons(f.text) });
    }
    OPS.cron = arr;
  } catch (e) {
    OPS.err = (e && e.text) ? e.text : 'مش قادر أقرأ ملفات الجدول.';
  }
  opsRender();
}

function opsPreviewCron() {
  var sel = q('#opsPreset');
  var val = sel ? sel.value : '';
  if (!val) { toast('اختار جدول'); return; }
  var pend = [];
  (OPS.cron || []).forEach(function (f) {
    var cur = f.crons[0] || '';
    if (!cur) return;
    var next = f.text.replace(/cron:\s*(["'])([^"']+)\1/g, function (all, q1) { return 'cron: ' + q1 + val + q1; });
    if (next !== f.text) pend.push({ path: f.path, sha: f.sha, text: next, old: cur, next: val });
  });
  if (!pend.length) { toast('مفيش تغيير'); return; }
  OPS.pending = pend;
  opsRender();
}

function opsCancelCron() { OPS.pending = null; opsRender(); }

async function opsApplyCron() {
  if (!OPS.pending || !OPS.pending.length) return;
  OPS.err = '';
  try {
    for (var i = 0; i < OPS.pending.length; i++) {
      var x = OPS.pending[i];
      var b64 = btoa(unescape(encodeURIComponent(x.text)));
      await opsCall('/contents/' + x.path.split('/').map(encodeURIComponent).join('/'), {
        method: 'PUT',
        body: {
          message: 'cron: ' + x.old + ' → ' + x.next + ' (من صفحة tg-copy)',
          content: b64,
          sha: x.sha,
          branch: cfg.branch || 'main'
        }
      });
    }
    toast('الجدول اتظبط');
    OPS.pending = null; OPS.cron = null;
    OPS.wf = null; await opsLoad(true);
  } catch (e) {
    OPS.err = (e && e.text) ? e.text : 'فشل حفظ الجدول. التوكن محتاج صلاحية Contents: write.';
    opsRender();
  }
}

/* ============================================================================
   تبويب «تشغيل» — سجل حي · أخطاء بمقترح إصلاح · ملفات السيرفر · الدروس
   بيقرأ من bulk-status.json و LESSONS.md وشجرة الريبو. التوكن من المتصفح بس.
   ============================================================================ */
var OPS2 = {
  seg: 'live',
  st: null, stAt: 0, stErr: '',
  lessons: null, lessonsAt: 0,
  tree: null, treeAt: 0,
  file: null,          // {path, text, sha, editing, draft, diff}
  err: '',
  busy: false,
  timer: null
};
var OPS_BLOCK = /cookie|\.session$|session\.|_session|creds|\.env/i;   // مسارات ممنوعة على الصفحة

function opsStopTimer() {
  if (OPS2.timer) { clearTimeout(OPS2.timer); OPS2.timer = null; }
}

/* ---------- بناء الشاشة ---------- */
function renderOps() {
  var box = q('#opsTabBox');
  if (!box) return;
  var segs = [['live', 'حي'], ['errors', 'أخطاء'], ['files', 'ملفات'], ['lessons', 'دروس'], ['fixes', 'إصلاحات']];
  var h = '<div class="seg">';
  for (var i = 0; i < segs.length; i++) {
    h += '<button class="' + (OPS2.seg === segs[i][0] ? 'on' : '') + '" onclick="opsSeg(\'' + segs[i][0] + '\')">' + segs[i][1] + '</button>';
  }
  h += '</div><div id="opsBody"></div>';
  box.innerHTML = h;
  opsPaint();
  opsLoadSeg();
}

function opsSeg(s) {
  OPS2.seg = s;
  OPS2.err = '';
  renderOps();
}

function opsLoadSeg() {
  if (!configured()) { opsFail('مفيش توكن محفوظ. افتح الإعدادات وحط التوكن الأول.'); return; }
  if (OPS2.seg === 'lessons') return opsLoadLessons();
  if (OPS2.seg === 'fixes') return opsLoadFixes();
  if (OPS2.seg === 'files') return OPS2.file ? opsPaint() : opsLoadTree();
  // تبويب الأخطاء محتاج الدروس عشان يعلّم «اتكرر» — بنحمّلها مرة واحدة
  if (OPS2.seg === 'errors' && !OPS2.lessons) return opsLoadLessons().then(function () { return opsLoadStatus(false); });
  return opsLoadStatus(false);
}

function opsFail(msg) {
  var b = q('#opsBody');
  if (b) b.innerHTML = '<div class="card"><p class="note" style="margin:0">' + esc(msg) + '</p></div>';
}

function opsPaint() {
  var b = q('#opsBody');
  if (!b) return;
  if (OPS2.seg === 'live') b.innerHTML = opsLiveHtml();
  else if (OPS2.seg === 'errors') b.innerHTML = opsErrorsHtml();
  else if (OPS2.seg === 'files') b.innerHTML = opsFilesHtml();
  else if (OPS2.seg === 'fixes') b.innerHTML = opsFixesHtml();
  else b.innerHTML = opsLessonsHtml();
  opsArm();
}

/* ---------- حي: تحديث كل ١٠ ثواني ---------- */
function opsArm() {
  opsStopTimer();
  if (OPS2.seg !== 'live') return;
  OPS2.timer = setTimeout(function () {
    if (document.visibilityState === 'hidden') { opsArm(); return; }
    opsLoadStatus(true);
  }, 10000);
}

async function opsLoadStatus(quiet) {
  if (OPS2.busy) return;
  OPS2.busy = true;
  try {
    var st = await bulkStatus();
    if (st) { OPS2.st = st; OPS2.stAt = Date.now(); OPS2.stErr = ''; }
    else if (!OPS2.st) OPS2.stErr = 'مفيش bulk-status.json في الريبو (يعني مفيش تشغيل bulk اتسجل).';
    if (!quiet || !q('#opsBody')) opsPaint();
    else opsPaint();
  } catch (e) {
    OPS2.stErr = 'قراءة الحالة فشلت: ' + (e && e.message ? e.message : e);
    opsPaint();
  } finally {
    OPS2.busy = false;
  }
}

function opsWhen(iso) {
  if (!iso) return '—';
  try {
    var d = new Date(iso);
    return d.toLocaleString('ar-EG', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (e) { return String(iso); }
}

function opsLiveHtml() {
  var st = OPS2.st;
  if (!st) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.stErr || 'بيقرأ…') + '</p></div>';
  var live = !/^(done|done_with_failures|stopped|failed)$/.test(String(st.state || ''));
  var lines = (st.log_tail || []).slice(-100);
  var h = '<div class="card">' +
    '<div class="card-h"><label>' + esc(st.platform || '') + ' · ' + esc(st.account || '') + '</label>' +
      '<span class="note" style="margin:0">' + (live ? 'شغال' : 'خلص') + '</span></div>' +
    '<p class="note" style="margin:0 0 8px">' +
      'نجح ' + esc(String(st.done || 0)) + ' · فشل ' + esc(String(st.failed || 0)) + ' · اتخطى ' + esc(String(st.skipped || 0)) +
      ' من ' + esc(String(st.total || 0)) +
      (st.current ? ' · بينزّل دلوقتي: <span dir="ltr">' + esc(String(st.current)) + '</span>' : '') +
    '</p>' +
    '<p class="note" style="margin:0 0 10px">بدأ ' + esc(opsWhen(st.started_at)) + ' · آخر تحديث ' + esc(opsWhen(st.updated_at)) +
      (st.finished_at ? ' · خلص ' + esc(opsWhen(st.finished_at)) : '') +
      (st.stop_reason ? ' · وقف: ' + esc(String(st.stop_reason)) : '') + '</p>' +
    '<div class="logbox" id="opsLog">' + opsLogHtml(lines) + '</div>' +
    '<p class="note" style="margin:8px 0 0">' + lines.length + ' سطر · بيتحدث كل ١٠ ثواني' +
      (lines.length < 100 ? ' · الملف بيحفظ آخر ' + lines.length + ' سطر بس' : '') + '</p>' +
    '</div>';
  return h;
}

function opsLogHtml(lines) {
  if (!lines.length) return '<span class="t">مفيش سطور في log_tail.</span>';
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var ln = String(lines[i] == null ? '' : lines[i]);
    var m = ln.match(/^\[([^\]]+)\]\s*([\s\S]*)$/);
    var t = m ? m[1] : '', body = m ? m[2] : ln;
    var cls = /❌|error|Error|Traceback|فشل|Exception/.test(body) ? 'bad'
            : /✅|نجح|اتنشر/.test(body) ? 'good' : '';
    out.push((t ? '<span class="t">' + esc(t) + '</span> ' : '') +
             (cls ? '<span class="' + cls + '">' + esc(body) + '</span>' : esc(body)));
  }
  return out.join('\n');
}

/* ---------- أخطاء ---------- */
var OPS_FIX = [
  [/AuthKeyDuplicated/i, 'الجلسة اتستخدمت من IPين في نفس الوقت. سيبها للرانر بس (concurrency: tg-session) وامنع أي تشغيل من جهاز تاني بنفس الجلسة.'],
  [/FloodWait|Too Many Requests|FLOOD/i, 'تليجرام بيحدّد السرعة. استنى المدة المكتوبة في الرسالة بالظبط، ومتعملش إعادة محاولة فورية.'],
  [/FileTooLarge|أكبر من حد|too big/i, 'الملف أكبر من حد الحساب. نزّل جودة أقل، أو خلي التنزيل يقف عند الحد بدل ما يرفع ناقص.'],
  [/larger than max|max-filesize/i, 'الملف أكبر من السقف المسموح في التنزيل. قلّل الجودة أو ارفع السقف من إعداد التشغيل.'],
  [/التنزيل من اللينك فشل|yt-dlp exit/i, 'yt-dlp رجع فشل. اتأكد إن اللينك شغال من الرانر، وامسح أي بقايا في مجلد التنزيل قبل المحاولة.'],
  [/Unsupported URL/i, 'المصدر مش مدعوم من yt-dlp — محتاج مسار تاني (API أو gallery-dl).'],
  [/429|rate.?limit/i, 'الموقع رافض المعدل. استنى وقلّل عدد الطلبات في الدورة.'],
  [/Timeout|timed out/i, 'العملية عدّت الوقت المسموح. زوّد timeout التشغيل أو قسّم الشغل.'],
  [/ENOSPC|No space/i, 'مساحة الرانر خلصت. امسح ملفات التنزيل بعد كل فيديو.'],
  [/Contents: read|Resource not accessible/i, 'صلاحيات التوكن/الـworkflow ناقصة — محتاج contents: write.'],
  [/no session|SESSION/i, 'الجلسة مش موجودة أو تالفة. أعد ضبط TG_SESSION_B64 من الحساب الشغال.']
];

function opsSuggest(text) {
  var t = String(text || '');
  for (var i = 0; i < OPS_FIX.length; i++) if (OPS_FIX[i][0].test(t)) return OPS_FIX[i][1];
  return 'شوف السطر ده في السجل الحي، وقارنه بـ LESSONS.md — لو الخطأ متكرر بعد إصلاح، سجّله هناك.';
}

function opsErrClass(line) {
  var m = String(line || '').match(/([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Timeout))\b/);
  if (m) return m[1];
  if (/أكبر من حد|larger than max/i.test(line)) return 'FileTooLarge';
  if (/التنزيل من اللينك فشل/i.test(line)) return 'DownloadFailed';
  if (/Unsupported URL/i.test(line)) return 'UnsupportedURL';
  if (/❌/.test(line)) return 'Failed';
  return '';
}

function opsErrorsFrom(st) {
  if (st && st.errors && st.errors.length) return st.errors;
  var lines = (st && st.log_tail) || [], map = {}, out = [];
  for (var i = 0; i < lines.length; i++) {
    var ln = String(lines[i] || '');
    if (!/❌|Error|Exception|فشل|Traceback/.test(ln)) continue;
    var c = opsErrClass(ln) || 'Failed';
    if (!map[c]) { map[c] = { class: c, count: 0, sample: ln.slice(0, 300), last_at: '' }; out.push(map[c]); }
    map[c].count++;
    var tm = ln.match(/^\[([^\]]+)\]/);
    if (tm) map[c].last_at = tm[1];
  }
  out.sort(function (a, b) { return (b.count || 0) - (a.count || 0); });
  return out;
}

function opsLessonFor(cls) {
  var L = OPS2.lessons;
  if (!L || !L.items) return null;
  for (var i = 0; i < L.items.length; i++) if (L.items[i].code && L.items[i].code.toLowerCase() === String(cls).toLowerCase()) return L.items[i];
  return null;
}

function opsErrorsHtml() {
  var st = OPS2.st;
  if (!st) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.stErr || 'بيقرأ…') + '</p></div>';
  var errs = opsErrorsFrom(st);
  if (!errs.length) return '<div class="card"><p class="note" style="margin:0">مفيش أخطاء في التشغيل الأخير.</p></div>';
  var h = '<div class="card"><div class="card-h"><label>' + errs.length + ' نوع خطأ</label>' +
          '<span class="note" style="margin:0">' + esc(String(st.done || 0)) + ' نجح · ' + esc(String(st.failed || 0)) + ' فشل</span></div>';
  for (var i = 0; i < errs.length; i++) {
    var e = errs[i], les = opsLessonFor(e.class);
    var again = les && les.fixed_in ? '<span class="again">اتكرر</span>' : '';
    h += '<div class="errrow">' +
      '<b>' + esc(e.class) + '</b><span class="cnt">' + esc(String(e.count || 1)) + '</span>' + again +
      (e.last_at ? ' <span class="note" style="margin:0">آخر ظهور ' + esc(opsWhen(e.last_at)) + '</span>' : '') +
      '<code>' + esc(String(e.sample || '').slice(0, 300)) + '</code>' +
      '<p class="note" style="margin:6px 0 0"><b>الإصلاح المقترح:</b> ' + esc(opsSuggest(e.sample || e.class)) + '</p>' +
      (les ? '<p class="note" style="margin:4px 0 0">📘 الدرس: ' + esc(les.title || '') + (les.fixed_in ? ' (اتصلح في ' + esc(les.fixed_in) + ')' : '') + '</p>' : '') +
      '</div>';
  }
  h += '</div>';
  return h;
}

/* ---------- ملفات السيرفر ---------- */
var OPS_GROUPS = [
  ['workflows', 'ملفات التشغيل (workflows)', function (p) { return /^\.github\/workflows\//.test(p); }],
  ['scripts', 'السكربتات', function (p) { return /\.py$/.test(p) && p.indexOf('/') < 0; }],
  ['config', 'الإعدادات والبيانات', function (p) { return /\.(json|ya?ml|md)$/.test(p) && !/^\.github\/workflows\//.test(p) && p.indexOf('/') < 0; }],
  ['logs', 'السجلات والتقارير', function (p) { return /^(logs|reports)\//.test(p) || /\.log$/.test(p) || /status.*\.json$/.test(p); }]
];

async function opsLoadTree(force) {
  if (OPS2.tree && !force) return opsPaint();
  var b = q('#opsBody');
  if (b) b.innerHTML = '<div class="card"><p class="note" style="margin:0">بيقرأ شجرة الريبو…</p></div>';
  try {
    var r = await fetch(opsApi('/git/trees/' + encodeURIComponent(cfg.branch || 'main') + '?recursive=1'), { headers: ghHeaders(), cache: 'no-store' });
    var body = await r.json().catch(function () { return null; });
    if (!r.ok) throw ghError(r, body);
    OPS2.tree = (body && body.tree) || [];
    OPS2.treeAt = Date.now();
  } catch (e) {
    OPS2.err = 'قراءة الملفات فشلت: ' + (e && e.message ? e.message : e);
  }
  opsPaint();
}

function opsFilesHtml() {
  if (OPS2.file) return opsFileHtml();
  if (!OPS2.tree) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.err || 'بيقرأ…') + '</p></div>';
  var files = OPS2.tree.filter(function (n) { return n.type === 'blob'; }).map(function (n) { return n.path; });
  var h = '<div class="card"><div class="card-h"><label>' + files.length + ' ملف</label>' +
          '<button class="mini" onclick="opsLoadTree(true)">تحديث</button></div>';
  var used = {};
  for (var g = 0; g < OPS_GROUPS.length; g++) {
    var grp = OPS_GROUPS[g], rows = [];
    for (var i = 0; i < files.length; i++) {
      if (used[files[i]]) continue;
      if (grp[2](files[i])) { used[files[i]] = 1; rows.push(files[i]); }
    }
    if (!rows.length) continue;
    h += '<div class="fgroup"><h4>' + esc(grp[1]) + ' (' + rows.length + ')</h4>';
    for (var k = 0; k < rows.length && k < 60; k++) {
      var pth = rows[k], blocked = OPS_BLOCK.test(pth);
      h += '<div class="frow" ' + (blocked ? '' : 'onclick="opsOpenFile(\'' + esc(pth).replace(/'/g, "\\'") + '\')"') + '>' +
             '<span class="p">' + esc(pth) + '</span>' +
             (blocked ? '<span class="note" style="margin:0">محجوب</span>' : '<span class="note" style="margin:0">فتح</span>') +
           '</div>';
    }
    if (rows.length > 60) h += '<p class="note" style="margin:0">+ ' + (rows.length - 60) + ' ملف كمان (مش معروضين)</p>';
    h += '</div>';
  }
  var rest = files.filter(function (p) { return !used[p]; });
  if (rest.length) {
    h += '<div class="fgroup"><h4>ملفات تانية (' + rest.length + ')</h4>';
    for (var j = 0; j < rest.length && j < 20; j++) {
      var rp = rest[j], rblocked = OPS_BLOCK.test(rp);
      h += '<div class="frow" ' + (rblocked ? '' : 'onclick="opsOpenFile(\'' + esc(rp).replace(/'/g, "\\'") + '\')"') + '>' +
             '<span class="p">' + esc(rp) + '</span>' +
             (rblocked ? '<span class="note" style="margin:0">محجوب</span>' : '<span class="note" style="margin:0">فتح</span>') +
           '</div>';
    }
    h += '</div>';
  }
  h += '</div>';
  return h;
}

async function opsOpenFile(path) {
  if (OPS_BLOCK.test(path)) { toast('الملف ده محجوب على الصفحة'); return; }
  OPS2.file = { path: path, text: '', sha: null, editing: false, draft: '', diff: null, busy: true };
  opsPaint();
  try {
    var f = await opsReadFile(path);
    OPS2.file.text = f.text || '';
    OPS2.file.sha = f.sha || null;
    OPS2.file.busy = false;
  } catch (e) {
    OPS2.file.busy = false;
    OPS2.file.err = 'قراءة الملف فشلت: ' + (e && e.message ? e.message : e);
  }
  opsPaint();
}

function opsFileBack() { OPS2.file = null; opsPaint(); }

function opsFileHtml() {
  var f = OPS2.file;
  var h = '<div class="card"><div class="card-h"><label dir="ltr" style="font-family:ui-monospace,monospace;font-size:12px">' + esc(f.path) + '</label>' +
          '<button class="mini" onclick="opsFileBack()">رجوع</button></div>';
  if (f.busy) { h += '<p class="note" style="margin:0">بيقرأ…</p></div>'; return h; }
  if (f.err) { h += '<p class="note" style="margin:0">' + esc(f.err) + '</p></div>'; return h; }
  if (f.editing) {
    h += '<textarea id="opsEdit" dir="ltr" rows="16" style="width:100%;font-family:ui-monospace,monospace;font-size:12px;border:1px solid #dbe2ea;border-radius:10px;padding:10px;white-space:pre;overflow:auto">' + esc(f.draft) + '</textarea>' +
         '<div class="sheet-acts" style="margin-top:8px">' +
           '<button class="btn" onclick="opsPreviewDiff()">معاينة الفرق</button>' +
           '<button class="btn ghost" onclick="opsCancelEdit()">إلغاء</button>' +
         '</div>';
    if (f.diff) {
      h += '<div class="diff" style="margin-top:8px">' + opsDiffHtml(f.diff) + '</div>' +
           '<p class="note" style="margin:6px 0 0">+' + f.diff.adds + ' سطر · −' + f.diff.dels + ' سطر</p>' +
           '<div class="sheet-acts" style="margin-top:6px"><button class="btn" onclick="opsSaveFile()">حفظ على جيت هاب</button></div>';
    }
    h += '</div>';
    return h;
  }
  h += '<div class="sheet-acts" style="margin:0 0 8px"><button class="btn ghost" onclick="opsStartEdit()">تعديل</button></div>' +
       '<pre class="diff" style="margin:0">' + esc(f.text.slice(0, 20000)) + '</pre>' +
       (f.text.length > 20000 ? '<p class="note" style="margin:6px 0 0">معروض أول 20000 حرف من ' + f.text.length + '</p>' : '') +
       '</div>';
  return h;
}

function opsStartEdit() {
  OPS2.file.draft = OPS2.file.text;
  OPS2.file.editing = true;
  OPS2.file.diff = null;
  opsPaint();
}

function opsCancelEdit() {
  OPS2.file.editing = false;
  OPS2.file.diff = null;
  opsPaint();
}

function opsLineDiff(a, b) {
  var A = String(a).split('\n'), B = String(b).split('\n');
  var p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  var s = 0;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  var del = A.slice(p, A.length - s), add = B.slice(p, B.length - s);
  return { head: A.slice(0, p), del: del, add: add, tail: A.slice(A.length - s), adds: add.length, dels: del.length };
}

function opsPreviewDiff() {
  var ta = q('#opsEdit');
  OPS2.file.draft = ta ? ta.value : OPS2.file.draft;
  OPS2.file.diff = opsLineDiff(OPS2.file.text, OPS2.file.draft);
  opsPaint();
}

function opsDiffHtml(d) {
  var out = [];
  var from = Math.max(0, d.head.length - 3);
  for (var i = from; i < d.head.length; i++) out.push(' ' + esc(d.head[i]));
  for (var j = 0; j < d.del.length; j++) out.push('<span class="del">− ' + esc(d.del[j]) + '</span>');
  for (var k = 0; k < d.add.length; k++) out.push('<span class="add">+ ' + esc(d.add[k]) + '</span>');
  for (var m = 0; m < d.tail.length && m < 3; m++) out.push(' ' + esc(d.tail[m]));
  return out.join('\n');
}

async function opsSaveFile() {
  var f = OPS2.file;
  if (!f || !f.editing) return;
  if (!f.diff) { toast('اعمل معاينة الفرق الأول'); return; }
  try {
    var bytes = new TextEncoder().encode(f.draft);
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    var body = { message: 'تعديل من الصفحة: ' + f.path, content: btoa(bin), branch: cfg.branch || 'main' };
    if (f.sha) body.sha = f.sha;
    await opsCall('/contents/' + f.path.split('/').map(encodeURIComponent).join('/'), { method: 'PUT', body: body });
    toast('اتحفظ على جيت هاب');
    f.text = f.draft; f.editing = false; f.diff = null;
    OPS2.tree = null;
    opsPaint();
  } catch (e) {
    toast('الحفظ فشل: ' + (e && e.message ? e.message : e));
  }
}


/* ---------- إصلاحات (docs/FIXES.md) ---------- */
async function opsLoadFixes(force) {
  if (OPS2.fixes && !force) return opsPaint();
  var b = q('#opsBody');
  if (b) b.innerHTML = '<div class="card"><p class="note" style="margin:0">بيقرأ FIXES.md…</p></div>';
  try {
    var f = await opsReadFile('FIXES.md');
    OPS2.fixes = opsParseFixes(f.text || '');
    OPS2.err = '';
  } catch (e) {
    OPS2.err = 'مفيش FIXES.md في ريبو الطابور، أو القراءة فشلت.';
    OPS2.fixes = { sections: [], count: 0 };
  }
  opsPaint();
}

function opsParseFixes(text) {
  var lines = String(text || '').split('\n'), secs = [], cur = null, count = 0;
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    var h = ln.match(/^##\s+(.+?)\s*$/);
    if (h) { cur = { title: h[1], items: [] }; secs.push(cur); continue; }
    var it = ln.match(/^\s*[-*]\s+(.+)$/);
    if (it) {
      if (!cur) { cur = { title: 'عام', items: [] }; secs.push(cur); }
      cur.items.push(it[1]);
      count++;
    }
  }
  return { sections: secs, count: count };
}

function opsFixesHtml() {
  var F = OPS2.fixes;
  if (!F) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.err || 'بيقرأ…') + '</p></div>';
  if (!F.count) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.err || 'FIXES.md فاضي.') + '</p></div>';
  var h = '<div class="card"><div class="card-h"><label>' + F.count + ' إصلاح في ' + F.sections.length + ' فئات</label>' +
          '<button class="mini" onclick="opsLoadFixes(true)">تحديث</button></div>';
  for (var i = 0; i < F.sections.length; i++) {
    var sec = F.sections[i];
    if (!sec.items.length) continue;
    h += '<div style="margin:10px 0 4px"><b>' + esc(sec.title) + '</b> <span class="cnt">' + sec.items.length + '</span></div>';
    for (var k = 0; k < sec.items.length; k++) {
      h += '<div class="errrow"><div class="md">' + opsMd('- ' + sec.items[k]) + '</div></div>';
    }
  }
  h += '</div>';
  return h;
}

/* ---------- دروس ---------- */
async function opsLoadLessons(force) {
  if (OPS2.lessons && !force) return opsPaint();
  var b = q('#opsBody');
  if (b) b.innerHTML = '<div class="card"><p class="note" style="margin:0">بيقرأ LESSONS.md…</p></div>';
  try {
    var f = await opsReadFile('LESSONS.md');
    OPS2.lessons = opsParseLessons(f.text || '');
    OPS2.lessonsAt = Date.now();
    OPS2.err = '';
  } catch (e) {
    OPS2.err = 'مفيش LESSONS.md في الريبو لسه، أو القراءة فشلت.';
    OPS2.lessons = { items: [], raw: '' };
  }
  opsPaint();
}

function opsParseLessons(text) {
  var lines = String(text || '').split('\n'), items = [], cur = null;
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    var h = ln.match(/^##\s+(.+)$/);
    if (h) {
      var title = h[1].trim();
      var codeM = title.match(/`([^`]+)`/);
      cur = { title: title.replace(/`/g, ''), code: codeM ? codeM[1] : '', body: [], fixed_in: '', recurred: '' };
      items.push(cur);
      continue;
    }
    if (!cur) continue;
    var fm = ln.match(/^\s*[-*]?\s*(fixed_in|recurred|status|code)\s*:\s*(.+)$/i);
    if (fm) {
      var k = fm[1].toLowerCase(), v = fm[2].trim();
      if (k === 'fixed_in') cur.fixed_in = v;
      else if (k === 'recurred') cur.recurred = v;
      else if (k === 'code') cur.code = v.replace(/`/g, '');
      else cur.body.push(ln);
      continue;
    }
    cur.body.push(ln);
  }
  return { items: items, raw: text || '' };
}

function opsLessonsHtml() {
  var L = OPS2.lessons;
  if (!L) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.err || 'بيقرأ…') + '</p></div>';
  if (!L.items.length) return '<div class="card"><p class="note" style="margin:0">' + esc(OPS2.err || 'LESSONS.md فاضي.') + '</p></div>';
  var h = '<div class="card"><div class="card-h"><label>' + L.items.length + ' درس</label>' +
          '<button class="mini" onclick="opsLoadLessons(true)">تحديث</button></div>';
  for (var i = 0; i < L.items.length; i++) {
    var it = L.items[i];
    h += '<div class="errrow"><b>' + esc(it.title) + '</b>' +
      (it.fixed_in ? '<span class="cnt" style="background:#e7f6ec;color:#12643a">اتصلح ' + esc(it.fixed_in) + '</span>' : '') +
      (it.recurred ? '<span class="again">اتكرر</span>' : '') +
      '<div class="md">' + opsMd(it.body.join('\n')) + '</div></div>';
  }
  h += '</div>';
  return h;
}

function opsMd(t) {
  var out = [], lines = String(t || '').split('\n');
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i].replace(/\s+$/, '');
    if (!ln.trim()) continue;
    var e = esc(ln)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    if (/^\s*[-*]\s+/.test(ln)) out.push('<p style="margin:0 0 4px">• ' + e.replace(/^\s*[-*]\s+/, '') + '</p>');
    else out.push('<p>' + e + '</p>');
  }
  return out.join('');
}
