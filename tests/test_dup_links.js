#!/usr/bin/env node
/* اختبار ٢ — نفس اللينك بشكلين في الصفحة.
 *
 * العيب: المقارنة كانت `j.url === u` (نص خام) و`urlKeyOf` بيحتفظ بالبروتوكول
 * و`www`. يعني:
 *   • نفس البوست بـhttps:// ومن غيرها بيتضاف مرتين في الطابور (صف مكرر).
 *   • لينك «اترفع» في الطابور بيتقال عليه «مش مسجّل» لو السجل كتبه بشكل تاني.
 *
 * التشغيل: node tests/test_dup_links.js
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
    console.log('  (تحميل جزئي: ' + e.message + ')');
  }
  return sb;
}

const ROOT = path.resolve(__dirname, '..');
const LIVE = path.join(ROOT, 'docs', 'app.js');
const S = loadPage(LIVE);

console.log('[1] نفس اللينك بشكلين = نفس اللينك');
const same = S.sameUrl || (() => false);
check("https://t.me/foo/12 ≈ t.me/foo/12", same('https://t.me/foo/12', 't.me/foo/12'));
check("http://www.t.me/foo/12 ≈ https://t.me/foo/12", same('http://www.t.me/foo/12', 'https://t.me/foo/12'));
check("https://t.me/foo/12/ ≈ https://t.me/foo/12", same('https://t.me/foo/12/', 'https://t.me/foo/12'));
check("https://t.me/foo/12?single=1 ≈ https://t.me/foo/12", same('https://t.me/foo/12?single=1', 'https://t.me/foo/12'));
check("t.me/c/123/45 ≈ https://t.me/c/123/45", same('t.me/c/123/45', 'https://t.me/c/123/45'));

console.log('[2] لينكات مختلفة تفضل مختلفة');
check("foo/12 ≠ foo/13", same('https://t.me/foo/12', 'https://t.me/foo/13') === false);
check("قناة ≠ بوست", same('https://t.me/foo', 'https://t.me/foo/12') === false);
check("موقعين مختلفين", same('https://a.com/x', 'https://b.com/x') === false);

console.log('[3] «اترفع» مش بيتقال عليه «مش مسجّل» لو السجل كتبه بشكل تاني');
S.LEDGER.loaded = true;
S.LEDGER.data = { entries: [{ url: 'https://t.me/foo/12', state: 'done', at: Date.now() }] };
S.state.data = { jobs: [{ id: 'j1', seq: 1, url: 't.me/foo/12', state: 'done', target: 'me', detail: {} }] };
S.IDX = { data: null, map: null };
const noLed = S.doneNoLedger();
check('doneNoLedger فاضي', noLed.length === 0, noLed.length);

console.log('[4] تحذير التكرار بيمسك الشكل التاني');
S.SRC.data = null;
const dup = S.dupInfo({ kind: 'post', handle: '@foo', post: 12 });
check('dupInfo بيمسك اللينك (طابور أو سجل)', !!dup, dup && dup.text);

console.log('[5] الكود بستخدم المقارنة الموحّدة مش الخام');
const src = fs.readFileSync(LIVE, 'utf8');
check('مفيش مقارنة خام على نص اللينك', !/return j\.url ===/.test(src));
check('addLinks بتستخدم sameUrl', /sameUrl\(j\.url, u\)/.test(src));

console.log('');
if (fail.length) {
  console.log('❌ فشل ' + fail.length + ' من ' + (ok + fail.length));
  fail.forEach((f) => console.log('   • ' + f));
  process.exit(1);
}
console.log('✅ كل الفحوص عدّت: ' + ok);
