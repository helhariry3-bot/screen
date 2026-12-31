#!/usr/bin/env node
/* اختبار ١ — «شغال دلوقتي» في الصفحة.
 *
 * العيب: كود الصفحة بيقارن الحالة بالنص 'بيتنزل'، والحالة الحقيقية اسمها 'بينزل'
 * (STATE_AR.downloading). النتيجة:
 *   • liveCounts مابتحسبش اللينك اللي بينزل ضمن «مستني» → أرقام المصدر غلط
 *     (فاضل = matched - done - failed - queued بتبقى أكبر من الحقيقة).
 *   • زرار «شيل» في act() مابيمنعش شيل سطر بيتنزل دلوقتي — الحارس عمره ما اشتغل.
 *
 * التشغيل: node tests/test_running_state.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let ok = 0;
const fail = [];
function check(label, cond, extra) {
  if (cond) { ok++; console.log('  ✅ ' + label); }
  else { fail.push(label); console.log('  ❌ ' + label + (extra !== undefined ? ' — ' + extra : '')); }
}

function mkEl(id) {
  return {
    id, style: {}, dataset: {}, hidden: false, open: false, textContent: '', innerHTML: '', value: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild() {}, removeChild() {}, setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, removeEventListener() {}, focus() {}, click() {},
    querySelector() { return mkEl('x'); }, querySelectorAll() { return []; }, closest() { return null; },
    insertAdjacentHTML() {}, scrollIntoView() {}
  };
}

function loadPage(file) {
  const store = {};
  const sb = {
    console, JSON, Math, Date, Object, Array, String, Number, Boolean, RegExp, Error, Promise,
    isFinite, parseInt, parseFloat, encodeURIComponent, decodeURIComponent, URL, URLSearchParams,
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    document: {
      querySelector: (s) => mkEl(s), querySelectorAll: () => [], getElementById: (i) => mkEl(i),
      addEventListener() {}, body: mkEl('body'), documentElement: mkEl('html'),
      createElement: (t) => mkEl(t), execCommand() {}, activeElement: null
    },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    location: { search: '', pathname: '/screen/', href: 'https://helhariry3-bot.github.io/screen/' },
    history: { replaceState() {}, pushState() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async () => { throw new Error('no net in test'); },
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false })
  };
  sb.window = sb;
  sb.globalThis = sb;
  vm.createContext(sb);
  try {
    vm.runInContext(fs.readFileSync(file, 'utf8'), sb, { filename: file });
  } catch (e) {
    // الملف بيلمس حاجات متصفح (addEventListener وأمثاله) — الدوال اتعرفت خلاص
    console.log('  (تحميل جزئي: ' + e.message + ')');
  }
  return sb;
}

const ROOT = path.resolve(__dirname, '..');
const LIVE = path.join(ROOT, 'docs', 'app.js');
const ROOTCOPY = path.join(ROOT, 'app.js');

console.log('[1] الحالة الحقيقية اسمها «بينزل» مش «بيتنزل»');
const S = loadPage(LIVE);
check("stateAr('downloading') = بينزل", S.stateAr('downloading') === 'بينزل', S.stateAr('downloading'));
check("stateAr('running') = بينزل", S.stateAr('running') === 'بينزل', S.stateAr('running'));

console.log('[2] اللينك اللي بينزل بيتحسب ضمن «مستني» في أرقام المصدر');
S.state.data = { jobs: [
  { id: 'j1', seq: 1, url: 'https://t.me/foochan/12', state: 'running', target: 'me', detail: {} }
] };
S.IDX = { data: null, map: null };
const lc = S.liveCounts({ handle: 'foochan' });
check('liveCounts.queued = 1', lc && lc.queued === 1, lc && JSON.stringify(lc));

console.log('[3] حارس «شيل» بيقارن بالحالة الصح');
const src = fs.readFileSync(LIVE, 'utf8');
check("مفيش مقارنة بـ'بيتنزل'", !/===\s*'بيتنزل'/.test(src));
check("act() فيها مقارنة بـ'بينزل'", /stateAr\(cur\.state\)\s*===\s*'بينزل'/.test(src));

console.log('');
if (fail.length) {
  console.log('❌ فشل ' + fail.length + ' من ' + (ok + fail.length));
  fail.forEach((f) => console.log('   • ' + f));
  process.exit(1);
}
console.log('✅ كل الفحوص عدّت: ' + ok);
