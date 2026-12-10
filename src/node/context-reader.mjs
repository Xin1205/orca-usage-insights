// 每個 AI 房目前的上下文用了多少（繁中版新增）。
// 改寫自 Context Meter（https://github.com/ellebam/orca-context-meter，MIT，作者 Ellebam）的 src/reader.mjs：
// 只留 Claude Code 與 Codex 的對話紀錄讀法，改成讀「最近 N 小時有動的房」，所以 Claude 桌面版的房也算得到；
// 房名改用對話標題（custom-title，1.3.4 起再備援 agent-name、summary），視窗大小改成依模型對照表＋設定可改（原版把 claude-opus-5-5 判成 100 萬，實際 50 萬）。
// 只讀數字與標題，不保留訊息內容，也不寫任何檔案。
import { open, readFile, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { hitRate } from '../core/cache-hit.mjs';
import { addAssistant, createSpeedState, markStart, outputSpeed } from '../core/output-speed.mjs';

// 1.3.5：歐卡機器人的房（工作資料夾是 ~/.orca/bots/<資料夾>）房名前面加機器人名字（讀該資料夾 bot.json 的 name），例如「沈聽晚｜Home」。
const BOT_DIR = /[\\/]\.orca[\\/]bots[\\/][^\\/]+[\\/]*$/i;
export async function botName(cwd) {
  if (typeof cwd !== 'string' || !BOT_DIR.test(cwd)) return null;
  try {
    const name = JSON.parse(await readFile(join(cwd, 'bot.json'), 'utf8'))?.name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

const CHUNK_BYTES = 1 << 20;
const FIRST_LINE_LIMIT = 1 << 20;
const SCAN_DEADLINE_MS = 15_000;
const ONE_MILLION = 1_000_000;
export const DEFAULT_CLAUDE_WINDOW = 500_000;
export const DEFAULT_RECENT_HOURS = 2;

// 內建的視窗大小（由上往下比對，第一個符合的算數）。2026-12-10 用 Claude 桌面版 get_usage 核對：claude-opus-5-5 為 500000。
const BUILT_IN_WINDOWS = [
  [/\[1m\]$/i, ONE_MILLION],
  [/^claude-opus-5/i, 500_000],
];

// 1.3.4：多讀 agent-name、summary（房名備援）、user 與 api-request（只取時間，算輸出速度）。
const CLAUDE_HINTS = ['"usage"', 'compact_boundary', '"custom-title"', '"agent-name"', '"type":"summary"', '"type":"user"', '"type":"api-request",'];
// Claude 桌面版與 Orca 幫房取名時會另開一個一次性的對話，它不是房，不列出來（2026-12-11 在這台電腦的紀錄裡看到的兩種開頭）。
const HELPER_PROMPTS = [/^\uFEFF?\s*Write a short, specific title\b/i, /^\uFEFF?\s*Name this chat from the user's first request\b/i];
const CODEX_HINTS = ['"token_count"', '"compacted"', '"session_meta"', '"turn_context"'];

function fresh(client, path) {
  return {
    client,
    sessionId: basename(path, '.jsonl'),
    title: null,
    titles: { custom: null, agent: null, summary: null },
    helper: false,
    firstUserSeen: false,
    speed: createSpeedState(),
    model: null,
    workspace: null,
    lastActivity: null,
    context: { current: null, peak: null, window: null },
    compactions: 0,
    // 整個房從頭到現在的快取數字（繁中版新增，用來算命中率）。
    cache: { input: 0, read: 0, write: 0 },
    seen: new Set(),
  };
}

function count(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function observe(session, tokens) {
  if (!Number.isFinite(tokens)) return;
  session.context.current = tokens;
  session.context.peak = Math.max(session.context.peak ?? 0, tokens);
}

function where(session, cwd) {
  if (typeof cwd === 'string' && cwd) session.cwd = cwd;
  if (typeof cwd === 'string' && cwd) session.workspace = basename(cwd.replace(/[\\/]+$/, '')) || cwd;
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 房名來源（1.3.4）：custom-title（Claude Code／桌面版的對話標題，改名後會再寫一筆，取最新）＞ agent-name ＞ summary（舊版 Claude Code）。 */
function retitle(session) {
  const { custom, agent, summary } = session.titles;
  session.title = custom ?? agent ?? summary ?? null;
}

function firstPrompt(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.find((part) => part?.type === 'text' && typeof part.text === 'string')?.text ?? '';
  return '';
}

function claudeRecord(session, record) {
  if (record.type === 'custom-title' || record.type === 'agent-name' || record.type === 'summary') {
    const value = text(record.type === 'custom-title' ? record.customTitle : record.type === 'agent-name' ? record.agentName : record.summary);
    if (value) {
      session.titles[record.type === 'custom-title' ? 'custom' : record.type === 'agent-name' ? 'agent' : 'summary'] = value;
      retitle(session);
    }
    return;
  }
  if (record.isSidechain) return;
  if (record.type === 'api-request') {
    markStart(session.speed, record.timestamp);
    return;
  }
  if (record.type === 'user') {
    markStart(session.speed, record.timestamp);
    if (!session.firstUserSeen) {
      session.firstUserSeen = true;
      // 只拿開頭比對是不是取名用的一次性對話，不保留文字。
      session.helper = HELPER_PROMPTS.some((pattern) => pattern.test(firstPrompt(record.message).slice(0, 200)));
    }
    return;
  }
  if (record.type === 'system' && record.subtype === 'compact_boundary') {
    const meta = record.compactMetadata ?? {};
    session.compactions += 1;
    const before = count(meta.preTokens);
    if (before !== null) session.context.peak = Math.max(session.context.peak ?? 0, before);
    const after = count(meta.postTokens);
    if (after !== null) observe(session, after);
    else session.context.current = null;
    return;
  }
  if (record.type !== 'assistant') return;
  const message = record.message ?? {};
  if (message.model === '<synthetic>') return;
  const usage = message.usage ?? {};
  const parts = [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens];
  if (count(usage.input_tokens) === null || parts.some((part) => count(part ?? 0) === null)) return;
  if (typeof message.model === 'string') session.model = message.model;
  where(session, record.cwd);
  addAssistant(session.speed, message.id, record.timestamp, usage.output_tokens);
  // 同一則回覆會拆成好幾行寫入、帶同樣的 usage，用 message.id＋requestId 只算一次。
  const key = typeof message.id === 'string' && message.id ? `${message.id}:${record.requestId ?? ''}` : null;
  if (!key || !session.seen.has(key)) {
    if (key) session.seen.add(key);
    session.cache.input += usage.input_tokens;
    session.cache.read += usage.cache_read_input_tokens ?? 0;
    session.cache.write += usage.cache_creation_input_tokens ?? 0;
  }
  observe(session, parts.reduce((sum, part) => sum + (part ?? 0), 0));
}

function codexRecord(session, record) {
  const payload = record.payload ?? {};
  if (record.type === 'session_meta') {
    if (session.named) return;
    session.named = true;
    if (typeof payload.id === 'string') session.sessionId = payload.id;
    where(session, payload.cwd);
  } else if (record.type === 'turn_context') {
    if (typeof payload.model === 'string') session.model = payload.model;
    where(session, payload.cwd);
  } else if (record.type === 'compacted') {
    session.compactions += 1;
    session.context.current = null;
  } else if (record.type === 'event_msg' && payload.type === 'token_count' && payload.info) {
    observe(session, count(payload.info.last_token_usage?.total_tokens));
    // Codex 的 total_token_usage 是這個房的累計值，直接取最新一筆；input_tokens 已含快取。
    const total = payload.info.total_token_usage;
    const input = count(total?.input_tokens);
    if (input !== null) {
      const read = Math.min(input, count(total.cached_input_tokens) ?? 0);
      session.cache = { input: input - read, read, write: 0 };
    }
    const window = count(payload.info.model_context_window);
    if (window) session.context.window = window;
  }
}

const CLIENTS = {
  claude: { hints: CLAUDE_HINTS, apply: claudeRecord },
  codex: { hints: CODEX_HINTS, apply: codexRecord },
};

function applyLine(entry, line) {
  const { hints, apply } = CLIENTS[entry.session.client];
  if (!hints.some((hint) => line.includes(hint))) return;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return;
  }
  if (record && typeof record === 'object') {
    if (typeof record.timestamp === 'string') entry.session.lastActivity = record.timestamp;
    apply(entry.session, record);
  }
}

// 每個檔記住讀到哪，下次只讀新增的部分。
export function createContextReader({ home }) {
  const cache = new Map();
  const firstRecords = new Map();

  async function readFrom(client, path, info, deadline) {
    let entry = cache.get(path);
    const rewritten = !entry || info.ino !== entry.ino || info.size < entry.offset ||
      (info.size === entry.size && info.mtimeMs !== entry.mtimeMs);
    if (rewritten) entry = { ino: info.ino, offset: 0, session: fresh(client, path) };
    entry.size = info.size;
    entry.mtimeMs = info.mtimeMs;
    const handle = await open(path, 'r');
    try {
      let rest = Buffer.alloc(0);
      let position = entry.offset;
      const buffer = Buffer.alloc(CHUNK_BYTES);
      while (position < info.size) {
        if (Date.now() > deadline) break;
        const { bytesRead } = await handle.read(buffer, 0, CHUNK_BYTES, position);
        if (!bytesRead) break;
        position += bytesRead;
        let data = Buffer.concat([rest, buffer.subarray(0, bytesRead)]);
        let newline;
        while ((newline = data.indexOf(10)) !== -1) {
          applyLine(entry, data.subarray(0, newline).toString('utf8'));
          entry.offset += newline + 1;
          data = data.subarray(newline + 1);
        }
        rest = data;
      }
    } finally {
      await handle.close();
    }
    cache.set(path, entry);
    return entry.session;
  }

  // Codex 的子代理與審查串不是獨立的房。
  async function codexIsMain(path) {
    if (firstRecords.has(path)) return firstRecords.get(path);
    let main = true;
    const handle = await open(path, 'r').catch(() => null);
    if (handle) {
      try {
        const buffer = Buffer.alloc(FIRST_LINE_LIMIT);
        const { bytesRead } = await handle.read(buffer, 0, FIRST_LINE_LIMIT, 0);
        const end = buffer.subarray(0, bytesRead).indexOf(10);
        if (end !== -1) {
          const record = JSON.parse(buffer.subarray(0, end).toString('utf8'));
          const source = record?.type === 'session_meta' ? record.payload?.thread_source : undefined;
          main = !source || source === 'user';
        }
      } catch {
        main = true;
      } finally {
        await handle.close();
      }
    }
    firstRecords.set(path, main);
    return main;
  }

  /**
   * 最近 recentHours 小時內有動的房，最滿的在前。
   * windows：[{ pattern, window }] 使用者設定的視窗大小；claudeDefault：其他 Claude 模型的預設視窗。
   */
  async function read({ recentHours = DEFAULT_RECENT_HOURS, claudeRoots = [], codexRoots = [], windows = [], claudeDefault = DEFAULT_CLAUDE_WINDOW } = {}) {
    const deadline = Date.now() + SCAN_DEADLINE_MS;
    const cutoff = Date.now() - recentHours * 3_600_000;
    const roots = {
      claude: [join(home, '.claude', 'projects'), ...claudeRoots],
      codex: [join(home, '.codex', 'sessions'), ...codexRoots],
    };
    const files = [];
    for (const root of new Set(roots.claude)) for (const path of await claudeFiles(root)) files.push(['claude', path]);
    for (const root of new Set(roots.codex)) for (const path of await codexFiles(root)) files.push(['codex', path]);
    const sessions = [];
    let complete = true;
    for (const [client, path] of files) {
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.mtimeMs < cutoff) continue;
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      if (client === 'codex' && !(await codexIsMain(path))) continue;
      const session = await readFrom(client, path, info, deadline).catch(() => null);
      if (!session || session.context.current === null && session.context.peak === null) continue;
      if (session.helper && !session.title) continue;
      // 繁中版：房的資料夾已不存在（房或專案已刪、工作副本已清），就不算進來。
      if (session.cwd && !(await stat(session.cwd).catch(() => null))?.isDirectory()) continue;
      const bot = await botName(session.cwd);
      if (bot) session.title = `${bot}｜${session.title ?? session.workspace ?? 'Home'}`;
      const { named, seen, cwd, titles, helper, firstUserSeen, speed, ...plain } = session;
      const cache = { ...plain.cache, hitRate: hitRate(plain.cache) };
      sessions.push(withWindow({ ...plain, cache, outputSpeed: outputSpeed(speed), context: { ...plain.context } }, windows, claudeDefault));
    }
    sessions.sort(fullestFirst);
    return { generatedAt: new Date().toISOString(), recentHours, complete, sessions };
  }

  return { read };
}

async function claudeFiles(root) {
  // 可以是含 projects 的資料夾、projects 本身，或直接放 .jsonl 的資料夾。
  const base = (await stat(join(root, 'projects')).catch(() => null))?.isDirectory() ? join(root, 'projects') : root;
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  const out = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => join(base, e.name));
  const lists = await Promise.all(entries.filter((e) => e.isDirectory()).map(async (project) => {
    const names = await readdir(join(base, project.name)).catch(() => []);
    return names.filter((name) => name.endsWith('.jsonl')).map((name) => join(base, project.name, name));
  }));
  return [...out, ...lists.flat()];
}

async function codexFiles(root) {
  const base = (await stat(join(root, 'sessions')).catch(() => null))?.isDirectory() ? join(root, 'sessions') : root;
  const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl'))
    .map((e) => join(e.parentPath ?? e.path, e.name));
}

/** 設定裡「模型名=視窗大小」一行一個；模型名可用 * 當萬用字元。 */
export function parseWindows(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(.+?)\s*[=:]\s*([\d_,]+)\s*([kKmM萬]?)$/.exec(line);
    if (!m) continue;
    let window = Number(m[2].replace(/[_,]/g, ''));
    const unit = m[3].toLowerCase();
    if (unit === 'k') window *= 1_000;
    else if (unit === 'm') window *= 1_000_000;
    else if (unit === '萬') window *= 10_000;
    if (!Number.isFinite(window) || window <= 0) continue;
    const pattern = new RegExp(`^${m[1].trim().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
    out.push({ pattern, window });
  }
  return out;
}

/** 視窗大小：Codex 紀錄裡有就用；否則先看使用者設定，再看內建表，最後用預設。用量已超過時往上調到 100 萬。 */
export function withWindow(session, windows = [], claudeDefault = DEFAULT_CLAUDE_WINDOW) {
  const model = session.model ?? '';
  let window = session.context.window;
  let source = window ? 'log' : null;
  if (!window && model) {
    const user = windows.find(({ pattern }) => pattern.test(model));
    if (user) [window, source] = [user.window, 'setting'];
  }
  if (!window && session.client === 'claude') {
    const built = BUILT_IN_WINDOWS.find(([pattern]) => pattern.test(model));
    [window, source] = built ? [built[1], 'built-in'] : [claudeDefault, 'default'];
  }
  if (window && (session.context.peak ?? 0) > window && window < ONE_MILLION) [window, source] = [ONE_MILLION, 'raised'];
  return { ...session, context: { ...session.context, window: window ?? null, windowSource: source } };
}

export function share(session) {
  const { current, window } = session.context;
  return current === null || !window ? null : current / window;
}

export function fullestFirst(a, b) {
  return (share(b) ?? -1) - (share(a) ?? -1) || b.compactions - a.compactions || (b.context.current ?? 0) - (a.context.current ?? 0);
}

/** 房名：對話標題 > 資料夾名 > 對話編號前 8 碼。 */
export function roomName(session) {
  return session.title ?? session.workspace ?? session.sessionId.slice(0, 8);
}
