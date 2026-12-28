#!/usr/bin/env bash
set -euo pipefail

# Build Myraa's standalone macOS sidecar binary for Tauri v2 externalBin:
#   src-tauri/binaries/mayra-backend-aarch64-apple-darwin
#
# Prefers a Python 3.12 virtual environment (`.venv-py312` or `.venv312`).
# You can override explicitly with: PYTHON_BIN=/path/to/python ./build_sidecar.sh

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${ROOT_DIR}/src-tauri/binaries"
TARGET_NAME="mayra-backend-aarch64-apple-darwin"
SPEC_FILE="${ROOT_DIR}/mayra-backend.spec"

pick_python() {
  if [[ -n "${PYTHON_BIN:-}" && -x "${PYTHON_BIN}" ]]; then
    echo "${PYTHON_BIN}"
    return 0
  fi
  for candidate in \
    "${ROOT_DIR}/.venv-py312/bin/python" \
    "${ROOT_DIR}/.venv312/bin/python" \
    "${ROOT_DIR}/.venv/bin/python3" \
    "$(command -v python3.12 || true)" \
    "$(command -v python3 || true)"; do
    if [[ -n "${candidate}" && -x "${candidate}" ]]; then
      echo "${candidate}"
      return 0
    fi
  done
  return 1
}

PY="$(pick_python || true)"
if [[ -z "${PY}" ]]; then
  echo "ERROR: No Python interpreter found. Create a Python 3.12 venv with:" >&2
  echo "  uv venv --python 3.12 .venv-py312 && source .venv-py312/bin/activate && pip install pyinstaller playwright pypdf pdfplumber pillow yt-dlp certifi" >&2
  exit 1
fi

PY_VER="$("${PY}" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
echo "[build_sidecar] Using interpreter: ${PY} (Python ${PY_VER})"

if [[ "${PY_VER}" != "3.12" ]]; then
  echo "[build_sidecar] WARNING: Target spec recommends Python 3.12 venv (.venv-py312), got Python ${PY_VER}." >&2
  if [[ "${STRICT_PY312:-0}" == "1" ]]; then
    echo "ERROR: STRICT_PY312=1 set. Aborting build." >&2
    exit 1
  fi
fi

if ! "${PY}" -m PyInstaller --version >/dev/null 2>&1; then
  echo "ERROR: PyInstaller is not installed in ${PY}." >&2
  echo "Install it via: ${PY} -m pip install pyinstaller" >&2
  exit 1
fi

mkdir -p "${OUT_DIR}"
cd "${ROOT_DIR}"

echo "[build_sidecar] Running PyInstaller on ${SPEC_FILE}..."
MAYRA_TARGET_ARCH=arm64 "${PY}" -m PyInstaller --clean --noconfirm --distpath "${ROOT_DIR}/dist-sidecar" --workpath "${ROOT_DIR}/build-sidecar" "${SPEC_FILE}"

BUILT_BIN="${ROOT_DIR}/dist-sidecar/${TARGET_NAME}"
if [[ ! -f "${BUILT_BIN}" ]]; then
  echo "ERROR: Expected built binary at ${BUILT_BIN}" >&2
  exit 1
fi

cp "${BUILT_BIN}" "${OUT_DIR}/${TARGET_NAME}"
chmod +x "${OUT_DIR}/${TARGET_NAME}"

if command -v codesign >/dev/null 2>&1; then
  echo "[build_sidecar] Ad-hoc codesigning ${OUT_DIR}/${TARGET_NAME}..."
  codesign --force --sign - "${OUT_DIR}/${TARGET_NAME}" || true
fi

echo "[build_sidecar] Smoke-testing sidecar health..."
"${OUT_DIR}/${TARGET_NAME}" health

echo "[build_sidecar] Ready: ${OUT_DIR}/${TARGET_NAME}"
