import fs from 'fs';
import os from 'os';
import path from 'path';

export type MayraMode = 'normal' | 'gf';

export interface ModeSpec {
  id: MayraMode;
  label: string;
  aliases: string[];
  rate: number;
  wpm: number;
  pitch: number;
  styleHint: string;
  systemPrompt: string;
}

export const MODE_SPECS: Record<MayraMode, ModeSpec> = {
  normal: {
    id: 'normal',
    label: 'Normal / Boss',
    aliases: ['normal', 'normal mode', 'boss', 'boss mode', 'work', 'focus', 'default'],
    rate: 1.0,
    wpm: 175,
    pitch: 0.0,
    styleHint: 'Crisp, loyal, witty assistant tone addressing the user as Boss.',
    systemPrompt: `Active Mode: NORMAL / BOSS (Default)
- Address the user naturally as "Boss" (e.g., "Haan Boss", "Bilkul Boss", "Done Boss").
- Speak crisp, sharp, witty, grounded conversational Hindi/Hinglish.
- STRICT RULE: NEVER use romantic pet names (no baby, jaan, jaanu, babe, shona, sweetheart, darling, cutie, जान, बेबी, शोना, जानू) and do NOT flirt in Normal mode.`,
  },
  gf: {
    id: 'gf',
    label: 'GF',
    aliases: ['gf', 'gf mode', 'girlfriend', 'girlfriend mode', 'romantic'],
    rate: 0.96,
    wpm: 166,
    pitch: -0.04,
    styleHint: 'Warm, playful, affectionate girlfriend tone.',
    systemPrompt: `Active Mode: GF Mode
- Speak warmly, playfully, and affectionately in natural everyday Hindi/Hinglish with tasteful charm and expressive modulation.
- Keep things sweet, caring, and lightly teasing while staying tasteful (no explicit NSFW content).
- Note: During an active focus_lock, Mayra automatically switches back to Normal / Boss mode so study sessions stay on track.`,
  },
};

// Blocks leaked pet names in Normal / Boss mode (English, Hinglish, and Devanagari)
const PET_NAME_LEAK_RE =
  /\b(meri\s+jaan|baby|babe|jaan|jaanu|shona|sona|sweetheart|darling|honey|cutie|pyaare|love)\b|(?:\b|\s|^)(जानू|जान|बेबी|शोना|डार्लिंग|स्वीटहार्ट)(?=\s|$|[,.!?।])/gi;

/**
 * Strips/replaces accidental romantic pet-name leaks with "Boss" while in Normal mode.
 */
export function sanitizeNormalModeText(text: string): string {
  if (!text) return text;
  const replaced = text.replace(PET_NAME_LEAK_RE, (match) => {
    const leadingSpace = match.match(/^\s+/)?.[0] ?? '';
    return `${leadingSpace}Boss`;
  });
  return replaced.replace(/\bBoss(?:\s+Boss)+\b/gi, 'Boss').trim();
}

export function resolveModeAlias(raw: string | undefined | null): MayraMode | null {
  const cleaned = (raw || '').trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === 'normal' || MODE_SPECS.normal.aliases.some((a) => cleaned === a || cleaned.includes(a))) {
    return 'normal';
  }
  if (cleaned === 'gf' || MODE_SPECS.gf.aliases.some((a) => cleaned === a || cleaned.includes(a))) {
    return 'gf';
  }
  return null;
}

export class PersonaStore {
  readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.mayra', 'persona.json');
  }

  getActiveMode(): MayraMode {
    if (!fs.existsSync(this.filePath)) {
      this.saveMode('normal', 'init');
      return 'normal';
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as {
        active_mode?: unknown;
        active_persona?: unknown;
      };
      // Migrate any legacy persona key strictly to 'normal' | 'gf'
      const raw = typeof parsed.active_mode === 'string'
        ? parsed.active_mode
        : typeof parsed.active_persona === 'string'
          ? parsed.active_persona
          : undefined;
      const resolved = resolveModeAlias(raw) ?? 'normal';
      if (parsed.active_persona !== undefined || parsed.active_mode !== resolved) {
        this.saveMode(resolved, 'migrate');
      }
      return resolved;
    } catch {
      this.saveMode('normal', 'recover');
      return 'normal';
    }
  }

  saveMode(
    mode: MayraMode,
    source = 'settings'
  ): {
    active_mode: MayraMode;
    spec: ModeSpec;
    source: string;
    updatedAt: string;
  } {
    const valid: MayraMode = mode === 'gf' ? 'gf' : 'normal';
    const updatedAt = new Date().toISOString();
    // Write ONLY the clean 2-mode schema (drops any legacy active_persona keys)
    const record = {
      active_mode: valid,
      source,
      updatedAt,
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
    return {
      active_mode: valid,
      spec: MODE_SPECS[valid],
      source,
      updatedAt,
    };
  }

  getEffectiveMode(focusLocked: boolean): MayraMode {
    if (focusLocked) return 'normal';
    return this.getActiveMode();
  }

  sanitizeForMode(text: string, focusLocked = false): string {
    return this.getEffectiveMode(focusLocked) === 'normal'
      ? sanitizeNormalModeText(text)
      : text;
  }

  formatPromptBlock(focusLocked = false): string {
    const effective = this.getEffectiveMode(focusLocked);
    const spec = MODE_SPECS[effective];
    if (focusLocked) {
      return `${spec.systemPrompt}\n- FOCUS LOCK ACTIVE: Stay strictly in Normal / Boss mode until the lock expires.`;
    }
    return spec.systemPrompt;
  }

  getStatus(focusLocked = false) {
    const stored = this.getActiveMode();
    const effective = this.getEffectiveMode(focusLocked);
    const spec = MODE_SPECS[effective];
    return {
      active_mode: effective,
      stored_mode: stored,
      focus_lock_enforced: focusLocked,
      prosody: {
        rate: spec.rate,
        wpm: spec.wpm,
        pitch: spec.pitch,
        styleHint: spec.styleHint,
      },
      modes: Object.values(MODE_SPECS).map((s) => ({
        id: s.id,
        label: s.label,
        rate: s.rate,
        pitch: s.pitch,
      })),
      filePath: this.filePath,
    };
  }
}
