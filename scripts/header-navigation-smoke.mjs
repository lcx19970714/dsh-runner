// Offline behavior regression only. Controlled hooks and ref callbacks are not a DOM,
// browser simulation, visual verification, or proof of browser focus/scroll behavior.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
const marker = '    return module.exports;';
assert.equal(raw.split(marker).length, 2, 'unique factory instrumentation marker');
const source = raw.replace(marker, `    exports.__navigation = {
  request: 请求定位运行命令, Page: RunnerPage, Header: RunnerHeaderStatus,
  pending: function () { return 待定位运行命令; },
  seed: function (ctx, config, ui) { runtimeCtx = ctx; hostConnection = ctx.get('connection'); setConfigState(config); uiStateCache = ui; }
};\n` + marker);
const A = 'H:\\navigation-a', B = 'H:\\navigation-b';
const clone = v => JSON.parse(JSON.stringify(v));
function nodes(tree, predicate, result = []) {
  if (Array.isArray(tree)) tree.forEach(n => nodes(n, predicate, result));
  else if (tree && typeof tree === 'object') { if (predicate(tree)) result.push(tree); (tree.children || []).forEach(n => nodes(n, predicate, result)); }
  return result;
}
const css = (tree, name) => nodes(tree, n => n.props.className === name);
async function harness({ failPanel = false, current = A, commands, runners = [] } = {}) {
  commands ||= [{ id: 'one', title: 'One', command: 'echo one', scope: 'project', projectRoot: A, enabled: true, ports: [] },
    { id: 'two', title: 'Two', command: 'echo two', scope: 'project', projectRoot: A, enabled: true, ports: [] },
    { id: 'global', title: 'Global', command: 'echo global', scope: 'global', enabled: true, ports: [] }];
  const config = { version: 2, ui: { visible: true }, commands };
  let ui = { collapsedProjects: [A, B], collapsedGlobal: true, projectColors: {}, lastSelected: null };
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
    return { ok: true, value: endpoint === 'config/get' ? { config: clone(config) }
      : endpoint.startsWith('ui/') ? { uiState: clone(ui) }
      : endpoint === 'project/status' ? { runners: clone(runners) }
      : endpoint === 'project/diagnose' ? { entries: [] }
      : endpoint === 'project/log' ? { text: 'navigation log', bytes: 14 } : {} };
  } } };
  let registration;
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load: r => { registration = r; } } }, console,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} }, { filename: 'client.js' });
  const exports = registration.factory(name => { if (name === 'react') return react; throw Error(name); });
  const api = exports.__navigation;
  api.seed({ get: () => connection, layout: { selectPanel(id) { if (failPanel) throw Error('panel unavailable'); panels.push(id); } },
    contextMenus: { register: () => () => {}, notify() {} } }, config, ui);
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  function mount(kind) {
    const s = { kind, cursor: 0, hooks: [], effects: [], cleanup: new Map(), tree: null };
    // Header's status and positioning hooks are controlled inputs; no layout is measured.
    if (kind === 'Header') { s.hooks[0] = clone(runners); s.hooks[2] = { top: 20, left: 200 }; }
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
  return { api, calls, panels, mount, render, refs, ui: () => ui, dispose() { instances.forEach(s => s.cleanup.forEach(fn => fn())); } };
}
const completed = [];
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
  assert.equal(h.ui().collapsedProjects.includes(A), false, 'expand command root group for child runner');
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
