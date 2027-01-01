#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""يعرض إعدادات rclone على الجهاز — من غير ما يطبع أي توكن.

    curl -fsSL https://raw.githubusercontent.com/helhariry3-bot/screen/main/driveinfo.py -o ~/driveinfo.py
    python3 ~/driveinfo.py

بيطبع لكل remote: الاسم · النوع · scope · root_folder_id · team_drive ·
والإيميل لو ظاهر في `id_token` · انتهاء التوكن · فيه refresh_token ولا لأ.
**مش بيطبع access_token ولا refresh_token ولا client_secret.**
"""
from __future__ import annotations

import base64
import configparser
import json
import os
import sys
from pathlib import Path

HOME = Path(os.path.expanduser("~"))
CANDIDATES = (
    HOME / ".config" / "rclone" / "rclone.conf",
    HOME / ".rclone.conf",
    HOME / "bot" / "rclone.conf",
    HOME / "bot" / "state" / "rclone.conf",
    HOME / "telegram-image-bot" / "rclone.conf",
    HOME / "telegram-image-bot" / "state" / "rclone.conf",
    Path("/storage/emulated/0/telegram-image-bot/rclone.conf"),
)
SHOW_KEYS = ("type", "scope", "root_folder_id", "team_drive", "drive_id", "client_id", "config_type")


def jwt_payload(tok: str) -> dict:
    try:
        part = tok.split(".")[1]
        part += "=" * (-len(part) % 4)
        return json.loads(base64.urlsafe_b64decode(part).decode("utf-8", "replace"))
    except Exception:                                   # noqa: BLE001
        return {}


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
    payload = jwt_payload(tok.get("id_token") or "")
    if payload:
        for k in ("email", "email_verified", "sub", "name", "hd"):
            if payload.get(k) not in (None, ""):
                print(f"   id_token.{k}: {payload[k]}")


def main() -> int:
    conf = next((p for p in CANDIDATES if p.is_file()), None)
    if conf is None:
        print("❌ مش لاقي rclone.conf في المسارات المعروفة:")
        for p in CANDIDATES:
            print(f"   - {p}")
        print("   لو البوت بيستخدم مسار تاني، شغّل: python3 ~/driveinfo.py <المسار>")
        if len(sys.argv) > 1:
            conf = Path(sys.argv[1])
        else:
            return 1
    print(f"ملف الإعدادات: {conf}")
    cp = configparser.ConfigParser()
    cp.read(str(conf), encoding="utf-8")
    if not cp.sections():
        print("❌ الملف فاضي أو مش صالح.")
        return 1
    for name in cp.sections():
        sec = cp[name]
        print(f"\n== remote: {name}")
        for k in SHOW_KEYS:
            v = sec.get(k)
            if v not in (None, ""):
                if k == "client_id" and len(v) > 12:
                    v = v[:6] + "…" + v[-4:]
                print(f"   {k}: {v}")
        tok = sec.get("token")
        if tok:
            describe_token(tok)
        else:
            print("   token: مفيش")
    print("\nمفيش أي قيمة سرية اتطبعت.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
