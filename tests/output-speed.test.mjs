// 繁中版 1.3.4：每秒輸出速度、房名備援（agent-name、summary）、取名用的一次性對話不列出。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addAssistant, createSpeedState, markStart, outputSpeed } from '../src/core/output-speed.mjs';
import { createContextReader, roomName } from '../src/node/context-reader.mjs';
import { contextStatus, latestSpeed, speedSetting } from '../src/worker.mjs';

const WORK = tmpdir();
const at = (sec) => new Date(Date.UTC(2026, 11, 11, 5, 0, sec)).toISOString();

test('速度＝最近幾輪輸出 token 總和 ÷ 秒數總和；同一則回覆的多行併成一輪', () => {
  const s = createSpeedState();
  markStart(s, at(0));
  addAssistant(s, 'm1', at(4), 100); // 思考
  addAssistant(s, 'm1', at(10), 500); // 文字：同一則，結束時間延到 10 秒，token 取最大
  markStart(s, at(20));
  addAssistant(s, 'm2', at(30), 500);
  const speed = outputSpeed(s);
  assert.equal(speed.turns, 2);
  assert.equal(speed.tokens, 1000);
  assert.equal(speed.seconds, 20);
  assert.equal(speed.tokensPerSecond, 50);
});

test('略過時間缺漏、為 0、超過 10 分鐘或沒有輸出的輪；只取最近 N 輪', () => {
  const s = createSpeedState();
  addAssistant(s, 'no-start', at(5), 100); // 沒有開始時間
  markStart(s, at(10));
  addAssistant(s, 'zero', at(10), 100); // 0 秒
  markStart(s, at(11));
  addAssistant(s, 'empty', at(20), 0); // 沒輸出
  markStart(s, 'not a time');
  addAssistant(s, 'bad-end', 'nope', 100); // 結束時間壞掉（開始沿用 11 秒）
  assert.equal(outputSpeed(s), null);
  markStart(s, at(0));
  addAssistant(s, 'long', new Date(Date.parse(at(0)) + 11 * 60_000).toISOString(), 9999); // 超過 10 分鐘
  assert.equal(outputSpeed(s), null);
  for (let i = 0; i < 6; i++) {
    markStart(s, at(i * 10));
    addAssistant(s, `ok${i}`, at(i * 10 + (i === 0 ? 1 : 2)), 100);
  }
  const speed = outputSpeed(s, { turns: 5 });
  assert.equal(speed.turns, 5);
  assert.equal(speed.tokensPerSecond, 50); // 第一輪（1 秒）被擠掉，剩 5 輪各 2 秒
  assert.equal(outputSpeed(createSpeedState()), null);
});

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'speed-'));
  mkdirSync(join(dir, '.claude', 'projects', 'C--work'), { recursive: true });
  return join(dir);
}
const line = (record) => JSON.stringify(record);
const reply = (id, ts, out) => line({ type: 'assistant', timestamp: ts, cwd: WORK, message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens: out } } });

test('從真的紀錄格式算速度：api-request 起算，tool_result 也算起點，側鏈不算', async () => {
  const dir = home();
  const file = join(dir, '.claude', 'projects', 'C--work', 'room.jsonl');
  writeFileSync(file, [
    line({ type: 'user', timestamp: at(0), message: { content: '請幫我' } }),
    line({ type: 'api-request', timestamp: at(1) }),
    reply('a', at(5), 300),
    reply('a', at(7), 300),
    line({ type: 'user', timestamp: at(8), message: { content: [{ type: 'tool_result', content: 'x' }] } }),
    line({ type: 'user', timestamp: at(9), isSidechain: true, message: { content: '側鏈' } }),
    reply('b', at(12), 200),
  ].join('\n') + '\n');
  const reader = createContextReader({ home: dir });
  let [s] = (await reader.read({ recentHours: 2 })).sessions;
  assert.equal(s.outputSpeed.turns, 2);
  assert.equal(s.outputSpeed.tokens, 500);
  assert.equal(s.outputSpeed.seconds, 10); // 1→7 秒，8→12 秒
  assert.ok(!JSON.stringify(s).includes('請幫我'));
  appendFileSync(file, line({ type: 'api-request', timestamp: at(20) }) + '\n' + reply('c', at(25), 1000) + '\n');
  [s] = (await reader.read({ recentHours: 2 })).sessions;
  assert.equal(s.outputSpeed.tokens, 1500);
  assert.equal(s.outputSpeed.seconds, 15);
});

test('房名：custom-title ＞ agent-name ＞ summary ＞ 資料夾名；取名用的一次性對話不列出', async () => {
  const dir = home();
  const base = join(dir, '.claude', 'projects', 'C--work');
  writeFileSync(join(base, 'agent.jsonl'), [line({ type: 'agent-name', agentName: '只有代理名' }), reply('a', at(1), 1)].join('\n') + '\n');
  writeFileSync(join(base, 'both.jsonl'), [line({ type: 'custom-title', customTitle: '舊名' }), line({ type: 'agent-name', agentName: '代理名' }), line({ type: 'custom-title', customTitle: '改過的名' }), reply('a', at(1), 1)].join('\n') + '\n');
  writeFileSync(join(base, 'summary.jsonl'), [line({ type: 'summary', summary: '舊版摘要', leafUuid: 'x' }), reply('a', at(1), 1)].join('\n') + '\n');
  writeFileSync(join(base, 'plain.jsonl'), reply('a', at(1), 1) + '\n');
  writeFileSync(join(base, 'helper1.jsonl'), [line({ type: 'user', message: { content: '\uFEFFWrite a short, specific title of at most 48 characters' } }), reply('a', at(1), 1)].join('\n') + '\n');
  writeFileSync(join(base, 'helper2.jsonl'), [line({ type: 'user', message: { content: [{ type: 'text', text: "Name this chat from the user's first request." }] } }), reply('a', at(1), 1)].join('\n') + '\n');
  const sessions = (await createContextReader({ home: dir }).read({ recentHours: 2 })).sessions;
  const names = Object.fromEntries(sessions.map((s) => [s.sessionId, roomName(s)]));
  const folder = WORK.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  assert.deepEqual(names, { agent: '只有代理名', both: '改過的名', summary: '舊版摘要', plain: folder });
});

test('底部：最滿後面接最後動的房的輸出速度，設定可關', () => {
  const row = (name, current, lastActivity, tps) => ({ name, sessionId: name, client: 'claude', lastActivity, context: { current, window: 500000 }, compactions: 0, outputSpeed: tps === null ? null : { tokensPerSecond: tps, turns: 3 } });
  const answer = { sessions: [row('甲', 300000, at(1), 30.4), row('乙', 100000, at(9), 42.6), row('丙', 50000, at(20), null)] };
  assert.equal(latestSpeed(answer.sessions).name, '乙');
  const on = contextStatus(answer);
  assert.equal(on.text, '最滿 60% · 輸出 43 tok/s');
  assert.match(on.tooltip, /^輸出速度 43 tok\/s：乙 最近 3 輪平均/);
  assert.ok(on.tooltip.includes('上下文最滿的房：\n60% 甲'));
  const off = contextStatus(answer, { showSpeed: false });
  assert.equal(off.text, '最滿 60%');
  assert.equal(off.tooltip.startsWith('上下文最滿的房：'), true);
  assert.equal(contextStatus({ sessions: [row('甲', 300000, at(1), null)] }).text, '最滿 60%');
  assert.equal(speedSetting(undefined), true);
  assert.equal(speedSetting(true), true);
  assert.equal(speedSetting(false), false);
  assert.equal(speedSetting('false'), false);
});
