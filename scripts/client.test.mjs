import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunnerStore } from '../src/client/runner-store.js';
import { createPreferences } from '../src/client/preferences.js';
import { createConfigStore } from '../src/client/config-store.js';
import { panelModel } from '../src/client/panel-model.js';
import { headerModel } from '../src/client/header-model.js';
import { createRpc } from '../src/client/transport.js';
import { batchTargets, normalizeProjectPath } from '../project-scope.js';
import { headerActionsFor } from '../src/client/commands.js';
import { createOverlayStore } from '../src/client/overlay-store.js';
import { overlayProjectAvailable } from '../src/client/header-model.js';

const root = 'C:/app';
const config = { commands: ['api', 'db', 'worker', 'ui'].map(id => ({id, title: id, projectRoot: root, scope: 'project', enabled:true, ports: []})) };
const record = (commandId, status, projectPath = root) => ({ commandId, status, projectPath });

test('主面板与标题栏按命令统计，历史记录和多端口占用不重复计数', () => {
  const runners = [record('api', 'stopped'), record('db', 'failed'), record('worker', 'queued'), record('ui', 'stopped')];
  const entry = { commandId: 'api', projectPath: root, kind: 'process', processes: [{pid: 1}], occupant: {managed: false} };
  const entries = [entry, {...entry, kind: 'port', listening: true}];
  const panel = panelModel(config, root, runners, entries);
  assert.deepEqual(panel.totals, {running: 0, failed: 1, external: 1, transitioning: 1});
  assert.deepEqual(panel.sections[0].counts, panel.totals);
  const header = headerModel(config, root, runners, [entry]);
  const [group] = header.headerGroups;
  assert.deepEqual([group.active, group.failed, group.external, group.transitioning], [0, 1, 1, 1]);
  assert.equal(header.items[0].hasRunner, false);
});

test('同根目录下的兄弟项目不共用操作目标或悬浮身份', () => {
  const runners = [record('api','running',root+'/a'), record('api','starting',root+'/b')];
  const show = path => headerModel(config, root + path, runners, []).headerGroups[0].items[0];
  assert.equal(show('/b').status, 'starting');
  assert.equal(show('/c').hasRunner, false);
  assert.notEqual(show('/a').key, show('/b').key);
});

test('当前项目未配置命令时仍显示其他项目活跃实例，不重复展示外部占用', () => {
  const running = record('api', 'running');
  const entry = { commandId: 'api', projectPath: root, listening: true, port: 3000, occupant: {managed:false} };
  const header = headerModel(config, 'C:/other', [running, record('db', 'stopped')], [entry]);
  assert.equal(header.items.length, 4);
  assert.equal(header.headerGroups[0].items.length, 4);
  assert.equal(header.items[0].status, 'running');
});

test('单飞轮询、隐藏暂停、慢快照与项目操作合并、卸载清理', async () => {
  const visibility = new EventTarget();
  const timers = new Set();
  const clock = {
    setTimeout(fn) {
      assert.equal(this, undefined, '不能用普通对象调用 Window.setTimeout');
      timers.add(fn);
      return fn;
    },
    clearTimeout(fn) {
      assert.equal(this, undefined, '不能用普通对象调用 Window.clearTimeout');
      timers.delete(fn);
    }
  };
  const slow = Promise.withResolvers();
  const calls = [];
  const store = createRunnerStore(async endpoint => {
    calls.push(endpoint);
    if (endpoint === 'project/status') return slow.promise;
    if (endpoint === 'project/diagnose') return {entries: []};
    return {runners: [record('api','running')]};
  }, visibility, clock, () => {});
  const updates = [];
  const first = store.subscribe(items => updates.push(items), () => {}, assert.fail);
  const second = store.subscribe(() => {}, () => {}, assert.fail);
  assert.deepEqual(calls, ['project/status', 'project/diagnose']);
  await store.perform('start', {projectPath: root, commandId: 'api'});
  slow.resolve({runners: [record('api','stopped'), record('db','running','C:/other')]});
  await store.refreshStatus();
  assert.deepEqual(updates.at(-1), [record('db','running','C:/other'), record('api','running')]);
  assert.equal(timers.size, 2);
  visibility.hidden = true;
  visibility.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  first(); second();
  visibility.hidden = false;
  visibility.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls.length, 3);
});

test('同项目操作依次发送，不同项目互不阻塞', async () => {
  const slow = Promise.withResolvers(), calls = [];
  const runner = createRunnerStore(async (endpoint, payload) => {
    calls.push(endpoint);
    if (endpoint === 'project/start') await slow.promise;
    return {runners: []};
  }, new EventTarget(), {}, assert.fail);
  const a = runner.perform('start', {projectPath:root});
  const b = runner.perform('stop', {projectPath:'c:\\APP\\'});
  await runner.perform('restart', {projectPath:'C:/other'});
  assert.deepEqual(calls, ['project/start','project/restart']);
  slow.resolve(); await Promise.all([a,b]);
  assert.equal(calls.at(-1), 'project/stop');
});

test('关联项目可见但不会被本组操作；停用实例可以停止，外部托管不批停', () => {
  const child = root + '/child';
  const childCommand = {...config.commands[0], id:'child', projectRoot:child};
  const commands = [...config.commands, childCommand, {...childCommand,id:'off',enabled:false}, {...childCommand,id:'global',scope:'global'}];
  const live = [record('off','running',child), {...record('child','running',child),external:true}];
  const model = headerModel({commands}, child, live, []);
  assert.equal(model.headerGroups[0].current,true);
  assert.equal(model.headerGroups[0].relatedKeys.length,1);
  assert.deepEqual(batchTargets(commands, child, [], 'startAll'), ['child']);
  assert.deepEqual(batchTargets(commands, child, live, 'stopAll'), ['off']);
  assert.deepEqual(headerActionsFor('stop-failed',true,false,false), {start:false,stop:true,restart:false});
  assert.equal(headerModel(config, 'C:/other', [], []).allGroups[0].items.length,4);
});

test('配置读取合并、修改失败后队列继续、不同插件实例互不影响', async () => {
  const rpc = async endpoint => {
    if (endpoint === 'bad') throw Error('write failed');
    return {config: endpoint};
  };
  const a = createConfigStore(rpc), b = createConfigStore(rpc);
  const read = a.load();
  assert.equal(a.load(), read);
  await read;
  await assert.rejects(a.mutate('bad', {}), /write failed/);
  assert.equal(a.snapshot(), 'config/get');
  await a.mutate('config/update', {});
  assert.equal(a.snapshot(), 'config/update');
  assert.equal(b.snapshot(), null);
});

test('迟到的偏好读取不能覆盖新选择', async () => {
  const delayed = Promise.withResolvers();
  const preferences = createPreferences(() => delayed.promise);
  const load = preferences.refresh();
  const current = preferences.save({lastSelected:{projectPath: root, commandId:'api'}});
  delayed.resolve({uiState:{lastSelected:null}});
  assert.equal(await load, current);
});

test('RPC 结构化错误保留错误码和详情', async () => {
  const rpc = createRpc({rpc:{call: async () => ({ok:false,error:{code:'busy',message:'处理中',details:{id:'api'}}})}});
  await assert.rejects(rpc('project/start'), {code:'busy',details:{id:'api'}});
});

test('桌面悬浮开关状态独立同步，启动失败给出原因且不会误报开启', async () => {
  let native = { enabled: false, active: false, error: null, selectedProjectPath: '' };
  const store = createOverlayStore(async (endpoint, payload) => {
    if (endpoint === 'overlay/status') return { ...native };
    if (payload.enabled) native = { enabled: false, active: false, error: '找不到悬浮助手', selectedProjectPath: '' };
    else native = { enabled: false, active: false, error: null, selectedProjectPath: '' };
    return { ...native };
  }, { setTimeout: () => 1, clearTimeout() {} });
  assert.equal((await store.load()).loading, false);
  await assert.rejects(store.setEnabled(true, root), /找不到悬浮助手/);
  assert.equal(store.snapshot().active, false);
  assert.equal(store.snapshot().loading, false);
  assert.match(store.snapshot().error, /找不到悬浮助手/);
  let selected = '';
  const following = createOverlayStore(async (endpoint, payload) => {
    if (endpoint === 'overlay/select-project') { selected = payload.projectPath; return { ...native, selectedProjectPath: selected }; }
    return { ...native };
  }, { setTimeout: () => 1, clearTimeout() {} });
  await following.selectProject(root);
  assert.equal(selected, root);
  assert.equal(following.snapshot().selectedProjectPath, root);
});

test('迟到的悬浮状态轮询不覆盖已经提交的项目选择', async () => {
  let resolveStatus, resolveSelect;
  const store = createOverlayStore((endpoint, payload) => new Promise(resolve => {
    if (endpoint === 'overlay/status') resolveStatus = () => resolve({ enabled: true, active: true, error: null, selectedProjectPath: 'C:/old' });
    if (endpoint === 'overlay/select-project') resolveSelect = () => resolve({ enabled: true, active: true, error: null, selectedProjectPath: payload.projectPath });
  }), { setTimeout: () => 1, clearTimeout() {} });
  const polling = store.load();
  const choosing = store.selectProject('C:/new');
  assert.equal((await store.load()).loading, true, '选择提交期间不发起新的状态读取');
  resolveStatus();
  await polling;
  assert.equal(store.snapshot().selectedProjectPath, '', '旧轮询结果不能写入新选择');
  resolveSelect();
  await choosing;
  assert.equal(store.snapshot().selectedProjectPath, 'C:/new');
});

test('只有带悬浮命令的当前项目才触发跟随，未配置项目保留上次选择', () => {
  const groups = [{ key: normalizeProjectPath('C:/app') }];
  assert.equal(overlayProjectAvailable(groups, 'C:/app/'), true);
  assert.equal(overlayProjectAvailable(groups, 'C:/unconfigured'), false);
});

test('悬浮栏定位事件通过长轮询传给界面，游标递增且不会重复导航', async () => {
  const waits = [], events = [];
  const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
  const store = createOverlayStore(async (endpoint, payload) => {
    if (endpoint === 'overlay/status') return { enabled: true, active: true, error: null, selectedProjectPath: 'C:/app' };
    if (endpoint === 'overlay/next-navigation') return new Promise(resolve => waits.push({ payload, resolve }));
    throw new Error('unexpected endpoint ' + endpoint);
  }, { setTimeout: () => 1, clearTimeout() {} }, event => events.push(event));
  await store.load();
  const unsubscribe = store.subscribe(() => {});
  await flush();
  assert.equal(waits.length, 1);
  const baseline = waits.shift();
  assert.deepEqual(baseline.payload, { since: null });
  baseline.resolve({ revision: 4, event: null, active: true });
  await flush();
  assert.equal(waits.length, 1);
  const eventWait = waits.shift();
  assert.deepEqual(eventWait.payload, { since: 4 });
  const target = { projectPath: 'C:/app', commandId: 'dev' };
  eventWait.resolve({ revision: 5, event: target, active: true });
  await flush();
  assert.deepEqual(events, [target]);
  assert.equal(waits.length, 1);
  const nextWait = waits.shift();
  assert.deepEqual(nextWait.payload, { since: 5 });
  nextWait.resolve({ revision: 5, event: null, active: true });
  await flush();
  assert.deepEqual(events, [target], '同一事件不能重复触发导航');
  unsubscribe();
});
