// Offline behavior regression only. Controlled hooks and ref callbacks are not a DOM,
// browser simulation, visual verification, or proof of browser focus/scroll behavior.
import assert from 'node:assert/strict';
import { createApplication } from '../src/client/application.js';
import { createRpc } from '../src/client/transport.js';
import { mergeLogTail } from '../src/client/log-streams.js';
const A = 'H:\\navigation-a', B = 'H:\\navigation-b';
const clone = v => JSON.parse(JSON.stringify(v));
function nodes(tree, predicate, result = []) {
  if (Array.isArray(tree)) tree.forEach(n => nodes(n, predicate, result));
  else if (tree && typeof tree === 'object') { if (predicate(tree)) result.push(tree); (tree.children || []).forEach(n => nodes(n, predicate, result)); }
  return result;
}
const css = (tree, name) => nodes(tree, n => n.props.className === name);
async function harness({ failPanel = false, current = A, commands, runners = [], logs, failOverlay = false, overlayNext } = {}) {
  commands ||= [{ id: 'one', title: 'One', command: 'echo one', scope: 'project', projectRoot: A, enabled: true, ports: [] },
    { id: 'two', title: 'Two', command: 'echo two', scope: 'project', projectRoot: A, enabled: true, ports: [] },
    { id: 'global', title: 'Global', command: 'echo global', scope: 'global', enabled: true, ports: [] }];
  const config = { version: 2, ui: { visible: true }, commands };
  let ui = { collapsedProjects: [A, B], collapsedGlobal: true, projectColors: {}, lastSelected: null };
  let overlay = { enabled: false, active: false, error: '', selectedProjectPath: '' };
  const calls = [], panels = [], instances = [];
  let instance;
  const react = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) { const i = instance.cursor++, s = instance;
      if (!(i in s.hooks)) s.hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [s.hooks[i], value => { s.hooks[i] = typeof value === 'function' ? value(s.hooks[i]) : value; }]; },
    useRef(initial) { const i = instance.cursor++; return instance.hooks[i] ||= { current: initial }; },
    useEffect(callback, deps) { const i = instance.cursor++, s = instance, old = s.hooks[i];
      if (!old || !deps || deps.some((d, j) => !Object.is(d, old[j]))) { s.hooks[i] = deps; s.effects.push({ i, callback }); } },
    useSyncExternalStore(_subscribe, snapshot) { return snapshot(); }, memo: c => c
  };
  const connection = { rpc: { async call(_channel, route, payload) {
    const endpoint = route.replace(/^dsh-runner\//, ''); calls.push({ endpoint, payload: clone(payload) });
    if (endpoint === 'ui/update') ui = { ...ui, ...payload };
    if (endpoint === 'overlay/status') return { ok: true, value: clone(overlay) };
    if (endpoint === 'overlay/set-enabled') {
      if (failOverlay) return { ok: false, error: { code: 'overlay-failed', message: '悬浮栏未能启动' } };
      overlay = { enabled: payload.enabled, active: payload.enabled, error: '', selectedProjectPath: payload.projectPath || overlay.selectedProjectPath };
      return { ok: true, value: clone(overlay) };
    }
    if (endpoint === 'overlay/select-project') {
      overlay = { ...overlay, selectedProjectPath: payload.projectPath };
      return { ok: true, value: clone(overlay) };
    }
    if (endpoint === 'overlay/next-navigation') return { ok: true, value: await overlayNext(payload) };
    if (logs && endpoint.startsWith('project/log')) return { ok: true, value: await logs(endpoint, payload) };
    return { ok: true, value: endpoint === 'config/get' ? { config: clone(config) }
      : endpoint.startsWith('ui/') ? { uiState: clone(ui) }
      : endpoint === 'project/status' ? { runners: clone(runners) }
      : endpoint === 'project/diagnose' ? { entries: [] }
      : endpoint === 'project/log' ? { text: 'navigation log', bytes: 14, cursor: 'nav', reset: true, truncated: false, path: 'test.log' } : {} };
  } } };
  const document = new EventTarget(), timers = new Set();
  const app = createApplication({ react, portal: node => node, rpc: createRpc(connection), visibility: document,
    clock: { setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } },
    selectPanel(id) { if (failPanel) throw Error('panel unavailable'); panels.push(id); },
    report: assert.fail, contextMenus: { register: () => () => {}, notify() {} } });
  await Promise.all([app.config.load(), app.preferences.refresh(), app.overlay.load()]);
  calls.length = 0;
  const api = { Page: app.Page, Header: app.Header, request: app.navigation.request,
    pending: () => app.navigation.pending, logStream: app.logs.stream, logs: app.logs, mergeLogTail, overlay: app.overlay };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  function mount(kind) {
    const s = { kind, cursor: 0, hooks: [], effects: [], cleanup: new Map(), tree: null };
    // Header's status and positioning hooks are controlled inputs; no layout is measured.
    if (kind === 'Header') { s.hooks[0] = clone(runners); s.hooks[2] = { top: 20, left: 200, maxWidth: 600 }; }
    instances.push(s); return s;
  }
  const props = { useSessions: () => ({ byId: { test: { id: 'test', cwd: current, retainedBy: { mainView: 1 } } } }),
    useContextMenu: () => ({ getTriggerProps: () => ({ tabIndex: 0 }) }), renderFactorySlot: () => null };
  async function render(s, count = 1) { for (let i = 0; i < count; i++) {
    instance = s; s.cursor = 0; s.tree = api[s.kind](props);
    for (const effect of s.effects.splice(0)) {
      if (s.kind === 'Header') continue; // Header effects depend on live document geometry; out of scope.
      s.cleanup.get(effect.i)?.(); const dispose = effect.callback(); if (typeof dispose === 'function') s.cleanup.set(effect.i, dispose);
    }
    await flush();
  } return s.tree; }
  function refs(s) { const events = []; for (const row of css(s.tree, 'dshRunnerRow')) row.props.ref?.({
    style: {},
    closest(selector) {
      assert.equal(selector, '.dshRunnerSection');
      return { querySelector(selector) {
        assert.equal(selector, '.dshRunnerSectionHead');
        return { getBoundingClientRect: () => ({ height: 57.5 }) };
      } };
    },
    scrollIntoView(options) {
      assert.equal(this.style.scrollMarginTop, '57.5px', 'set sticky-header scroll margin before scrolling');
      events.push({ type: 'scroll', id: row.props['data-command-id'], project: row.props['data-project-path'], options });
    },
    focus(options) { events.push({ type: 'focus', id: row.props['data-command-id'], project: row.props['data-project-path'], options }); }
  }); return events; }
  return { api, calls, panels, mount, render, refs, timers, document, flush, ui: () => ui, dispose() { instances.forEach(s => s.cleanup.forEach(fn => fn())); } };
}
const completed = [];
{
  const waits = [];
  const h = await harness({ overlayNext: payload => new Promise(resolve => waits.push({ payload, resolve })) });
  await h.api.overlay.setEnabled(true, A);
  const stop = h.api.overlay.subscribe(() => {});
  await h.flush();
  assert.equal(waits.length, 1);
  const baseline = waits.shift();
  assert.deepEqual(baseline.payload, { since: null });
  baseline.resolve({ revision: 0, event: null, active: true });
  await h.flush();
  assert.equal(waits.length, 1);
  const event = waits.shift();
  assert.deepEqual(event.payload, { since: 0 });
  const target = { projectPath: B, commandId: 'two' };
  event.resolve({ revision: 1, event: target, active: true });
  await h.flush();
  assert.deepEqual(h.api.pending(), target);
  assert.deepEqual(h.panels, ['dsh-runner']);
  assert.equal(h.calls.filter(call => call.endpoint === 'project/start').length, 0, '定位不是启动操作');
  stop();
  h.dispose();
  completed.push('overlay double-click navigation event selects panel and exact command without starting it');
}
{
  const pending = [], a = [], b = [], errors = [];
  const h = await harness({ logs: () => { const event = Promise.withResolvers(); pending.push(event); return event.promise; } });
  const snapshot = (text, cursor, reset, bytes) => ({ text, cursor, reset, bytes, path: 'test.log', truncated: bytes > 65536 });
  const key = { projectPath: A, commandId: 'one' };
  const stream = h.api.logStream(key);
  const page = stream.subscribe(1000, item => a.push(item.text), err => errors.push(err));
  const preview = h.api.logStream({ ...key, projectPath: A.toLowerCase() }).subscribe(700, item => b.push(item.text), err => errors.push(err));
  const tick = () => { assert.equal(h.timers.size, 1); const [fn] = h.timers; h.timers.delete(fn); fn(); };
  const hide = hidden => { h.document.hidden = hidden; h.document.dispatchEvent(new Event('visibilitychange')); };
  assert.equal(h.calls.length, 1); assert.equal('cursor' in h.calls[0].payload, false);
  hide(true); hide(false); assert.equal(h.calls.length, 1, 'visibility change cannot overlap a slow read');
  pending.shift().resolve(snapshot('甲', 'first', true, 3)); await h.flush();
  assert.deepEqual(a, ['甲']); assert.deepEqual(b, a);
  tick(); assert.equal(h.calls.at(-1).payload.cursor, 'first');
  pending.shift().resolve(snapshot('乙', 'second', false, 6)); await h.flush();
  tick(); pending.shift().resolve(snapshot('', 'second', false, 6)); await h.flush();
  assert.deepEqual(a, ['甲', '甲乙'], 'no redundant render'); assert.deepEqual(b, a);
  hide(true); assert.equal(h.timers.size, 0); hide(false);
  const stale = pending.shift(); const clear = stream.clear();
  assert.equal(h.calls.at(-1).endpoint, 'project/log/clear');
  pending.shift().resolve(snapshot('', 'clear', true, 0)); await clear;
  stale.resolve(snapshot('过期', 'expired', false, 12)); await h.flush();
  assert.deepEqual(a, ['甲', '甲乙', '']); assert.deepEqual(b, a);
  tick(); assert.equal(h.calls.at(-1).payload.cursor, 'clear');
  pending.shift().resolve(snapshot('替换', 'rotated', true, 6)); await h.flush();
  assert.equal(a.at(-1), '替换');
  tick(); page(); preview();
  pending.shift().resolve(snapshot('迟到', 'ignored', false, 12)); await h.flush();
  assert.equal(h.api.logs.activeCount, 0); assert.equal(h.timers.size, 0); assert.equal(a.at(-1), '替换');
  const old = h.api.logStream(key);
  const unsubscribe = old.subscribe(1000, item => a.push(item.text), err => errors.push(err));
  const beforeClear = pending.shift();
  const oldClear = old.clear(); unsubscribe();
  const other = h.api.logStream({ ...key, projectPath: B });
  const stopOther = other.subscribe(1000, item => a.push(item.text), err => errors.push(err));
  const [clearAction, newRead] = pending;
  newRead.resolve(snapshot('新选择', 'newer', true, 9)); await h.flush();
  clearAction.resolve(snapshot('', 'cleared', true, 0)); await oldClear;
  beforeClear.resolve(snapshot('过期', 'stale', true, 6)); await h.flush();
  assert.equal(a.at(-1), '新选择', 'clear on a different project must not overwrite selection');
  stopOther(); hide(true); hide(false);
  assert.equal(h.timers.size, 0); assert.equal(h.api.logs.activeCount, 0);
  assert.deepEqual(errors, []);
  const tail = h.api.mergeLogTail(snapshot('😀'.repeat(16384), 'old', true, 65536), snapshot('呀', 'new', false, 65539));
  assert.equal(tail.text, '😀'.repeat(16383) + '呀');
  assert.ok(Buffer.byteLength(tail.text) <= 65536);
  completed.push('shared log stream / visibility / cursor / clear vs stale read / disposal / UTF-8 byte limit');
}
{
  const h = await harness(), header = h.mount('Header'); await h.render(header);
  let toggle = nodes(header.tree, n => n.props['data-action'] === 'desktop-overlay')[0];
  assert.equal(toggle.props.role, 'switch'); assert.equal(toggle.props['aria-checked'], 'false');
  toggle.props.onClick(); await h.flush(); await h.render(header);
  toggle = nodes(header.tree, n => n.props['data-action'] === 'desktop-overlay')[0];
  assert.equal(toggle.props['aria-checked'], 'true');
  assert.deepEqual(h.calls.find(c => c.endpoint === 'overlay/set-enabled').payload, { enabled: true, projectPath: A });
  toggle.props.onClick(); await h.flush(); await h.render(header);
  assert.equal(nodes(header.tree, n => n.props['data-action'] === 'desktop-overlay')[0].props['aria-checked'], 'false');
  h.dispose();
  const failure = await harness({ failOverlay: true }), bad = failure.mount('Header'); await failure.render(bad);
  nodes(bad.tree, n => n.props['data-action'] === 'desktop-overlay')[0].props.onClick(); await failure.flush(); await failure.render(bad);
  assert.equal(css(bad.tree, 'dshRunnerDesktopError')[0].children[0], '悬浮栏未能启动');
  failure.dispose(); completed.push('desktop overlay toggle / exact project / independent off / launch error');
}
{
  const h = await harness(); h.api.request({ projectPath: A, commandId: 'one' });
  assert.deepEqual(h.panels, ['dsh-runner']);
  const page = h.mount('Page'); await h.render(page, 5);
  assert.equal(css(page.tree, 'dshRunnerRow').find(n => n.props['data-command-id'] === 'one').props['data-selected'], 'true');
  assert.equal(h.ui().collapsedProjects.includes(A), false); assert.equal(h.ui().collapsedProjects.includes(B), true);
  assert.ok(h.calls.some(c => c.endpoint === 'project/log' && c.payload.commandId === 'one' && c.payload.projectPath === A));
  assert.deepEqual(h.refs(page).map(e => e.type), ['scroll', 'focus']); assert.equal(h.api.pending(), null);
  await h.render(page); assert.equal(h.refs(page).length, 0, 'consumed request must not refocus');
  h.api.request({ projectPath: A, commandId: 'two' }); await h.render(page, 3);
  assert.equal(h.refs(page)[0].id, 'two', 'mounted subscriber accepts next command');
  h.dispose(); completed.push('unmounted/mounted request, expansion, selection, log RPC, one-shot ref callbacks');
}
{
  const h = await harness({ current: A, runners: [{ commandId: 'global', projectPath: A, status: 'running' }, { commandId: 'global', projectPath: B, status: 'running' }] });
  const page = h.mount('Page'); await h.render(page, 4);
  h.api.request({ projectPath: B, commandId: 'global' }); await h.render(page, 4);
  const selected = css(page.tree, 'dshRunnerRow').filter(n => n.props['data-selected'] === 'true');
  assert.equal(selected.length, 1); assert.equal(selected[0].props['data-project-path'], B);
  assert.ok(h.refs(page).every(e => e.project === B && e.id === 'global')); h.dispose();
  completed.push('same global command in two projects uses exact project+command identity');
}
{
  const child = A + '\\child';
  const h = await harness({ current: child, runners: [{ commandId: 'one', projectPath: child, status: 'running' }] });
  h.api.request({ projectPath: child, commandId: 'one' });
  const page = h.mount('Page'); await h.render(page, 5);
  const selected = css(page.tree, 'dshRunnerRow').filter(n => n.props['data-selected'] === 'true');
  assert.equal(selected.length, 1); assert.equal(selected[0].props['data-project-path'], child);
  assert.ok(css(page.tree, 'dshRunnerSection').some(section => section.props['data-project-path'] === child && section.props['data-collapsed'] === 'false'), 'expand actual instance group');
  assert.deepEqual(h.refs(page).map(e => e.project), [child, child]); await h.render(page);
  h.api.request({ projectPath: child, commandId: 'one' }); await h.render(page, 3);
  assert.equal(h.refs(page).length, 2, 'repeat navigation to same pair must scroll and focus again');
  h.dispose();
  h.api.request({ projectPath: A, commandId: 'two' });
  const remount = h.mount('Page'); await h.render(remount, 5);
  assert.equal(h.refs(remount)[0].id, 'two', 'after unsubscribe, fresh mount reads pending target');
  h.dispose(); completed.push('child runner path/root grouping, same-target repeat, unmount/remount subscription lifecycle');
}
function event({ action = false, key } = {}) { return { key, repeat: false, isComposing: false,
  target: { closest: selector => action && selector === '.dshRunnerHeaderRowActions' ? {} : null },
  currentTarget: { closest: () => ({ getBoundingClientRect: () => ({ left: 20, width: 100, bottom: 40, top: 20 }) }) },
  preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; }
{
  const commands = [A, A + '\\child', B].map((projectRoot, i) => ({ id: String(i), scope:'project', projectRoot, title: '项目命令' + i, enabled:true, ports:[4100+i] }));
  const h = await harness({ commands });
  const header = h.mount('Header'); await h.render(header);
  const action = name => nodes(header.tree, node => node.props['data-action'] === name)[0];
  action('project').props.onClick(); await h.render(header);
  assert.equal(css(header.tree, 'dshRunnerHeaderRow').length, 2);
  action('all-projects').props.onClick(); await h.render(header);
  assert.equal(css(header.tree, 'dshRunnerHeaderGroup').length, 3);
  const search = css(header.tree, 'dshRunnerHeaderSearch')[0];
  search.props.onChange({target:{value: '4102'}}); await h.render(header);
  assert.deepEqual(css(header.tree, 'dshRunnerHeaderRow').map(r => r.props['data-command-id']), ['2']);
  action('locate').props.onClick(); assert.equal(h.api.pending().projectPath, B);
  h.dispose(); completed.push('related groups / full directory / port search / exact navigation');
}
for (const failPanel of [false, true]) {
  const h = await harness({ failPanel }); const header = h.mount('Header'); await h.render(header);
  css(header.tree, 'dshRunnerHeaderSummary')[0].props.onClick(); await h.render(header);
  let row = css(header.tree, 'dshRunnerHeaderRow')[0], main = css(row, 'dshRunnerHeaderRowMain')[0];
  main.props.onClick(event()); await h.render(header);
  assert.equal(h.panels.length, 0, 'single click previews without navigation');
  assert.ok(css(header.tree, 'dshRunnerLogBubble').length, 'single click retains preview');
  row.props.onDoubleClick(event({ action: true })); assert.equal(h.panels.length, 0, 'action subtree double click excluded');
  const enter = event({ key: 'Enter' }); main.props.onKeyDown(enter); await h.render(header);
  assert.ok(enter.prevented && enter.stopped);
  if (failPanel) {
    assert.equal(h.api.pending(), null, 'failed panel selection restores previous pending request');
    assert.ok(css(header.tree, 'dshRunnerHeaderRowState').some(n => n.children.includes('失败')));
    assert.ok(css(header.tree, 'dshRunnerHeaderMenu').length, 'failure retains menu');
  } else {
    assert.deepEqual(h.panels, ['dsh-runner']); assert.equal(css(header.tree, 'dshRunnerHeaderMenu').length, 0);
    assert.equal(css(header.tree, 'dshRunnerLogBubble').length, 0);
    // Reopen and verify pointer double-click uses the same path.
    css(header.tree, 'dshRunnerHeaderSummary')[0].props.onClick(); await h.render(header);
    css(header.tree, 'dshRunnerHeaderRow')[0].props.onDoubleClick(event()); assert.equal(h.panels.length, 2);
  }
  h.dispose();
}
completed.push('single-click preview, action-double-click isolation, Enter/double-click navigation, selectPanel failure');
{
  const h = await harness();
  h.api.request({ projectPath: A, commandId: 'one' });
  const page = h.mount('Page'); await h.render(page, 5);
  const rows = css(page.tree, 'dshRunnerRow');
  assert.ok(rows.length >= 2, 'expanded project group must render its rows');
  const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node)
    : Array.isArray(node) ? node.map(textOf).join('')
    : node && node.children ? node.children.map(textOf).join('') : '';
  for (const row of rows) {
    assert.equal(/echo (one|two|global)/.test(textOf(row)), false, 'runner list rows must not display the command text');
    assert.equal(css(row, 'dshRunnerRowCmd').length, 0, 'legacy command text node must be gone');
    assert.equal(css(row, 'dshRunnerRowStatus').length, 1, 'status is shown as quiet secondary text');
    const title = css(row, 'dshRunnerRowTitle')[0];
    assert.ok(title.children.some((child) => child && child.props && child.props.className === 'dshRunnerDot'), 'row title leads with a status dot');
    assert.match(String(title.props.title), /运行命令：echo /, 'command remains reachable in the hover tooltip');
  }
  h.dispose();
  completed.push('row hierarchy: no command preview in list, status dot + title, hover tooltip keeps command');
}
console.log(JSON.stringify({ ok: true, kind: 'offline behavior regression (not browser/visual verification)', completed }, null, 2));
