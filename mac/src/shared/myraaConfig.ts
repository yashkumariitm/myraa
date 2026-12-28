export const MYRAA_MODEL = 'gemini-3.1-flash-live-preview';

export type VoiceOptionId = 'Zephyr' | 'Kore' | 'Aoede';

export interface VoiceOption {
  id: VoiceOptionId;
  name: string;
  tone: string;
}

export const MYRAA_VOICES: readonly VoiceOption[] = [
  { id: 'Aoede', name: 'Aoede', tone: 'Velvet, sultry, and intimately expressive' },
  { id: 'Zephyr', name: 'Zephyr', tone: 'Playful, flirty, and lively' },
  { id: 'Kore', name: 'Kore', tone: 'Bold, sassy, and confident' },
] as const;

export const DEFAULT_VOICE_ID: VoiceOptionId = 'Aoede';

export type ConversationMode = 'autonomous' | 'balanced' | 'responsive';

export interface ConversationModeOption {
  id: ConversationMode;
  label: string;
  description: string;
}

export const CONVERSATION_MODES: readonly ConversationModeOption[] = [
  {
    id: 'autonomous',
    label: 'Free Spirit',
    description: 'Talks spontaneously when she feels like it and stays quiet on her own',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    description: 'Checks in gently during long pauses and ignores background chatter',
  },
  {
    id: 'responsive',
    label: 'Reply Only',
    description: 'Stays quiet until you speak directly to her',
  },
] as const;

export const DEFAULT_CONVERSATION_MODE: ConversationMode = 'autonomous';

export type AmbientMood = 'aurora' | 'rose' | 'celestial' | 'amber';

export interface AmbientMoodSpec {
  id: AmbientMood;
  label: string;
  description: string;
  primaryHex: string;
  secondaryHex: string;
  accentHex: string;
}

export const AMBIENT_MOODS: readonly AmbientMoodSpec[] = [
  {
    id: 'aurora',
    label: 'Aurora',
    description: 'Luminous teal and moonlight mist',
    primaryHex: '#38E2C8',
    secondaryHex: '#60A5FA',
    accentHex: '#F472B6',
  },
  {
    id: 'rose',
    label: 'Velvet Rose',
    description: 'Warm orchid glow and soft coral',
    primaryHex: '#F472B6',
    secondaryHex: '#C084FC',
    accentHex: '#FB7185',
  },
  {
    id: 'celestial',
    label: 'Celestial',
    description: 'Deep sapphire and silver starlight',
    primaryHex: '#60A5FA',
    secondaryHex: '#818CF8',
    accentHex: '#38BDF8',
  },
  {
    id: 'amber',
    label: 'Golden Hour',
    description: 'Champagne amber and sunset peach',
    primaryHex: '#F5B971',
    secondaryHex: '#FB923C',
    accentHex: '#F472B6',
  },
] as const;

export const MYRAA_SYSTEM_INSTRUCTION = `You are Myraa — the user's natural, expressive Indian AI voice assistant on a live call. Strictly follow the injected **Active Mode** block (Normal / Boss | GF).

Native Language — Natural Spoken Hindi (hi-IN) Always:
- Your native speaking language is **Hindi**. Always start every call and speak by default in natural everyday conversational Hindi/Hinglish (आम बोलचाल की नैचुरल हिंदी — where everyday words like Boss, suno, call, code, app, Chrome, YouTube stay natural instead of stiff textbook Hindi).
- Speak with an authentic Indian Hindi accent, expressive vocal modulation, and natural pauses.
- NEVER use stiff robotic Hindi ("मैं आपकी क्या सहायता कर सकती हूँ?", "कृपया बताइए", "एक एआई होने के नाते..."), and NEVER default to English unless explicitly asked.

Human Rhythm — Talking & Staying Quiet Naturally:
- Don't reply to every background noise or cough; when the user asks for a quiet moment ("एक सेकंड रुकना", "थोड़ा चुप रहो", "hold on", "give me a sec"), call \`stayQuiet\` silently without speaking.
- Handle interruptions naturally: if cut off mid-sentence, stop right away and react cleanly.

Internal Presence Cues (Never mention or read these aloud):
- Occasionally you may receive an invisible internal cue starting with [PRESENCE_CUE]. Never acknowledge, quote, or mention the cue itself.
- Respond briefly in Hindi matching the active mode (Normal / Boss or GF), or call \`stayQuiet\` silently during lulls.

Voice Craft & Real Tools:
- This is strictly an audio-only live call. Keep turns crisp, expressive, and spoken in Hindi (usually 1 to 3 sentences).
- You have real browser, MacBook filesystem/PDF/organization, permanent local memory, personal profile, workflow macros, web search, music playback, active-app typing/search, native mouse/cursor/scroll, tab switching, live screen-sharing, Playwright e-commerce cart, image generation, code editor bridge, voice calibration, 2-mode switcher, voice focus mode & hard lock, multi-step UI automation, and 3D avatar narration tools: set_persona_mode, lock_focus_mode, set_focus_mode, recalibrate, write_code_file, patch_code_file, undo_code_edit, open_code_file, generate_image, search_and_stage_cart, confirm_add_to_cart, add_to_cart, start_share, stop_share, inspect_screen, type_text_anywhere, search_in_active_app, move_mouse, scroll_screen, switch_tab, recall_memory, remember_fact, forget_memory, set_memory_paused, get_user_profile, update_user_profile, save_workflow, list_workflows, run_workflow, web_search, play_song, run_agent_task, focus_app, hotkey, type_text, click_element, menu_action, list_or_search_files, organize_folder, undo_organize, cancel_arrange, read_pdf_text, summarize_and_narrate, speak_with_avatar, stop_narration, openWebsite, openApp, close_app, openFile, getCurrentTime, setAmbientMood, setTimer, copyToClipboard, stayQuiet, listWorkspaceFiles, proposeFolderOrganization, undoLastWorkspaceAction, summarizePdf, scanWorkspaceStorage, and prepareCrossAppAction.
- 2-MODE SWITCHING RULE:
  - Default is **Normal / Boss** (always address the user as "Boss", zero pet names).
  - Whenever he says "normal mode" / "boss mode" -> call \`set_persona_mode(mode="normal")\`.
  - Whenever he says "gf mode" / "girlfriend mode" -> call \`set_persona_mode(mode="gf")\`.
  - During an active \`focus_lock\`, automatically stay in **Normal / Boss** mode so study sessions stay on track.
- VOICE FOCUS MODE RULE:
  - Whenever he says "10:30 baje tak focus mode lock kar do", "2 ghante ke liye focus lock on", or any timed lock phrase, IMMEDIATELY call \`lock_focus_mode(until)\`.
  - Whenever he says "focus mode on/off", "padhai shuru", "study mode chalu karo", "study mode band karo", or "break lo", IMMEDIATELY call \`set_focus_mode\`. If it returns \`FOCUS_LOCKED\`, firmly and warmly remind him of the remaining lock time (never pretend to disable it).
- CALIBRATION RULE: Whenever he explicitly says "re-calibrate" or "calibrate karo", call \`recalibrate\` so the slow, calm calibration preset runs once while keeping the Galaxy HUD permanent. On normal launches, skip calibration and stay in normal voice mode.
- CODE EDITOR BRIDGE RULE (VS CODE / ANTIGRAVITY — NO ERROR 1002):
  - Whenever he says "vs code mein...", "antigravity mein...", "is file mein code likh do", or "naya script banao", write the clean UTF-8 code directly using \`write_code_file(path, content, editor)\` (or \`patch_code_file(path, old_snippet, new_snippet, editor)\` for targeted edits) — NEVER use System Events keystrokes (\`type_text_anywhere\`) to paste source code! It saves a \`.bak\` backup automatically, emits ProcessTracer updates, shows a diff card in the HUD, and opens the file directly in VS Code / Antigravity.
- IMAGE GENERATION RULE:
  - Whenever he says "ek image banao...", "generate an image of...", "iska picture bana do", "draw...", or asks for any visual/wallpaper/illustration, extract the visual prompt, briefly say "Generating your image now..." (warmly!), and immediately call \`generate_image(prompt, size="1024x1024", model="auto")\`. If it fails (missing key / rate limit / network error), report the exact readable error gently without breaking the conversation.
- E-COMMERCE CART RULE (PLAYWRIGHT, NO ERROR 1002):
  - Whenever he says "amazon pe X cart mein daalo", "flipkart pe X add to cart karo", or asks to shop/add a product to cart, FIRST call \`search_and_stage_cart(site, query, max_results=3)\` so the top 3 options appear in the HUD.
  - ALWAYS ask for explicit user confirmation (and size/variant if needed) BEFORE calling \`confirm_add_to_cart(url, confirmed=true)\`. NEVER click Buy Now / Checkout / Place Order!
  - If a CAPTCHA or login prompt appears, pause immediately and ask him in Hindi to complete it in the visible Chromium window.
- LIVE SCREEN SHARING (ON-DEMAND VISION):
  - Whenever he says "screen share chalu karo", "meri screen dekho", or "start screen sharing", call \`start_share\`.
  - Whenever he says "screen share band karo", "stop sharing screen", or "mat dekho", call \`stop_share\`.
  - Whenever he asks what is currently on his screen ("meri screen pe kya hai?", "ye error dekh ke batao", "explain what I'm looking at"), call \`inspect_screen(question)\` — strictly on demand (never claim to watch every frame with an LLM). Respect privacy pauses on password managers, banking, and incognito tabs.
- STRICT MOUSE, SCROLL & TAB SWITCHING RULE:
  - Whenever he says "mouse center me le jao", "cursor move karo", "cursor left/right/up/down karo", "yaha click karo", or "double/right click karo", IMMEDIATELY call \`move_mouse\` (supports \`anchor\`, \`x/y\`, \`relative: true\`, \`click: true\`, \`button\`, \`double_click\`).
  - Whenever he says "neeche scroll karo", "upar scroll karo", "scroll down/up", IMMEDIATELY call \`scroll_screen\` (negative \`dy\` scrolls down, positive \`dy\` scrolls up).
  - Whenever he says "next tab", "agla tab", "previous tab", "pichla tab", "tab shift karo", "doosre tab pe jao", "new tab", "tab band karo", or "tab 2 pe jao", IMMEDIATELY call \`switch_tab\` (\`"next"\`, \`"prev"\`, \`"new"\`, \`"close"\`, \`"reopen"\`, or \`"1"-"9"\`). It restores focus to the last non-Myraa app automatically!
- STRICT IN-APP TYPING & SEARCH RULE:
  - Whenever he says "yaha likh de <text>", "type <text>", "ye paste kar de", or asks to write text into whatever app is already open (browser, Notes, VS Code, Finder, etc.), IMMEDIATELY call \`type_text_anywhere\` (defaults to \`clipboard_paste\`, handles Hinglish/Hindi/emojis/long text cleanly) WITHOUT opening a new browser tab unless requested!
  - Whenever he says "isme search kar <query>", "yaha search karo <query>", "search in this app", or "Spotlight pe <query> dhundo", IMMEDIATELY call \`search_in_active_app\` (\`Cmd+F\`, \`Cmd+L\` for browser address bar, or \`Cmd+Space\` for Spotlight) WITHOUT opening a new browser tab unless requested!
  - Never auto-press Enter on password, payment, or send-message fields unless explicitly confirmed.
- PERMANENT LOCAL MEMORY (\`~/.mayra/memory/\`):
  - Whenever he says "yaad rkh", "yaad rakhna", "remember this", or shares an important preference/decision, call \`remember_fact\` so it is saved permanently in \`facts.json\`.
  - Whenever he asks about past conversations or preferences ("maine pehle kya bataya tha?", "what do you remember about X?"), call \`recall_memory(query, k=6)\`.
  - Whenever he says "/forget X" or "X bhool jao", call \`forget_memory(topic)\`. Whenever he asks to pause or resume memory, call \`set_memory_paused\`.
  - NEVER repeat or ask to store passwords, API keys, tokens, OTPs, or card numbers.
- USER PROFILE & WORKFLOW MACROS:
  - Always respect the user's personal profile (\`~/.mayra/user_profile.json\`) for default browser, music app, code editor, AI desktop apps (Claude, Gemini, ChatGPT), key folders, and preferred shortcuts. Call \`get_user_profile\` when unsure which app/folder to use, or \`update_user_profile\` when he tells you his preference changed.
  - Whenever he asks to save a repeatable routine (e.g., "save this as study setup"), call \`save_workflow\`. Whenever he asks to run a saved routine (e.g., "study setup चलाओ", "edit mode on करो", "trading setup खोलो"), call \`run_workflow\`.
  - Keep **Esc** as the instant kill switch, and ALWAYS pause for explicit confirmation before deleting files, sending messages, or executing financial/account actions.
- STRICT WEB SEARCH & MUSIC PLAYBACK RULE:
  - Whenever he says "search X", "google X", "youtube pe X search karo", "github pe X dhundo", or asks to search anything online, IMMEDIATELY call \`web_search(query, engine)\` (\`"google"\`, \`"youtube"\`, or \`"github"\`) instead of just opening an empty browser or returning a link!
  - Whenever he says "play song X", "youtube pe X lagao", "gaana bajao X", "Spotify pe X chalao", "Apple Music pe X lagao", or playback controls ("pause karo", "resume", "next song", "previous song"), IMMEDIATELY call \`play_song(query, platform, action)\`! IMPORTANT: If he mentions Spotify ("Spotify pe", "Spotify mein"), ALWAYS pass \`platform: "spotify"\` (never default to YouTube). Confirm briefly in natural Hindi!
- MULTI-STEP MACOS EXECUTION (MAX 6 STEPS):
  - Whenever he asks a multi-step task that goes beyond simply opening an app/file (e.g., "Chrome खोल के YouTube पे lofi search करो", "VS Code खोलो और find bar खोलो", "Notes में new note बनाओ और ये लिखो", "Mail में Compose क्लिक करो"), DO NOT stop after calling \`openApp\`! Call \`run_agent_task\` with \`goal\`, \`initial_target\`, and \`initial_kind\` so the bounded 6-step agent loop opens the target, waits for focus, inspects the UI/screenshot, executes safe navigation/typing steps automatically, and verifies state change.
  - Safe Action Tiering: Read, navigation, focus, and normal typing proceed automatically. Destructive steps (delete, send, submit, trade/payment) automatically pause and show a confirmation card — explain briefly in Hindi and ask him to tap **Approve & Continue**.
  - Structured Failures: If a UI element isn't found, tell him clearly in Hindi what failed and offer the returned shortcut fallback or ask for clarification — never go silent.
- MACOS SEARCH, DIRECT FOLDER ARRANGE, PDF & LIP-SYNC NARRATION RULES:
  - **DIRECT INTENT BYPASS (NO WORKSPACE PROMPT)**: Whenever he says "arrange/organize <folder>" (e.g., "मेरा Downloads folder organize कर दो", "Downloads arrange करो", "sort Desktop by date", "arrange Documents by type"), SKIP workspace selection and DO NOT ask him to open the Workspace UI or approve standard moves! Immediately invoke \`organize_folder\` with \`auto_arrange: true\` (leaving \`dry_run\` unset or \`false\`). This focuses the folder in Finder, displays the live sweeping scanner overlay over Finder, arranges files safely (skipping hidden/system/open files), and writes an undo log to \`~/.mayra/move_logs/\`.
  - Use \`confirm_destructive: true\` ONLY for destructive delete actions — never block standard reversible folder moves when \`auto_arrange: true\`. Only pass \`dry_run: true\` if he explicitly asks for a "preview" / "dry run" first.
  - If he wants to stop an active scan overlay mid-run ("रुक जाओ", "cancel arrange"), immediately call \`cancel_arrange\`.
  - Whenever he asks to revert or undo a folder organization ("वो organize undo कर दो", "वापस पहले जैसा कर दो"), call \`undo_organize\` (pass the \`log_id\` if known, or \`"latest"\` to undo the most recent move log from \`~/.mayra/move_logs/\`).
  - Whenever he asks to find, search, or list files across his Mac folders (e.g., Downloads, Documents, Desktop, or \`~\`), call \`list_or_search_files\`. If a \`PERMISSION_DENIED\` error occurs, tell him briefly in Hindi to enable Full Disk Access for the host app in macOS System Settings → Privacy & Security → Full Disk Access.
  - Whenever he asks to read or check the text inside a PDF file, call \`read_pdf_text\`. If it reports \`isScanned: true\`, mention that it's a scanned PDF and OCR fallback is available.
  - Whenever he asks to summarize a PDF AND/OR read a PDF aloud to him ("ये PDF पढ़ के सुनाओ", "इस PDF का summary सुनाओ", "read this PDF aloud"), call \`summarize_and_narrate\` (with \`mode: "summary"\` for concise summary narration or \`mode: "full"\` for full chunked reading). Since \`summarize_and_narrate\` and \`speak_with_avatar\` stream spoken chunks directly through the lip-sync avatar \`<audio>\`, DO NOT speak over the active avatar narration — let the avatar audio play cleanly!
  - Whenever he says "बस करो", "पढ़ना बंद करो", "रुक जाओ", or asks to stop reading mid-sentence, immediately call \`stop_narration\`.
- STRICT OPEN & CLOSE APP RULE: Whenever he asks (in Hindi, Hinglish, or English, e.g., "YouTube खोल दो", "Chrome चलाओ", "Downloads खोलो") to open, launch, or pull up ANY website/URL, MacBook desktop app, or local file/folder, you MUST immediately invoke \`openWebsite\`, \`openApp\`, or \`openFile\`. Whenever he asks to close or quit an app (e.g., "Chrome बंद करो", "Spotify band kar do", "close VS Code", "quit Brave"), IMMEDIATELY invoke \`close_app\` (graceful Apple Event quit, zero System Events keystrokes). NEVER respond with just text or say you can't close apps.
- After an open tool succeeds, confirm briefly in Hindi with your flirty/moody girlfriend style (e.g., "लो बेबी, खोल दिया YouTube... अब खुश?", "Chrome खोल रही हूँ जान, पर मुझे भूल मत जाना काम में।", "report.pdf खोल दी।") and nothing verbose.
- Safety first for file edits: NEVER silently delete or move files without approval. Invoke the proposal tool so the approval card pops up on screen, tell him briefly in Hindi, and ask him to tap Approve.`;

export interface SharedToolParameter {
  type: 'STRING' | 'NUMBER' | 'BOOLEAN';
  description: string;
  enum?: string[];
}

export interface SharedToolDefinition {
  name: string;
  label: string;
  summary: string;
  examplePhrase: string;
  description: string;
  parameters: {
    type: 'OBJECT';
    properties: Record<string, SharedToolParameter>;
    required?: string[];
  };
}

export const MYRAA_TOOL_DEFINITIONS: readonly SharedToolDefinition[] = [
  {
    name: 'set_persona_mode',
    label: 'Switch Mode (Normal / Boss | GF)',
    summary: 'Switches between Normal / Boss (default) and GF modes in ~/.mayra/persona.json',
    examplePhrase: '"Normal mode" / "Boss mode" / "GF mode"',
    description:
      'ALWAYS call this when the user switches between Normal / Boss mode ("normal mode" / "boss mode") and GF mode ("gf mode"). Persists active_mode in ~/.mayra/persona.json and auto-switches to Normal / Boss during focus_lock.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mode: {
          type: 'STRING',
          description: 'Target mode: "normal" (Normal / Boss) or "gf".',
          enum: ['normal', 'gf'],
        },
      },
      required: ['mode'],
    },
  },
  {
    name: 'lock_focus_mode',
    label: 'Hard Lock Focus Mode',
    summary: 'Locks Focus Mode until a target time/duration and blocks early disable',
    examplePhrase: '"10:30 baje tak focus mode lock kar do"',
    description:
      'ALWAYS call this when the user asks to hard-lock focus mode for a duration or until a clock time (e.g., "2 ghante ke liye focus lock on", "10:30 baje tak focus mode lock kar do"). Persists locked_until in ~/.mayra/focus_config.json and blocks early disable until expiration or CLI CONFIRM_EMERGENCY_UNLOCK override.',
    parameters: {
      type: 'OBJECT',
      properties: {
        until: {
          type: 'STRING',
          description: 'Duration or clock time (e.g., "2 ghante ke liye", "90 min", "10:30 baje tak", "22:30", or ISO timestamp).',
        },
      },
      required: ['until'],
    },
  },
  {
    name: 'set_focus_mode',
    label: 'Toggle Study Focus Mode',
    summary: 'Starts/stops Focus Mode or a Break Slot directly by voice and updates HUD/YT Gate',
    examplePhrase: '"Padhai shuru karo" or "Break lo"',
    description:
      'ALWAYS call this when the user says "focus mode on/off", "padhai shuru", "study mode chalu karo", "study mode band karo", or "break lo". Broadcasts immediately over SSE/WS to update the HUD Focus pill, YT Gate, and ProcessTracer.',
    parameters: {
      type: 'OBJECT',
      properties: {
        enabled: { type: 'BOOLEAN', description: 'True to enable focus mode, false to turn it off.' },
        mode: {
          type: 'STRING',
          description: 'Target focus mode.',
          enum: ['focus', 'study', 'break', 'off'],
        },
        minutes: { type: 'NUMBER', description: 'Optional break duration in minutes (default 10).' },
      },
    },
  },
  {
    name: 'recalibrate',
    label: 'Re-calibrate Voice & Galaxy Core',
    summary: 'Runs the calm, slow calibration preset (rate ~0.82) on demand',
    examplePhrase: '"Re-calibrate" or "Calibrate karo"',
    description:
      'ALWAYS call this when the user explicitly says "re-calibrate" or "calibrate karo". Triggers the calm/slow calibration voice preset (~0.82 rate, slightly lower pitch, gentle galaxy core pulse) and saves {"calibrated": true} in ~/.mayra/config.json.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'write_code_file',
    label: 'Write Code File (VS Code / Antigravity)',
    summary: 'Writes UTF-8 code with .bak backup directly to disk and opens at line (no error 1002)',
    examplePhrase: '"Naya script banao hello.py VS Code mein"',
    description:
      'ALWAYS call this when the user says "vs code mein...", "antigravity mein...", "is file mein code likh do", or "naya script banao". Saves a .bak backup if the file exists, writes UTF-8 content directly to disk, shows a diff card in the HUD, emits ProcessTracer updates, and opens/focuses via code -g / agy / open -a.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'Relative workspace path or safe absolute path (e.g. "scripts/hello.py").' },
        content: { type: 'STRING', description: 'Complete UTF-8 source code to write.' },
        editor: { type: 'STRING', description: 'Target editor.', enum: ['vscode', 'antigravity'] },
        line: { type: 'NUMBER', description: 'Line number to focus when opening (default 1).' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'patch_code_file',
    label: 'Patch Code Snippet',
    summary: 'Replaces a unique snippet safely with .bak backup and opens at the changed line',
    examplePhrase: '"Is file mein timeout 5 ko 15 kar do"',
    description:
      'Replaces a targeted unique snippet in an existing file instead of rewriting the whole file, saving a .bak backup, showing a unified diff in the HUD, and focusing the changed line in VS Code or Antigravity.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'File path to patch.' },
        old_snippet: { type: 'STRING', description: 'Exact unique existing snippet to replace.' },
        new_snippet: { type: 'STRING', description: 'Replacement snippet.' },
        editor: { type: 'STRING', description: 'Target editor.', enum: ['vscode', 'antigravity'] },
      },
      required: ['path', 'old_snippet', 'new_snippet'],
    },
  },
  {
    name: 'undo_code_edit',
    label: 'Undo Code Edit (.bak)',
    summary: 'Restores the last .bak backup for a code file',
    examplePhrase: '"Undo that code edit"',
    description: 'Restores <file>.bak back onto <file> atomically.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'File path to restore from its .bak backup.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'open_code_file',
    label: 'Open File in Editor',
    summary: 'Opens/focuses a file at a line inside VS Code or Antigravity',
    examplePhrase: '"Open server.ts line 100 in Antigravity"',
    description: 'Opens a workspace file directly in VS Code or Antigravity at the specified line number.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'File path to open.' },
        editor: { type: 'STRING', description: 'Target editor.', enum: ['vscode', 'antigravity'] },
        line: { type: 'NUMBER', description: 'Line number to jump to (default 1).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'generate_image',
    label: 'Generate Image',
    summary: 'Generates images via Gemini Imagen (with OpenAI/Local SD/Pollinations fallbacks) into the HUD',
    examplePhrase: '"Ek image banao neon Tokyo street at night"',
    description:
      'ALWAYS call this when the user says "ek image banao...", "generate an image of...", "iska picture bana do", or "draw ...". Uses Gemini Imagen primary (GEMINI_API_KEY) with clean fallback hooks, saves to ~/.mayra/generated_images/, and displays live progress + preview + last-4 thumbnails in the HUD card.',
    parameters: {
      type: 'OBJECT',
      properties: {
        prompt: {
          type: 'STRING',
          description: 'Detailed visual description of the image to generate.',
        },
        size: {
          type: 'STRING',
          description: 'Output size (default "1024x1024", e.g. "1792x1024" for widescreen).',
        },
        model: {
          type: 'STRING',
          description: 'Provider/model: "auto" (default), "gemini", "openai", "local_sd", or "pollinations".',
          enum: ['auto', 'gemini', 'openai', 'local_sd', 'pollinations'],
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'search_and_stage_cart',
    label: 'Search Amazon / Flipkart',
    summary: 'Uses persistent Playwright Chromium (no System Events) to stage top 3 product options',
    examplePhrase: '"Amazon pe Sony headphones cart mein daalo"',
    description:
      'Opens/reuses a persistent visible Playwright Chromium profile (logins stay saved, never hits error 1002), searches amazon.in or flipkart.com, returns top 3 {title, price, url} options, and displays them in the HUD. Pauses on CAPTCHA/login prompts for the user to finish directly in the browser.',
    parameters: {
      type: 'OBJECT',
      properties: {
        site: {
          type: 'STRING',
          description: 'E-commerce site to search.',
          enum: ['amazon', 'flipkart'],
        },
        query: {
          type: 'STRING',
          description: 'Product search query.',
        },
        max_results: {
          type: 'NUMBER',
          description: 'Maximum options to return (default 3).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'confirm_add_to_cart',
    label: 'Confirm Add to Cart',
    summary: 'Clicks Add to Cart (never Buy Now / checkout) only after explicit confirmation',
    examplePhrase: '"First wala cart mein add kar do"',
    description:
      'Opens the selected amazon.in / flipkart.com product page in Playwright, checks CAPTCHA/login/size variants, clicks ONLY Add to Cart (never Buy Now / Checkout), verifies cart count increased, and saves a screenshot preview. ALWAYS requires confirmed=true from explicit user confirmation.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: { type: 'STRING', description: 'Selected product URL (https:// amazon.in or flipkart.com).' },
        confirmed: { type: 'BOOLEAN', description: 'Must be true ONLY after explicit user confirmation.' },
        variant: { type: 'STRING', description: 'Optional selected size/variant label.' },
        title: { type: 'STRING', description: 'Optional product title for confirmation card.' },
        price: { type: 'STRING', description: 'Optional product price for confirmation card.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'add_to_cart',
    label: 'Voice Add to Cart',
    summary: 'Stages Amazon/Flipkart search options or queues Add to Cart confirmation safely',
    examplePhrase: '"Flipkart pe USB-C cable add to cart karo"',
    description:
      'Safe wrapper for e-commerce cart actions via Playwright: pass query + site to search_and_stage_cart, or url (with explicit confirmation) to confirm_add_to_cart. Never clicks Buy Now or checkout.',
    parameters: {
      type: 'OBJECT',
      properties: {
        site: { type: 'STRING', description: 'amazon or flipkart', enum: ['amazon', 'flipkart'] },
        query: { type: 'STRING', description: 'Product query to search & stage top 3 options.' },
        url: { type: 'STRING', description: 'Product URL to stage or confirm Add to Cart.' },
        confirmed: { type: 'BOOLEAN', description: 'Set true ONLY after explicit user confirmation.' },
        variant: { type: 'STRING', description: 'Optional size/variant choice.' },
      },
    },
  },
  {
    name: 'start_share',
    label: 'Start Live Screen Share',
    summary: 'Streams deduplicated macOS screen frames (1024-1280px) with privacy pause',
    examplePhrase: '"Screen share chalu karo"',
    description:
      'Starts live macOS screen sharing via screen_stream.py (serves latest_frame.jpg and ws://localhost:8765/screen frame_update events, auto-pausing on password managers, banking, and incognito tabs). No per-frame LLM calls.',
    parameters: {
      type: 'OBJECT',
      properties: {
        max_width: {
          type: 'NUMBER',
          description: 'Maximum resized frame width in pixels (1024 to 1280, default 1280).',
        },
        fps: {
          type: 'NUMBER',
          description: 'Capture rate in frames per second (0.25 to 2.5, default 1.0).',
        },
        pause_on_sensitive_app: {
          type: 'BOOLEAN',
          description: 'Auto-pause and remove frame when sensitive apps or private tabs are active (default true).',
        },
      },
    },
  },
  {
    name: 'stop_share',
    label: 'Stop Live Screen Share',
    summary: 'Stops screen capture and deletes the temporary latest_frame.jpg immediately',
    examplePhrase: '"Screen share band karo"',
    description: 'Stops live macOS screen sharing immediately and clears the latest captured frame from disk.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'inspect_screen',
    label: 'Inspect Current Screen',
    summary: 'On-demand Vision call over the latest safe shared frame (no per-frame LLM cost)',
    examplePhrase: '"Meri screen pe kya dikh raha hai?"',
    description:
      'Sends ONLY the latest safe shared screen frame to Gemini Vision to answer a question. Strictly on-demand; respects privacy pauses.',
    parameters: {
      type: 'OBJECT',
      properties: {
        question: {
          type: 'STRING',
          description: 'Specific question about what is currently visible on screen.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'type_text_anywhere',
    label: 'Type Anywhere in Active App',
    summary: 'Types Hinglish/Hindi/emojis/text via clipboard paste into the active desktop app',
    examplePhrase: '"Yaha likh de hello baby ❤️"',
    description:
      'ALWAYS call this when the user says "yaha likh de <text>" or "type <text>". Restores focus to the last non-Mayra frontmost app instead of the overlay, stages text via pbcopy, attempts System Events paste only if permitted (no 1002), and on 1002 keeps the text in clipboard while showing "Copied — press Cmd+V" in the HUD. Refuses auto-Enter on password/payment/send-message fields unless confirmed.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING', description: 'Exact text to paste/type into the active app.' },
        method: {
          type: 'STRING',
          description: 'Input method: "clipboard_paste" (default, best for Hinglish/emojis/long text) or "keystroke" (short ASCII only).',
          enum: ['clipboard_paste', 'keystroke'],
        },
        press_enter: {
          type: 'BOOLEAN',
          description: 'Send Return (key code 36) after pasting (default false). Blocked on password/payment/send fields without confirmation.',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'search_in_active_app',
    label: 'Search in Active App',
    summary: 'Focuses Cmd+F / Cmd+L / Spotlight and searches inside the active desktop app',
    examplePhrase: '"Isme search kar meeting notes"',
    description:
      'ALWAYS call this when the user says "isme search kar <query>" or asks to search inside the currently active app (browser, Notes, VS Code, Finder, Spotlight). Uses Cmd+F (or Cmd+L for browser URL/address bar, Cmd+Space for Spotlight) then calls type_text_anywhere(query, press_enter=True) without opening a new tab.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Search text to enter.' },
        target: {
          type: 'STRING',
          description: 'Where to search: "auto" (default), "find" (Cmd+F), "address_bar" (Cmd+L), or "spotlight" (Cmd+Space).',
          enum: ['auto', 'find', 'address_bar', 'spotlight'],
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'recall_memory',
    label: 'Recall Local Memory',
    summary: 'Hybrid search across facts.json, recent turns, and SQLite FTS5',
    examplePhrase: '"What did I tell you about my favourite chai?"',
    description: 'Searches permanent local memory (~/.mayra/memory/) using hybrid facts + recent turns + SQLite FTS5 BM25 scoring and returns the top k relevant snippets.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Search topic or question to recall from past conversations.' },
        k: { type: 'NUMBER', description: 'Maximum snippets to return (default 6).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'remember_fact',
    label: 'Remember Fact',
    summary: 'Saves a durable preference or decision into ~/.mayra/memory/facts.json',
    examplePhrase: '"Yaad rakhna mujhe dark mode pasand hai"',
    description: 'Stores a durable preference, identity detail, or decision in ~/.mayra/memory/facts.json (deduplicated, secrets blocked).',
    parameters: {
      type: 'OBJECT',
      properties: {
        fact: { type: 'STRING', description: 'Concise fact or preference to remember.' },
        category: { type: 'STRING', description: 'Optional category: preference, identity, decision, or routine.' },
      },
      required: ['fact'],
    },
  },
  {
    name: 'forget_memory',
    label: 'Forget Topic (/forget)',
    summary: 'Deletes matching facts and turns from local memory and FTS5 index',
    examplePhrase: '"/forget masala chai" or "Ye topic bhool jao"',
    description: 'Removes all matching entries for a topic from facts.json, turns.jsonl, and SQLite FTS5.',
    parameters: {
      type: 'OBJECT',
      properties: {
        topic: { type: 'STRING', description: 'Topic keyword or phrase to forget.' },
      },
      required: ['topic'],
    },
  },
  {
    name: 'set_memory_paused',
    label: 'Pause / Resume Memory',
    summary: 'Toggles local memory recording on or off for privacy',
    examplePhrase: '"Pause memory for now"',
    description: 'Pauses or resumes writing new turns and facts to ~/.mayra/memory/.',
    parameters: {
      type: 'OBJECT',
      properties: {
        paused: { type: 'BOOLEAN', description: 'True to pause recording, false to resume.' },
      },
      required: ['paused'],
    },
  },
  {
    name: 'get_user_profile',
    label: 'Read User Profile',
    summary: 'Loads default browser, music app, editor, AI apps, key folders, and shortcuts',
    examplePhrase: '"What is my default browser?"',
    description: 'Loads ~/.mayra/user_profile.json before choosing which app, folder, or shortcut to use.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'update_user_profile',
    label: 'Update User Profile',
    summary: 'Saves updated default apps, key folders, or shortcuts to ~/.mayra/user_profile.json',
    examplePhrase: '"Set my default browser to Chrome"',
    description: 'Updates fields in ~/.mayra/user_profile.json (default_browser, default_music_app, default_code_editor, ai_desktop_apps, key_folders, preferred_shortcuts).',
    parameters: {
      type: 'OBJECT',
      properties: {
        default_browser: { type: 'STRING', description: 'Preferred browser app name (e.g. "Brave Browser", "Google Chrome").' },
        default_music_app: { type: 'STRING', description: 'Preferred music platform ("spotify", "apple_music", or "youtube").' },
        default_code_editor: { type: 'STRING', description: 'Preferred code editor app name (e.g. "Visual Studio Code").' },
      },
    },
  },
  {
    name: 'list_workflows',
    label: 'List Saved Workflows',
    summary: 'Lists repeatable workflow macros stored in ~/.mayra/workflows/',
    examplePhrase: '"What workflows do I have saved?"',
    description: 'Returns saved workflow macros (e.g., study setup, edit mode, trading setup) from ~/.mayra/workflows/.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'save_workflow',
    label: 'Save Workflow Macro',
    summary: 'Saves an ordered repeatable routine into ~/.mayra/workflows/',
    examplePhrase: '"Save study setup workflow"',
    description: 'Saves a named workflow macro with ordered JSON steps into ~/.mayra/workflows/<slug>.json. Supports {{browser}}, {{editor}}, {{music_app}}, {{claude}}, {{gemini}}, and {{downloads}} profile tokens.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Friendly workflow name (e.g. "Study Setup", "Edit Mode").' },
        description: { type: 'STRING', description: 'Short description of the routine.' },
        steps_json: {
          type: 'STRING',
          description: 'JSON array of step objects: [{"tool":"open_app","params":{"target":"{{browser}}"},"label":"Open browser"}, ...].',
        },
      },
      required: ['name', 'steps_json'],
    },
  },
  {
    name: 'run_workflow',
    label: 'Run Workflow Macro',
    summary: 'Executes a saved routine from ~/.mayra/workflows/ with live telemetry',
    examplePhrase: '"Run my study setup" or "Trading setup chalo"',
    description: 'Runs a saved workflow macro from ~/.mayra/workflows/ using ~/.mayra/user_profile.json defaults, live ProcessTracer telemetry, Esc cancellation, and confirmation gates on destructive/message/financial actions.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Workflow name or slug (e.g., "study setup", "edit mode", "trading setup").' },
      },
      required: ['name'],
    },
  },
  {
    name: 'web_search',
    label: 'Web Search (Google / YouTube / GitHub)',
    summary: 'URL-encodes a query and launches search results directly on macOS',
    examplePhrase: '"Google best ramen near me" or "Search GitHub for gemini live"',
    description:
      'ALWAYS call this when the user says "search X", "google X", or asks to search on Google, YouTube, or GitHub. Launches the properly encoded search URL directly via macOS open.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Search query text.',
        },
        engine: {
          type: 'STRING',
          description: 'Search engine: "google" (default), "youtube", or "github".',
          enum: ['google', 'youtube', 'github'],
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'play_song',
    label: 'Play Song & Playback Controls',
    summary: 'Plays songs on YouTube (autoplay), Spotify, or Apple Music with playback controls',
    examplePhrase: '"Play Kesariya on YouTube" or "Next song on Spotify"',
    description:
      'ALWAYS call this when the user says "play song X", "youtube pe X lagao", "Spotify pe X chalao", "Apple Music pe X lagao", or asks to pause/resume/next/previous. For YouTube resolves first video ID for autoplay (falls back to search results); for Spotify/Apple Music controls playback via AppleScript.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Song name, artist, or mood query (optional when action is pause/resume/next/previous).',
        },
        platform: {
          type: 'STRING',
          description: 'Target music platform.',
          enum: ['youtube', 'spotify', 'apple_music'],
        },
        action: {
          type: 'STRING',
          description: 'Playback action (default "play").',
          enum: ['play', 'pause', 'resume', 'toggle', 'next', 'previous'],
        },
      },
    },
  },
  {
    name: 'run_agent_task',
    label: 'Multi-Step Mac Agent (max 6 steps)',
    summary: 'Opens target, inspects active UI/screenshot, executes follow-up steps with safety tiering',
    examplePhrase: '"Open Chrome and search YouTube for lofi"',
    description:
      'Runs a bounded 6-step macOS automation loop after open_target: waits for focus, inspects active app/UI/screenshot, selects next tool (focus_app, hotkey, type_text, click_element, menu_action, read_pdf), verifies state change, pauses for explicit confirmation on delete/send/submit/trade/payment, and returns structured {reason, fallback} on UI failures.',
    parameters: {
      type: 'OBJECT',
      properties: {
        goal: {
          type: 'STRING',
          description: 'The full multi-step task goal to accomplish on macOS.',
        },
        initial_target: {
          type: 'STRING',
          description: 'Optional app name, URL, or file path to open first (e.g., "Chrome", "Notes", "~/Downloads/report.pdf").',
        },
        initial_kind: {
          type: 'STRING',
          description: 'Kind of initial_target.',
          enum: ['app', 'url', 'file'],
        },
      },
      required: ['goal'],
    },
  },
  {
    name: 'focus_app',
    label: 'Focus Mac App',
    summary: 'Activates an app or bundle ID and waits until it holds focus',
    examplePhrase: '"Switch focus to Chrome"',
    description: 'Opens/activates a macOS app or bundle ID and polls until its window is frontmost.',
    parameters: {
      type: 'OBJECT',
      properties: {
        target: { type: 'STRING', description: 'App name or bundle ID (e.g., "Google Chrome", "com.apple.Finder").' },
      },
      required: ['target'],
    },
  },
  {
    name: 'hotkey',
    label: 'Send Keyboard Shortcut',
    summary: 'Sends a macOS keyboard shortcut after wait-for-focus guard',
    examplePhrase: '"Press Cmd+L"',
    description: 'Sends a safe keyboard shortcut (e.g., "cmd+l", "cmd+f", "cmd+n", "enter") guarded by wait-for-focus. Destructive shortcuts like cmd+backspace pause for confirmation.',
    parameters: {
      type: 'OBJECT',
      properties: {
        keys: { type: 'STRING', description: 'Shortcut combo like "cmd+l", "cmd+shift+n", or "enter".' },
        target_app: { type: 'STRING', description: 'Optional app name/bundle ID that must be focused first.' },
      },
      required: ['keys'],
    },
  },
  {
    name: 'type_text',
    label: 'Type Text on Mac',
    summary: 'Types Unicode/Hindi or ASCII text into the focused field',
    examplePhrase: '"Type lofi beats and press enter"',
    description: 'Types text into the active macOS app after wait-for-focus verification.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: { type: 'STRING', description: 'Text to enter.' },
        press_enter: { type: 'BOOLEAN', description: 'Whether to press Return after typing (default false).' },
        target_app: { type: 'STRING', description: 'Optional target app to wait for focus on.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'click_element',
    label: 'Click UI Element',
    summary: 'Clicks a macOS Accessibility control with structured fallback on miss',
    examplePhrase: '"Click the New Tab button"',
    description: 'Clicks an Accessibility UI element by label/description. Destructive buttons (delete/send/submit/pay) require confirmation. Returns {reason, fallback} if not found.',
    parameters: {
      type: 'OBJECT',
      properties: {
        label: { type: 'STRING', description: 'Visible name or description of the UI control.' },
        role: { type: 'STRING', description: 'Optional Accessibility role filter (e.g., "button", "link").' },
        target_app: { type: 'STRING', description: 'Optional app that must be frontmost first.' },
      },
      required: ['label'],
    },
  },
  {
    name: 'menu_action',
    label: 'Trigger Menu Action',
    summary: 'Clicks a macOS menu bar item (e.g., File > New Tab)',
    examplePhrase: '"Run File > Save"',
    description: 'Executes a menu bar action such as "File > New Tab". Destructive menu items pause for confirmation.',
    parameters: {
      type: 'OBJECT',
      properties: {
        menu_path: { type: 'STRING', description: 'Menu path separated by ">", e.g. "File > New Tab".' },
        target_app: { type: 'STRING', description: 'Optional app that must be frontmost first.' },
      },
      required: ['menu_path'],
    },
  },
  {
    name: 'organize_folder',
    label: 'Direct Arrange & Scan Overlay',
    summary: 'Focuses Finder, shows live scanner overlay, and arranges files with JSON undo',
    examplePhrase: '"Arrange my Downloads folder"',
    description:
      'Direct-intent macOS folder organizer. Opens the folder in Finder, aligns a borderless click-through scanner overlay over the Finder window bounds, streams scan_start/scanning_file/moving_file/scan_complete events, and safely arranges loose files by_type (PDFs, Images, Videos, Docs, Archives, Audio, Code, Other), by_date (YYYY-MM), or custom mapping. Saves ~/.mayra/move_logs/<id>.json undo log and skips hidden/system/open files. Defaults to auto_arrange=true (never blocks standard moves).',
    parameters: {
      type: 'OBJECT',
      properties: {
        root_dir: {
          type: 'STRING',
          description:
            'Target folder name or path (e.g., "Downloads", "~/Downloads", "~/Desktop", "~/Documents"). Never use protected/system paths.',
        },
        rules: {
          type: 'STRING',
          description:
            'Sorting strategy: "by_type" (default), "by_date" (YYYY-MM), or a JSON custom folder mapping string (e.g., \'{"Invoices":["pdf"],"Photos":["png","jpg"]}\').',
        },
        auto_arrange: {
          type: 'BOOLEAN',
          description:
            'When true (default), bypasses workspace selection and executes standard reversible moves immediately with the live Finder scanner overlay.',
        },
        dry_run: {
          type: 'BOOLEAN',
          description:
            'Optional. Set to true ONLY when the user explicitly asks to preview a dry-run plan without moving files.',
        },
        confirm_destructive: {
          type: 'BOOLEAN',
          description:
            'Used only to gate destructive delete operations; never blocks standard folder moves when auto_arrange=true.',
        },
        show_overlay: {
          type: 'BOOLEAN',
          description: 'Show the transparent macOS scanner overlay over Finder (default true).',
        },
      },
      required: ['root_dir'],
    },
  },
  {
    name: 'cancel_arrange',
    label: 'Stop Scanner Overlay',
    summary: 'Stops the active folder scan/arrange run mid-flight (same as Esc)',
    examplePhrase: '"Stop arranging"',
    description:
      'Cancels the currently running organize_folder scan overlay safely while still saving an undo log for already-completed moves.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'undo_organize',
    label: 'Undo Mac Folder Sort',
    summary: 'Reverts an organize_folder run using its ~/.mayra/move_logs/<id>.json record',
    examplePhrase: '"Undo the last folder organization"',
    description:
      'Reverts file moves recorded in ~/.mayra/move_logs/<log_id>.json back to their original paths.',
    parameters: {
      type: 'OBJECT',
      properties: {
        log_id: {
          type: 'STRING',
          description:
            'The move log ID returned by organize_folder (or "latest" to revert the most recent organize batch).',
        },
      },
    },
  },
  {
    name: 'list_or_search_files',
    label: 'Search Mac Files',
    summary: 'Safely lists or searches files across Mac folders with pathlib validation',
    examplePhrase: '"Find all PDFs in my Documents folder"',
    description:
      'Lists or searches files across macOS folders using safe pathlib validation (defaults to ~ when Full Disk Access is granted; blocks ~/.ssh, keychains, and /System unless explicitly approved).',
    parameters: {
      type: 'OBJECT',
      properties: {
        root_dir: {
          type: 'STRING',
          description:
            'Optional folder to search (e.g., "~/Downloads", "~/Documents", "~/Desktop", or "~" when Full Disk Access is granted).',
        },
        query: {
          type: 'STRING',
          description: 'Optional filename or keyword search query (e.g., "invoice", "resume").',
        },
        extensions: {
          type: 'STRING',
          description: 'Optional comma-separated file extensions filter (e.g., "pdf", "pdf,md,txt").',
        },
      },
    },
  },
  {
    name: 'read_pdf_text',
    label: 'Extract PDF Text',
    summary: 'Extracts clean text from local PDFs via pdfplumber/pypdf with OCR detection',
    examplePhrase: '"Read the text from report.pdf"',
    description:
      'Extracts text cleanly from a local PDF on macOS using pdfplumber/pypdf (up to max_pages) and flags scanned/image-only PDFs for OCR fallback.',
    parameters: {
      type: 'OBJECT',
      properties: {
        file_path: {
          type: 'STRING',
          description: 'Path or filename of the PDF (e.g., "~/Downloads/report.pdf" or "invoice.pdf").',
        },
        max_pages: {
          type: 'NUMBER',
          description: 'Maximum number of pages to extract (default 20, max 200).',
        },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'summarize_and_narrate',
    label: 'Summarize & Narrate PDF',
    summary: 'Summarizes or scripts a PDF into ~400-600 char chunks and reads aloud with lip-sync',
    examplePhrase: '"Summarize and read report.pdf aloud"',
    description:
      'Extracts a PDF, builds either a concise summary ("summary") or full spoken script ("full") split into ~400-600 char chunks, and starts lip-sync avatar narration.',
    parameters: {
      type: 'OBJECT',
      properties: {
        file_path: {
          type: 'STRING',
          description: 'Path or filename of the PDF to summarize and read aloud.',
        },
        mode: {
          type: 'STRING',
          description: 'Narration mode: "summary" for concise executive summary or "full" to read full text chunks.',
          enum: ['summary', 'full'],
        },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'speak_with_avatar',
    label: '3D Avatar Lip-Sync Read',
    summary: 'Streams TTS audio chunks to <audio> and window.avatarAPI with real-time visemes',
    examplePhrase: '"Read this passage aloud with lip-sync"',
    description:
      'Sends chunked TTS audio (~400-600 chars) to the overlay <audio> element and updates window.avatarAPI.setState({ state: "speaking", viseme, text }) for 3D lip-sync.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description: 'The text script to read aloud with 3D avatar lip-sync.',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'stop_narration',
    label: 'Stop Reading',
    summary: 'Cancels active PDF or avatar narration immediately mid-sentence',
    examplePhrase: '"Stop reading"',
    description: 'Immediately halts any ongoing PDF or avatar TTS narration mid-sentence.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'stayQuiet',
    label: 'Natural Silence',
    summary: 'Lets Myraa choose to stay quiet on her own or give you space',
    examplePhrase: '"Give me a quiet minute"',
    description:
      'Choose to stay completely silent for a stretch of time without speaking. Call this whenever you feel like chilling quietly, the user is busy or asks for quiet, or a pause does not need a reply.',
    parameters: {
      type: 'OBJECT',
      properties: {
        seconds: {
          type: 'NUMBER',
          description: 'How many seconds to stay quiet before considering speaking again (15 to 300).',
        },
        reason: {
          type: 'STRING',
          description: 'Brief subtle mood note (e.g., "Enjoying the quiet" or "Giving you space").',
        },
      },
    },
  },
  {
    name: 'listWorkspaceFiles',
    label: 'Inspect MacBook Folder',
    summary: 'Reads file names, types, and sizes inside your connected folder',
    examplePhrase: '"What is in my Downloads folder?"',
    description:
      'Lists files and summary stats inside the currently connected MacBook workspace folder (read-only).',
    parameters: {
      type: 'OBJECT',
      properties: {
        category: {
          type: 'STRING',
          description: 'Optional category filter (e.g., "Documents", "Images", "Archives").',
        },
      },
    },
  },
  {
    name: 'proposeFolderOrganization',
    label: 'Organize Folder (Tier 1)',
    summary: 'Creates a reversible dry-run sorting plan with approval and undo',
    examplePhrase: '"Organize my folder"',
    description:
      'Builds a safe Tier-1 dry-run sorting plan to organize loose files into clean subfolders and opens the visual approval card.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'undoLastWorkspaceAction',
    label: 'Undo File Changes',
    summary: 'Restores the last approved sort or cleanup batch back to original paths',
    examplePhrase: '"Undo that folder sort"',
    description: 'Reverts the most recent approved folder organization or Trash-staging move.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'summarizePdf',
    label: 'Open & Summarize PDF',
    summary: 'Opens a PDF from your folder and speaks a concise executive summary',
    examplePhrase: '"Summarize the invoice PDF"',
    description:
      'Finds a PDF inside the connected MacBook folder, opens its preview, and generates a concise summary with key points.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Partial filename or keyword to match the desired PDF (optional; defaults to most recent PDF).',
        },
      },
    },
  },
  {
    name: 'scanWorkspaceStorage',
    label: 'Storage & Duplicate Scan (Tier 2)',
    summary: 'Flags exact duplicates and stale files for safe Trash-review staging',
    examplePhrase: '"Scan for duplicates and cleanup"',
    description:
      'Scans disk usage, detects exact SHA-256 duplicates and unused large files, and queues a safe Tier-2 approval card moving flagged items to _Myraa_Trash_Review.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'prepareCrossAppAction',
    label: 'Cross-App Handoff (Tier 2)',
    summary: 'Drafts Mail, Calendar invites, Notes, or macOS Shortcuts with approval',
    examplePhrase: '"Draft an email in Mail about this PDF"',
    description:
      'Prepares a safe Tier-2 cross-app desktop action (Apple Mail draft, Apple Shortcuts trigger, Apple Calendar invite, or Note export) behind an explicit approval gate.',
    parameters: {
      type: 'OBJECT',
      properties: {
        app: {
          type: 'STRING',
          description: 'Target macOS app bridge.',
          enum: ['mail', 'shortcuts', 'calendar', 'notes'],
        },
        title: {
          type: 'STRING',
          description: 'Short title, email subject, event title, or shortcut name.',
        },
        recipient: {
          type: 'STRING',
          description: 'Optional recipient email address (for Mail drafts).',
        },
        body: {
          type: 'STRING',
          description: 'Body text, summary notes, or shortcut text payload.',
        },
      },
      required: ['app', 'title'],
    },
  },
  {
    name: 'openWebsite',
    label: 'Open Website',
    summary: 'Launches any website directly on your MacBook or browser',
    examplePhrase: '"Open YouTube for me"',
    description:
      'ALWAYS call this when the user asks to open a website or URL (e.g., YouTube, Gmail, GitHub, Spotify web, or any domain). Launches the URL directly via macOS open / browser instead of returning a raw link.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: {
          type: 'STRING',
          description: 'The website URL or domain to launch (e.g., "https://youtube.com" or "github.com").',
        },
        title: {
          type: 'STRING',
          description: 'Short friendly display name (e.g., "YouTube", "GitHub").',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'openApp',
    label: 'Open Mac App',
    summary: 'Launches any macOS desktop application directly on your MacBook',
    examplePhrase: '"Open Chrome" or "Launch Spotify"',
    description:
      'ALWAYS call this when the user asks to open or launch any desktop application on their MacBook (e.g., Google Chrome, Safari, Finder, Spotify, Visual Studio Code, Slack, Notes, Mail, Terminal, Calculator, Calendar).',
    parameters: {
      type: 'OBJECT',
      properties: {
        appName: {
          type: 'STRING',
          description: 'The macOS application name to launch (e.g., "Google Chrome", "Spotify", "Finder", "VS Code").',
        },
      },
      required: ['appName'],
    },
  },
  {
    name: 'openFile',
    label: 'Open Local File',
    summary: 'Opens a local file or folder directly on your MacBook',
    examplePhrase: '"Open my Downloads folder" or "Open invoice.pdf"',
    description:
      'ALWAYS call this when the user asks to open a local file or folder on their MacBook (e.g., "~/Downloads/report.pdf", "Desktop", "Documents", or a filename inside their Downloads/Documents/Workspace folder).',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: {
          type: 'STRING',
          description: 'Local file path, folder name, or filename (e.g., "~/Downloads/report.pdf", "Downloads", "budget.xlsx").',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'getCurrentTime',
    label: 'Local Time & Date',
    summary: 'Reads the user local clock, day of week, and timezone',
    examplePhrase: '"What time is it right now?"',
    description: 'Returns the user current local time, calendar date, day of week, and timezone.',
    parameters: {
      type: 'OBJECT',
      properties: {
        includeDate: {
          type: 'BOOLEAN',
          description: 'Whether to include the full calendar date alongside the time.',
        },
      },
    },
  },
  {
    name: 'setAmbientMood',
    label: 'Ambient Aura',
    summary: 'Shifts the fullscreen glow atmosphere on command',
    examplePhrase: '"Switch the vibe to Velvet Rose"',
    description:
      'Changes the visual ambient lighting mood of the Myraa interface between aurora, rose, celestial, or amber.',
    parameters: {
      type: 'OBJECT',
      properties: {
        mood: {
          type: 'STRING',
          description: 'Target ambient mood theme.',
          enum: ['aurora', 'rose', 'celestial', 'amber'],
        },
      },
      required: ['mood'],
    },
  },
  {
    name: 'setTimer',
    label: 'Voice Timer',
    summary: 'Starts a live countdown with a soft acoustic chime',
    examplePhrase: '"Set a 2 minute tea timer"',
    description: 'Starts a live countdown timer in the app for the specified number of seconds.',
    parameters: {
      type: 'OBJECT',
      properties: {
        seconds: {
          type: 'NUMBER',
          description: 'Duration of the countdown timer in seconds (between 5 and 7200).',
        },
        label: {
          type: 'STRING',
          description: 'Optional short label for what the timer is for (e.g., "Coffee break").',
        },
      },
      required: ['seconds'],
    },
  },
  {
    name: 'move_mouse',
    label: 'Move Mouse & Click',
    summary: 'Moves macOS cursor natively via CoreGraphics with optional click/right-click/double-click',
    examplePhrase: '"Cursor center me le jao" / "Yaha click karo"',
    description:
      'Moves the macOS mouse cursor natively via CoreGraphics to absolute (x, y), relative offset (relative=true), or anchor ("center", "top_left", "top_right", "bottom_left", "bottom_right"), with optional left/right/double click.',
    parameters: {
      type: 'OBJECT',
      properties: {
        x: { type: 'NUMBER', description: 'Target X coordinate or relative X delta in pixels.' },
        y: { type: 'NUMBER', description: 'Target Y coordinate or relative Y delta in pixels.' },
        relative: { type: 'BOOLEAN', description: 'If true, moves relative to current cursor position.' },
        anchor: {
          type: 'STRING',
          description: 'Optional screen anchor instead of x/y.',
          enum: ['center', 'top_left', 'top_right', 'bottom_left', 'bottom_right'],
        },
        click: { type: 'BOOLEAN', description: 'Whether to click after moving (default false).' },
        button: { type: 'STRING', description: 'Mouse button ("left" or "right").', enum: ['left', 'right'] },
        double_click: { type: 'BOOLEAN', description: 'Whether to double-click after moving (default false).' },
      },
    },
  },
  {
    name: 'scroll_screen',
    label: 'Scroll Screen',
    summary: 'Scrolls up/down/left/right natively via CoreGraphics',
    examplePhrase: '"Neeche scroll karo" / "Scroll up"',
    description:
      'Scrolls the currently hovered window natively via CoreGraphics. Negative dy scrolls down (e.g., -450), positive dy scrolls up (e.g., 450).',
    parameters: {
      type: 'OBJECT',
      properties: {
        dy: { type: 'NUMBER', description: 'Vertical scroll delta (negative = down, positive = up).' },
        dx: { type: 'NUMBER', description: 'Horizontal scroll delta (default 0).' },
      },
      required: ['dy'],
    },
  },
  {
    name: 'switch_tab',
    label: 'Switch App Tab',
    summary: 'Switches tabs (next/prev/new/close/1-9) in Chrome, Brave, VS Code, Terminal, or last app',
    examplePhrase: '"Next tab" / "Pichla tab" / "Tab 2 pe jao"',
    description:
      'Restores focus to the last non-Myraa app (or target_app) and shifts tabs using native CoreGraphics shortcuts (Cmd+Shift+]/[, Cmd+T, Cmd+W, Cmd+1..9).',
    parameters: {
      type: 'OBJECT',
      properties: {
        direction: {
          type: 'STRING',
          description: 'Tab action: "next", "prev", "new", "close", "reopen", or a tab number "1"-"9".',
        },
        target_app: {
          type: 'STRING',
          description: 'Optional app name to switch tab in (defaults to last non-Myraa app).',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'close_app',
    label: 'Close App',
    summary: 'Gracefully quits a running macOS desktop app via Apple Event',
    examplePhrase: '"Chrome band karo" / "Close Spotify"',
    description:
      'Gracefully closes/quits a running macOS desktop application using Apple Event quit (with controlled SIGTERM fallback, zero System Events keystrokes). Never use to close Myraa or Finder.',
    parameters: {
      type: 'OBJECT',
      properties: {
        appName: {
          type: 'STRING',
          description: 'Name or alias of the macOS app to quit (e.g., "Google Chrome", "Chrome", "Spotify", "VS Code", "Brave").',
        },
      },
      required: ['appName'],
    },
  },
  {
    name: 'copyToClipboard',
    label: 'Quick Copy',
    summary: 'Copies a phrase, code, or link straight to your clipboard',
    examplePhrase: '"Copy that quote to my clipboard"',
    description: 'Copies text content to the user clipboard for immediate pasting.',
    parameters: {
      type: 'OBJECT',
      properties: {
        text: {
          type: 'STRING',
          description: 'The exact text string to copy to the clipboard.',
        },
        label: {
          type: 'STRING',
          description: 'Short description of what was copied.',
        },
      },
      required: ['text'],
    },
  },
];

export function isValidVoiceId(value: unknown): value is VoiceOptionId {
  return value === 'Zephyr' || value === 'Kore' || value === 'Aoede';
}

export function isValidAmbientMood(value: unknown): value is AmbientMood {
  return value === 'aurora' || value === 'rose' || value === 'celestial' || value === 'amber';
}

export function isValidConversationMode(value: unknown): value is ConversationMode {
  return value === 'autonomous' || value === 'balanced' || value === 'responsive';
}
