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
  token: ''
};

var cfg = loadCfg();
var state = {
  view: 'telegram',
  tab: 'telegram',
  data: null,      // queue document as stored
  sha: null,       // blob sha for writes
  missing: false,  // queue file does not exist yet
  loading: false,
  error: null,     // {kind, text}
  detailId: null,
  types: { telegram: ['video'], web: [] }
};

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
  if (t === 'audio') return '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>';
  if (t === 'doc') return '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z"/><path d="M14 3v5h5"/></svg>';
  if (t === 'image') return '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 4 4 3-2 4 3"/></svg>';
  return '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3V9z"/></svg>';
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

async function readQueue() {
  var url = cfg.api + '/repos/' + cfg.repo + '/contents/' + cfg.path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(cfg.branch);
  var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) {
    var repo = await repoVisible();
    if (!repo.ok) throw repo.error;
    state.sha = null; state.missing = true; return emptyQueue();
  }
  var body = await r.json().catch(function () { return null; });
  if (!r.ok) throw ghError(r, body);
  if (!body || !body.content) throw { kind: 'shape', text: 'الملف موجود بس مش مقروء كملف JSON.' };
  state.sha = body.sha;
  state.missing = false;
  var text = b64decode(body.content);
  var json;
  try { json = JSON.parse(text); }
  catch (e) { throw { kind: 'json', text: 'الملف ' + cfg.path + ' مش JSON صالح. مش هكتب عليه.' }; }
  return normalizeQueue(json);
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
  return {
    id: j.id,
    seq: j.seq,
    url: j.url || '',
    type: d.type || null,
    destination: d.destination || null,
    size_bytes: j.size,
    quality: j.quality || null,
    state: MAP_STATE[String(j.state || '').toLowerCase()] || j.state,
    raw_state: j.state,
    attempts: j.attempts,
    executor: j.executor,
    error_class: j.error_class,
    error: d.error || null,
    created_at: j.created_at,
    updated_at: j.updated_at,
    items_total: d.items_total,
    items_done: d.items_done,
    items_skipped: d.items_skipped,
    resume_item: d.resume_item,
    run_url: j.run_url || null,
    items: Array.isArray(d.items) ? d.items : null
  };
}
function jobs() { return (state.data && state.data.jobs) || []; }
function links() { return jobs().map(toUI); }
function jobById(id) { return jobs().filter(function (j) { return j.id === id; })[0] || null; }
function paused() { try { return localStorage.getItem('tgcopy.paused') === '1'; } catch (e) { return false; } }
function runState() {
  if (links().some(function (l) { return stateAr(l.state) === 'بينزل'; })) return 'running';
  if (paused()) return 'stopped';
  return 'idle';
}
function queuedCount() { return links().filter(function (l) { return stateAr(l.state) === 'مستني'; }).length; }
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
  return out;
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
  q('#hdrTitle').textContent = state.view === 'queue' ? 'الطابور' : (state.view === 'detail' ? 'تفاصيل اللينك' : (state.view === 'setup' ? 'الإعداد' : 'روابط'));
  var sub = '';
  if (state.view === 'queue') {
    var rs = runState();
    sub = links().length ? (links().length + ' لينكات · ' + (rs === 'running' ? 'واحد بينزل دلوقتي' : (rs === 'stopped' ? 'التشغيل موقوف من الصفحة' : (queuedCount() + ' مستنيين التشغيل')))) : 'الطابور فاضي';
  }
  if (state.view === 'detail') sub = 'من الطابور';
  if (state.view === 'telegram' || state.view === 'sites') sub = state.view === 'telegram' ? 'الصق اللينك، اختار النوع، دخّل الطابور' : 'أي لينك من بره';
  q('#hdrSub').textContent = sub;

  var isSub = (state.view === 'queue' || state.view === 'detail' || state.view === 'setup');
  var hideFoot = state.view === 'setup';
  if (q('#footBtn')) q('#footBtn').style.display = hideFoot ? 'none' : 'block';
  if (q('#footSub')) q('#footSub').style.display = hideFoot ? 'none' : 'block';
  q('#qbtn').style.display = (isSub || !configured()) ? 'none' : 'flex';
  q('#tabs').style.display = isSub ? 'none' : 'flex';
  q('#qcount').textContent = String(links().filter(function (l) { return stateAr(l.state) !== 'اترفع'; }).length);
  q('#qbtn').style.display = (isSub || !configured()) ? 'none' : 'flex';

  qa('.tab').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === state.tab && state.view === state.tab); });
  qa('.view').forEach(function (v) { v.classList.remove('on'); });
  var v = q('#view-' + state.view);
  if (v) v.classList.add('on');

  if (state.view === 'telegram' || state.view === 'sites') renderCompose();
  if (state.view === 'queue') renderQueue();
  if (state.view === 'detail') renderDetail();
  if (state.view === 'setup') renderSetup();
  renderFoot();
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
      '<p class="note">التوكن محتاج صلاحية Contents: read/write على الريبو ده عشان يقرأ ويكتب ملف الطابور، وصلاحية Actions: write لو عايز يشغّل الـworkflow.</p>' +
    '</div>' +
    '<div class="card">' +
      '<div class="card-h"><label>حالة الاتصال</label></div>' +
      '<p class="note" style="margin:0">' + esc(connectionText()) + '</p>' +
    '</div>';
}

function connectionText() {
  if (!configured()) return 'مفيش توكن محفوظ. الصفحة هتقول "مش متظبط" في كل حاجة لحد ما تحطه.';
  if (state.loading) return 'بيتأكد من الاتصال…';
  if (state.error) return state.error.text;
  if (state.missing) return 'الاتصال شغال، وملف الطابور لسه مش موجود. أول لينك هيعمله.';
  return 'الاتصال شغال، والطابور مقروء (' + links().length + ' لينك).';
}

function renderCompose() {
  var isTg = state.view === 'telegram';
  var types = state.types[isTg ? 'telegram' : 'web'];
  var chips = [['video', 'فيديو'], ['audio', 'صوت'], ['doc', 'مستند'], ['image', 'صورة']].map(function (t) {
    var on = types.indexOf(t[0]) >= 0;
    return '<button class="chip' + (on ? ' on' : '') + '" onclick="toggleType(\'' + t[0] + '\')">' + typeIcon(t[0]) + t[1] + '</button>';
  }).join('');

  var dests = destinations();
  var destOpts = dests.map(function (d) { return '<option value="' + esc(d) + '">'; }).join('');
  var destField = '<label class="fld"><span>الوجهة (اختياري، وتقدر تكتب واحدة جديدة)</span>' +
    '<input id="destInput" dir="auto" list="destList" placeholder="' + (dests.length ? esc(dests[0]) : 'اسم القناة أو المجموعة') + '">' +
    '<datalist id="destList">' + destOpts + '</datalist></label>';

  var sourcesHtml;
  if (isTg) {
    var tgLinks = links().filter(function (l) { return sourceOf(l.url || '') === 'telegram'; });
    var hosts = {};
    tgLinks.forEach(function (l) {
      var h = hostOf(l.url || '');
      var parts = (new URL(l.url)).pathname.split('/').filter(Boolean);
      var ch = parts[0] ? '@' + parts[0] : h;
      hosts[ch] = (hosts[ch] || 0) + 1;
    });
    var rows = Object.keys(hosts).map(function (k) {
      return '<li class="row"><span class="ava blue">' + esc(k.replace('@', '').slice(0, 1)) + '</span>' +
        '<div class="row-main"><b>' + esc(k) + '</b><span>' + hosts[k] + ' لينك في الطابور</span></div>' +
        '<span class="pill">من الطابور</span></li>';
    }).join('');
    sourcesHtml = '<div class="card"><div class="card-h"><label>مصادر ظهرت في الطابور</label><span class="hint">بتتقرا من الطابور</span></div>' +
      (rows ? '<ul class="rows">' + rows + '</ul>' : '<p class="note" style="margin:0">مفيش مصادر تليجرام في الطابور لسه.</p>') +
      '<p class="note">القايمة الثابتة بتتظبط في إعدادات البوت، والصفحة بتقرأ منها اللي دخل الطابور فعلاً.</p></div>';
  } else {
    var webLinks = links().filter(function (l) { return sourceOf(l.url || '') === 'web'; });
    var byHost = {};
    webLinks.forEach(function (l) { var h = hostOf(l.url || ''); if (h) byHost[h] = (byHost[h] || 0) + 1; });
    var rows2 = Object.keys(byHost).map(function (h) {
      return '<li class="row"><span class="ava">' + esc(h.slice(0, 1).toUpperCase()) + '</span>' +
        '<div class="row-main"><b>' + esc(h) + '</b><span>' + byHost[h] + ' لينك في الطابور</span></div></li>';
    }).join('');
    sourcesHtml = '<div class="card"><div class="card-h"><label>مواقع ظهرت في الطابور</label><span class="hint">بتتقرا من الطابور</span></div>' +
      (rows2 ? '<ul class="rows">' + rows2 + '</ul>' : '<p class="note" style="margin:0">مفيش لينكات مواقع في الطابور لسه.</p>') +
      '<p class="note">مفيش قايمة مواقع محفوظة في الطابور لحد دلوقتي، فالصفحة بتعرض اللي استخدمته فعلاً.</p></div>';
  }

  var target = isTg ? '#composeBox' : '#composeBoxWeb';
  q(target).innerHTML =
    '<div class="card">' +
      '<div class="card-h"><label>الصق اللينكات</label><span class="hint">كل لينك في سطر</span></div>' +
      '<textarea id="pasteBox" dir="ltr" spellcheck="false" placeholder="https://…"></textarea>' +
      '<div class="paste-foot"><span class="cnt" id="pasteCount">0 لينك</span>' +
        '<button class="mini pri" onclick="pasteFromClipboard()">لزق من الحافظة</button></div>' +
    '</div>' +
    '<div class="card"><div class="card-h"><label>نوع الملفات</label><span class="hint">تقدر تختار أكتر من نوع</span></div>' +
      '<div class="chips">' + chips + '</div></div>' +
    '<div class="card"><div class="card-h"><label>الوجهة</label></div>' + destField + '</div>' +
    sourcesHtml;

  renderRun(isTg);
  var ta = q('#pasteBox');
  ta.addEventListener('input', function () {
    var n = ta.value.split('\n').filter(function (l) { return l.trim(); }).length;
    q('#pasteCount').textContent = n + (n === 1 ? ' لينك' : ' لينكات');
    renderFoot();
  });
}

function renderRun(isTg) {
  var el = q('#runCard');
  if (!el) return;
  if (!isTg || !configured()) { el.innerHTML = ''; return; }
  var st = runState();
  var pill = st === 'running'
    ? '<span class="pill live"><i></i>شغال</span>'
    : (st === 'stopped' ? '<span class="pill stopped"><i></i>متوقف</span>' : '<span class="pill stopped"><i></i>مستني</span>');
  var note = st === 'running'
    ? 'فيه لينك بينزل دلوقتي. الحالة دي متسجلة في الطابور نفسه، مش في الصفحة.'
    : (st === 'stopped'
      ? 'الصفحة وقفت تبعت تشغيل جديد. اللي ابتدى بيكمّل لحد ما يخلص.'
      : (queuedCount() ? queuedCount() + ' لينك مستني التشغيل.' : 'مفيش حاجة مستنية.'));
  var btn = paused()
    ? '<button class="stop on" onclick="toggleRun()">تشغيل</button>'
    : '<button class="stop" onclick="toggleRun()">إيقاف</button>';
  el.innerHTML = '<div class="card"><div class="run-top">' + pill +
    '<b>التشغيل</b>' + btn + '</div><p class="note">' + note + '</p></div>';
}

function renderFoot() {
  var btn = q('#footBtn'), sub = q('#footSub');
  if (state.view === 'setup') { btn.textContent = 'حفظ واختبار'; btn.className = 'btn'; sub.textContent = 'التوكن بيتحفظ في المتصفح بس'; return; }
  if (state.view === 'detail') {
    var l = links().filter(function (x) { return x.id === state.detailId; })[0];
    btn.textContent = 'رجوع للطابور';
    btn.className = 'btn';
    sub.textContent = l ? (stateAr(l.state) + ' · ' + fmtSize(l.size_bytes)) : '';
    return;
  }
  if (state.view === 'queue') {
    var doneCount = links().filter(function (x) { return stateAr(x.state) === 'اترفع'; }).length;
    btn.textContent = doneCount ? ('امسح اللي خلص (' + doneCount + ')') : 'مفيش حاجة خلصت';
    btn.className = 'btn ghost';
    sub.textContent = 'المسح بيشيل السطور من الطابور، مش بيمسح الملفات';
    return;
  }
  btn.textContent = 'أضف للطابور';
  btn.className = 'btn';
  var n = q('#pasteBox') ? q('#pasteBox').value.split('\n').filter(function (x) { return x.trim(); }).length : 0;
  var t = state.types[state.view === 'telegram' ? 'telegram' : 'web'];
  sub.textContent = n + (n === 1 ? ' لينك' : ' لينكات') + ' · نوع: ' + (t.length ? t.map(function (x) { return { video: 'فيديو', audio: 'صوت', doc: 'مستند', image: 'صورة' }[x]; }).join(' · ') : 'مش محدد');
}

function renderQueue() {
  var box = q('#queueBox');
  if (state.error && !state.data) {
    box.innerHTML = '<div class="card"><p class="note" style="margin:0;color:#8f2318">' + esc(state.error.text) + '</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="openSetup()">افتح الإعداد</button></div>';
    return;
  }
  if (!links().length) {
    box.innerHTML = '<div class="card"><div class="card-h"><label>الطابور</label></div>' +
      '<p class="note" style="margin:0">' + (state.missing ? 'ملف الطابور لسه مش موجود في الريبو. أول لينك هيعمله.' : 'الطابور فاضي.') + '</p>' +
      '<button class="mini pri" style="margin-top:10px" onclick="setTab(\'telegram\')">روح للينكات</button></div>';
    return;
  }
  var chain = '<div class="chain"><span class="chain-lbl-in">التنفيذ</span>' +
    '<span class="chain-i">تليجرام</span><span class="chain-ar">←</span>' +
    '<span class="chain-i">جيت هاب</span><span class="chain-ar">←</span>' +
    '<span class="chain-i off">البديل (لسه)</span></div>';

  var rows = links().map(function (l) {
    var c = counters(l);
    var dname = destinationName(l);
    var failed = stateAr(l.state) === 'فشل';
    var reason = l.error || l.error_class || null;
    return '<article class="job' + (failed ? ' fail' : '') + '">' +
      '<div class="job-top"><span class="tico">' + typeIcon(l.type) + '</span>' +
        '<div class="job-main"><b>' + esc(shortUrl(l.url)) + '</b></div>' +
        '<span class="st ' + stateClass(l.state) + '">' + stateAr(l.state) + '</span></div>' +
      '<div class="meta"><span class="u">' + esc(l.url || '') + '</span><i>·</i><span>' + fmtSize(l.size_bytes) + '</span><i>·</i><span>' + esc(l.executor || 'المنفّذ لسه') + '</span>' +
        (l.run_url ? '<i>·</i><a class="run-link" href="' + esc(l.run_url) + '" target="_blank" rel="noopener">التشغيل</a>' : '') + '</div>' +
      '<div class="mid">' +
        '<div class="cnts">' +
          '<span class="ct d">خلص ' + (c.done == null ? '—' : c.done) + '</span>' +
          '<span class="ct s">اتخطى ' + (c.skipped == null ? '—' : c.skipped) + '</span>' +
          '<span class="ct' + (failed ? ' z' : '') + '">فاضل ' + (c.remaining == null ? '—' : c.remaining) + '</span>' +
        '</div>' +
        '<span class="resume-t">' + (num(l.resume_item) != null ? 'هيكمّل من <b>' + num(l.resume_item) + '</b>' : 'نقطة الاستئناف ' + UNKNOWN) + '</span>' +
      '</div>' +
      (failed ? '<p class="err"><svg viewBox="0 0 24 24"><path d="M12 8v5M12 17h.01"/><circle cx="12" cy="12" r="9"/></svg>السبب: ' + esc(reason || 'مش متسجل') + '</p>' : '') +
      '<div class="acts">' +
        (failed
          ? '<button class="btn sm" onclick="act(\'' + esc(l.id) + '\',\'retry\')">إعادة المحاولة</button>'
          : '<button class="btn sm ghost" onclick="act(\'' + esc(l.id) + '\',\'first\')">قدّم</button>') +
        '<button class="btn sm ghost" onclick="act(\'' + esc(l.id) + '\',\'remove\')">شيل</button>' +
        '<button class="dest" onclick="openDest(\'' + esc(l.id) + '\')">' + (dname ? 'الوجهة: ' + esc(dname) : 'اختار الوجهة') + ' ▾</button>' +
      '</div>' +
    '</article>';
  }).join('');

  box.innerHTML = chain + rows +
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

  box.innerHTML =
    '<div class="card"><div class="job-top"><span class="tico">' + typeIcon(l.type) + '</span>' +
      '<div class="job-main"><b>' + esc(shortUrl(l.url)) + '</b><span class="url">' + esc(l.url) + '</span></div>' +
      '<span class="st ' + stateClass(l.state) + '">' + stateAr(l.state) + '</span></div>' +
      '<div class="meta"><span>' + fmtSize(l.size_bytes) + '</span><i>·</i><span>الوجهة: ' + esc(destinationName(l) || UNKNOWN) + '</span><i>·</i><span>' + esc(l.executor || 'المنفّذ لسه') + '</span></div>' +
      '<div class="meta"><span>محاولات: ' + (num(l.attempts) == null ? '—' : num(l.attempts)) + '</span><i>·</i><span>اتضاف: ' + esc(fmtWhen(l.created_at)) + '</span>' +
      (l.run_url ? '<i>·</i><a class="run-link" href="' + esc(l.run_url) + '" target="_blank" rel="noopener">افتح التشغيل</a>' : '') + '</div>' +
    '</div>' +
    '<div class="stats3">' +
      '<div class="s3 d"><b>' + (c.done == null ? '—' : c.done) + '</b><span>خلص</span></div>' +
      '<div class="s3 s"><b>' + (c.skipped == null ? '—' : c.skipped) + '</b><span>اتخطى</span></div>' +
      '<div class="s3 f"><b>' + (c.remaining == null ? '—' : c.remaining) + '</b><span>فاضل</span></div>' +
    '</div>' +
    '<div class="card"><div class="resume-line" style="margin:0;font-size:12px">' +
      (num(l.resume_item) != null ? 'هيكمّل من عنصر <b>' + num(l.resume_item) + '</b>' : 'نقطة الاستئناف ' + UNKNOWN) +
      '</div><p class="note">العدّاد ونقطة الاستئناف بيتكتبوا من المنفّذ في ملف الطابور. الصفحة بتعرضهم زي ما هما.</p></div>' +
    '<div class="card"><div class="card-h"><label>العناصر</label><span class="hint">' + (items ? (items.length + ' متسجلين') : 'مش متسجلة') + '</span></div>' +
      (items ? '<ul class="items">' + itemRows + '</ul>' : '<p class="note" style="margin:0">المنفّذ مش بيسجّل عناصر لكل لينك لحد دلوقتي، فمفيش قايمة هنا.</p>') +
    '</div>' +
    (l.error ? '<div class="card"><div class="card-h"><label>آخر خطأ</label></div><p class="note" style="margin:0;color:#8f2318">' + esc(l.error) + (l.error_class ? ' (' + esc(l.error_class) + ')' : '') + '</p></div>' : '');
}

/* ---------- actions ---------- */
function setTab(t) {
  state.tab = t;
  state.view = t;
  state.error = null;
  render();
}
function openQueue() { state.view = 'queue'; render(); }
function openSetup() { state.view = 'setup'; render(); }
function openDetail(id) { state.detailId = id; state.view = 'detail'; render(); }
function back() {
  if (state.view === 'detail' || state.view === 'queue' || state.view === 'setup') { state.view = state.tab; render(); return; }
  if (window.Telegram && Telegram.WebApp) Telegram.WebApp.close();
}
function toggleType(t) {
  var key = state.view === 'telegram' ? 'telegram' : 'web';
  var arr = state.types[key];
  var i = arr.indexOf(t);
  if (i >= 0) arr.splice(i, 1); else arr.push(t);
  renderCompose(); renderFoot();
}

async function pasteFromClipboard() {
  try {
    var txt = await navigator.clipboard.readText();
    var ta = q('#pasteBox');
    if (ta && txt) { ta.value = (ta.value ? ta.value.replace(/\s*$/, '\n') : '') + txt.trim(); ta.dispatchEvent(new Event('input')); }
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
  var ta = q('#pasteBox');
  var lines = (ta ? ta.value : '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
  if (!lines.length) { toast('مفيش لينكات في الصندوق'); return; }
  var bad = lines.filter(function (u) { return !/^https?:\/\//i.test(u); });
  if (bad.length) { toast('فيه سطر مش لينك: ' + bad[0].slice(0, 30)); return; }
  var type = state.types[state.view === 'telegram' ? 'telegram' : 'web'][0] || null;
  var destEl = q('#destInput');
  var dest = destEl ? destEl.value.trim() : '';
  var addedIds = [], dup = 0;
  busy(true);
  try {
    await writeQueue(function (doc) {
      doc.jobs = doc.jobs || [];
      var seq = isNum(doc.seq) ? doc.seq : 0;
      lines.forEach(function (u) {
        var exists = doc.jobs.some(function (j) {
          var d = (j.detail && typeof j.detail === 'object') ? j.detail : {};
          return j.url === u && (d.destination || '') === dest && j.state !== 'failed';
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
          detail: { type: type, destination: dest || null, source: sourceOf(u) }
        });
        addedIds.push(id);
      });
      doc.seq = seq;
      doc.updated_at = Math.floor(Date.now() / 1000);
      return doc;
    }, 'queue: add ' + lines.length + ' link(s) from mini app');
    if (ta) ta.value = '';
    if (dest) rememberDest(dest);
    var dispatched = 0;
    if (addedIds.length && !paused()) {
      for (var i = 0; i < addedIds.length; i++) {
        try { await dispatch(addedIds[i]); dispatched++; }
        catch (e) { toast('اتضاف، بس التشغيل مشتغلش: ' + (e.text || 'خطأ')); break; }
      }
    }
    await load(false);
    state.view = 'queue';
    render();
    toast(addedIds.length + (addedIds.length === 1 ? ' لينك دخل الطابور' : ' لينكات دخلوا الطابور') +
      (dup ? ' · ' + dup + ' كانوا موجودين' : '') +
      (addedIds.length ? (dispatched ? ' · التشغيل اتنادى' : ' · مستني التشغيل') : ''));
  } catch (e) {
    state.error = e; render(); toast(e.text || 'حصل خطأ');
  } finally { busy(false); }
}

async function toggleRun() {
  var now = paused();
  try { localStorage.setItem('tgcopy.paused', now ? '0' : '1'); } catch (e) { }
  if (now && queuedCount() && configured()) {
    // resuming: kick the oldest queued job
    var oldest = links().filter(function (l) { return stateAr(l.state) === 'مستني'; }).sort(function (a, b) { return (a.seq || 0) - (b.seq || 0); })[0];
    if (oldest) { try { await dispatch(oldest.id); } catch (e) { toast('التشغيل رجع، بس النداء فشل: ' + (e.text || 'خطأ')); } }
  }
  render();
  toast(paused() ? 'الصفحة وقفت الإرسال. الشغل اللي ابتدى بيكمّل.' : 'الصفحة رجعت تبعت التشغيل');
}

async function act(id, action, extra) {
  if (!configured()) { openSetup(); return; }
  if (action === 'remove') {
    var cur = links().filter(function (l) { return l.id === id; })[0];
    if (cur && stateAr(cur.state) === 'بيتنزل') {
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
        job.state = 'queued';
        job.error_class = null;
        job.updated_at = new Date().toISOString();
        if (job.detail && typeof job.detail === 'object') delete job.detail.error;
        return doc;
      }
      if (action === 'dest') {
        job.detail = (job.detail && typeof job.detail === 'object') ? job.detail : {};
        job.detail.destination = extra || null;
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

async function clearDone() {
  if (!configured()) { openSetup(); return; }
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
function openDest(id) {
  destTarget = id || null;
  var list = destinations();
  var l = links().filter(function (x) { return x.id === destTarget; })[0];
  var current = l ? destinationName(l) : null;
  q('#destList').innerHTML = list.length ? list.map(function (d) {
    return '<li class="dest-row' + (d === current ? ' on' : '') + '" onclick="pickDestRow(this)" data-v="' + esc(d) + '"><span class="rd"></span><div class="row-main"><b>' + esc(d) + '</b></div></li>';
  }).join('') : '<li class="dest-row" style="cursor:default"><div class="row-main"><b>مفيش وجهات متسجلة</b><span class="m">اكتب واحدة جديدة تحت</span></div></li>';
  q('#destInput2').value = current || '';
  q('#destWrap').classList.add('on');
}
function pickDestRow(el) {
  qa('#destList .dest-row').forEach(function (r) { r.classList.remove('on'); });
  el.classList.add('on');
  q('#destInput2').value = el.dataset.v || '';
}
function closeDest() { q('#destWrap').classList.remove('on'); }
async function saveDest() {
  var v = q('#destInput2').value.trim();
  closeDest();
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
async function load(showToast) {
  if (!configured()) { state.view = 'setup'; render(); return; }
  busy(true); state.error = null;
  try {
    state.data = await readQueue();
  } catch (e) {
    state.error = e;
    state.data = null;
  } finally { busy(false); render(); }
  if (showToast && !state.error) toast('الاتصال شغال');
}


/* date with latin digits, Cairo time: 29/12 06:06 */
function fmtWhen(iso) {
  if (!iso) return UNKNOWN;
  var d = new Date(iso);
  if (isNaN(d.getTime())) return UNKNOWN;
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  var dd = p(d.getDate()), mo = p(d.getMonth() + 1), hh = p(d.getHours()), mi = p(d.getMinutes());
  return dd + '/' + mo + ' ' + hh + ':' + mi;
}

/* footer button router */
function footAction() {
  if (state.view === 'setup') return saveSetup();
  if (state.view === 'detail') { state.view = 'queue'; return render(); }
  if (state.view === 'queue') return clearDone();
  return addLinks();
}

/* boot */
function boot() {
  q('#footBtn').onclick = footAction;
  if (window.Telegram && window.Telegram.WebApp) {
    try {
      Telegram.WebApp.ready();
      Telegram.WebApp.expand();
      Telegram.WebApp.BackButton.onClick(back);
      Telegram.WebApp.BackButton.show();
      if (Telegram.WebApp.colorScheme === 'dark') document.documentElement.classList.add('dark');
    } catch (e) { }
  }
  if (!configured()) { state.view = 'setup'; render(); return; }
  load(false);
}

document.addEventListener('DOMContentLoaded', boot);
