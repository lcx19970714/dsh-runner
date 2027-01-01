import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { OverlayController } from '../host-overlay.js';
import { overlaySnapshot, createOverlaySource } from '../overlay-model.js';

class Child extends EventEmitter {
  exitCode = null;
  signalCode = null;
  kill() { this.exitCode = 0; this.emit('exit', 0, null); }
}

async function open(pipe) {
  const deadline = Date.now() + 1000;
  let last;
  while (Date.now() < deadline) {
    const socket = net.connect(`\\\\.\\pipe\\${pipe}`);
    socket.setEncoding('utf8');
    let buffer = '';
    const waiting = [];
    let ready = false;
    socket.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        waiting.shift()(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
      }
    });
    socket.on('error', () => {});
    try {
      await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
      return { send(message) { socket.write(JSON.stringify(message) + '\n'); return new Promise(resolve => waiting.push(resolve)); },
        close() { socket.destroy(); } };
    } catch (error) { last = error; socket.destroy(); await new Promise(resolve => setTimeout(resolve, 12)); }
  }
  throw last;
}

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'runner-overlay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const children = [], calls = [], reports = [], spawnArgs = [];
  const controller = new OverlayController({
    statePath: path.join(dir, 'overlay-state.json'),
    executable: process.execPath,
    snapshot: async selected => ({ selectedProjectPath: selected, groups: [{ title: 'Demo', items: [] }] }),
    perform: async (action, payload) => calls.push({ action, payload }),
    spawnImpl: (_executable, args) => { spawnArgs.push(args); const child = new Child(); children.push(child); return child; },
    report: (...args) => reports.push(...args),
    ...options
  });
  t.after(() => controller.dispose());
  return { dir, controller, children, calls, reports, spawnArgs };
}

async function authenticate(controller, spawnArgs, previousPipe = '') {
  const deadline = Date.now() + 1000;
  while ((!controller.pipeName || controller.pipeName === previousPipe) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const socket = await open(controller.pipeName);
  const reply = await socket.send({ type: 'hello', token: spawnArgs.at(-1)[1] });
  assert.equal(reply.ok, true);
  return socket;
}

test('原生悬浮栏快照只含可启动命令、活动实例及真实状态', () => {
  const root = 'C:/app';
  const config = { commands: [
    {id:'a', title:'API', projectRoot:root, scope:'project', enabled:true, ports:[3000]},
    {id:'off', title:'停用', projectRoot:root, scope:'project', enabled:false, ports:[]},
    {id:'g', title:'全局', scope:'global', command:'global', enabled:true, ports:[]}
  ] };
  const runners = [{commandId:'a', projectPath:root, status:'queued'},
    {commandId:'gone', projectPath:root, status:'running', title:'已删除仍在运行'}];
  const snapshot = overlaySnapshot(config, root, runners);
  assert.equal(snapshot.groups.length, 1);
  assert.deepEqual(snapshot.groups[0].items.map(item => item.commandId), ['a', 'gone']);
  assert.equal(snapshot.groups[0].items[0].status, 'queued');
  assert.equal(snapshot.groups[0].items[1].enabled, false);
  assert.equal(JSON.stringify(snapshot).includes('global'), false);
  const external = overlaySnapshot(config, root, [], [{ commandId: 'off', projectPath: root, listening: true, port: 3000,
    occupant: { managed: false } }]);
  assert.equal(external.groups[0].items.find(item => item.commandId === 'off').status, 'external');
});

test('Host 快照按配置版本复用模型，并刷新实例与端口诊断', async () => {
  const root = 'C:/app';
  const config = { commands: [] };
  let revision = 'r1', reads = 0, refreshes = 0, diagnoses = 0;
  const configStore = { get revision() { return revision; }, async read() { reads++; return { config }; } };
  const runner = { async init() {}, async refresh() { refreshes++; }, async diagnose() { diagnoses++; return []; }, list: () => [] };
  const source = createOverlaySource({ configStore, runner });
  await source(root);
  await source(root);
  assert.deepEqual([reads, refreshes, diagnoses], [1, 2, 2]);
  revision = 'r2';
  await source(root);
  assert.deepEqual([reads, refreshes, diagnoses], [2, 3, 3]);
});

test('开关持久化、快照和动作经命名管道交由 Host 执行', async t => {
  const {controller: c, children, calls, dir, spawnArgs} = await fixture(t);
  await c.init();
  assert.equal(c.status().active, false);
  const enabling = c.setEnabled(true, 'C:/app');
  let socket = await authenticate(c, spawnArgs);
  t.after(() => socket.close());
  const on = await enabling;
  assert.equal(on.active, true);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'overlay-state.json'), 'utf8')).enabled, true);
  const snapshot = await socket.send({type:'snapshot'});
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.selectedProjectPath, 'C:/app');
  assert.equal((await socket.send({type:'selectProject', requestId:'s', projectPath:'C:/other'})).ok, true);
  assert.equal((await socket.send({type:'snapshot'})).selectedProjectPath, 'C:/other');
  const moved = await socket.send({ type: 'windowMoved', requestId: 'move', x: 320.6, y: 148.2 });
  assert.equal(moved.ok, true);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'overlay-state.json'), 'utf8')).windowPosition, { x: 321, y: 148 });
  assert.deepEqual((await socket.send({ type: 'snapshot' })).windowPosition, { x: 321, y: 148 });
  const invalidPosition = await socket.send({ type: 'windowMoved', requestId: 'bad-move', x: 'elsewhere', y: 0 });
  assert.equal(invalidPosition.ok, false);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'overlay-state.json'), 'utf8')).windowPosition, { x: 321, y: 148 });
  assert.equal((await socket.send({type:'action', requestId:'r', action:'start', projectPath:'C:/app', commandId:'a'})).ok, true);
  assert.deepEqual(calls, [{action:'start', payload:{projectPath:'C:/app', commandId:'a'}}]);
  const invalid = await socket.send({type:'action', requestId:'bad', action:'shell', projectPath:'C:/app', commandId:'a'});
  assert.equal(invalid.ok, false);
  assert.equal(calls.length, 1);
  const off = await c.setEnabled(false);
  assert.equal(off.active, false);
  assert.equal(children[0].exitCode, 0);
  assert.equal((await c.selectProject('C:/third')).selectedProjectPath, 'C:/third');
  assert.equal(JSON.parse(await readFile(path.join(dir, 'overlay-state.json'), 'utf8')).selectedProjectPath, 'C:/third');
  const previousPipe = c.pipeName;
  const reopening = c.setEnabled(true, 'C:/app');
  socket = await authenticate(c, spawnArgs, previousPipe);
  const restored = await reopening;
  assert.equal(restored.selectedProjectPath, 'C:/third', '再次开启应恢复悬浮栏上次选择的项目');
  assert.equal(restored.active, true);
});

test('上次选择的项目失效时回退到有效项目并记录', async t => {
  const groups = [{ projectPath: 'C:/current', title: 'Current', items: [] }];
  const {controller: c, dir, spawnArgs} = await fixture(t, {
    snapshot: async selected => ({ selectedProjectPath: selected === 'C:/gone' ? 'C:/current' : selected, groups })
  });
  const first = c.setEnabled(true, 'C:/gone');
  const socket = await authenticate(c, spawnArgs);
  t.after(() => socket.close());
  await first;
  const snapshot = await socket.send({ type: 'snapshot' });
  assert.equal(snapshot.selectedProjectPath, 'C:/current');
  assert.equal(c.status().selectedProjectPath, 'C:/current');
  assert.equal(JSON.parse(await readFile(path.join(dir, 'overlay-state.json'), 'utf8')).selectedProjectPath, 'C:/current');
});

test('版本 1 的状态保留原选择并迁移到版本 2，位置默认为空', async t => {
  const { controller: c, dir } = await fixture(t);
  const file = path.join(dir, 'overlay-state.json');
  await writeFile(file, JSON.stringify({ version: 1, enabled: false, selectedProjectPath: 'C:/legacy' }));
  const restored = await c.init();
  assert.equal(restored.enabled, false);
  assert.equal(restored.selectedProjectPath, 'C:/legacy');
  await c.selectProject('C:/next');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved, { version: 2, enabled: false, selectedProjectPath: 'C:/next', windowPosition: null });
});

test('悬浮栏双击命令发布定位事件，关闭时唤醒等待且非法目标不生效', async t => {
  const { controller: c, spawnArgs } = await fixture(t);
  const first = c.setEnabled(true, 'C:/app');
  const socket = await authenticate(c, spawnArgs);
  t.after(() => socket.close());
  await first;
  const baseline = await c.waitForNavigation(null);
  assert.deepEqual(baseline, { revision: 0, event: null, active: true });
  const target = { projectPath: 'C:/app', commandId: 'a' };
  const waiting = c.waitForNavigation(baseline.revision);
  const navigated = await socket.send({ type: 'navigate', requestId: 'nav', ...target });
  assert.equal(navigated.ok, true);
  assert.deepEqual(await waiting, { revision: 1, event: target, active: true });
  const invalid = await socket.send({ type: 'navigate', requestId: 'bad-nav', projectPath: '', commandId: 'a' });
  assert.equal(invalid.ok, false);
  assert.equal((await c.waitForNavigation(null)).revision, 1);
  const closing = c.waitForNavigation(1);
  await c.setEnabled(false);
  assert.deepEqual(await closing, { revision: 1, event: null, active: false });
});

test('悬浮栏自行关闭；连接断开或助手异常退出时可再次开启', async t => {
  const {controller: c, children, reports, spawnArgs} = await fixture(t);
  const first = c.setEnabled(true, 'C:/app');
  let socket = await authenticate(c, spawnArgs);
  await first;
  const result = await socket.send({type:'disable', requestId:'close'});
  assert.equal(result.ok, true);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(c.status().active, false);
  assert.equal(c.status().enabled, false);
  socket.close();
  const previousPipe = c.pipeName;
  const second = c.setEnabled(true, 'C:/app');
  socket = await authenticate(c, spawnArgs, previousPipe);
  await second;
  t.after(() => socket.close());
  children[1].exitCode = 1;
  children[1].emit('exit', 1, null);
  assert.equal(c.status().active, false);
  assert.equal(c.status().enabled, true);
  assert.match(c.status().error, /退出/);
  const thirdPipe = c.pipeName;
  const retrying = c.setEnabled(true, 'C:/app');
  socket = await authenticate(c, spawnArgs, thirdPipe);
  t.after(() => socket.close());
  const retried = await retrying;
  assert.equal(retried.active, true);
  assert.equal(retried.error, null);
  await c.dispose();
  await assert.rejects(() => new Promise((resolve, reject) => {
    const probe = net.connect(`\\\\.\\pipe\\${c.pipeName}`, resolve);
    probe.once('error', reject);
  }));
  assert.ok(reports.length > 0);
});

test('损坏的偏好不覆盖原始文件', async t => {
  const {controller: c, dir, reports} = await fixture(t);
  const file = path.join(dir, 'overlay-state.json');
  await writeFile(file, '{broken');
  assert.equal((await c.init()).active, false);
  assert.match(c.status().error, /不是合法 JSON/);
  assert.equal(await readFile(file, 'utf8'), '{broken');
  assert.ok(reports.length > 0);
});
