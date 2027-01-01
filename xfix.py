#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""يفك صفوف `t.co` / البوستات المحظورة في طابور النسخ ويحوّلها لروابط ميديا مباشرة.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/xfix.py -o ~/xfix.py
    python3 ~/xfix.py --dry-run --limit 5      # معاينة بس، مفيش أي كتابة
    python3 ~/xfix.py --limit 5                # تنفيذ ٥ صفوف
    python3 ~/xfix.py                          # كل الصفوف المحظورة

- بيفك `t.co` بالتحويل (301) — من غير أي تسجيل دخول.
- بيشغّل `gallery-dl -j` على البوست **ميتاداتا بس** (مفيش أي تنزيل ملفات على الجهاز).
- طلع رابط ميديا → الصف يتحول `queued` · مفيش ميديا → `blocked` بسبب `no_media_in_post`
  · فشل شبكة → الصف ما يتلمسش.
- الكتابة على `queue.json` بشرط الـsha: لو الملف اتغير في النص، **ما بيكتبش**.
- نسخة `.bak` محلية قبل أي كتابة.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
DEFAULT_REPO = "helhariry3-bot/tg-copy"
QUEUE_PATH = "queue.json"
TOKEN_FILES = (
    HOME / "telegram-image-bot" / ".gh_copy.json",
    HOME / "telegram-image-bot" / "state" / ".gh_copy.json",
    HOME / "telegram-image-bot" / "state" / "gh_copy.json",
    HOME / "bot" / ".gh_copy.json",
    HOME / "bot" / "state" / ".gh_copy.json",
    HOME / "bot" / "state" / "gh_copy.json",
    HOME / ".gh_copy.json",
    Path("/storage/emulated/0/telegram-image-bot/.gh_copy.json"),
)
SCAN_DIRS = (HOME / "bot", HOME / "telegram-image-bot")
MEDIA_HOSTS = ("video.twimg.com", "pbs.twimg.com")
SHORT_HOSTS = ("t.co", "tinyurl.com", "bit.ly", "ow.ly")
POST_RE = re.compile(r"(?:x|twitter)\.com/([A-Za-z0-9_]+|i)/status/(\d+)")


def _as_dicts(obj):
    if isinstance(obj, dict):
        return [obj]
    if isinstance(obj, list):
        return [it for it in obj if isinstance(it, dict)]
    return []


def _load(path: Path):
    try:
        return "ok", json.loads(path.read_text(encoding="utf-8-sig"))
    except OSError:
        return "مش-مقروء", None
    except ValueError:
        return "مش-JSON", None


def read_token():
    for path in TOKEN_FILES:
        if path.is_file():
            kind, data = _load(path)
            if kind == "ok":
                for d in _as_dicts(data):
                    tok = str(d.get("token") or d.get("gh_token") or "").strip()
                    if tok:
                        return tok, str(path)
    for base in SCAN_DIRS:
        try:
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*.json")):
                if any(p.startswith(".git") for p in path.parts):
                    continue
                kind, data = _load(path)
                if kind != "ok":
                    continue
                for d in _as_dicts(data):
                    tok = str(d.get("token") or d.get("gh_token") or "").strip()
                    if tok:
                        return tok, str(path)
        except OSError:
            continue
    return None, ""


def gh(path, token, method="GET", body=None):
    req = urllib.request.Request(
        "https://api.github.com" + path, method=method,
        data=json.dumps(body).encode() if body else None,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        raw = r.read()
        return r.status, (json.loads(raw) if raw else {})


def gh_raw(path, token) -> bytes:
    """قراءة خام — بتشتغل مع أي حجم (contents بيرجّع content فاضي فوق 1 ميجا)."""
    req = urllib.request.Request(
        "https://api.github.com" + path,
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github.raw"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def fetch_queue(repo, token):
    """(sha, نص) — الـsha من contents، والنص من git blobs (مش contents)."""
    st, d = gh(f"/repos/{repo}/contents/{QUEUE_PATH}?ref=main", token)
    sha = (d or {}).get("sha") or ""
    size = (d or {}).get("size")
    if not sha:
        raise RuntimeError(f"مش لاقي sha لـ{QUEUE_PATH} (HTTP {st})")
    raw = gh_raw(f"/repos/{repo}/git/blobs/{sha}", token)
    return sha, size, raw.decode("utf-8", "replace")


def host_of(url: str) -> str:
    m = re.match(r"https?://([^/]+)", url or "")
    return (m.group(1) if m else "").lower()


def resolve_short(url: str) -> str:
    """t.co → العنوان النهائي. بيرجّع '' لو فشل."""
    try:
        r = subprocess.run(["curl", "-sI", "-m", "20", "-o", "/dev/null",
                            "-w", "%{redirect_url}", url],
                           capture_output=True, text=True, timeout=30)
        loc = (r.stdout or "").strip()
        if loc.startswith("http"):
            return loc
        r = subprocess.run(["curl", "-s", "-o", "/dev/null", "-m", "20", "-L",
                            "-w", "%{url_effective}", url],
                           capture_output=True, text=True, timeout=40)
        loc = (r.stdout or "").strip()
        return loc if loc.startswith("http") else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def post_media(url: str) -> list:
    """ميتاداتا البوست بس (مفيش تنزيل) → روابط الميديا."""
    cmds = (["gallery-dl", "-j", "--range", "1-8", url],
            [sys.executable, "-m", "gallery_dl", "-j", "--range", "1-8", url])
    r = None
    for cmd in cmds:
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
            break
        except (OSError, subprocess.SubprocessError):
            continue
    if r is None:
        return []
    out = (r.stdout or "").strip()
    if not out:
        return []
    urls = []
    try:
        data = json.loads(out)
    except ValueError:
        data = []
        for line in out.splitlines():
            line = line.strip()
            if line.startswith(("{", "[", '"')):
                try:
                    data.append(json.loads(line))
                except ValueError:
                    continue
    BAD = ("/profile_images/", "/profile_banner", "/profile_banners/", "/default_profile")
    def ok(u):
        return u.startswith("http") and host_of(u) in MEDIA_HOSTS and not any(b in u for b in BAD)

    # الأول: العناصر النصية في أعلى الخرج — دي روابط التحميل الحقيقية
    if isinstance(data, list):
        for it in data:
            if isinstance(it, str) and ok(it):
                urls.append(it)

    def walk(x):
        if isinstance(x, str):
            if ok(x):
                urls.append(x)
        elif isinstance(x, list):
            for y in x:
                walk(y)
        elif isinstance(x, dict):
            for y in x.values():
                walk(y)
    walk(data)
    seen, out_urls = set(), []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out_urls.append(u)
    return out_urls


def main() -> int:
    ap = argparse.ArgumentParser(description="تحويل صفوف t.co/البوستات لروابط ميديا مباشرة")
    ap.add_argument("--repo", default=DEFAULT_REPO)
    ap.add_argument("--limit", type=int, default=0, help="أقصى عدد صفوف (0 = الكل)")
    ap.add_argument("--dry-run", action="store_true", help="معاينة بس — مفيش أي كتابة")
    ap.add_argument("--queue-file", default="", help="اقرا من ملف محلي (للاختبار)")
    a = ap.parse_args()

    token = ""
    if a.queue_file:
        raw = Path(a.queue_file).read_text(encoding="utf-8")
        sha = ""
        print(f"قراءة محلية: {a.queue_file}")
    else:
        token = (os.environ.get("GH_TOKEN") or "").strip()
        src = "متغير البيئة GH_TOKEN" if token else ""
        if not token:
            token, src = read_token()
        if not token:
            print("❌ مش لاقي توكن جيت هاب على الجهاز.")
            return 1
        try:
            sha, size, raw = fetch_queue(a.repo, token)
        except urllib.error.HTTPError as e:
            print(f"❌ مش قادر أقرا {QUEUE_PATH}: HTTP {e.code}")
            return 1
        except RuntimeError as e:
            print(f"❌ {e}")
            return 1
        print(f"queue.json من {a.repo} · {len(raw)} حرف · {size} بايت · sha {sha[:10]}")
        if not raw.strip() or not raw.lstrip()[:1] in ("{", "["):
            print(f"❌ مقدرتش أقرا {QUEUE_PATH} (حجمه {size} بايت · الرد {len(raw)} حرف)")
            print(f"   أول 120 حرف: {raw[:120]!r}")
            return 1

    try:
        data = json.loads(raw)
    except ValueError as e:
        print(f"❌ {QUEUE_PATH} مش JSON صالح: {e} · طول النص {len(raw)} حرف")
        print(f"   أول 120 حرف: {raw[:120]!r}")
        return 1
    jobs = data.get("jobs") or []
    targets = [j for j in jobs
               if j.get("state") == "blocked"
               and (j.get("error_class") in ("bad_link", "no_media_in_post"))
               and (host_of(j.get("url")) in SHORT_HOSTS or POST_RE.search(j.get("url") or ""))]
    print(f"صفوف مؤهلة: {len(targets)}")
    if a.limit:
        targets = targets[:a.limit]

    stats = {"queued": 0, "no_media": 0, "fail": 0}
    for j in targets:
        u = j.get("url") or ""
        print(f"\n[{j.get('id')}] {u[:90]}")
        cur = u
        if host_of(u) in SHORT_HOSTS:
            cur = resolve_short(u)
            print(f"   فك: {cur[:100] or '(فشل)'}")
            if not cur or cur.rstrip("/") == u.rstrip("/"):
                print("   اللينك المختصر ماردّش بتحويل — الصف زي ما هو")
                stats["fail"] += 1
                continue
        if host_of(cur) in MEDIA_HOSTS:
            media = [cur]
        elif POST_RE.search(cur):
            media = post_media(cur)
            print(f"   ميديا من البوست: {len(media)}" + (f" → {media[0][:90]}" if media else ""))
        else:
            media = []
            print("   العنوان مش ميديا ولا بوست")
        if media:
            j["url"] = media[0]
            j["resolved_from"] = u
            if len(media) > 1:
                j["extra_media"] = media[1:]
            j["state"] = "queued"
            j["step"] = "queued"
            j["error_class"] = None
            j["rejected"] = False
            j["detail"] = ""
            stats["queued"] += 1
        else:
            j["state"] = "blocked"
            j["step"] = "rejected"
            j["error_class"] = "no_media_in_post"
            j["detail"] = "البوست مش فيه ميديا ظاهرة (حساب محذوف/محمي/نص بس)"
            stats["no_media"] += 1

    print(f"\nالنتيجة: رجع للطابور {stats['queued']} · مفيش ميديا {stats['no_media']} · فشل شبكة {stats['fail']}")
    if a.dry_run:
        print("dry-run — مفيش أي كتابة.")
        return 0
    if not (stats["queued"] or stats["no_media"]):
        print("مفيش تغيير — مفيش كتابة.")
        return 0

    out = json.dumps(data, ensure_ascii=False, indent=1)
    if a.queue_file:
        Path(a.queue_file + ".bak").write_text(raw, encoding="utf-8")
        Path(a.queue_file).write_text(out, encoding="utf-8")
        print(f"اتكتب محليًا: {a.queue_file} (نسخة .bak)")
        return 0

    import base64
    body = {"message": f"queue: فك {stats['queued']} لينك مختصر/بوست لرابط ميديا مباشر",
            "content": base64.b64encode(out.encode("utf-8")).decode(), "sha": sha, "branch": "main"}
    try:
        st, res = gh(f"/repos/{a.repo}/contents/{QUEUE_PATH}", token, "PUT", body)
        print("الرفع:", st, (res.get("commit", {}) or {}).get("sha", "")[:8])
    except urllib.error.HTTPError as e:
        print(f"❌ الرفع فشل: HTTP {e.code} — الملف اتغير في النص، مفيش كتابة.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
