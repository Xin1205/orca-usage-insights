// 繁中版新增：每個房的上下文（改寫自 Context Meter）、底部「最滿」與新台幣顯示。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContextReader, parseWindows, withWindow, roomName } from '../src/node/context-reader.mjs';
import { contextStatus } from '../src/worker.mjs';
import { twd, setTwdRate, parseTwdRate, DEFAULT_TWD_RATE } from '../src/core/twd.mjs';

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'ctx-'));
  mkdirSync(join(dir, '.claude', 'projects', 'C--work'), { recursive: true });
  return dir;
}

const assistant = (model, input, read, write, cwd = 'C:\\work') =>
  JSON.stringify({ type: 'assistant', timestamp: '2026-12-10T05:00:00Z', cwd, message: { model, usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write } } });

test('Claude 的房：token＝輸入＋快取讀＋快取寫，房名用對話標題，Opus 5 視窗 50 萬', async () => {
  const dir = home();
  const file = join(dir, '.claude', 'projects', 'C--work', 'a.jsonl');
  writeFileSync(file, [
    JSON.stringify({ type: 'custom-title', customTitle: '歐卡｜用量外掛合併' }),
    assistant('claude-opus-5-5', 2, 161637, 2786),
    JSON.stringify({ type: 'user', message: { content: '這段文字不會被讀進來' } }),
  ].join('\n') + '\n');
  const answer = await createContextReader({ home: dir }).read({ recentHours: 2 });
  assert.equal(answer.sessions.length, 1);
  const [s] = answer.sessions;
  assert.equal(s.context.current, 164425);
  assert.equal(s.context.window, 500000);
  assert.equal(s.context.windowSource, 'built-in');
  assert.equal(roomName(s), '歐卡｜用量外掛合併');
  assert.ok(!JSON.stringify(s).includes('這段文字'));
});

test('只讀最近 N 小時有動的房，新增的行接著讀', async () => {
  const dir = home();
  const old = join(dir, '.claude', 'projects', 'C--work', 'old.jsonl');
  const live = join(dir, '.claude', 'projects', 'C--work', 'live.jsonl');
  writeFileSync(old, assistant('claude-opus-5-5', 1, 10, 0) + '\n');
  const threeHoursAgo = (Date.now() - 3 * 3600_000) / 1000;
  utimesSync(old, threeHoursAgo, threeHoursAgo);
  writeFileSync(live, assistant('claude-sonnet-5-5', 1, 1000, 0) + '\n');
  const reader = createContextReader({ home: dir });
  let answer = await reader.read({ recentHours: 2 });
  assert.deepEqual(answer.sessions.map((s) => s.sessionId), ['live']);
  appendFileSync(live, assistant('claude-sonnet-5-5', 1, 250000, 0) + '\n');
  answer = await reader.read({ recentHours: 2 });
  assert.equal(answer.sessions[0].context.current, 250001);
  assert.equal(answer.sessions[0].context.window, 500000);
  answer = await reader.read({ recentHours: 6 });
  assert.equal(answer.sessions.length, 2);
});

test('視窗大小：設定優先、[1m] 為 100 萬、超過就調到 100 萬、Codex 用紀錄值', () => {
  const base = { client: 'claude', model: 'claude-haiku-5-5', context: { current: 1000, peak: 1000, window: null } };
  assert.equal(withWindow(base).context.window, 500000);
  assert.equal(withWindow(base, [], 200000).context.window, 200000);
  assert.equal(withWindow(base, parseWindows('claude-haiku-5*=200k')).context.window, 200000);
  assert.equal(withWindow({ ...base, model: 'claude-opus-5-5[1m]' }).context.window, 1000000);
  assert.equal(withWindow({ ...base, context: { current: 600000, peak: 600000, window: null } }).context.window, 1000000);
  assert.equal(withWindow({ client: 'codex', model: 'gpt', context: { current: 1, peak: 1, window: 475000 } }).context.window, 475000);
  assert.deepEqual(parseWindows('# 註解\na=1m\nb=50萬\n壞掉的一行').map((w) => w.window), [1000000, 500000]);
});

test('底部「最滿」：百分比、70% 黃、90% 紅，滑過列出前幾名', () => {
  const row = (name, current) => ({ name, sessionId: name, client: 'claude', context: { current, window: 500000 }, compactions: 0 });
  assert.deepEqual(contextStatus({ sessions: [row('甲', 300000)] }).tone, 'neutral');
  const warn = contextStatus({ sessions: [row('甲', 360000), row('乙', 100000)] });
  assert.equal(warn.text, '最滿 72%');
  assert.equal(warn.tone, 'warning');
  assert.equal(warn.tooltip, '上下文最滿的房：\n72% 甲\n20% 乙');
  assert.equal(contextStatus({ sessions: [row('甲', 460000)] }).tone, 'danger');
  assert.equal(contextStatus({ sessions: [], recentHours: 2 }).text, '上下文 —');
});

test('新台幣：預設臺灣銀行美金即期賣出 33.1，匯率可設定，壞值回預設', () => {
  assert.equal(DEFAULT_TWD_RATE, 33.1);
  assert.equal(parseTwdRate('abc'), 33.1);
  assert.equal(parseTwdRate('32.5'), 32.5);
  setTwdRate('30');
  assert.equal(twd(10), 'NT$300');
  assert.equal(twd(0.1, { est: true }), '≈NT$3.00');
  setTwdRate(undefined);
  assert.equal(twd(1), 'NT$33.1');
  assert.equal(twd(null), '—');
});
