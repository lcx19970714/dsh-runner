import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LogStore } from '../host-log-store.js';

const project = 'C:/runner';
async function fixture(t, limit) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'runner-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new LogStore(dir, limit);
  const file = store.pathFor(project, 'api');
  return { store, file, read: (cursor, maxBytes) => store.read(project, 'api', { cursor, maxBytes }) };
}

test('同项目路径共享窗口，不同项目和自定义 ID 独立', async t => {
  const { store, file } = await fixture(t);
  assert.equal(store.pathFor('c:\\RUNNER\\', 'api'), file);
  assert.notEqual(store.pathFor('C:/runner2', 'api'), file);
  const names = ['api', 'API', '中文', '测试', '../api', 'con', 'a'.repeat(81), 'a'.repeat(82)]
    .map(id => store.pathFor(project, id).toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.every(name => path.dirname(name) === path.dirname(file).toLowerCase()));
});

test('增量、空响应、跳过窗口和外部替换', async t => {
  const { store, file, read } = await fixture(t);
  const missing = await read();
  assert.equal((await read(missing.cursor)).reset, false);
  await store.append(file, 'a'.repeat(70000));
  const first = await read(missing.cursor);
  assert.ok(first.reset && first.truncated);
  assert.equal(first.text.length, 65536);
  const stable = await read(first.cursor);
  assert.equal(stable.text, '');
  assert.equal(stable.cursor, first.cursor);
  assert.equal(stable.reset, false);
  await store.append(file, '新行\n');
  const delta = await read(stable.cursor);
  assert.equal(delta.text, '新行\n');
  assert.ok(delta.truncated && !delta.reset);
  await store.append(file, 'x'.repeat(70000));
  const skipped = await read(delta.cursor);
  assert.equal(skipped.reset, true);
  assert.equal(skipped.text, 'x'.repeat(65536));
  await writeFile(file, 'y'.repeat(skipped.bytes));
  const rewritten = await read(skipped.cursor);
  assert.ok(rewritten.reset);
  await rename(file, file + '.old');
  await writeFile(file, 'y'.repeat(rewritten.bytes));
  assert.ok((await read(rewritten.cursor)).reset);
  assert.ok((await read(rewritten.cursor, 1024)).reset);
});

test('多字节字符跨写入和窗口起点均不产生替换字符', async t => {
  const { store, file, read } = await fixture(t);
  const emoji = Buffer.from('🚀');
  await store.append(file, Buffer.concat([Buffer.from('中文'), emoji.subarray(0, 2)]));
  const first = await read();
  assert.equal(first.text, '中文');
  await store.append(file, emoji.subarray(2));
  assert.equal((await read(first.cursor)).text, '🚀');
  await store.append(file, 'x'.repeat(1023));
  assert.equal((await read(undefined, 1024)).text, 'x'.repeat(1023));
});

test('持有追加句柄时清空，等长重写仍刷新游标', async t => {
  const { store, file, read } = await fixture(t);
  const handle = await store.openForStart(file, 'old');
  try {
    const first = await read();
    const clear = await store.clear(project, 'api');
    assert.ok(clear.reset && !clear.text);
    await handle.write('old');
    const after = await read(first.cursor);
    assert.equal(after.text, 'old');
    assert.equal(after.reset, true);
    assert.equal((await read(clear.cursor)).text, 'old');
  } finally { await handle.close(); }
});

test('启动前轮转只保留一份完整字符归档，清空同步移除归档', async t => {
  const { store, file, read } = await fixture(t, 8);
  await store.append(file, '测试123456');
  const before = await read();
  const handle = await store.openForStart(file, 'next');
  await handle.close();
  assert.equal(await readFile(file + '.1', 'utf8'), '123456');
  assert.equal((await read(before.cursor)).text, 'next');
  await store.append(file, '12345678');
  await (await store.openForStart(file, 'final')).close();
  assert.equal(await readFile(file + '.1', 'utf8'), '12345678');
  await store.clear(project, 'api');
  assert.deepEqual(await readdir(path.dirname(file)), ['api.log']);
});

test('归档失败不截断源文件，后续操作仍可执行', async t => {
  const { store, file, read } = await fixture(t, 4);
  await store.append(file, 'abcdef');
  await mkdir(file + '.1');
  await assert.rejects(store.openForStart(file, 'new'));
  assert.equal((await read()).text, 'abcdef');
  assert.equal((await readdir(path.dirname(file))).length, 2);
});

test('并发追加、读取、清空按提交顺序执行', async t => {
  const { store, file, read } = await fixture(t);
  const [, old, , , latest] = await Promise.all([
    store.append(file, 'old'), read(), store.clear(project, 'api'), store.append(file, 'new'), read()
  ]);
  assert.equal(old.text, 'old');
  assert.equal(latest.text, 'new');
});
