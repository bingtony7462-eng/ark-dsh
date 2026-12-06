#!/usr/bin/env python3
"""
ark-dsh P3 可行性探測：直接載入 MaaCore（只讀，不點擊、不戰鬥、不消費）

用途：確認「獨立 Python 橋接程式」這條路在你的電腦上走得通。
只做五件事：
  1. 找到 maa-cli 已安裝的 MaaCore 與資源（maa dir library / resource / hot-update / cache / config）
  2. 載入 MaaCore，讀版本號，與 `maa version core` 比對
  3. 依 maa-cli 的順序載入資源（基礎 → 熱更新 → 使用者 → global/<server>）
  4. 透過 ADB 連線（不呼叫 AsstStart，不加任何任務）
  5. 截一張圖存成 PNG，檢查是否全黑

它不會：點擊、滑動、開始任務、碰任何遊戲資源。
若偵測到 maa-cli 正在執行（避免兩邊搶同一台模擬器），直接退出。

用法（Windows PowerShell，MuMu）：
  python scripts\\probe-maacore.py --adb-serial 127.0.0.1:16384
maa-cli 與 adb 不在 PATH 時會自動找：winget 的 maa-cli.exe、MuMu 的 nx_main\\adb.exe 或 shell\\adb.exe、
Android SDK。自動找不到再手動指定：
  python scripts\\probe-maacore.py --maa "<maa-cli.exe 完整路徑>" --adb-path "C:\\Program Files\\Netease\\MuMuPlayer\\nx_main\\adb.exe"

報告：<資料目錄>/acceptance/probe-maacore-<時間>.json 與同名 .png、.jsonl（回調訊息）
  Windows：%APPDATA%\\ark-dsh    macOS：~/Library/Application Support/ark-dsh

授權說明：本檔案是 ark-dsh（MIT）自己的程式碼，只依照 MaaCore 公開的 C 介面
（include/AsstCaller.h）呼叫；沒有複製 MAA（AGPL-3.0）的 asst.py。
"""
import argparse
import ctypes
import datetime as _dt
import json
import os
import pathlib
import platform
import shutil
import struct
import subprocess
import sys
import time

# --- MaaCore C 介面常數（AsstCaller.h / AsstTypes.h / callback-schema.md）---
ASST_MSG_NAMES = {
    0: "InternalError", 1: "InitFailed", 2: "ConnectionInfo", 3: "AllTasksCompleted",
    4: "AsyncCallInfo", 5: "Destroyed",
    10000: "TaskChainError", 10001: "TaskChainStart", 10002: "TaskChainCompleted",
    10003: "TaskChainExtraInfo", 10004: "TaskChainStopped",
    20000: "SubTaskError", 20001: "SubTaskStart", 20002: "SubTaskCompleted",
    20003: "SubTaskExtraInfo", 20004: "SubTaskStopped", 30000: "ReportRequest",
}
INSTANCE_OPTION_TOUCH_MODE = 2
INSTANCE_OPTION_KILL_ADB_ON_EXIT = 5
INVALID_ID = 0
SERVER_TO_GLOBAL = {"tw": "txwy", "global": "YoStarEN", "jp": "YoStarJP", "kr": "YoStarKR", "cn": None}

SYSTEM = platform.system().lower()
LIB_NAME = {"windows": "MaaCore.dll", "darwin": "libMaaCore.dylib", "linux": "libMaaCore.so"}.get(SYSTEM)


def default_data_dir() -> pathlib.Path:
    if SYSTEM == "windows":
        return pathlib.Path(os.environ.get("APPDATA", pathlib.Path.home() / "AppData" / "Roaming")) / "ark-dsh"
    if SYSTEM == "darwin":
        return pathlib.Path.home() / "Library" / "Application Support" / "ark-dsh"
    return pathlib.Path(os.environ.get("XDG_DATA_HOME", pathlib.Path.home() / ".local" / "share")) / "ark-dsh"


def _existing(paths):
    out = []
    for p in paths:
        p = str(p)
        if p not in out and os.path.isfile(p):
            out.append(p)
    return out


def maa_candidates():
    """與 src/ark-maa/index.ts extraMaaCandidates 相同的位置：PATH → winget Links/Packages → cargo / Homebrew。"""
    out = [w for w in (shutil.which("maa"), shutil.which("maa-cli")) if w]
    home = pathlib.Path.home()
    if SYSTEM == "windows":
        local = pathlib.Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
        extra = [local / "Microsoft" / "WinGet" / "Links" / "maa-cli.exe"]
        pkgs = local / "Microsoft" / "WinGet" / "Packages"
        if pkgs.is_dir():
            extra += [d / "maa-cli.exe" for d in sorted(pkgs.iterdir()) if d.name.startswith("MaaAssistantArknights.maa-cli")]
        extra.append(home / ".cargo" / "bin" / "maa.exe")
    elif SYSTEM == "darwin":
        extra = ["/opt/homebrew/bin/maa", "/usr/local/bin/maa", home / ".cargo" / "bin" / "maa"]
    else:
        extra = [home / ".cargo" / "bin" / "maa"]
    return _existing(out + extra)


def adb_candidates():
    """與 src/ark-device/adb-path.ts extraAdbCandidates 相同：PATH → MuMu（nx_main / shell）→ Android SDK。"""
    out = [w for w in (shutil.which("adb"),) if w]
    home = pathlib.Path.home()
    extra = []
    if SYSTEM == "windows":
        roots = [os.environ.get(k) for k in ("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432")]
        roots += [f"{d}:\\{n}" for d in "CDEF" for n in ("Program Files", "Program Files (x86)")]
        for r in dict.fromkeys(x for x in roots if x):
            netease = pathlib.Path(r) / "Netease"
            try:
                dirs = sorted(d for d in netease.iterdir() if d.is_dir() and "mumu" in d.name.lower())
            except OSError:
                continue
            for d in dirs:
                extra += [d / "nx_main" / "adb.exe", d / "shell" / "adb.exe"]
        local = pathlib.Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
        extra.append(local / "Android" / "Sdk" / "platform-tools" / "adb.exe")
    elif SYSTEM == "darwin":
        extra = ["/opt/homebrew/bin/adb", "/usr/local/bin/adb", home / "Library" / "Android" / "sdk" / "platform-tools" / "adb"]
    else:
        extra = ["/usr/bin/adb", "/usr/local/bin/adb", home / "Android" / "Sdk" / "platform-tools" / "adb"]
    return _existing(out + extra)


def resolve_tool(given, default, finder):
    """使用者有填路徑就只用那個；用預設名稱時才自動偵測。回傳 (路徑或 None, 是否自動偵測, 候選清單)。"""
    if given != default:
        return (given if (os.path.isfile(given) or shutil.which(given)) else None), False, [given]
    cands = finder()
    return (cands[0] if cands else None), True, cands


def run_maa(maa: str, *args: str) -> str:
    out = subprocess.run([maa, *args], capture_output=True, text=True, timeout=30)
    if out.returncode != 0:
        raise RuntimeError(f"`maa {' '.join(args)}` 失敗：{out.stderr.strip() or out.stdout.strip()}")
    return out.stdout.strip()


def maa_cli_running() -> bool:
    try:
        if SYSTEM == "windows":
            out = subprocess.run(["tasklist", "/NH", "/FO", "CSV"], capture_output=True, text=True, timeout=15)
            names = {line.split(",")[0].strip('"').lower() for line in out.stdout.splitlines() if line}
            return bool(names & {"maa.exe", "maa-cli.exe"})
        return any(subprocess.run(["pgrep", "-x", n], capture_output=True, timeout=15).returncode == 0 for n in ("maa", "maa-cli"))
    except Exception:
        return False


def png_size(data: bytes):
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", data[16:24])


def main() -> int:
    ap = argparse.ArgumentParser(description="ark-dsh MaaCore 只讀探測")
    ap.add_argument("--maa", default="maa", help="maa-cli 執行檔；留預設時自動找 PATH 與 winget 安裝位置")
    ap.add_argument("--adb-path", default="adb", help="adb 執行檔；留預設時自動找 PATH、MuMu、Android SDK")
    ap.add_argument("--adb-serial", default="127.0.0.1:16384")
    ap.add_argument("--adb-config", default="General", help="MaaCore 連線設定名稱（resource/config.json），MuMu 可試 General 或 MuMuEmulator12")
    ap.add_argument("--server", default="tw", choices=sorted(SERVER_TO_GLOBAL))
    ap.add_argument("--touch-mode", default="", help="可選：minitouch / maatouch / adb（留空用 MaaCore 預設）")
    ap.add_argument("--data-dir", default=str(default_data_dir()))
    a = ap.parse_args()

    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    out_dir = pathlib.Path(a.data_dir) / "acceptance"
    out_dir.mkdir(parents=True, exist_ok=True)
    base = out_dir / f"probe-maacore-{stamp}"
    report = {
        "kind": "probe-maacore", "host": platform.node(), "started_at": stamp,
        "platform": SYSTEM, "python": sys.version.split()[0],
        "readonly": True, "steps": {}, "verdict": {}, "errors": [],
    }
    steps = report["steps"]

    def finish(code: int) -> int:
        v = report["verdict"]
        report["ok"] = bool(v) and all(v.values())
        base.with_suffix(".json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"ok": report["ok"], "verdict": v, "errors": report["errors"],
                          "report": str(base.with_suffix(".json"))}, ensure_ascii=False, indent=2))
        return code

    if maa_cli_running():
        report["errors"].append("偵測到 maa-cli 正在執行；為避免兩邊同時控制模擬器，探測中止。請先停止 ark_auto / maa 再試。")
        report["verdict"]["no_concurrent_maa"] = False
        return finish(3)
    report["verdict"]["no_concurrent_maa"] = True

    # 1. 位置
    maa, maa_auto, maa_tried = resolve_tool(a.maa, "maa", maa_candidates)
    adb, adb_auto, adb_tried = resolve_tool(a.adb_path, "adb", adb_candidates)
    steps["tools"] = {"maa": maa, "maa_auto_detected": maa_auto, "maa_candidates": maa_tried,
                      "adb": adb, "adb_auto_detected": adb_auto, "adb_candidates": adb_tried}
    if adb and adb_auto and not shutil.which("adb"):
        steps["tools"]["maa_cli_hint"] = (f"adb 不在 PATH：maa-cli 的 profile 也要設 [connection] adb_path = '{adb}'"
                                          "（Windows 路徑用單引號），否則 ark_auto 會連不上")
    if not maa:
        report["errors"].append("找不到 maa-cli；請用 --maa 填完整路徑，或先 winget install --id MaaAssistantArknights.maa-cli -e")
        report["verdict"]["tools_found"] = False
        return finish(2)
    if not adb:
        report["errors"].append("找不到 adb（PATH、MuMu、Android SDK 都沒有）；請用 --adb-path 填完整路徑")
        report["verdict"]["tools_found"] = False
        return finish(2)
    report["verdict"]["tools_found"] = True
    try:
        lib_dir = pathlib.Path(run_maa(maa, "dir", "library"))
        res_dir = pathlib.Path(run_maa(maa, "dir", "resource"))
        hot_dir = pathlib.Path(run_maa(maa, "dir", "hot-update"))
        cache_dir = pathlib.Path(run_maa(maa, "dir", "cache"))
        cfg_dir = pathlib.Path(run_maa(maa, "dir", "config"))
        try:
            cli_core_version = run_maa(maa, "version", "core")
        except Exception as e:  # noqa: BLE001
            cli_core_version = f"unknown ({e})"
        steps["locate"] = {"maa": maa, "library": str(lib_dir), "resource": str(res_dir),
                           "hot_update": str(hot_dir), "cache": str(cache_dir), "config": str(cfg_dir),
                           "maa_cli_core_version": cli_core_version}
        report["verdict"]["core_found"] = (lib_dir / LIB_NAME).exists()
        if not report["verdict"]["core_found"]:
            report["errors"].append(f"找不到 {lib_dir / LIB_NAME}；請先 `maa install`")
            return finish(2)
    except Exception as e:  # noqa: BLE001
        report["errors"].append(f"定位 maa-cli 失敗：{e}")
        report["verdict"]["core_found"] = False
        return finish(2)

    # 2. 載入 MaaCore
    try:
        if SYSTEM == "windows":
            os.add_dll_directory(str(lib_dir))
            os.environ["PATH"] = str(lib_dir) + os.pathsep + os.environ.get("PATH", "")
            lib = ctypes.WinDLL(str(lib_dir / LIB_NAME))
        else:
            lib = ctypes.CDLL(str(lib_dir / LIB_NAME))
    except OSError as e:
        report["errors"].append(f"載入 {LIB_NAME} 失敗（Windows 常見原因：缺 VC++ 2015-2022 x64 執行庫）：{e}")
        report["verdict"]["core_loaded"] = False
        return finish(2)
    report["verdict"]["core_loaded"] = True

    B = ctypes.c_uint8  # AsstBool
    H = ctypes.c_void_p  # AsstHandle
    CB = ctypes.CFUNCTYPE(None, ctypes.c_int32, ctypes.c_char_p, ctypes.c_void_p)
    sig = {
        "AsstSetUserDir": (B, [ctypes.c_char_p]),
        "AsstLoadResource": (B, [ctypes.c_char_p]),
        "AsstCreateEx": (H, [CB, ctypes.c_void_p]),
        "AsstDestroy": (None, [H]),
        "AsstSetInstanceOption": (B, [H, ctypes.c_int32, ctypes.c_char_p]),
        "AsstAsyncConnect": (ctypes.c_int32, [H, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, B]),
        "AsstConnected": (B, [H]),
        "AsstAsyncScreencap": (ctypes.c_int32, [H, B]),
        "AsstGetImage": (ctypes.c_uint64, [H, ctypes.c_void_p, ctypes.c_uint64]),
        "AsstGetImageBgr": (ctypes.c_uint64, [H, ctypes.c_void_p, ctypes.c_uint64]),
        "AsstRunning": (B, [H]),
        "AsstGetVersion": (ctypes.c_char_p, []),
    }
    for name, (res, args) in sig.items():
        f = getattr(lib, name)
        f.restype, f.argtypes = res, args

    core_version = lib.AsstGetVersion().decode("utf-8", "replace")
    steps["version"] = {"bridge_core_version": core_version}
    report["verdict"]["version_matches_maa_cli"] = core_version.lstrip("v") in cli_core_version

    # 3. 資源（與 maa-cli 相同順序：基礎 → MaaResource → 快取熱更新 → 使用者 → global/<server>）
    user_dir = pathlib.Path(a.data_dir) / "maacore-bridge"
    user_dir.mkdir(parents=True, exist_ok=True)
    lib.AsstSetUserDir(str(user_dir).encode("utf-8"))  # 與 maa-cli 的日誌分開
    candidates = [res_dir, hot_dir / "resource", cache_dir / "resource", cfg_dir / "resource"]
    bases, seen = [], set()
    for d in candidates:
        k = str(d.resolve()) if d.exists() else None
        if k and k not in seen:
            seen.add(k)
            bases.append(d)
    layers = list(bases)
    gname = SERVER_TO_GLOBAL[a.server]
    if gname:
        layers += [b / "global" / gname / "resource" for b in bases if (b / "global" / gname / "resource").exists()]
    loaded = []
    res_ok = True
    for d in layers:
        ok = bool(lib.AsstLoadResource(str(d.parent).encode("utf-8")))
        loaded.append({"dir": str(d), "ok": ok})
        res_ok &= ok
    steps["resources"] = {"layers": loaded, "server_overlay": gname,
                          "server_overlay_found": (not gname) or any(gname in x["dir"] for x in loaded)}
    report["verdict"]["resources_loaded"] = res_ok and bool(loaded) and steps["resources"]["server_overlay_found"]
    if not report["verdict"]["resources_loaded"]:
        report["errors"].append("資源載入失敗或缺少台服（txwy）資源；請先執行一次 `maa hot-update` 或 `maa update`")
        return finish(2)

    # 4. 連線（只連線，不開始任何任務）
    msgs = []
    jsonl = open(base.with_suffix(".jsonl"), "w", encoding="utf-8")

    @CB
    def on_msg(msg, details, _arg):
        try:
            d = json.loads(details.decode("utf-8")) if details else None
        except Exception:  # noqa: BLE001
            d = {"raw": details.decode("utf-8", "replace") if details else None}
        rec = {"t": time.time(), "msg": msg, "name": ASST_MSG_NAMES.get(msg, "Unknown"), "details": d}
        msgs.append(rec)
        jsonl.write(json.dumps(rec, ensure_ascii=False) + "\n")
        jsonl.flush()

    h = lib.AsstCreateEx(on_msg, None)
    if not h:
        report["errors"].append("AsstCreateEx 回傳空指標")
        report["verdict"]["instance_created"] = False
        return finish(2)
    report["verdict"]["instance_created"] = True
    def connect_and_capture() -> int:
        lib.AsstSetInstanceOption(h, INSTANCE_OPTION_KILL_ADB_ON_EXIT, b"0")
        if a.touch_mode:
            lib.AsstSetInstanceOption(h, INSTANCE_OPTION_TOUCH_MODE, a.touch_mode.encode())
        call_id = lib.AsstAsyncConnect(h, adb.encode(), a.adb_serial.encode(), a.adb_config.encode(), 1)
        connected = call_id != INVALID_ID and bool(lib.AsstConnected(h))
        steps["connect"] = {"adb_path": adb, "serial": a.adb_serial, "config": a.adb_config,
                            "call_id": call_id, "connected": connected,
                            "connection_info": [m["details"] for m in msgs if m["msg"] == 2][-5:]}
        report["verdict"]["connected"] = connected
        if not connected:
            report["errors"].append("ADB 連線失敗；確認 MuMu 已開、ADB 埠正確，或改 --adb-config MuMuEmulator12")
            return 2

        # 5. 截圖（只讀）
        sc = lib.AsstAsyncScreencap(h, 1)
        cap = 32 * 1024 * 1024
        buf = (ctypes.c_ubyte * cap)()
        n = lib.AsstGetImage(h, buf, cap)
        png = bytes(buf[:n]) if 0 < n <= cap else b""
        size = png_size(png)
        if png:
            base.with_suffix(".png").write_bytes(png)
        bn = lib.AsstGetImageBgr(h, buf, cap)
        mean = None
        if 0 < bn <= cap:
            step = max(1, bn // 200_000)
            sample = bytes(buf[0:bn:step])
            mean = sum(sample) / len(sample)
        steps["screenshot"] = {"call_id": sc, "png_bytes": len(png), "size": size,
                               "mean_brightness": mean, "png": str(base.with_suffix(".png")) if png else None}
        report["verdict"]["screenshot_valid"] = bool(size) and size[0] >= 1280 and size[1] >= 720
        report["verdict"]["screen_not_black"] = mean is not None and mean > 8
        report["verdict"]["no_task_started"] = not bool(lib.AsstRunning(h))
        return 0
    try:
        code = connect_and_capture()
    except Exception as e:  # noqa: BLE001
        report["errors"].append(f"探測中發生例外：{e!r}")
        code = 2
    finally:
        lib.AsstDestroy(h)
        jsonl.close()
    steps["callbacks"] = {"count": len(msgs), "names": sorted({m["name"] for m in msgs}),
                          "jsonl": str(base.with_suffix(".jsonl"))}
    report["verdict"]["callbacks_received"] = len(msgs) > 0
    return finish(code)

if __name__ == "__main__":
    sys.exit(main())
