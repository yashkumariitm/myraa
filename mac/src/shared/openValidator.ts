export type OpenTargetKind = 'url' | 'app' | 'file';

export interface ValidatedOpenTarget {
  ok: true;
  kind: OpenTargetKind;
  target: string;
  displayName: string;
  confirmation: string;
}

export interface InvalidOpenTarget {
  ok: false;
  reason: string;
}

export type OpenValidationResult = ValidatedOpenTarget | InvalidOpenTarget;

const BLOCKED_URL_PROTOCOLS = /^(javascript|data|vbscript|file|blob|about):/i;
const CONTROL_OR_NULL_RE = /[\u0000-\u001f\u007f]/;
const SAFE_APP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._+&-]{0,79}$/;
const SHELL_META_RE = /[;&|`$<>(){}\[\]\r\n]/;

/**
 * Common spoken macOS app aliases mapped to their exact .app display names.
 */
export const MACOS_APP_ALIASES: Record<string, string> = {
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  arc: 'Arc',
  brave: 'Brave Browser',
  edge: 'Microsoft Edge',
  finder: 'Finder',
  notes: 'Notes',
  'apple notes': 'Notes',
  mail: 'Mail',
  'apple mail': 'Mail',
  calendar: 'Calendar',
  'apple calendar': 'Calendar',
  reminders: 'Reminders',
  messages: 'Messages',
  imessage: 'Messages',
  facetime: 'FaceTime',
  music: 'Music',
  'apple music': 'Music',
  spotify: 'Spotify',
  slack: 'Slack',
  discord: 'Discord',
  zoom: 'zoom.us',
  vscode: 'Visual Studio Code',
  'vs code': 'Visual Studio Code',
  code: 'Visual Studio Code',
  'visual studio code': 'Visual Studio Code',
  cursor: 'Cursor',
  terminal: 'Terminal',
  iterm: 'iTerm',
  iterm2: 'iTerm',
  calculator: 'Calculator',
  settings: 'System Settings',
  'system settings': 'System Settings',
  'system preferences': 'System Settings',
  preview: 'Preview',
  photos: 'Photos',
  maps: 'Maps',
  shortcuts: 'Shortcuts',
  'app store': 'App Store',
  notion: 'Notion',
  figma: 'Figma',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  pages: 'Pages',
  numbers: 'Numbers',
  keynote: 'Keynote',
  word: 'Microsoft Word',
  excel: 'Microsoft Excel',
  powerpoint: 'Microsoft PowerPoint',
};

/**
 * Custom URL scheme fallbacks for popular macOS apps when the native macOS
 * launcher bridge is not running on the user's machine.
 */
export const MACOS_APP_SCHEME_FALLBACKS: Record<string, string> = {
  Mail: 'mailto:',
  Calendar: 'ical://',
  Notes: 'mobilenotes://',
  Reminders: 'x-apple-reminderkit://',
  Messages: 'sms:',
  FaceTime: 'facetime:',
  Music: 'music://',
  Spotify: 'spotify:',
  Slack: 'slack://open',
  'Visual Studio Code': 'vscode://',
  Shortcuts: 'shortcuts://',
  'System Settings': 'x-apple.systempreferences:',
  Maps: 'maps://',
  'App Store': 'macappstore://',
  Photos: 'photos-redirect://',
  Notion: 'notion://',
  Figma: 'figma://',
  WhatsApp: 'whatsapp://',
  Telegram: 'tg://',
  Discord: 'discord://',
};

const SENSITIVE_PATH_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.npmrc',
  '.netrc',
  '.git',
  'keychains',
]);

const SENSITIVE_FILE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|kdbx|keystore)$/i,
  /^authorized_keys$/i,
  /^known_hosts$/i,
  /^shadow$/i,
  /^sudoers$/i,
];

/**
 * Validates and normalizes an http/https URL safely.
 */
export function validateOpenUrl(rawUrl: string, displayTitle?: string): OpenValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Please provide a website URL to open.' };
  }
  if (CONTROL_OR_NULL_RE.test(trimmed) || /\s/.test(trimmed)) {
    return { ok: false, reason: 'Website URL contains invalid characters.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, reason: 'Invalid website URL.' };
  }
  if (BLOCKED_URL_PROTOCOLS.test(trimmed)) {
    return { ok: false, reason: 'Unsupported or unsafe URL protocol.' };
  }

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(withProtocol);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, reason: 'Only http and https URLs are supported.' };
    }
    if (!parsed.hostname || (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost')) {
      return { ok: false, reason: 'Invalid website domain.' };
    }

    const hostname = parsed.hostname.replace(/^www\./i, '');
    const cleanTitle =
      typeof displayTitle === 'string' && displayTitle.trim().length > 0
        ? displayTitle.trim().slice(0, 64)
        : hostname;

    return {
      ok: true,
      kind: 'url',
      target: parsed.toString(),
      displayName: cleanTitle,
      confirmation: `Opening ${cleanTitle}`,
    };
  } catch {
    return { ok: false, reason: 'Malformed website URL.' };
  }
}

/**
 * Resolves and validates a macOS application name safely (blocks flags, traversal, shell chars).
 */
export function validateOpenApp(rawAppName: string): OpenValidationResult {
  const trimmed = rawAppName.trim().replace(/\.app$/i, '');
  if (!trimmed) {
    return { ok: false, reason: 'Please specify an application name to open.' };
  }
  if (CONTROL_OR_NULL_RE.test(trimmed) || SHELL_META_RE.test(trimmed)) {
    return { ok: false, reason: 'Application name contains disallowed characters.' };
  }
  if (trimmed.startsWith('-') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return { ok: false, reason: 'Application name must be a plain app name without paths or flags.' };
  }

  const normalizedKey = trimmed.toLowerCase().replace(/\s+/g, ' ');
  const resolvedName = MACOS_APP_ALIASES[normalizedKey] ?? trimmed;

  if (!SAFE_APP_NAME_RE.test(resolvedName)) {
    return { ok: false, reason: 'Invalid macOS application name.' };
  }

  return {
    ok: true,
    kind: 'app',
    target: resolvedName,
    displayName: resolvedName,
    confirmation: `Opening ${resolvedName}`,
  };
}

/**
 * Validates a local file or folder path / name before launching via macOS `open`.
 * Blocks shell metacharacters, flag injection, traversal outside user folders, and sensitive secrets.
 */
export function validateOpenFilePath(rawPath: string): OpenValidationResult {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Please specify a file or folder to open.' };
  }
  if (CONTROL_OR_NULL_RE.test(trimmed) || SHELL_META_RE.test(trimmed)) {
    return { ok: false, reason: 'File path contains disallowed characters.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, reason: 'Invalid file path.' };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { ok: false, reason: 'Use openWebsite for URLs instead of file paths.' };
  }

  const normalizedSlashes = trimmed.replace(/\\/g, '/');
  const segments = normalizedSlashes.split('/').filter(Boolean);

  if (segments.some((seg) => seg === '..')) {
    return { ok: false, reason: 'Parent directory traversal (..) is not allowed.' };
  }

  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (SENSITIVE_PATH_SEGMENTS.has(lower)) {
      return { ok: false, reason: 'Opening sensitive system or credential directories is blocked.' };
    }
    if (SENSITIVE_FILE_PATTERNS.some((pattern) => pattern.test(seg))) {
      return { ok: false, reason: 'Opening private keys or credential files is blocked.' };
    }
  }

  // Block sensitive Unix system root prefixes when an absolute path is supplied
  if (normalizedSlashes.startsWith('/')) {
    const allowedAbsPrefix =
      normalizedSlashes.startsWith('/Users/') ||
      normalizedSlashes.startsWith('/Applications/') ||
      normalizedSlashes === '/Applications' ||
      normalizedSlashes.startsWith('/Volumes/');
    if (!allowedAbsPrefix) {
      return {
        ok: false,
        reason: 'Only files inside your user home folder, Applications, or mounted Volumes can be opened.',
      };
    }
  }

  const baseName = segments[segments.length - 1] || trimmed;
  const friendlyName = baseName === '~' ? 'Home folder' : baseName;

  return {
    ok: true,
    kind: 'file',
    target: normalizedSlashes,
    displayName: friendlyName,
    confirmation: `Opened ${friendlyName}`,
  };
}

export function validateOpenRequest(
  kind: unknown,
  target: unknown,
  title?: unknown
): OpenValidationResult {
  if (typeof target !== 'string') {
    return { ok: false, reason: 'A target value is required.' };
  }
  if (kind === 'url') {
    return validateOpenUrl(target, typeof title === 'string' ? title : undefined);
  }
  if (kind === 'app') {
    return validateOpenApp(target);
  }
  if (kind === 'file') {
    return validateOpenFilePath(target);
  }
  return { ok: false, reason: 'Open target kind must be "url", "app", or "file".' };
}
