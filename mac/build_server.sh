#!/usr/bin/env bash
set -euo pipefail

# Bundles server.ts + standalone arm64 Node binary + scripts + dist into src-tauri/
# so Myraa.app runs 100% standalone with ZERO terminal / ZERO Antigravity needed.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RES_DIR="${ROOT_DIR}/src-tauri/resources"
BIN_DIR="${ROOT_DIR}/src-tauri/binaries"
NODE_TARGET="${BIN_DIR}/mayra-node-aarch64-apple-darwin"

mkdir -p "${RES_DIR}/scripts" "${RES_DIR}/dist" "${BIN_DIR}"

echo "[build_server] Bundling server.ts -> src-tauri/resources/server.cjs..."
"${ROOT_DIR}/node_modules/.bin/esbuild" "${ROOT_DIR}/server.ts" \
  --bundle \
  --platform=node \
  --target=node22 \
  --format=cjs \
  --external:vite \
  --banner:js="const __MYRAA_IMPORT_META_URL = require('url').pathToFileURL(__filename).href;" \
  --define:import.meta.url=__MYRAA_IMPORT_META_URL \
  --outfile="${RES_DIR}/server.cjs"

echo "[build_server] Copying modular Python scripts -> src-tauri/resources/scripts/..."
rm -rf "${RES_DIR}/scripts"
mkdir -p "${RES_DIR}/scripts"
cp "${ROOT_DIR}/scripts/"*.py "${RES_DIR}/scripts/"
rm -f "${RES_DIR}/scripts/"test_*.py "${RES_DIR}/scripts/vote_check.py"

if [[ -d "${ROOT_DIR}/dist" ]]; then
  echo "[build_server] Copying dist/ -> src-tauri/resources/dist/..."
  rm -rf "${RES_DIR}/dist"
  cp -R "${ROOT_DIR}/dist" "${RES_DIR}/dist"
fi

REAL_NODE="$(node -p 'process.execPath')"
echo "[build_server] Staging arm64 Node runtime: ${REAL_NODE} -> ${NODE_TARGET}..."
cp -f "${REAL_NODE}" "${NODE_TARGET}"
chmod +x "${NODE_TARGET}"
if command -v codesign >/dev/null 2>&1; then
  codesign --force --sign - "${NODE_TARGET}" >/dev/null 2>&1 || true
fi

echo "[build_server] Done! Bundle ready in src-tauri/resources/ and src-tauri/binaries/."
