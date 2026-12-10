import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botName } from '../src/node/context-reader.mjs';

test('歐卡機器人資料夾讀得到名字', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ui-bot-'));
  const dir = join(root, '.orca', 'bots', 'bot');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'bot.json'), JSON.stringify({ name: '沈聽晚' }));
  assert.equal(await botName(dir), '沈聽晚');
  assert.equal(await botName(dir + '\\'), '沈聽晚');
});

test('不是機器人資料夾或讀不到就回 null', async () => {
  assert.equal(await botName('C:\\Users\\zhuxi\\Claude'), null);
  assert.equal(await botName(join(tmpdir(), '.orca', 'bots', '不存在')), null);
  assert.equal(await botName(undefined), null);
});
