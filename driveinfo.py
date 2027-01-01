#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""يعرض إعدادات rclone على الجهاز — من غير ما يطبع أي توكن.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/driveinfo.py -o ~/driveinfo.py
    python3 ~/driveinfo.py

لكل remote: الاسم · النوع · scope · root_folder_id · team_drive · انتهاء التوكن ·
فيه refresh_token ولا لأ · **الإيميل** لو ظاهر في `id_token` أو في التوكن نفسه ·
وكمان أي مسار مكتوب في إعدادات البوت بشكل `<remote>:...`.

**مش بيطبع أي توكن.** `client_id`/`client_secret` بيتقصّروا لآخر ٤ حروف.
لو الإيميل مش موجود بيقول «مش موجود» — مش بيخمّن.
"""
from __future__ import annotations

import base64
import configparser
import json
import os
import re
import sys
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
CONF_CANDIDATES = (
    HOME / ".config" / "rclone" / "rclone.conf",
    HOME / ".rclone.conf",
    HOME / "bot" / "rclone.conf",
    HOME / "bot" / "state" / "rclone.conf",
    HOME / "telegram-image-bot" / "rclone.conf",
    HOME / "telegram-image-bot" / "state" / "rclone.conf",
    Path("/storage/emulated/0/telegram-image-bot/rclone.conf"),
)
BOT_DIRS = (HOME / "bot", HOME / "telegram-image-bot")
SHOW_KEYS = ("type", "scope", "root_folder_id", "team_drive", "drive_id", "config_type", "chunk_size")
SECRET_KEYS = ("client_secret", "client_id", "token", "access_token", "refresh_token")


def _tail(v: str) -> str:
    v = str(v or "")
    return f"…{v[-4:]}" if len(v) > 4 else "(قصير)"


def jwt_payload(tok: str) -> dict:
    try:
        part = str(tok or "").split(".")[1]
        part += "=" * (-len(part) % 4)
        return json.loads(base64.urlsafe_b64decode(part).decode("utf-8", "replace"))
    except Exception:                                   # noqa: BLE001
        return {}


def token_email(raw: str) -> tuple:
    """(الإيميل، مصدره) — أو (None, '') لو مش موجود."""
    try:
        tok = json.loads(raw)
    except ValueError:
        return None, ""
    if not isinstance(tok, dict):
        return None, ""
    for k in ("email", "user", "account"):
        v = tok.get(k)
        if isinstance(v, str) and "@" in v:
            return v, f"token.{k}"
    payload = jwt_payload(tok.get("id_token") or "")
    for k in ("email", "preferred_username", "upn"):
        v = payload.get(k)
        if isinstance(v, str) and "@" in v:
            return v, f"id_token.{k}"
    return None, ""


def describe_token(raw: str) -> None:
    try:
        tok = json.loads(raw)
    except ValueError:
        print("   token: مش JSON — مش قادر أقراه")
        return
    if not isinstance(tok, dict):
        print("   token: شكل غريب — مش قادر أقراه")
        return
    print(f"   token.expiry: {tok.get('expiry') or 'مفيش'}")
    print(f"   refresh_token: {'موجود' if tok.get('refresh_token') else 'مفيش'}")
    print(f"   access_token: {'موجود' if tok.get('access_token') else 'مفيش'}")
    print(f"   token_type: {tok.get('token_type') or 'مفيش'}")
    email, src = token_email(raw)
    if email:
        print(f"   الإيميل: {email}  (من {src})")
    else:
        print("   الإيميل: مش موجود في التوكن")


def bot_paths(remotes) -> dict:
    """أي قيمة في إعدادات البوت شكلها `<remote>:...` — المسار الفعلي."""
    out = {}
    for base in BOT_DIRS:
        try:
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*.json")):
                if any(p.startswith(".git") for p in path.parts):
                    continue
                try:
                    txt = path.read_text(encoding="utf-8-sig")
                except OSError:
                    continue
                for m in re.finditer(r'"[^"]{0,40}"\s*:\s*"([^"]{0,200})"', txt):
                    val = m.group(1)
                    if ":" not in val:
                        continue
                    head = val.split(":", 1)[0]
                    if head in remotes and len(val) > len(head) + 1:
                        out.setdefault(val, str(path))
        except OSError:
            continue
    return out


def main() -> int:
    conf = next((p for p in CONF_CANDIDATES if p.is_file()), None)
    if conf is None and len(sys.argv) > 1:
        conf = Path(sys.argv[1])
    if conf is None or not Path(conf).is_file():
        print("❌ مش لاقي rclone.conf في المسارات المعروفة:")
        for p in CONF_CANDIDATES:
            print(f"   - {p}")
        print("   لو البوت بيستخدم مسار تاني: python3 ~/driveinfo.py <المسار>")
        return 1
    print(f"ملف الإعدادات: {conf}")
    cp = configparser.ConfigParser()
    try:
        cp.read(str(conf), encoding="utf-8")
    except configparser.Error as exc:
        print(f"❌ الملف مش صالح: {type(exc).__name__}")
        return 1
    if not cp.sections():
        print("❌ الملف فاضي أو مش صالح.")
        return 1

    remotes = list(cp.sections())
    google, other = [], []
    for name in remotes:
        sec = cp[name]
        print(f"\n== remote: {name}")
        t = (sec.get("type") or "").strip()
        if not t:
            print("   ⚠️ القسم ناقص — مفيش فيه `type`.")
        for k in SHOW_KEYS:
            v = sec.get(k)
            if v not in (None, ""):
                print(f"   {k}: {v}")
        for k in ("client_id", "client_secret"):
            v = sec.get(k)
            if v:
                print(f"   {k}: {_tail(v)}")
        tok = sec.get("token")
        if tok:
            describe_token(tok)
        else:
            print("   token: مفيش")
        (google if t == "drive" else other).append(name)

    paths = bot_paths(remotes)
    if paths:
        print("\n== المسارات المكتوبة في إعدادات البوت")
        for val, where in sorted(paths.items()):
            print(f"   {val}   (من {where})")
    else:
        print("\n== المسارات المكتوبة في إعدادات البوت: مفيش ولا مسار `<remote>:...` في JSON")

    print(f"\nremotes جوجل (type=drive): {', '.join(google) if google else 'مفيش'}")
    print(f"remotes تانية: {', '.join(other) if other else 'مفيش'}")
    print("\nمفيش أي توكن اتطبع.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
