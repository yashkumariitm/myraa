#!/usr/bin/env bash
set -euo pipefail

# Dev-mode fallback launcher for Myraa's Python sidecar.
# Used automatically by the Tauri v2 shell when `binaries/mayra-backend` is not bundled.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAIN_PY="${ROOT_DIR}/scripts/main.py"

if [[ ! -f "${MAIN_PY}" ]]; then
  echo "ERROR: Missing ${MAIN_PY}" >&2
  exit 1
fi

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
  echo "ERROR: Could not locate a Python interpreter for Myraa sidecar fallback." >&2
  exit 1
fi

if [[ $# -eq 0 ]]; then
  set -- serve --host 127.0.0.1 --port "${MAYRA_SIDECAR_PORT:-8766}"
fi

# `exec` ensures SIGTERM/SIGINT from Tauri propagates directly to Python for clean shutdown
exec "${PY}" "${MAIN_PY}" "$@"
