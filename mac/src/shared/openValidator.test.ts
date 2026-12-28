import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateOpenApp,
  validateOpenFilePath,
  validateOpenRequest,
  validateOpenUrl,
} from './openValidator';

test('validateOpenUrl accepts clean domains/URLs and blocks unsafe schemes and flags', () => {
  const youtube = validateOpenUrl('youtube.com', 'YouTube');
  assert.equal(youtube.ok, true);
  if (youtube.ok) {
    assert.equal(youtube.target, 'https://youtube.com/');
    assert.equal(youtube.confirmation, 'Opening YouTube');
  }

  assert.equal(validateOpenUrl('javascript:alert(1)').ok, false);
  assert.equal(validateOpenUrl('file:///etc/passwd').ok, false);
  assert.equal(validateOpenUrl('data:text/html,hi').ok, false);
  assert.equal(validateOpenUrl('-a Safari').ok, false);
  assert.equal(validateOpenUrl('https://example.com; rm -rf /').ok, false);
});

test('validateOpenApp resolves common macOS aliases and rejects injection attempts', () => {
  const chrome = validateOpenApp('chrome');
  assert.equal(chrome.ok, true);
  if (chrome.ok) {
    assert.equal(chrome.target, 'Google Chrome');
    assert.equal(chrome.confirmation, 'Opening Google Chrome');
  }

  const vscode = validateOpenApp('VS Code');
  assert.equal(vscode.ok, true);
  if (vscode.ok) {
    assert.equal(vscode.target, 'Visual Studio Code');
  }

  const safariApp = validateOpenApp('Safari.app');
  assert.equal(safariApp.ok, true);
  if (safariApp.ok) {
    assert.equal(safariApp.target, 'Safari');
  }

  assert.equal(validateOpenApp('-e /etc/passwd').ok, false);
  assert.equal(validateOpenApp('Safari; whoami').ok, false);
  assert.equal(validateOpenApp('../../bin/sh').ok, false);
  assert.equal(validateOpenApp('Chrome$(id)').ok, false);
});

test('validateOpenFilePath allows user paths and blocks traversal, flags, and sensitive files', () => {
  const report = validateOpenFilePath('~/Downloads/report.pdf');
  assert.equal(report.ok, true);
  if (report.ok) {
    assert.equal(report.displayName, 'report.pdf');
    assert.equal(report.confirmation, 'Opened report.pdf');
  }

  const desktop = validateOpenFilePath('Desktop');
  assert.equal(desktop.ok, true);

  assert.equal(validateOpenFilePath('../../etc/passwd').ok, false);
  assert.equal(validateOpenFilePath('/etc/hosts').ok, false);
  assert.equal(validateOpenFilePath('~/.ssh/id_rsa').ok, false);
  assert.equal(validateOpenFilePath('~/Projects/.env').ok, false);
  assert.equal(validateOpenFilePath('-R /Applications').ok, false);
  assert.equal(validateOpenFilePath('file.pdf; ls').ok, false);
});

test('validateOpenRequest routes kinds and rejects invalid kinds', () => {
  assert.equal(validateOpenRequest('app', 'Finder').ok, true);
  assert.equal(validateOpenRequest('url', 'github.com').ok, true);
  assert.equal(validateOpenRequest('file', '~/Documents').ok, true);
  assert.equal(validateOpenRequest('shell', 'ls').ok, false);
});
