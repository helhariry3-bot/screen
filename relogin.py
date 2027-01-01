#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""تسجيل دخول جديد للبوت على الموبايل + كتابة الجلسة في ملفه — أمر واحد.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/relogin.py -o ~/relogin.py
    python3 ~/relogin.py

- بيقرا `api_id`/`api_hash` من إعدادات البوت على الجهاز (مش بيسأل عليهم).
- **بيستحمل أي شكل ملف**: كائن (dict) · قائمة (list) جواها كائن · `null` · ملف مش JSON.
  أي ملف غريب بيتخطاه ويقول اسمه، ومش بيقع.
- بيسأل: رقم تليجرام، الكود اللي وصلك، وباسورد التحقق بخطوتين لو الحساب فيه.
- **بيطبع اسم الحساب اللي دخل قبل أي كتابة**، ويسألك تتأكد.
- لو الحساب مش المتوقع (الرئيسي · 7905295132) بيحذّرك — ويكمّل بس لو أنت أكدت.
- بياخد نسخة احتياطية من كل ملف جلسة (.bak-التاريخ) وبعدين يكتب الجلسة الجديدة.
- **مش بيطبع الجلسة نفسها** — بيطبع المسارات ورقم الحساب بس.
- آمن لو اتشغّل أكتر من مرة.
"""
from __future__ import annotations

import argparse
import asyncio
import getpass
import json
import os
import re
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



AR_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def normalize_phone(raw) -> str:
    """ينضّف الرقم: مسافات/شرطات/أقواس/نقط · 00 → + · أرقام عربية → إنجليزية."""
    s = str(raw or "").translate(AR_DIGITS)
    s = re.sub(r"[\s\-()._/]", "", s)
    if s.startswith("00"):
        s = "+" + s[2:]
    body = "".join(ch for ch in s if ch.isdigit())
    # رقم محلي مصري من غير كود الدولة: 11 رقم بيبدأ بـ0 → +20
    if not s.startswith("+") and len(body) == 11 and body.startswith("0"):
        return "+20" + body[1:]
    return ("+" + body) if body else ""


def phone_digits(num: str) -> str:
    """الشكل اللي تليجرام بيشوفه: أرقام بس من غير +."""
    return "".join(ch for ch in str(num or "") if ch.isdigit())


def _dicts_in(cfg):
    """كل الكائنات اللي جوّه الملف — سواء الملف نفسه كائن أو قائمة كائنات."""
    if isinstance(cfg, dict):
        yield cfg
    elif isinstance(cfg, list):
        for it in cfg:
            if isinstance(it, dict):
                yield it


def _pick(cfg):
    """(api_id, api_hash) من أي شكل — أو None."""
    for d in _dicts_in(cfg):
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


def _load(path: Path):
    """(kind, data) — kind: dict / list / null / مش-JSON / مش-مقروء."""
    try:
        raw = path.read_text(encoding="utf-8-sig")
    except OSError:
        return "مش-مقروء", None
    try:
        data = json.loads(raw)
    except ValueError:
        return "مش-JSON", None
    if data is None:
        return "null", None
    if isinstance(data, dict):
        return "dict", data
    if isinstance(data, list):
        return "list", data
    return "شكل-تاني", data


def _entry_of(path: Path):
    """(path, kind, root, idx) — idx = مكان الكائن جوه القائمة، أو None."""
    kind, data = _load(path)
    if kind in ("dict", "list"):
        if _pick(data):
            if kind == "dict":
                return (path, kind, data, None)
            for i, it in enumerate(data):
                if isinstance(it, dict) and _pick(it):
                    return (path, kind, data, i)
    return None


def read_api():
    for path in CANDIDATES:
        if path.is_file():
            kind, data = _load(path)
            if kind in ("dict", "list"):
                got = _pick(data)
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
                kind, data = _load(path)
                if kind in ("dict", "list"):
                    got = _pick(data)
                    if got:
                        return got[0], got[1], str(path)
        except OSError:
            continue
    env_id = (os.environ.get("TG_API_ID") or "").strip()
    env_hash = (os.environ.get("TG_API_HASH") or "").strip()
    if env_id.isdigit() and len(env_hash) >= 20:
        return int(env_id), env_hash, "متغيرات البيئة"
    return None



def read_api_loose():
    """زي read_api بس من غير شرط الطول — عشان --diagnose يقدر يقول الطول غلط."""
    paths = [p for p in CANDIDATES if p.is_file()]
    for base in SCAN_DIRS:
        try:
            if base.is_dir():
                for path in sorted(base.rglob("*.json")):
                    if not any(x.startswith(".git") for x in path.parts):
                        paths.append(path)
        except OSError:
            continue
    for path in paths:
        kind, data = _load(path)
        if kind not in ("dict", "list"):
            continue
        for d in _dicts_in(data):
            aid = ""
            for k in ID_KEYS:
                v = d.get(k)
                if v not in (None, ""):
                    aid = str(v).strip()
                    break
            ah = ""
            for k in HASH_KEYS:
                v = d.get(k)
                if v not in (None, ""):
                    ah = str(v).strip()
                    break
            if aid or ah:
                return aid, ah, str(path)
    return None


def _looks_like_session(v) -> bool:
    return isinstance(v, str) and len(v) >= 200 and v[:1] == "1"


def session_key_of(cfg: dict) -> str:
    if not isinstance(cfg, dict):
        return "session"
    for k in SESSION_KEYS:
        if _looks_like_session(cfg.get(k)):
            return k
    return "session"


def scan_files():
    """كل ملفات JSON تحت مجلدات البوت — (المسار، النوع، فيه api؟، مفتاح الجلسة؟، صالح للكتابة؟)."""
    seen, rows = set(), []
    paths = [p for p in CANDIDATES if p.is_file()]
    for base in SCAN_DIRS:
        try:
            if base.is_dir():
                for path in sorted(base.rglob("*.json")):
                    if any(p.startswith(".git") for p in path.parts):
                        continue
                    paths.append(path)
        except OSError:
            continue
    for path in paths:
        try:
            key = str(path.resolve())
        except OSError:
            key = str(path)
        if key in seen:
            continue
        seen.add(key)
        kind, data = _load(path)
        has_api = bool(_pick(data)) if kind in ("dict", "list") else False
        entry = _entry_of(path)
        sess_key = ""
        if entry:
            inner = entry[2] if entry[3] is None else entry[2][entry[3]]
            sess_key = session_key_of(inner) if any(_looks_like_session(inner.get(k)) for k in SESSION_KEYS) else ""
        rows.append({"path": path, "kind": kind, "api": has_api,
                     "session_key": sess_key, "writable": bool(entry)})
    return rows


def print_table(rows) -> None:
    print(f"{'الملف':52s} {'النوع':10s} {'api؟':6s} {'جلسة؟':8s} {'هكتب؟':6s}")
    print("-" * 88)
    for r in rows:
        print(f"{str(r['path'])[-52:]:52s} {r['kind']:10s} "
              f"{('نعم' if r['api'] else 'لأ'):6s} {(r['session_key'] or 'لأ'):8s} "
              f"{('نعم' if r['writable'] else 'لأ'):6s}")


def write_session(entries, session_str: str) -> int:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    ok = 0
    for path, kind, root, idx in entries:
        inner = root if idx is None else root[idx]
        key = session_key_of(inner)
        try:
            backup = path.with_suffix(path.suffix + f".bak-{stamp}")
            backup.write_bytes(path.read_bytes())
            inner[key] = session_str
            if idx is not None:
                root[idx] = inner
            path.write_text(json.dumps(root, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"  ✅ {path}  (مفتاح: {key}) · نسخة احتياطية: {backup.name}")
            ok += 1
        except (OSError, TypeError, IndexError) as exc:
            print(f"  ❌ {path}: {type(exc).__name__}")
    return ok


def _describe(me) -> str:
    name = " ".join(x for x in (getattr(me, "first_name", "") or "",
                                getattr(me, "last_name", "") or "") if x)
    user = getattr(me, "username", "") or ""
    return f"{getattr(me, 'id', '')} · {name or 'بدون اسم'}" + (f" · @{user}" if user else "")



async def diagnose() -> int:
    """يفحص الـapi_id/api_hash ضد سيرفرات تليجرام — من غير إرسال كود ومن غير أي كتابة."""
    api = read_api_loose()
    if not api:
        print("❌ مش لاقي api_id/api_hash خالص في إعدادات البوت.")
        return 1
    api_id, api_hash, src = api
    print(f"المصدر: {src}")
    print(f"api_id: {api_id}")
    print(f"api_hash: طول {len(api_hash)} · {api_hash[:4]}…{api_hash[-4:]}")
    if len(api_hash) != 32:
        print(f"⚠️  طول api_hash {len(api_hash)} — المفروض 32. ده سبب كفاية للفشل.")
    try:
        from telethon import TelegramClient
        from telethon.sessions import StringSession
        from telethon.tl import functions
    except ImportError:
        print("❌ telethon مش متاح في البايثون ده. جرّب: ~/bot/xvenv/bin/python ~/relogin.py --diagnose")
        return 1
    client = TelegramClient(StringSession(), api_id, api_hash)
    try:
        await client.connect()
    except Exception as exc:                              # noqa: BLE001
        print(f"❌ الاتصال فشل: {type(exc).__name__}")
        print(f"   النص: {str(exc)[:200]}")
        return 1
    verdict = None
    try:
        cfg = await client(functions.help.GetConfigRequest())
        print("help.GetConfig: ✅ اتنفّذ.")
        print(f"   DC: {getattr(client.session, 'dc_id', '؟')} · "
              f"layer: {getattr(cfg, 'this_layer', '؟')}")
        print("   ⚠️ بس ده **مش دليل** على صحة المفاتيح — بيعدّي حتى بمفاتيح وهمية.")
    except Exception as exc:                              # noqa: BLE001
        print(f"help.GetConfig: ❌ {type(exc).__name__}: {str(exc)[:160]}")

    # الفحص الحقيقي: طلب كود على رقم غير صالح عن قصد — مش بيوصل كود لحد
    probe_phone = "+999999999999"
    print(f"فحص المفاتيح: طلب كود على رقم غير صالح ({probe_phone}) — مش بيتبعت كود لأي حد")
    try:
        from telethon.tl import types as _types
        await client(functions.auth.SendCodeRequest(
            phone_number=probe_phone, api_id=int(api_id), api_hash=api_hash,
            settings=_types.CodeSettings()))
        print("   ⚠️ تليجرام قبل الطلب من غير اعتراض — يعني الـapi pair سليم.")
        verdict = True
    except Exception as exc:                              # noqa: BLE001
        name = type(exc).__name__
        print(f"   الرد: {name}: {str(exc)[:160]}")
        if name in ("ApiIdInvalidError", "ApiIdPublishedFloodError"):
            print("   ❌ ⇒ المشكلة في الـapi_id/api_hash نفسهم.")
            verdict = False
        else:
            print("   ✅ ⇒ الـapi pair سليم (تليجرام راح يفحص الرقم) — المشكلة في الرقم/الحساب.")
            verdict = True
    try:
        await client.disconnect()
    except Exception:                                     # noqa: BLE001
        pass
    return 0 if verdict else 1


async def qr_login_flow(entries) -> int:
    """دخول بلينك QR — مناسب لو الكود مش واصل."""
    try:
        from telethon import TelegramClient
        from telethon.sessions import StringSession
    except ImportError:
        print("❌ telethon مش متاح. جرّب: ~/bot/xvenv/bin/python ~/relogin.py --qr")
        return 1
    api = read_api()
    if not api:
        print("❌ مش لاقي api_id/api_hash في إعدادات البوت.")
        return 1
    api_id, api_hash, _src = api
    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        while not await client.is_user_authorized():
            qr = await client.qr_login()
            print("افتح تليجرام ← Settings ← Devices ← Link Desktop Device")
            print("أو انسخ اللينك ده وابعته لنفسك في Saved Messages ودوس عليه:")
            print(qr.url, flush=True)
            try:
                await qr.wait(120)
            except asyncio.TimeoutError:
                print("اللينك انتهى — بجدد…")
                continue
        me = await client.get_me()
        account = str(getattr(me, "id", "") or "")
        print(f"ACCOUNT_ID={account}")
        print(f"دخلت بحساب: {_describe(me)}")
        print(f"رقم الحساب عند تليجرام: {phone_digits(getattr(me, 'phone', '') or '') or 'مش راجع'}")
        if EXPECT_ID and account != EXPECT_ID:
            print(f"⚠️  ده مش الحساب المتوقع ({EXPECT_ID}).")
            if input("أكمل بالحساب ده؟ ").strip().lower() != "yes":
                print("اتلغى — مفيش أي كتابة.")
                return 0
        session_str = client.session.save()
        if not session_str or len(session_str) < 50:
            print("❌ الجلسة مش سليمة — مفيش كتابة")
            return 1
        n = write_session(entries, session_str)
        print(f"✅ اتكتبت في {n} ملف. مفيش قيمة اتطبعت.")
        return 0 if n else 1
    except Exception as exc:                              # noqa: BLE001
        print(f"❌ فشل: {type(exc).__name__}")
        return 1
    finally:
        try:
            await client.disconnect()
        except Exception:                                 # noqa: BLE001
            pass


async def run() -> int:
    try:
        from telethon import TelegramClient
        from telethon.sessions import StringSession
    except ImportError:
        print("❌ telethon مش متاح في البايثون ده.")
        print("   جرّب: ~/bot/xvenv/bin/python ~/relogin.py")
        return 1

    api = read_api()
    if not api:
        print("❌ مش لاقي api_id/api_hash في إعدادات البوت على الجهاز.")
        print("   الملفات اللي شفتها تحت — لو واحد فيهم فيه البيانات قوللي اسمه:")
        print_table(scan_files())
        return 1
    api_id, api_hash, src = api
    print(f"api_id/api_hash: ✅ من {src}")

    rows = scan_files()
    print_table(rows)
    entries = [_entry_of(r["path"]) for r in rows if r["writable"]]
    entries = [e for e in entries if e]
    if not entries:
        print("❌ مفيش ملف إعدادات صالح للكتابة — مش هكتب في أي حاجة.")
        return 1
    print(f"\nهكتب في {len(entries)} ملف.")

    ans = input("أكمل؟ اكتب yes للمتابعة: ").strip().lower()
    if ans != "yes":
        print("اتلغى — مفيش أي حاجة اتغيرت.")
        return 0

    print(f"الحساب المتوقع: الرئيسي — {DEFAULT_PHONE}  (id {EXPECT_ID})")
    raw = (input(f"رقم تليجرام [افتراضي {DEFAULT_PHONE}]: ").strip() or DEFAULT_PHONE)
    phone = normalize_phone(raw)
    if not phone or len(phone_digits(phone)) < 8:
        print(f"❌ الرقم مش صالح: {raw!r}")
        return 1
    print(f"هبعت الكود على: {phone_digits(phone)}")
    client = TelegramClient(StringSession(), api_id, api_hash)
    await client.connect()
    try:
        tries = 0
        while not await client.is_user_authorized():
            tries += 1
            try:
                sent = await client.send_code_request(phone)
            except Exception as exc:                      # noqa: BLE001
                name = type(exc).__name__
                if name == "PhoneNumberInvalidError":
                    print(f"❌ تليجرام رفض الرقم ده ({phone_digits(phone)}).")
                    print("   اتأكد من الرقم المسجّل على الحساب في Settings ← Edit Profile في تليجرام.")
                elif name == "FloodWaitError":
                    print(f"❌ تليجرام طالب استنى {getattr(exc, 'seconds', '؟')} ثانية قبل محاولة تانية.")
                    return 1
                else:
                    print(f"❌ مش قادر أبعت الكود: {name}")
                if tries >= 3:
                    print("مفيش كتابة — الملفات زي ما هي.")
                    return 1
                again = input("اكتب رقم تاني (أو Enter للخروج): ").strip()
                if not again:
                    print("مفيش كتابة — الملفات زي ما هي.")
                    return 1
                phone = normalize_phone(again)
                print(f"هبعت الكود على: {phone_digits(phone)}")
                continue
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
        print(f"رقم الحساب عند تليجرام: {phone_digits(getattr(me, 'phone', '') or '') or 'مش راجع'}")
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
        n = write_session(entries, session_str)
        print(f"✅ اتكتبت في {n} ملف. مفيش قيمة اتطبع��.")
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
    ap = argparse.ArgumentParser(description="تسجيل دخول جديد للبوت على الموبايل")
    ap.add_argument("--diagnose", action="store_true", help="افحص api_id/api_hash من غير كود ومن غير كتابة")
    ap.add_argument("--qr", action="store_true", help="دخول بلينك QR بدل الكود")
    a = ap.parse_args()
    if a.diagnose:
        return asyncio.run(diagnose())
    if a.qr:
        rows = scan_files()
        print_table(rows)
        ents = [e for e in (_entry_of(r["path"]) for r in rows if r["writable"]) if e]
        if not ents:
            print("❌ مفيش ملف إعدادات صالح للكتابة.")
            return 1
        return asyncio.run(qr_login_flow(ents))
    return asyncio.run(run())


if __name__ == "__main__":
    sys.exit(main())
