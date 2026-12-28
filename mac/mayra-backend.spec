# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec for Myraa's standalone macOS Python sidecar.
Target: src-tauri/binaries/mayra-backend-aarch64-apple-darwin (via build_sidecar.sh).
Recommended interpreter: Python 3.12 virtual environment (`.venv-py312`).
"""

import os
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve()
SCRIPTS_DIR = ROOT / "scripts"

# Modular local backend imports
LOCAL_MODULES = [
    "focus_guard",
    "focus_lock",
    "yt_guard",
    "code_editor",
    "macos_shopper",
    "voice_bus",
    "tts_profiles",
    "macos_backend",
    "macos_launcher",
    "macos_media",
    "macos_memory",
    "macos_ui_agent",
    "screen_stream",
    "image_gen",
    "image_generator",
]

hiddenimports = list(LOCAL_MODULES)
datas = []

# Optional third-party packages — collect only when installed in the active venv
for pkg in ("certifi", "tzdata", "playwright", "yt_dlp", "pdfplumber", "pypdf", "PIL", "sounddevice", "_sounddevice_data"):
    try:
        __import__(pkg)
    except Exception:
        continue
    try:
        datas += collect_data_files(pkg, include_py_files=False)
    except Exception:
        pass
    if pkg in ("playwright", "yt_dlp", "sounddevice", "_sounddevice_data"):
        try:
            hiddenimports += collect_submodules(pkg)
        except Exception:
            pass

# Ensure sibling stdlib/module imports stay discoverable in frozen mode
for py_name in LOCAL_MODULES:
    py_path = SCRIPTS_DIR / f"{py_name}.py"
    if py_path.exists():
        datas.append((str(py_path), "."))

block_cipher = None

a = Analysis(
    [str(SCRIPTS_DIR / "main.py")],
    pathex=[str(ROOT), str(SCRIPTS_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "scipy",
        "cv2",
        "mediapipe",
        "torch",
        "tensorflow",
        "IPython",
        "jupyter",
        "pytest",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

target_arch = "arm64" if sys.platform == "darwin" and os.environ.get("MAYRA_TARGET_ARCH", "arm64") == "arm64" else None
default_bin_name = (
    "mayra-backend-x86_64-pc-windows-msvc"
    if sys.platform == "win32"
    else "mayra-backend-aarch64-apple-darwin"
)
binary_name = os.environ.get("MAYRA_BINARY_NAME", default_bin_name).strip() or default_bin_name

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name=binary_name,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=(sys.platform != "win32"),
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=target_arch,
    codesign_identity=None,
    entitlements_file=None,
)
