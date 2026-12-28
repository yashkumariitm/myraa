#!/usr/bin/env node
/**
 * Cross-platform server bundler for Tauri v2 (macOS & Windows).
 * Bundles server.ts -> src-tauri/resources/server.cjs, copies scripts/ and dist/,
 * and stages the host Node runtime as src-tauri/binaries/mayra-node-<triple>[.exe].
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const resDir = path.join(rootDir, 'src-tauri', 'resources');
const binDir = path.join(rootDir, 'src-tauri', 'binaries');
const isWin = process.platform === 'win32';

function detectTargetTriple() {
  const override = process.env.TAURI_TARGET_TRIPLE?.trim();
  if (override) return override;
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  }
  return process.arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
}

const triple = detectTargetTriple();
const nodeTargetName = `mayra-node-${triple}${isWin ? '.exe' : ''}`;
const nodeTargetPath = path.join(binDir, nodeTargetName);

fs.mkdirSync(path.join(resDir, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(resDir, 'dist'), { recursive: true });
fs.mkdirSync(binDir, { recursive: true });

console.log('[build_server] Bundling server.ts -> src-tauri/resources/server.cjs...');
await esbuild.build({
  entryPoints: [path.join(rootDir, 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['vite'],
  banner: {
    js: "const __MYRAA_IMPORT_META_URL = require('url').pathToFileURL(__filename).href;",
  },
  define: {
    'import.meta.url': '__MYRAA_IMPORT_META_URL',
  },
  outfile: path.join(resDir, 'server.cjs'),
});

console.log('[build_server] Copying modular Python scripts -> src-tauri/resources/scripts/...');
const scriptsDest = path.join(resDir, 'scripts');
fs.rmSync(scriptsDest, { recursive: true, force: true });
fs.mkdirSync(scriptsDest, { recursive: true });
for (const entry of fs.readdirSync(path.join(rootDir, 'scripts'))) {
  if (!entry.endsWith('.py')) continue;
  if (entry.startsWith('test_') || entry === 'vote_check.py') continue;
  fs.copyFileSync(path.join(rootDir, 'scripts', entry), path.join(scriptsDest, entry));
}

const distSrc = path.join(rootDir, 'dist');
if (fs.existsSync(distSrc)) {
  console.log('[build_server] Copying dist/ -> src-tauri/resources/dist/...');
  const distDest = path.join(resDir, 'dist');
  fs.rmSync(distDest, { recursive: true, force: true });
  fs.cpSync(distSrc, distDest, { recursive: true });
}

console.log(`[build_server] Staging Node runtime: ${process.execPath} -> ${nodeTargetPath}...`);
fs.copyFileSync(process.execPath, nodeTargetPath);
if (!isWin) {
  fs.chmodSync(nodeTargetPath, 0o755);
  try {
    execFileSync('codesign', ['--force', '--sign', '-', nodeTargetPath], { stdio: 'ignore' });
  } catch {
    // ignore if codesign is unavailable
  }
}

console.log(`[build_server] Done! Ready for ${triple}.`);
