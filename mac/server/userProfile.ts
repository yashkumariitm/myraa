import fs from 'fs';
import os from 'os';
import path from 'path';

export interface UserProfile {
  default_browser: string;
  default_music_app: 'spotify' | 'apple_music' | 'youtube' | string;
  default_code_editor: string;
  ai_desktop_apps: {
    claude?: string;
    gemini?: string;
    chatgpt?: string;
    [key: string]: string | undefined;
  };
  key_folders: Record<string, string>;
  preferred_shortcuts: Record<string, string>;
  safety: {
    confirm_deletes: boolean;
    confirm_messages: boolean;
    confirm_financial: boolean;
  };
  updated_at: string;
}

function appExists(appName: string): boolean {
  if (process.platform !== 'darwin') return false;
  const clean = appName.replace(/\.app$/i, '');
  return (
    fs.existsSync(`/Applications/${clean}.app`) ||
    fs.existsSync(`/System/Applications/${clean}.app`) ||
    fs.existsSync(path.join(os.homedir(), 'Applications', `${clean}.app`))
  );
}

export function buildDefaultUserProfile(): UserProfile {
  const browser = appExists('Brave Browser')
    ? 'Brave Browser'
    : appExists('Google Chrome')
      ? 'Google Chrome'
      : 'Safari';

  const musicApp = appExists('Spotify') ? 'spotify' : 'youtube';

  const editor = appExists('Visual Studio Code')
    ? 'Visual Studio Code'
    : appExists('Antigravity IDE')
      ? 'Antigravity IDE'
      : 'Visual Studio Code';

  const aiApps: UserProfile['ai_desktop_apps'] = {
    claude: appExists('Claude') ? 'Claude' : 'https://claude.ai',
    gemini: appExists('Gemini') ? 'Gemini' : 'https://gemini.google.com',
  };
  if (appExists('ChatGPT')) {
    aiApps.chatgpt = 'ChatGPT';
  }
  if (appExists('Antigravity')) {
    aiApps.antigravity = 'Antigravity';
  }

  return {
    default_browser: browser,
    default_music_app: musicApp,
    default_code_editor: editor,
    ai_desktop_apps: aiApps,
    key_folders: {
      downloads: '~/Downloads',
      desktop: '~/Desktop',
      documents: '~/Documents',
      projects: '~/Downloads',
    },
    preferred_shortcuts: {
      new_tab: 'cmd+t',
      address_bar: 'cmd+l',
      find: 'cmd+f',
      new_window: 'cmd+n',
      save: 'cmd+s',
      command_palette: 'cmd+shift+p',
      switch_app: 'cmd+tab',
      spotlight: 'cmd+space',
    },
    safety: {
      confirm_deletes: true,
      confirm_messages: true,
      confirm_financial: true,
    },
    updated_at: new Date().toISOString(),
  };
}

export class UserProfileStore {
  readonly profilePath: string;

  constructor(profilePath?: string) {
    this.profilePath =
      profilePath ?? path.join(os.homedir(), '.mayra', 'user_profile.json');
  }

  loadProfile(): UserProfile {
    try {
      if (fs.existsSync(this.profilePath)) {
        const raw = fs.readFileSync(this.profilePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<UserProfile>;
        const defaults = buildDefaultUserProfile();
        return {
          ...defaults,
          ...parsed,
          ai_desktop_apps: {
            ...defaults.ai_desktop_apps,
            ...(parsed.ai_desktop_apps ?? {}),
          },
          key_folders: {
            ...defaults.key_folders,
            ...(parsed.key_folders ?? {}),
          },
          preferred_shortcuts: {
            ...defaults.preferred_shortcuts,
            ...(parsed.preferred_shortcuts ?? {}),
          },
          safety: {
            ...defaults.safety,
            ...(parsed.safety ?? {}),
          },
          updated_at: parsed.updated_at || defaults.updated_at,
        };
      }
    } catch {
      // Fall through to re-seed default profile cleanly
    }

    const seeded = buildDefaultUserProfile();
    this.saveProfile(seeded);
    return seeded;
  }

  saveProfile(patch: Partial<UserProfile>): UserProfile {
    let base: UserProfile;
    try {
      if (fs.existsSync(this.profilePath)) {
        base = JSON.parse(fs.readFileSync(this.profilePath, 'utf8')) as UserProfile;
      } else {
        base = buildDefaultUserProfile();
      }
    } catch {
      base = buildDefaultUserProfile();
    }

    const merged: UserProfile = {
      ...base,
      ...patch,
      ai_desktop_apps: {
        ...(base.ai_desktop_apps ?? {}),
        ...(patch.ai_desktop_apps ?? {}),
      },
      key_folders: {
        ...(base.key_folders ?? {}),
        ...(patch.key_folders ?? {}),
      },
      preferred_shortcuts: {
        ...(base.preferred_shortcuts ?? {}),
        ...(patch.preferred_shortcuts ?? {}),
      },
      safety: {
        confirm_deletes: patch.safety?.confirm_deletes ?? base.safety?.confirm_deletes ?? true,
        confirm_messages: patch.safety?.confirm_messages ?? base.safety?.confirm_messages ?? true,
        confirm_financial: patch.safety?.confirm_financial ?? base.safety?.confirm_financial ?? true,
      },
      updated_at: new Date().toISOString(),
    };

    try {
      fs.mkdirSync(path.dirname(this.profilePath), { recursive: true });
      fs.writeFileSync(this.profilePath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore write error in read-only test envs
    }
    return merged;
  }

  /**
   * Resolves template placeholders like `{{browser}}`, `{{editor}}`, `{{claude}}`,
   * `{{gemini}}`, `{{music_app}}`, or `{{downloads}}` against the active profile.
   */
  resolveTemplateValue(value: string, profile?: UserProfile): string {
    const p = profile ?? this.loadProfile();
    const map: Record<string, string> = {
      browser: p.default_browser,
      default_browser: p.default_browser,
      music_app: p.default_music_app,
      default_music_app: p.default_music_app,
      editor: p.default_code_editor,
      code_editor: p.default_code_editor,
      default_code_editor: p.default_code_editor,
      claude: p.ai_desktop_apps.claude || 'Claude',
      gemini: p.ai_desktop_apps.gemini || 'https://gemini.google.com',
      chatgpt: p.ai_desktop_apps.chatgpt || 'ChatGPT',
    };
    for (const [k, v] of Object.entries(p.key_folders)) {
      map[k.toLowerCase()] = v;
    }
    for (const [k, v] of Object.entries(p.ai_desktop_apps)) {
      if (v) map[k.toLowerCase()] = v;
    }

    return value.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, token: string) => {
      return map[token.toLowerCase()] ?? match;
    });
  }

  formatPromptContext(profile?: UserProfile): string {
    const p = profile ?? this.loadProfile();
    return [
      'User Personal Profile (~/.mayra/user_profile.json):',
      `- Default browser: ${p.default_browser}`,
      `- Default music app: ${p.default_music_app}`,
      `- Default code editor: ${p.default_code_editor}`,
      `- AI desktop apps: ${JSON.stringify(p.ai_desktop_apps)}`,
      `- Key folders: ${JSON.stringify(p.key_folders)}`,
      `- Preferred shortcuts: ${JSON.stringify(p.preferred_shortcuts)}`,
    ].join('\n');
  }
}
