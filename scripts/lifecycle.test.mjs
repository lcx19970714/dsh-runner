import assert from 'node:assert/strict';
import test from 'node:test';
import { ProjectRunnerService } from '../host-runner.js';

const root = 'C:/test-runner';
const command = (id, ...dependsOn) => ({ id, title: id, command: 'test', scope: 'project', projectRoot: root, cwd: root, enabled: true, dependsOn });

// 只替换进程与磁盘边界；保留真实启动调度、依赖等待和状态转换。
class MemoryRunner extends ProjectRunnerService {
  started = [];
  init() {}
  persist() {}
  noteLog() {}
  async spawnRecord(record) {
    this.started.push(record.commandId);
    return true;
  }
  async awaitReady(record) { record.status = 'running'; }
}

test('持久化未完成时多个调用者共享同一次启动，依赖按顺序就绪', { timeout: 2000 }, async () => {
  const runner = new MemoryRunner();
  const gate = Promise.withResolvers();
  const db = command('db');
  const commands = [db, command('api', 'db'), command('worker', 'db'), command('web', 'api', 'worker')];
  runner.persist = () => gate.promise;
  await runner.start(db, root, { commands });
  const dbRecord = runner.records.get(runner.key(root, 'db'));
  assert.ok(dbRecord.flow instanceof Promise);
  runner.persist = () => Promise.resolve();
  await Promise.all(commands.map(item => runner.start(item, root, { commands })));
  const flows = [...runner.records.values()].map(record => record.flow);
  assert.deepEqual(runner.started, []);
  gate.resolve();
  await Promise.all(flows);
  assert.equal(runner.started[0], 'db');
  assert.equal(runner.started.at(-1), 'web');
  assert.deepEqual(runner.started.sort(), ['api', 'db', 'web', 'worker']);
});

test('同 PID 创建时间变化时，停止的两个阶段均不得操作替代进程', async () => {
  const runner = new MemoryRunner();
  const record = { pid: 100, pidCreatedAt: '2026-01-01T00:00:00.000Z' };
  runner.killProcess = () => assert.fail('不可结束替代进程');
  runner.probe = { tableFresh: async () => new Map([[100, { createdAt: '2026-01-01T00:00:00.001Z' }]]) };
  await runner.stopExternal(record, false);
  await runner.stopExternal(record, true);
  runner.probe.tableFresh = async () => new Map([[100, { createdAt: '' }]]);
  await assert.rejects(runner.stopExternal(record, true), { code: 'identity-unavailable' });
});

test('端口已释放时不结束任何进程，并返回可序列化结果', async () => {
  const runner = new MemoryRunner();
  runner.probe = { listenersFresh: async () => ({ byPort: new Map() }) };
  const result = await runner.killPort(root, 12345, { pid: 100, startedAt: '2026-01-01T00:00:00Z' });
  assert.deepEqual(result, { killed: false });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('Host 恢复时不得按历史进程树结束复用 PID 的进程', async () => {
  const runner = new MemoryRunner();
  const newer = { createdAt: '2026-01-02T00:00:00Z' };
  runner.readStateEntries = async () => [{ projectPath: root, commandId: 'api', pid: 101, external: true,
    pidCreatedAt: '2026-01-01T00:00:00Z', treePids: [101, 102] }];
  runner.probe = { table: async () => new Map([[101, newer]]), snapshotFresh: async () => new Map([[101, newer], [102, newer]]) };
  runner.killProcess = () => assert.fail('不能用历史 PID 结束进程');
  await runner.reconcile();
  assert.equal(runner.records.size, 0);
});

test('嵌套项目批量目标严格同根，活动实例不重复，显式全局依赖只自动启动', async () => {
  const runner = new MemoryRunner();
  const sub = root + '/child';
  const child = { ...command('child', 'db'), projectRoot: sub };
  const db = { ...command('db'), scope: 'global', projectRoot: '' };
  const parent = command('parent');
  const disabled = { ...command('disabled'), projectRoot: sub, enabled: false };
  const commands = [parent, child, db, disabled];
  const plan = await runner.startAll(commands, sub.toUpperCase() + '/');
  assert.deepEqual(plan.queued, ['child']);
  await runner.records.get(runner.key(sub, 'child')).flow;
  assert.deepEqual(runner.started, ['db', 'child']);
  assert.deepEqual((await runner.startAll(commands, sub)).queued, []);
  await runner.start(parent, sub, { commands });
  const ext = runner.createQueuedRecord({ ...command('outside'), projectRoot: sub }, sub);
  ext.external = true;
  ext.status = 'running';
  runner.records.set(ext.key, ext);
  const paused = runner.createQueuedRecord(disabled, sub);
  paused.status = 'running';
  runner.records.set(paused.key, paused);
  const stopped = await runner.stopProject(sub, [...commands, { ...command('outside'), projectRoot: sub }]);
  assert.deepEqual(stopped, { stopped: 2, failures: [] });
  const state = id => runner.records.get(runner.key(sub, id)).status;
  assert.deepEqual(['db', 'parent', 'outside', 'child', 'disabled'].map(state),
    ['running', 'running', 'running', 'stopped', 'stopped']);
});

test('依赖缺失、停用、跨项目及循环均须在整批入队前拒绝', async () => {
  for (const bad of [[], [{ ...command('db'), enabled: false }], [{ ...command('db'), projectRoot: root + '/nested' }], [command('db', 'api')]]) {
    const runner = new MemoryRunner();
    await assert.rejects(runner.startAll([command('first'), command('api', 'db'), ...bad], root),
      error => ['dependency-failed', 'project-mismatch'].includes(error.code));
    assert.equal(runner.records.size, 0);
  }
});

test('按逆拓扑停止，失败时保留依赖但不阻塞独立分支', async () => {
  const runner = new MemoryRunner();
  const commands = [command('web', 'api'), command('api', 'db'), command('db'), command('worker')];
  await runner.startAll(commands, root);
  await Promise.all([...runner.records.values()].map(record => record.flow));
  const order = [];
  runner.terminate = async record => {
    order.push(record.commandId);
    if (record.commandId === 'api') throw new Error('未能确认退出');
    await runner.finishIfActive(record);
  };
  const { stopped, failures } = await runner.stopProject(root, commands);
  assert.equal(stopped, 2);
  assert.deepEqual(failures.map(f => f.commandId), ['api', 'db']);
  assert.ok(order.indexOf('web') < order.indexOf('api'));
  assert.ok(!order.includes('db'));
  assert.equal(runner.records.get(runner.key(root, 'db')).status, 'running');
});

test('并发停止只发一次请求，超时保留实例、禁止重启并可重试', async () => {
  const runner = new MemoryRunner();
  const api = command('api');
  const record = runner.createQueuedRecord(api, root);
  Object.assign(record, {pid: 100, child: {}, status: 'running'});
  runner.records.set(record.key, record);
  const attempts = [];
  runner.killProcess = async (_pid, force) => attempts.push(force);
  runner.waitExit = async () => false;
  await Promise.all([runner.stop(root, 'api'), runner.stop(root, 'api')].map(call =>
    assert.rejects(call, { code: 'stop-timeout' })));
  assert.deepEqual(attempts, [false, true]);
  assert.equal((await runner.settle(root, 'api', 100)).status, 'stop-failed');
  assert.deepEqual((await runner.startAll([api], root)).queued, []);
  await assert.rejects(runner.restart(api, root), {code:'stop-timeout'});
  assert.equal(runner.started.length, 0);
  runner.waitExit = async () => true;
  assert.deepEqual(await runner.stopProject(root, [api]), {stopped:1, failures:[]});
  assert.equal(record.status, 'stopped');
  assert.equal(record.error, null);
});
