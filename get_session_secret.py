#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""تسجيل دخول تليجرام مرة واحدة، وحفظ الجلسة في GitHub Secrets — أمر واحد.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/get_session_secret.py -o ~/gs.py
    python3 ~/gs.py

بيقرا `api_id`/`api_hash` وتوكن جيت هاب **من إعدادات البوت على الجهاز** — مش بيسأل
عليهم ومش محتاج أي متغير بيئة.

بعد الدخول:
  ١) بيطبع **`ACCOUNT_ID=<id>`** وبس.
  ٢) لو الـid مش `8720016780` → **ما بيحفظش** وبيخرج بكود 1.
  ٣) لو صح → بيشفّر الجلسة بمفتاح الريبو ويكتبها في `TG_SESSION_B64`.

**ممنوع يطبع سلسلة الجلسة** — لا في الشات ولا في اللوج ولا في ملف.
رسالة الخطأ بتقول نوعه بس، مش محتواه.

- ما بيعملش `log_out` (تسجيل الخروج بيلغي المفتاح ويقتل أي تشغيل شغال).
- آمن لو اتشغّل أكتر من مرة: بيكتب فوق القديم.

    python3 ~/gs.py --check-only     # يتأكد من المسار من غير دخول ومن غير كتابة
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

TARGET_REPO = "haelhariry-horuswahat/tg-copy"
TARGET_SECRET = "TG_SESSION_B64"
EXPECT_ID = "8720016780"                 # حساب «H»
DEFAULT_PHONE = "+201211199713"
API = "https://api.github.com"

HOME = Path.home()
CANDIDATES = (
    HOME / "telegram-image-bot" / "mtproto.json",
    HOME / "telegram-image-bot" / "state" / "mtproto.json",
    HOME / "bot" / "mtproto.json",
    HOME / "bot" / "state" / "mtproto.json",
    HOME / "bot" / "config" / "mtproto.json",
    HOME / ".mtproto.json",
    HOME / "bot" / ".mtproto.json",
    Path("/storage/emulated/0/telegram-image-bot/mtproto.json"),
)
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
SCAN_DIRS = (HOME / "bot", HOME / "telegram-image-bot", HOME)
SCAN_DEPTH = 3
ID_KEYS = ("api_id", "apiId", "api-id", "API_ID")
HASH_KEYS = ("api_hash", "apiHash", "api-hash", "API_HASH")


def _as_dicts(obj):
    """كل الكائنات من أي شكل: dict → [dict] · list → العناصر اللي dict · غير كده → [].
    ملف إعدادات البوت ممكن يكون قائمة، مش كائن — وده كان بيوقّع السكربت."""
    if isinstance(obj, dict):
        return [obj]
    if isinstance(obj, list):
        return [it for it in obj if isinstance(it, dict)]
    return []


def _pick(cfg):
    for d in _as_dicts(cfg):
        api_id = api_hash = ""
        for k in ID_KEYS:
            v = d.get(k)
            if v not in (None, ""):
                api_id = str(v).strip()
                break
        for k in HASH_KEYS:
            v = d.get(k)
            if v not in (None, ""):
                api_hash = str(v).strip()
                break
        if api_id.isdigit() and len(api_hash) >= 20:
            return int(api_id), api_hash
    return None


def _scan_for(check):
    for base in SCAN_DIRS:
        try:
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*.json")):
                try:
                    rel = path.relative_to(base)
                except ValueError:
                    continue
                if len(rel.parts) > SCAN_DEPTH or any(p.startswith(".git") for p in rel.parts):
                    continue
                try:
                    cfg = json.loads(path.read_text(encoding="utf-8-sig"))
                except (OSError, ValueError):
                    continue
                got = check(cfg)
                if got:
                    return got, str(path)
        except OSError:
            continue
    return None, ""


def read_api():
    for path in CANDIDATES:
        try:
            if path.is_file():
                got = _pick(json.loads(path.read_text(encoding="utf-8-sig")))
                if got:
                    return got[0], got[1], str(path)
        except (OSError, ValueError):
            continue
    got, path = _scan_for(_pick)
    if got:
        return got[0], got[1], path
    env_id = (os.environ.get("TG_API_ID") or "").strip()
    env_hash = (os.environ.get("TG_API_HASH") or "").strip()
    if env_id.isdigit() and len(env_hash) >= 20:
        return int(env_id), env_hash, "متغيرات البيئة"
    return None


def _tok_of(cfg):
    for d in _as_dicts(cfg):
        tok = str(d.get("token") or d.get("gh_token") or "").strip()
        if tok:
            return (tok, "")
    return None


def read_token():
    for path in TOKEN_FILES:
        try:
            if path.is_file():
                cfg = json.loads(path.read_text(encoding="utf-8-sig"))
                if str(cfg.get("token") or "").strip():
                    return str(cfg["token"]).strip(), str(path)
        except (OSError, ValueError):
            continue
    got, path = _scan_for(_tok_of)
    if got:
        return got[0], path
    tok = (os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or "").strip()
    if tok:
        return tok, "متغيرات البيئة"
    return None


def gh(path: str, token: str, method: str = "GET", body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        API + path, data=data, method=method,
        headers={"Authorization": f"Bearer {token}",
                 "Accept": "application/vnd.github+json",
                 "Content-Type": "application/json",
                 "X-GitHub-Api-Version": "2022-11-28",
                 "User-Agent": "session-saver"})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read().decode("utf-8", "replace") or "{}"
    return json.loads(raw) if raw.strip() else {}


def save_secret(repo: str, name: str, value: str, token: str) -> None:
    """يشفّر القيمة بمفتاح الريبو العام ويكتبها سر — من غير أي طباعة للقيمة."""
    from nacl.public import PublicKey, SealedBox

    pub = gh(f"/repos/{repo}/actions/secrets/public-key", token)
    key_id = pub.get("key_id") or ""
    key_b64 = pub.get("key") or ""
    if not (key_id and key_b64):
        raise RuntimeError("مفتاح الريبو العام مش مقروء")
    sealed = SealedBox(PublicKey(base64.b64decode(key_b64))).encrypt(value.encode("utf-8"))
    gh(f"/repos/{repo}/actions/secrets/{name}", token, "PUT", {
        "encrypted_value": base64.b64encode(sealed).decode(),
        "key_id": key_id,
    })


def check_only(repo: str, secret: str) -> int:
    found = read_api()
    tok = read_token()
    print(f"api_id/api_hash: {'✅ لقيتهم في ' + found[2] if found else '❌ مش لاقيهم'}")
    print(f"توكن جيت هاب: {'✅ لقيتُه في ' + tok[1] if tok else '❌ مش لاقيه'}")
    if not tok:
        print("ابعتلي — مش هطلب منك تكتبه في الشات.")
        return 1
    try:
        pub = gh(f"/repos/{repo}/actions/secrets/public-key", tok[0])
    except urllib.error.HTTPError as e:
        print(f"❌ التوكن مش قادر يقرا أسرار {repo} (HTTP {e.code})")
        return 1
    except Exception as exc:                       # noqa: BLE001
        print(f"❌ مش قادر أوصل لأسرار {repo}: {type(exc).__name__}")
        return 1
    ok = bool(pub.get("key_id"))
    print(f"{'✅' if ok else '❌'} المسار شغال: {repo} · {secret} · مفتاح الريبو "
          f"{'مقروء' if ok else 'مش مقروء'}")
    print("ما اتكتبش أي سر.")
    return 0 if ok else 1


async def login_and_save(repo: str, secret: str, expect: str, phone: str) -> int:
    try:
        from telethon import TelegramClient
        from telethon.sessions import StringSession
    except ImportError:
        print("❌ telethon مش متاح في البايثون ده.")
        print("   جرّب: ~/bot/xvenv/bin/python ~/gs.py --repo ... --secret ...")
        return 1

    found = read_api()
    if not found:
        print("❌ مش لاقي api_id/api_hash في إعدادات البوت على الجهاز.")
        print("شغّل: python3 ~/gs.py --check-only — هيقولك إيه اللي ناقص.")
        return 1
    api_id, api_hash, _src = found
    tok = read_token()
    if not tok:
        print("❌ مش لاقي توكن جيت هاب على الجهاز — مش هطلب منك تكتبه في الشات.")
        return 1
    token = tok[0]

    # التوكن لازم يقدر يكتب أسرار الريبو الهدف — بنتأكد **قبل** أي تسجيل دخول.
    # قبل كده كان بيسجّل الدخول الأول وبعدين يفشل بحفظ غامض (HTTPError)،
    # وده كان بيضيّع جلسة جديدة على الفاضي من غير ما يقول السبب.
    try:
        gh(f"/repos/{repo}/actions/secrets/public-key", token)
    except urllib.error.HTTPError as e:
        print(f"❌ التوكن مش قادر يكتب أسرار {repo} (HTTP {e.code}).")
        print("   لازم توكن من حساب عنده صلاحية على الريبو ده "
              "(h9-bot/tg-copy مفيش فيه غير h9-bot).")
        print("   ما اتعملش أي تسجيل دخول. مفيش أي سر اتكتب.")
        return 1
    except Exception as exc:                       # noqa: BLE001
        print(f"❌ مش قادر أوصل لأسرار {repo}: {type(exc).__name__}")
        print("   ما اتعملش أي تسجيل دخول. مفيش أي سر اتكتب.")
        return 1

    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            await client.start(phone=lambda: phone or DEFAULT_PHONE)
        me = await client.get_me()
        account = str(getattr(me, "id", "") or "")
        print(f"ACCOUNT_ID={account}")            # السطر الوحيد عن الحساب
        if expect and account != expect:
            print(f"⛔ الحساب مش اللي متوقع ({expect}). مفيش حفظ.")
            return 1
        session_str = client.session.save()
        if not session_str or len(session_str) < 50:
            print("❌ الجلسة مش سليمة — مفيش حفظ")
            return 1
        save_secret(repo, secret, session_str, token)
        print(f"✅ الجلسة اتكتبت في Secrets · {repo} · {secret}")
        print("تم الحفظ. مفيش قيمة اتطبعت.")
        return 0
    except urllib.error.HTTPError as exc:
        print(f"❌ فشل الحفظ: HTTP {exc.code} — {repo} · {secret}")
        return 1
    except Exception as exc:                       # noqa: BLE001
        print(f"❌ فشل: {type(exc).__name__}")     # النوع بس — مفيش محتوى
        return 1
    finally:
        try:
            await client.disconnect()              # مش log_out: الخروج بيلغي المفتاح
        except Exception:                          # noqa: BLE001
            pass


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.environ.get("GH_REPO") or TARGET_REPO)
    ap.add_argument("--secret", default=os.environ.get("SECRET_NAME") or TARGET_SECRET)
    ap.add_argument("--expect-id", default=os.environ.get("EXPECT_ID") or EXPECT_ID)
    ap.add_argument("--phone", default=DEFAULT_PHONE)
    ap.add_argument("--check-only", action="store_true",
                    help="يتأكد من المسار من غير تسجيل دخول ومن غير كتابة")
    a = ap.parse_args(argv)
    if a.check_only:
        return check_only(a.repo, a.secret)
    import asyncio
    return asyncio.run(login_and_save(a.repo, a.secret, a.expect_id, a.phone))


if __name__ == "__main__":
    sys.exit(main())
