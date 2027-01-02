#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xscan.py — سرد حسابات إكس من قوايم البوت، وروابط الميديا المباشرة في ملف واحد، ورفع على جيت هاب على دفعات.

المبدأ المتفق عليه (١ يناير ٢٠٢٧): الموبايل يسرد واللينكات بس، والسيرفر ينزّل.

- بيقرا الحسابات من نفس ملفات البوت: ~/bot/state/dance_lists.txt (+ dance_active.txt و dance_accounts.txt)
- بيسرد كل حساب: gallery-dl -G --cookies <cookies> https://x.com/<account>/timeline — من غير حد (كل بوستات الحساب)
- بياخد السطور اللي بتبدأ بـ http، وبيسيب اللي بتبدأ بـ | (نسخ بأحجام تانية)
- بيكتب سطر لكل ميديا: <account>\t<url>
- بيرفع ملف الروابط والتقرير على ريبو البيانات الخاص (helhariry3-bot/tg-copy) على دفعات
- السكريبت نفسه كود، مكانه الريبو العام helhariry3-bot/screen
- مفيش حذف نهائي: .bak قبل أي كتابة، وحالة بتتسجل عشان يكمل من مكانه

الاستخدام:
  python3 ~/xscan.py --preview 3          معاينة ٣ حسابات + تقدير داتا ووقت (مفيش رفع)
  python3 ~/xscan.py                      التشغيل الكامل على كل القوايم، برفع كل ٥٠ حساب
  python3 ~/xscan.py --list الأساسية      قايمة واحدة بس
  python3 ~/xscan.py --reset              يبدأ من الأول (بنسخة .bak للملفات القديمة)
"""
import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

VERSION = "xscan 1.3.4 (2027-01-02)"
MEDIA_HOSTS = ("video.twimg.com", "pbs.twimg.com", "ton.twitter.com")
HEADER_RE = re.compile(r"^#+\s*(?:قايمة|قائمة|قائمه|list)\s*[:：]?\s*(.+?)\s*$", re.I)
HANDLE_RE = re.compile(r"^[A-Za-z0-9_.]{1,15}$")
TOKEN_RE = re.compile(r"(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})")


def log(msg=""):
    print(msg, flush=True)


def stamp():
    return time.strftime("%Y-%m-%d %H:%M:%S")


# --------------------------------------------------------------- قراءة القوايم
def norm_handle(s):
    s = (s or "").strip()
    if not s or s.startswith("#"):
        return ""
    s = s.lstrip("@").strip()
    if not s or " " in s or "/" in s or ":" in s:
        return ""
    return s


def parse_lists_file(p):
    """القوايم من ملف البوت. بيفهم JSON، والصيغة النصية اللي فيها سطر «# قايمة: الاسم»."""
    txt = p.read_text(encoding="utf-8", errors="replace")
    if txt.lstrip().startswith("{"):
        try:
            raw = json.loads(txt)
            out = {}
            for k, v in raw.items():
                if isinstance(v, dict):
                    v = v.get("handles") or v.get("accounts") or v.get("list") or []
                if isinstance(v, str):
                    v = v.split()
                if isinstance(v, list):
                    hs = [h for h in (norm_handle(str(x)) for x in v) if h]
                    out[str(k)] = hs
            if out:
                return out
        except Exception:
            pass
    out, cur = {}, None
    for line in txt.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("#"):
            m = HEADER_RE.match(s)
            if m:
                cur = m.group(1).strip().strip("«»\"'").strip()
                out.setdefault(cur, [])
            continue
        h = norm_handle(s)
        if not h:
            continue
        if cur is None:
            cur = "__بدون_اسم__"
            out.setdefault(cur, [])
        out[cur].append(h)
    return {k: dedup(v) for k, v in out.items()}


def dedup(seq):
    seen, out = set(), []
    for x in seq:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


def read_text_file(p):
    try:
        return p.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def load_accounts(args):
    bd = Path(os.path.expanduser(args.bot_dir))
    st = bd / "state"
    lists_p = st / "dance_lists.txt"
    active_p = st / "dance_active.txt"
    legacy_p = st / "dance_accounts.txt"

    info = {
        "bot_dir": str(bd),
        "lists_file": str(lists_p),
        "lists_file_exists": lists_p.exists(),
        "legacy_file": str(legacy_p),
        "lists": {},
        "active": None,
        "source": "",
        "count": 0,
    }
    lists = parse_lists_file(lists_p) if lists_p.exists() else {}
    info["lists"] = {k: len(v) for k, v in lists.items()}
    act = read_text_file(active_p).strip()
    info["active"] = act or None
    legacy = [h for h in (norm_handle(x) for x in read_text_file(legacy_p).splitlines()) if h]

    if args.list:
        missing = [n for n in args.list if n not in lists]
        if missing:
            raise SystemExit(
                "القايمة مش موجودة: " + " · ".join(missing)
                + "\nالموجود: " + (" · ".join(f"«{k}» ({len(v)})" for k, v in lists.items()) or "مفيش ملف قوايم")
            )
        handles = []
        for n in args.list:
            handles += lists[n]
        info["source"] = "قايمة محددة: " + " · ".join(args.list)
    elif args.active:
        if act and act in lists:
            handles = list(lists[act])
            info["source"] = f"القايمة النشطة «{act}»"
        else:
            handles = list(legacy)
            info["source"] = "مفيش قايمة نشطة صالحة — الملف القديم"
    else:
        if lists:
            handles = []
            for v in lists.values():
                handles += v
            info["source"] = "كل القوايم (" + " · ".join(f"«{k}» {len(v)}" for k, v in lists.items()) + ")"
            if not handles and legacy:
                handles = list(legacy)
                info["source"] += " — القوايم فاضية، بشتغل على الملف القديم"
        else:
            handles = list(legacy)
            info["source"] = "ملف الحسابات القديم (مفيش ملف قوايم)"

    handles = dedup(handles)
    info["count"] = len(handles)
    info["legacy_count"] = len(legacy)
    return handles, info


# ------------------------------------------------------------------- gallery-dl
def find_gd(explicit):
    """يرجع (المسار أو None، الأماكن اللي دوّر فيها)."""
    tried = []
    if explicit:
        p = Path(os.path.expanduser(explicit))
        return (str(p) if p.exists() else None), [str(p)]
    cands = [shutil.which("gallery-dl")]
    home = Path(os.path.expanduser("~"))
    for rel in ("xvenv/bin/gallery-dl", "bot/xvenv/bin/gallery-dl", "venv/bin/gallery-dl",
                "bot/venv/bin/gallery-dl", ".local/bin/gallery-dl", "bin/gallery-dl"):
        cands.append(str(home / rel))
    if os.environ.get("PREFIX"):
        cands.append(os.path.join(os.environ["PREFIX"], "bin", "gallery-dl"))
    for c in cands:
        if not c:
            continue
        tried.append(c)
        if Path(c).exists() and os.access(c, os.X_OK):
            return c, tried
    return None, tried


def parse_urls(stdout):
    urls, alts, other = [], 0, 0
    for line in stdout.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("|"):
            alts += 1
            continue
        if not s.lower().startswith("http"):
            other += 1
            continue
        if any(h in s for h in MEDIA_HOSTS):
            urls.append(s)
        else:
            other += 1
    return dedup(urls), alts, other


def classify(code, err):
    e = (err or "").lower()
    if "authrequired" in e or "authenticated cookies" in e or "cookies needed" in e:
        return "auth"
    if "429" in e or "too many requests" in e or "ratelimit" in e or "rate limit" in e:
        return "rate"
    if "403" in e and "forbidden" in e:
        return "forbid"
    if code == 0:
        return None
    if code == "exec":
        return "error"
    if code in ("timeout", "idle"):
        return "timeout"
    if "timeout" in e or "timed out" in e:
        return "timeout"
    return "error"


def err_tail(err, n=8):
    """آخر سطور مفيدة من stderr بتاع gallery-dl، من غير سطور كتابة الصفحات."""
    out = []
    for line in (err or "").splitlines():
        s = line.strip()
        if not s or "Writing '" in s:
            continue
        out.append(s[:220])
    return out[-n:]


def run_one(gd, handle, args, measure_dir=None):
    """أمر واحد لـgallery-dl. الحراسة زمنية: خمول (--idle-timeout) وسقف (--timeout)."""
    url = f"https://x.com/{handle}/timeline"
    cmd = [gd, "-G"]
    if args.range:
        cmd += ["--range", str(args.range)]
    if args.sleep_request:
        cmd += ["-o", f"sleep-request={args.sleep_request}"]
    cmd += ["--cookies", str(args.cookies), url]
    if measure_dir:
        cmd.insert(1, "--write-pages")
    t0 = time.time()
    out_lines, err_lines = [], []
    last = [time.time()]
    try:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, cwd=(measure_dir or None))
    except OSError as e:
        return {"handle": handle, "urls": [], "code": "exec", "err": str(e),
                "sec": 0.0, "bytes": 0, "alts": 0, "pages": 0}

    def pump(stream, sink):
        try:
            for line in stream:
                sink.append(line)
                last[0] = time.time()
        except Exception:
            pass

    ths = [threading.Thread(target=pump, args=(p.stdout, out_lines), daemon=True),
           threading.Thread(target=pump, args=(p.stderr, err_lines), daemon=True)]
    for t in ths:
        t.start()
    killed = None
    seen = 0
    while p.poll() is None:
        now = time.time()
        if measure_dir:
            try:
                n = len(list(Path(measure_dir).glob("*")))
                if n != seen:
                    seen = n
                    last[0] = now
            except OSError:
                pass
        if now - last[0] > args.idle_timeout:
            killed = "idle"
            p.kill()
            break
        if now - t0 > args.timeout:
            killed = "timeout"
            p.kill()
            break
        time.sleep(0.5)
    try:
        p.wait(timeout=10)
    except Exception:
        pass
    for t in ths:
        t.join(timeout=2)
    sec = round(time.time() - t0, 1)
    err = "".join(err_lines).strip()
    if killed == "idle":
        err = (err + f"\n[watchdog] مفيش أي نشاط {int(args.idle_timeout)}ث — اتقتل").strip()
    elif killed == "timeout":
        err = (err + f"\n[watchdog] عدّى السقف {int(args.timeout)}ث — اتقتل").strip()
    urls, alts, other = parse_urls("".join(out_lines))
    nb = 0
    npages = 0
    if measure_dir:
        for f in Path(measure_dir).glob("*"):
            npages += 1
            try:
                nb += f.stat().st_size
            except OSError:
                pass
    code = killed if killed else p.returncode
    return {"handle": handle, "urls": urls, "code": code, "err": err,
            "sec": sec, "bytes": nb, "alts": alts, "other": other, "pages": npages}


# ----------------------------------------------------------------------- جيت هاب
TOKEN_FILES = (
    "bot/.gh_copy.json",
    "bot/state/.gh_copy.json",
    "bot/state/gh_copy.json",
    "telegram-image-bot/.gh_copy.json",
    "telegram-image-bot/state/.gh_copy.json",
    "telegram-image-bot/state/gh_copy.json",
    ".gh_copy.json",
    "bot/.gh.json",
    "bot/.github_token",
    ".gh_token",
)
EXTRA_TOKEN_FILES = ("/storage/emulated/0/telegram-image-bot/.gh_copy.json",)


def find_token(args):
    """نفس ملفات التوكن اللي xfix.py بيقراها — نفس التوكن بتاع البوت."""
    if args.token_file:
        p = Path(os.path.expanduser(args.token_file))
        return read_text_file(p).strip()
    if os.environ.get("GH_TOKEN"):
        return os.environ["GH_TOKEN"].strip()
    home = Path(os.path.expanduser("~"))
    cands = [str(home / rel) for rel in TOKEN_FILES] + list(EXTRA_TOKEN_FILES)
    for cp in cands:
        p = Path(cp)
        if not p.exists():
            continue
        txt = read_text_file(p)
        if not txt:
            continue
        try:
            d = json.loads(txt)
            if isinstance(d, dict):
                for k in ("token", "gh_token", "github_token", "pat"):
                    v = str(d.get(k) or "").strip()
                    if v:
                        return v
        except Exception:
            pass
        m = TOKEN_RE.search(txt)
        if m:
            return m.group(1)
    return ""


def gh_api(token, method, path, payload=None):
    req = urllib.request.Request("https://api.github.com" + path, method=method)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("User-Agent", "xscan")
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, data=data, timeout=90) as r:
            return r.status, json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            body = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            body = ""
        return e.code, {"error": body}
    except Exception as e:
        return 0, {"error": str(e)}


def push_file(token, repo, remote_path, data_bytes, message, branch):
    b64 = base64.b64encode(data_bytes).decode("ascii")
    st, js = gh_api(token, "GET", f"/repos/{repo}/contents/{remote_path}?ref={branch}")
    sha = js.get("sha") if st == 200 else None
    payload = {"message": message, "content": b64, "branch": branch}
    if sha:
        payload["sha"] = sha
    st, js = gh_api(token, "PUT", f"/repos/{repo}/contents/{remote_path}", payload)
    if st in (200, 201):
        return True, (js.get("commit") or {}).get("sha", "")[:10], ""
    return False, "", f"HTTP {st} {js.get('error', '')}".strip()


# ------------------------------------------------------------------------- wifi
def wifi_state():
    """ناتج termux-wifi-connectioninfo. COMPLETED = واي فاي. أي حالة تانية = مش إشارة (مش «داتا»)."""
    exe = shutil.which("termux-wifi-connectioninfo")
    if not exe:
        return None
    try:
        r = subprocess.run([exe], capture_output=True, text=True, timeout=15)
        d = json.loads(r.stdout or "{}")
        stt = (d.get("supplicant_state") or "").upper()
        if stt == "COMPLETED":
            return ("wifi", "supplicant=COMPLETED")
        if stt:
            return (None, f"supplicant={stt}")
        return (None, "supplicant=??")
    except Exception:
        return None


def gd_config_note():
    """هل فيه إعداد gallery-dl خارجي ممكن يحط حد؟ (بيقول المسار والحقول بس، مش المحتوى)."""
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path(os.path.expanduser("~")) / ".config")
    p = Path(base) / "gallery-dl" / "config.json"
    if not p.exists():
        return None
    t = read_text_file(p)
    flags = [k for k in ("range", "limit", "retries", "sleep-request") if f'"{k}"' in t]
    return str(p) + (f" — فيه: {', '.join(flags)}" if flags else " — مفيش range/limit")


def wifi_signals():
    """كل الأدلة المتاحة على الواي فاي — من غير الاعتماد على اسم الشبكة."""
    sig = {"routes": [], "operstate": None, "termux": None}
    try:
        for line in Path("/proc/net/route").read_text().splitlines()[1:]:
            f = line.split()
            if len(f) > 2 and f[1] == "00000000":
                sig["routes"].append(f[0])
    except Exception:
        pass
    for name in ("wlan0", "wlan1"):
        p = Path("/sys/class/net") / name / "operstate"
        if p.exists():
            sig["operstate"] = (name, read_text_file(p).strip())
            break
    sig["termux"] = wifi_state()
    return sig


def sig_text(sig):
    parts = []
    parts.append("routes=" + (",".join(sig["routes"]) if sig["routes"] else "?"))
    if sig["operstate"]:
        parts.append(f"{sig['operstate'][0]}={sig['operstate'][1]}")
    if sig["termux"]:
        parts.append(sig["termux"][1])
    return " · ".join(parts)


MOBILE_IFACES = ("rmnet", "ccmni", "pdp", "clat", "v4-")


def net_kind(sig):
    """wifi / mobile / unknown. «داتا» بتتحكم من واجهات الموبايل بس — مش من supplicant."""
    if is_wifi(sig):
        return "wifi"
    for i in sig["routes"]:
        if i.startswith(MOBILE_IFACES):
            return "mobile"
    return "unknown"


def signal_report(sig):
    """لوج لكل إشارة: اسمها وحكمها."""
    out = []
    if sig["routes"]:
        for r in sig["routes"]:
            if r.startswith(("wlan", "wifi", "ap")):
                out.append(f"   مسار افتراضي: {r} → واي فاي ✅")
            elif r.startswith(MOBILE_IFACES):
                out.append(f"   مسار افتراضي: {r} → داتا موبايل")
            else:
                out.append(f"   مسار افتراضي: {r} → مش دليل")
    else:
        out.append("   مسار افتراضي: مفيش → مش معروف")
    if sig["operstate"]:
        name, stt = sig["operstate"]
        others = bool(sig["routes"]) or sig["termux"] is not None
        if stt.lower() == "up" and others:
            verdict = "واي فاي ✅"
        elif stt.lower() == "up":
            verdict = "مش دليل لوحدها (مفيش إشارة تانية) → مش معروف"
        else:
            verdict = "مش دليل"
        out.append(f"   {name}/operstate: {stt or '?'} → {verdict}")
    else:
        out.append("   wlan0/operstate: مش موجود → مش معروف")
    if sig["termux"]:
        good = sig["termux"][0] == "wifi"
        out.append(f"   termux-wifi-connectioninfo: {sig['termux'][1]} → " + ("واي فاي ✅" if good else "مش دليل"))
    else:
        out.append("   termux-wifi-connectioninfo: مش متاح أو مفيهاش نتيجة → مش معروف")
    kind = net_kind(sig)
    verdict = {"wifi": "واي فاي ✅", "mobile": "داتا موبايل", "unknown": "مش معروف — وده مش معناها داتا"}[kind]
    out.append("   الحكم: " + verdict)
    return out


def is_wifi(sig):
    """أي إشارة إيجابية كافية. `operstate=up` لوحدها (مفيش أي إشارة تانية) = مش معروف."""
    for i in sig["routes"]:
        if i.startswith(("wlan", "wifi", "ap")):
            return True
    if sig["termux"] and sig["termux"][0] == "wifi":
        return True
    if (sig["operstate"] and sig["operstate"][1].lower() == "up"
            and (sig["routes"] or sig["termux"])):
        return True
    return False


def online(timeout=6):
    """اختبار اتصال حقيقي (طلب صغير جدًا) — مش قراءة حالة واي فاي."""
    for u in ("https://www.google.com/generate_204", "https://api.github.com/zen"):
        try:
            req = urllib.request.Request(u, method="GET")
            req.add_header("User-Agent", "xscan")
            with urllib.request.urlopen(req, timeout=timeout) as r:
                r.read(64)
                return True
        except Exception:
            continue
    return False


def data_guess(state_p, n):
    """تقدير داتا من قياس التشغيل السابق لو موجود، وإلا ١ ميجا للحساب."""
    avg = 1024 * 1024
    try:
        d = json.loads(Path(state_p).read_text(encoding="utf-8"))
        done = len(d.get("done") or [])
        by = float(d.get("bytes") or 0)
        if done and by:
            avg = by / done
    except Exception:
        pass
    return f"~{fmt_size(avg * max(n, 1))}" + (f" (بمتوسط {fmt_size(avg)} للحساب)" if avg > 0 else "")


def net_gate(args, state_p, n):
    """واي فاي → يكمّل · داتا → يسأل بالاستهلاك · مش معروف → يكمّل من غير سؤال · مفيش نت → يقف."""
    sig = wifi_signals()
    for line in signal_report(sig):
        log(line)
    ev = sig_text(sig)
    kind = net_kind(sig)
    if kind == "wifi":
        log("الشبكة: واي فاي ✅")
        return True
    if not online():
        log(f"❌ مفيش اتصال بالنت أصلًا — مش هبدأ. ({ev})")
        return False
    if kind == "unknown":
        log(f"⚠️ مش معروف نوع الشبكة — بكمّل من غير سؤال. ({ev})")
        return True
    if args.allow_mobile:
        log(f"الشبكة: داتا موبايل — بكمّل بـ--allow-mobile ({ev})")
        return True
    guess = data_guess(state_p, n)
    msg = (f"⚠️ الشبكة داتا موبايل ({ev})\n"
           f"   المتوقع {guess} لـ{n} حساب.\n"
           f"   أكمل على الداتا؟ [y/N] ")
    if sys.stdin.isatty():
        try:
            ans = input(msg)
        except EOFError:
            ans = ""
        if ans.strip().lower() not in ("y", "yes", "نعم", "ايوة", "أيوه"):
            log("وقفت. (لو عايز تكمل على الداتا: --allow-mobile)")
            return False
        log("بكمّل.")
        return True
    log(f"⚠️ الشبكة داتا موبايل ومفيش حد أرد عليه — بكمّل. المتوقع {guess}. ({ev})")
    return True


# --------------------------------------------------------------------- ملفاتنا
def backup_once(p):
    try:
        if p.exists() and p.stat().st_size:
            bak = p.with_name(p.name + ".bak")
            if not bak.exists():
                shutil.copy2(p, bak)
    except OSError:
        pass


def load_state(p):
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(d, dict) and isinstance(d.get("done"), list):
            return d
    except Exception:
        pass
    return {"done": [], "rows": 0, "started": stamp()}


def read_failed(p):
    """قائمة الفاشلين: سطر = handle\tkind\terr."""
    out = []
    for line in read_text_file(p).splitlines():
        parts = line.split("\t")
        h = norm_handle(parts[0]) if parts and parts[0] else ""
        if not h or not HANDLE_RE.match(h):
            continue
        kind = parts[1] if len(parts) > 1 else ""
        err = parts[2] if len(parts) > 2 else ""
        out.append((h, kind, err))
    return out


def accounts_in_file(p):
    """أسماء الحسابات اللي ليها صفوف في ملف الروابط."""
    seen = set()
    try:
        with p.open(encoding="utf-8", errors="replace") as f:
            for line in f:
                h = line.split("\t", 1)[0].strip()
                if h:
                    seen.add(h)
    except OSError:
        pass
    return seen


def save_state(p, state):
    p.parent.mkdir(parents=True, exist_ok=True)
    backup_once(p)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, p)


def scan_account(gd, h, args, backoff, measure_dir=None):
    """حساب واحد بمحاولات: 429 بينتظر بالـbackoff، وأخطاء الشبكة بإعادة."""
    attempt = 0
    while True:
        res = run_one(gd, h, args, measure_dir=measure_dir)
        kind = classify(res["code"], res["err"])
        if kind is None or kind == "forbid":
            return res, kind
        if kind == "auth":
            return res, kind
        if kind == "rate" and attempt < len(backoff):
            wait = backoff[attempt]
            log(f"   ⏳ 429 على {h} — انتظار {int(wait)}ث (محاولة {attempt + 1})")
            time.sleep(wait)
            attempt += 1
            continue
        if kind in ("error", "timeout") and attempt < args.retries:
            wait = 5 * (2 ** attempt)
            log(f"   ↻ {kind} على {h} — إعادة بعد {wait}ث")
            time.sleep(wait)
            attempt += 1
            continue
        return res, kind


def preflight_upload(args):
    """بيقول هل الرفع هينفع قبل ما يبدأ (توكن + صلاحية الكتابة على الريبو)."""
    token = find_token(args)
    if not token:
        return False, "مفيش توكن جيت هاب على التليفون — هيشتغل محلي بس، ومفيش رفع"
    st, js = gh_api(token, "GET", "/user")
    if st != 200:
        return False, f"التوكن مش شغال (HTTP {st})"
    login = js.get("login", "?")
    st2, js2 = gh_api(token, "GET", f"/repos/{args.repo}")
    if st2 != 200:
        return False, f"التوكن شغال ({login}) بس مش شايف الريبو {args.repo} (HTTP {st2})"
    perms = js2.get("permissions") or {}
    if not perms.get("push"):
        return False, f"التوكن ({login}) مقدرش يكتب على {args.repo}"
    return True, f"جاهز — {login} → {args.repo}:{args.remote_path}"


def fmt_size(n):
    if n >= 1024 * 1024:
        return f"{n / (1024 * 1024):.1f} ميجا"
    if n >= 1024:
        return f"{n / 1024:.0f} كيلوبايت"
    return f"{n} بايت"


def fmt_sec(s):
    s = int(round(s))
    if s >= 3600:
        return f"{s // 3600} ساعة و{(s % 3600) // 60} دقيقة"
    if s >= 60:
        return f"{s // 60} دقيقة و{s % 60} ثانية"
    return f"{s} ثانية"


# ------------------------------------------------------------------------- main
def main(argv=None):
    ap = argparse.ArgumentParser(description="سرد حسابات إكس + روابط الميديا + رفع جيت هاب على دفعات")
    ap.add_argument("--version", action="version", version=VERSION)
    ap.add_argument("--bot-dir", default="~/bot", help="مجلد البوت على التليفون")
    ap.add_argument("--list", action="append", default=[], help="قايمة بالاسم (ممكن تتكرر)")
    ap.add_argument("--active", action="store_true", help="القايمة النشطة بس")
    ap.add_argument("--limit", type=int, default=0, help="أقصى عدد حسابات جديدة في التشغيل الواحد (0 = الكل)")
    ap.add_argument("--preview", type=int, default=0, help="معاينة: كام حساب (مفيش رفع ولا كتابة)")
    ap.add_argument("--range", default="", help="حد اختياري للبوستات (فاضي = كل البوستات)")
    ap.add_argument("--cookies", default="/storage/emulated/0/Download/x.com_cookies.txt")
    ap.add_argument("--gallery-dl", default="", help="مسار gallery-dl لو مش في PATH")
    ap.add_argument("--out", default="~/xmedia/x_media_links.tsv")
    ap.add_argument("--state", default="~/xmedia/xscan_state.json")
    ap.add_argument("--failed", default="~/xmedia/xscan_failed.txt")
    ap.add_argument("--report", default="~/xmedia/xscan_report.json")
    ap.add_argument("--repo", default="helhariry3-bot/tg-copy", help="ريبو البيانات (خاص)")
    ap.add_argument("--remote-path", default="data/x_media_links.tsv")
    ap.add_argument("--remote-report", default="data/x_media_report.json")
    ap.add_argument("--branch", default="main")
    ap.add_argument("--batch", type=int, default=50, help="كل كام حساب يرفع دفعة")
    ap.add_argument("--delay", type=float, default=3.0, help="ثواني بين الحسابات")
    ap.add_argument("--timeout", type=int, default=3600, help="سقف الحساب الواحد بالثواني")
    ap.add_argument("--idle-timeout", type=int, default=1200, help="يقتل gallery-dl لو مفيش أي نشاط بالمدة دي")
    ap.add_argument("--retries", type=int, default=2)
    ap.add_argument("--retry-failed", action="store_true", help="يعيد الفاشلين اللي في xscan_failed.txt بس")
    ap.add_argument("--recheck-empty", action="store_true", help="يعيد سرد الحسابات المسجلة «خلصت» ومالهاش صفوف (ممكن تكون فشلت)")
    ap.add_argument("--backoff", default="60,180,300", help="انتظار 429 بالثواني")
    ap.add_argument("--token-file", default="", help="ملف فيه توكن جيت هاب")
    ap.add_argument("--sleep-request", default="1.0", help="ثواني بين طلبات gallery-dl جوّا الحساب (فاضي = افتراضي الأداة)")
    ap.add_argument("--slow-log", type=int, default=120, help="يطبع تفصيل وقت + آخر سطور gallery-dl لأي حساب ياخد أكتر من كده")
    ap.add_argument("--max-mb", type=float, default=0, help="يقف عند حد داتا بالميجا (0 = مفيش حد)")
    ap.add_argument("--no-upload", action="store_true")
    ap.add_argument("--no-measure", action="store_true", help="ميقيسش الداتا في المعاينة")
    ap.add_argument("--allow-mobile", action="store_true", help="يشتغل على داتا الموبايل")
    ap.add_argument("--reset", action="store_true", help="يبدأ من الأول")
    args = ap.parse_args(argv)

    out_p = Path(os.path.expanduser(args.out))
    state_p = Path(os.path.expanduser(args.state))
    failed_p = Path(os.path.expanduser(args.failed))
    report_p = Path(os.path.expanduser(args.report))
    cookies = Path(os.path.expanduser(args.cookies))

    log(f"== {VERSION}")
    handles, info = load_accounts(args)
    if info["lists"]:
        log("القوايم: " + " · ".join(f"«{k}» {n}" for k, n in info["lists"].items()))
        log(f"النشطة: «{info['active']}»" if info["active"] else "النشطة: مفيش")
    else:
        log(f"⚠️ مفيش ملف قوايم في {info['lists_file']} — بشتغل على الملف القديم")
    log(f"المصدر: {info['source']}")
    log(f"الحسابات: {info['count']}")
    if not handles:
        log("❌ مفيش حسابات — مش هبدأ.")
        return 2

    gd, tried = find_gd(args.gallery_dl)
    if not gd:
        log("❌ gallery-dl مش موجود. حدد مساره بـ --gallery-dl")
        log("   دوّرت في: " + " · ".join(tried))
        log("   اعرف مساره بأمر: which gallery-dl")
        return 2
    log(f"gallery-dl: {gd}")
    note = gd_config_note()
    if note:
        log(f"إعداد gallery-dl: {note}")
    if args.range:
        log(f"⚠️ فيه حد بوستات متحدد: --range {args.range}")
    else:
        log("الحد: مفيش — كل بوستات الحساب")

    if not cookies.exists() or cookies.stat().st_size < 100:
        log(f"❌ ملف الكوكيز مش موجود أو فاضي: {cookies}")
        log("   السرد من غير كوكيز بيرجع AuthRequired — لازم الملف ده.")
        return 2
    log(f"الكوكيز: {cookies} ({cookies.stat().st_size} بايت)")

    if not net_gate(args, state_p, len(handles)):
        return 2

    backoff = [float(x) for x in str(args.backoff).split(",") if x.strip()]

    # ---------------------------------------------------------------- معاينة
    if args.preview:
        n = min(args.preview, len(handles))
        log(f"\n== معاينة {n} حساب من {len(handles)} — مفيش رفع ولا كتابة\n")
        tot_sec = tot_bytes = 0.0
        for i, h in enumerate(handles[:n], 1):
            mdir = None
            if not args.no_measure:
                mdir = tempfile.mkdtemp(prefix="xscan_m_")
            res, kind = scan_account(gd, h, args, backoff, measure_dir=mdir)
            if mdir:
                shutil.rmtree(mdir, ignore_errors=True)
            tot_sec += res["sec"]
            tot_bytes += res["bytes"]
            if kind == "auth":
                log(f"[{i}/{n}] {h}: ❌ الكوكيز مرفوضة (AuthRequired) — وقفت.")
                return 3
            if kind and not res["urls"]:
                log(f"[{i}/{n}] {h}: ❌ {kind} · {res['sec']}ث · {res['err'][:120]}")
                continue
            log(f"[{i}/{n}] {h}: {len(res['urls'])} رابط · {res['sec']}ث"
                + (f" · {res['pages']} صفحة · ~{res['pages'] * 20} بوست" if res.get("pages") else "")
                + (f" · {fmt_size(res['bytes'])}" if res['bytes'] else ""))
            for u in res["urls"][:3]:
                log(f"    {h}\t{u}")
            if len(res["urls"]) > 3:
                log(f"    … و{len(res['urls']) - 3} كمان")
        avg_s = tot_sec / n if n else 0
        avg_b = tot_bytes / n if n else 0
        total = len(handles)
        est_s = (avg_s + args.delay) * total
        est_b = avg_b * total
        log("\n== التقدير للـ%d حساب:" % total)
        log(f"   الوقت: ~{fmt_sec(est_s)} (بمتوسط {avg_s:.1f}ث للحساب + {args.delay:g}ث انتظار)")
        if avg_b:
            log(f"   الداتا: ~{fmt_size(est_b)} (بمتوسط {fmt_size(avg_b)} للحساب — حد أعلى، الشبكة مضغوطة)")
        else:
            log("   الداتا: مش مقيسة (شغّل من غير --no-measure)")
        if args.no_upload:
            log("   الرفع: مقفول بـ --no-upload")
        else:
            ok, msg = preflight_upload(args)
            log(f"   الرفع: {'✅ ' if ok else '⚠️ '}{msg}")
        log("\nللتشغيل الكامل: python3 ~/xscan.py")
        return 0

    # -------------------------------------------------------------- التشغيل
    state = load_state(state_p)
    done = set(state.get("done") or [])
    if args.reset:
        backup_once(out_p)
        backup_once(state_p)
        state = {"done": [], "rows": 0, "started": stamp()}
        done = set()
        if out_p.exists():
            bak = out_p.with_name(out_p.name + ".reset.bak")
            shutil.move(str(out_p), str(bak))
            log(f"↩️ الملف القديم اتحفظ في {bak}")
    todo = [h for h in handles if h not in done]
    retry_mode = bool(args.retry_failed)
    if args.recheck_empty:
        have = accounts_in_file(out_p)
        todo = [h for h in handles if h in done and h not in have]
        retry_mode = True
        log(f"إعادة اللي مسجل «خلص» ومالوش صفوف: {len(todo)} حساب")
    elif retry_mode:
        fh = [r[0] for r in read_failed(failed_p)]
        have = accounts_in_file(out_p)
        todo = [h for h in fh if h not in have]
        log(f"إعادة الفاشلين: {len(todo)} من {len(fh)} في {failed_p}"
            + (f" (سايب {len(fh) - len(todo)} عندهم صفوف خلاص)" if len(fh) > len(todo) else ""))
    else:
        log(f"متبقي: {len(todo)} من {len(handles)} (خلص قبل كده: {len(done)})")
    if not todo:
        log("✅ مفيش حاجة تشتغل عليها." + ("" if retry_mode else " (لإعادة من الأول: --reset)"))
        return 0
    if args.limit and len(todo) > args.limit:
        log(f"حد الدفعة: هيشتغل على {args.limit} من {len(todo)}، والباقي في تشغيل تاني")
        todo = todo[: args.limit]
    log(f"المهلة: سقف {args.timeout}ث · خمول {args.idle_timeout}ث")

    token = ""
    upload = not args.no_upload
    if upload:
        token = find_token(args)
        if not token:
            log("⚠️ مفيش توكن جيت هاب — هكمّل محلي بس (مفيش رفع).")
            upload = False
        else:
            st, js = gh_api(token, "GET", "/user")
            if st != 200:
                log(f"⚠️ التوكن مش شغال (HTTP {st}) — هكمّل محلي بس.")
                upload = False
            else:
                log(f"جيت هاب: {js.get('login')} → {args.repo}:{args.remote_path}")

    out_p.parent.mkdir(parents=True, exist_ok=True)
    backup_once(out_p)
    failed_p.parent.mkdir(parents=True, exist_ok=True)
    rows_total = int(state.get("rows") or 0)
    media = 0
    nomedia = 0
    fails = []
    pushed = 0
    push_errs = 0
    bytes_total = int(state.get("bytes") or 0)
    bytes_run = 0
    stopped = False
    succeeded = set()
    t_start = time.time()
    batch_no = 0

    for i, h in enumerate(todo, 1):
        mdir = None
        if not args.no_measure:
            mdir = tempfile.mkdtemp(prefix="xscan_m_")
        res, kind = scan_account(gd, h, args, backoff, measure_dir=mdir)
        if mdir:
            shutil.rmtree(mdir, ignore_errors=True)
        bytes_run += res["bytes"]
        bytes_total += res["bytes"]
        if kind == "auth":
            log(f"\n❌ الكوكيز مرفوضة (AuthRequired) عند {h} — وقفت.")
            log("   جدّد الكوكيز على تليفونك وشغّل نفس الأمر تاني — هيكمل من مكانه.")
            save_state(state_p, state)
            return 3
        if kind and res["urls"]:
            log(f"   ⚠️ {kind} عند {h} بس فيه {len(res['urls'])} رابط — باخدهم")
            kind = None
        sz = (f" · {res.get('pages', 0)} صفحة" if res.get("pages") else "") + (f" · {fmt_size(res['bytes'])}" if res["bytes"] else "")
        if res["sec"] >= args.slow_log:
            log(f"   ⏱ {h}: {res['sec']}ث · {res.get('pages', 0)} صفحة · {len(res['urls'])} رابط — آخر سطور gallery-dl:")
            for ln in err_tail(res["err"], 8):
                log("      " + ln)
        ok_acc = False
        if kind:
            fails.append({"handle": h, "kind": kind, "err": res["err"][:300]})
            log(f"[{i}/{len(todo)}] {h}: ❌ {kind}{sz}")
            for ln in err_tail(res["err"], 4):
                log("      " + ln)
        elif not res["urls"]:
            nomedia += 1
            ok_acc = True
            log(f"[{i}/{len(todo)}] {h}: مفيش ميديا · {res['sec']}ث{sz}")
        else:
            media += len(res["urls"])
            with out_p.open("a", encoding="utf-8") as f:
                for u in res["urls"]:
                    f.write(f"{h}\t{u}\n")
            rows_total += len(res["urls"])
            ok_acc = True
            log(f"[{i}/{len(todo)}] {h}: {len(res['urls'])} رابط · {res['sec']}ث{sz}")

        if ok_acc:
            done.add(h)
            succeeded.add(h)
        state.update({"done": sorted(done), "rows": rows_total, "updated": stamp(),
                      "media": media, "nomedia": nomedia, "failed": len(fails),
                      "total": len(handles), "bytes": bytes_total})
        save_state(state_p, state)

        if args.max_mb and bytes_run >= args.max_mb * 1024 * 1024:
            log(f"\n⏸ وقفت عند حد الداتا ({fmt_size(bytes_run)} في التشغيل ده). كمّل بعدين بنفس الأمر وهيكمل من مكانه.")
            stopped = True
            break

        if i % args.batch == 0 or i == len(todo):
            batch_no += 1
            if upload:
                data = out_p.read_bytes()
                ok, sha, err = push_file(token, args.repo, args.remote_path, data,
                                         f"xscan: دفعة {batch_no} — {rows_total} رابط من {len(done)} حساب", args.branch)
                if ok:
                    pushed += 1
                    log(f"   ⬆️ دفعة {batch_no}: {rows_total} صف · كوميت {sha}")
                else:
                    push_errs += 1
                    log(f"   ⚠️ الرفع فشل: {err} — الملف محفوظ محليًا")
            save_state(state_p, state)

        time.sleep(args.delay)

    if stopped and upload and rows_total:
        data = out_p.read_bytes()
        ok, sha, err = push_file(token, args.repo, args.remote_path, data,
                                 f"xscan: وقفة حد داتا — {rows_total} رابط من {len(done)} حساب", args.branch)
        log(f"   ⬆️ رفع قبل الوقفة: {'كوميت ' + sha if ok else 'فشل: ' + err}")

    # ----------------------------------------------------------------- ختام
    rep = {
        "generated_at": stamp(),
        "tool": VERSION,
        "lists": info["lists"],
        "active": info["active"],
        "source": info["source"],
        "total_accounts": len(handles),
        "done": len(done),
        "media_rows": rows_total,
        "media_this_run": media,
        "no_media_this_run": nomedia,
        "failed": fails,
        "batches_pushed": pushed,
        "push_errors": push_errs,
        "elapsed_sec": round(time.time() - t_start, 1),
        "local_file": str(out_p),
    }
    report_p.parent.mkdir(parents=True, exist_ok=True)
    report_p.write_text(json.dumps(rep, ensure_ascii=False, indent=1), encoding="utf-8")

    # قائمة الفاشلين: دمج مع اللي قبلها، ونشيل اللي نجح
    old = {} if retry_mode else {h: (h, k, e) for h, k, e in read_failed(failed_p)}
    if retry_mode:
        have = accounts_in_file(out_p)
        for h, k, e in read_failed(failed_p):
            if h in have:
                continue
            old[h] = (h, k, e)
    for f in fails:
        err1 = str(f["err"]).replace("\n", " ").replace("\t", " ").strip()
        old[f["handle"]] = (f["handle"], f["kind"], err1)
    for h in succeeded:
        old.pop(h, None)
    if old:
        failed_p.write_text("\n".join("\t".join(r) for r in old.values()) + "\n", encoding="utf-8")
    elif failed_p.exists():
        backup_once(failed_p)
        failed_p.write_text("", encoding="utf-8")
    if upload:
        ok, sha, err = push_file(token, args.repo, args.remote_report,
                                 json.dumps(rep, ensure_ascii=False, indent=1).encode("utf-8"),
                                 f"xscan: تقرير — {rows_total} رابط من {len(done)} حساب", args.branch)
        log(f"   ⬆️ التقرير: {'كوميت ' + sha if ok else 'فشل: ' + err}")

    log("\n== خلص")
    log(f"الحسابات: {len(done)}/{len(handles)} · روابط: {rows_total} · مفيش ميديا: {nomedia} · فشل: {len(fails)}")
    log(f"الملف: {out_p}")
    log(f"التقرير: {report_p}")
    log(f"الوقت: {fmt_sec(time.time() - t_start)}")
    if fails:
        log(f"الفاشلين ({len(fails)}) مش متسجلين «خلصوا» — في: {failed_p}")
        log("لإعادتهم بس: python3 ~/xscan.py --retry-failed")
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
