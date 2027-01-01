#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""تسجيل دخول جديد للبوت على الموبايل + كتابة الجلسة في ملفه — أمر واحد.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/relogin.py -o ~/relogin.py
    python3 ~/relogin.py

- بيقرا `api_id`/`api_hash` من إعدادات البوت على الجهاز (مش بيسأل عليهم).
- بيسأل: رقم تليجرام، الكود اللي وصلك، وباسورد التحقق بخطوتين لو الحساب فيه.
- **بيطبع اسم الحساب اللي دخل قبل أي كتابة**، ويسألك تتأكد.
- لو الحساب مش المتوقع (الرئيسي · 7905295132) بيحذّرك — ويكمّل بس لو أنت أكدت.
- بياخد نسخة احتياطية من كل ملف جلسة (.bak-التاريخ) وبعدين يكتب الجلسة الجديدة.
- **مش بيطبع الجلسة نفسها** — بيطبع المسارات ورقم الحساب بس.
- آمن لو اتشغّل أكتر من مرة.
"""
from __future__ import annotations

import asyncio
import getpass
import json
import os
import sys
import time
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
DEFAULT_PHONE = "+201117778474"   # الحساب الرئيسي — البوت على الموبايل شغّال بيه
EXPECT_ID = "7905295132"          # نفس المفتاح بيتجدد، مش الحساب بيتغير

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
SCAN_DIRS = (HOME / "bot", HOME / "telegram-image-bot")
SCAN_DEPTH = 3
ID_KEYS = ("api_id", "apiId", "api-id", "API_ID")
HASH_KEYS = ("api_hash", "apiHash", "api-hash", "API_HASH")
SESSION_KEYS = ("session", "string_session", "stringSession", "session_string", "ss", "session_str")


def _pick(cfg: dict):
    api_id = api_hash = ""
    for k in ID_KEYS:
        v = cfg.get(k)
        if v not in (None, ""):
            api_id = str(v).strip()
            break
    for k in HASH_KEYS:
        v = cfg.get(k)
        if v not in (None, ""):
            api_hash = str(v).strip()
            break
    if api_id.isdigit() and len(api_hash) >= 20:
        return int(api_id), api_hash
    return None


def _read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8-sig")) or {}
    except (OSError, ValueError):
        return None


def read_api():
    for path in CANDIDATES:
        if path.is_file():
            cfg = _read_json(path)
            if cfg:
                got = _pick(cfg)
                if got:
                    return got[0], got[1], str(path)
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
                cfg = _read_json(path)
                if cfg:
                    got = _pick(cfg)
                    if got:
                        return got[0], got[1], str(path)
        except OSError:
            continue
    env_id = (os.environ.get("TG_API_ID") or "").strip()
    env_hash = (os.environ.get("TG_API_HASH") or "").strip()
    if env_id.isdigit() and len(env_hash) >= 20:
        return int(env_id), env_hash, "متغيرات البيئة"
    return None


def _looks_like_session(v) -> bool:
    return isinstance(v, str) and len(v) >= 200 and v[:1] == "1"


def find_session_files():
    """كل ملف إعدادات فيه api_id/api_hash — وده اللي البوت بيقرا منه."""
    found = []
    for path in CANDIDATES:
        if path.is_file():
            cfg = _read_json(path)
            if cfg and _pick(cfg):
                found.append((path, cfg))
    for base in SCAN_DIRS:
        try:
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*.json")):
                if any(p.startswith(".git") for p in path.parts):
                    continue
                if any(path == f[0] for f in found):
                    continue
                cfg = _read_json(path)
                if cfg and _pick(cfg):
                    found.append((path, cfg))
        except OSError:
            continue
    return found


def session_key_of(cfg: dict) -> str:
    for k in SESSION_KEYS:
        if _looks_like_session(cfg.get(k)):
            return k
    return "session"


def write_session(files, session_str: str) -> int:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    ok = 0
    for path, cfg in files:
        key = session_key_of(cfg)
        try:
            backup = path.with_suffix(path.suffix + f".bak-{stamp}")
            backup.write_bytes(path.read_bytes())
            cfg[key] = session_str
            path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"  ✅ {path}  (مفتاح: {key}) · نسخة احتياطية: {backup.name}")
            ok += 1
        except OSError as exc:
            print(f"  ❌ {path}: {type(exc).__name__}")
    return ok


def _describe(me) -> str:
    name = " ".join(x for x in (getattr(me, "first_name", "") or "",
                                getattr(me, "last_name", "") or "") if x)
    user = getattr(me, "username", "") or ""
    return f"{getattr(me, 'id', '')} · {name or 'بدون اسم'}" + (f" · @{user}" if user else "")


async def run() -> int:
    from telethon import TelegramClient
    from telethon.sessions import StringSession

    api = read_api()
    if not api:
        print("❌ مش لاقي api_id/api_hash في إعدادات البوت على الجهاز.")
        return 1
    api_id, api_hash, src = api
    print(f"api_id/api_hash: ✅ من {src}")

    files = find_session_files()
    if not files:
        print("❌ مش لاقي ملف إعدادات البوت — مش هكتب في أي حاجة.")
        return 1
    print("ملفات الجلسة اللي هلاقيها:")
    for path, cfg in files:
        print(f"  - {path}  (مفتاح الجلسة: {session_key_of(cfg)})")

    ans = input("نكتب الجلسة الجديدة في الملفات دي؟ اكتب yes للمتابعة: ").strip().lower()
    if ans != "yes":
        print("اتلغى — مفيش أي حاجة اتغيرت.")
        return 0

    print(f"الحساب المتوقع: الرئيسي — {DEFAULT_PHONE}  (id {EXPECT_ID})")
    phone = (input(f"رقم تليجرام [افتراضي {DEFAULT_PHONE}]: ").strip() or DEFAULT_PHONE)
    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            sent = await client.send_code_request(phone)
            code = input("الكود اللي وصلك على تليجرام: ").strip()
            try:
                await client.sign_in(phone=phone, code=code, phone_code_hash=sent.phone_code_hash)
            except Exception as exc:                      # noqa: BLE001
                if type(exc).__name__ == "SessionPasswordNeededError":
                    pw = getpass.getpass("باسورد التحقق بخطوتين: ")
                    await client.sign_in(password=pw)
                else:
                    raise
        me = await client.get_me()
        account = str(getattr(me, "id", "") or "")
        print(f"ACCOUNT_ID={account}")
        print(f"دخلت بحساب: {_describe(me)}")
        if EXPECT_ID and account != EXPECT_ID:
            print(f"⚠️  ده مش الحساب المتوقع ({EXPECT_ID}).")
            print("   لو البوت بيشتغل بالحساب ده فعلًا اكتب yes، غير كده اكتب n.")
            if input("أكمل بالحساب ده؟ ").strip().lower() != "yes":
                print("اتلغى — مفيش أي كتابة.")
                return 0
        session_str = client.session.save()
        if not session_str or len(session_str) < 50:
            print("❌ الجلسة مش سليمة — مفيش كتابة")
            return 1
        n = write_session(files, session_str)
        print(f"✅ اتكتبت في {n} ملف. مفيش قيمة اتطبعت.")
        print("اقفل البوت وافتحه تاني عشان يقرا الجلسة الجديدة.")
        return 0 if n else 1
    except Exception as exc:                              # noqa: BLE001
        print(f"❌ فشل: {type(exc).__name__}")            # النوع بس — مفيش محتوى
        return 1
    finally:
        try:
            await client.disconnect()                     # مش log_out: الخروج بيلغي المفتاح
        except Exception:                                 # noqa: BLE001
            pass


def main() -> int:
    return asyncio.run(run())


if __name__ == "__main__":
    sys.exit(main())
