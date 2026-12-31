// Offline behavior regression only: controlled React hooks + RPC/context-menu stubs.
// Does not render a DOM, assert visual appearance, or contact a real DSH Host.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "client.js"), "utf8");
const projectPath = "H:\\context-menu-test";
const command = { id: "delete-me", title: "测试服务", command: "echo test", scope: "project", projectRoot: projectPath, enabled: true, ports: [], dependsOn: [] };
const other = { ...command, id: "keep-me", title: "保留服务" };
const copy = (value) => JSON.parse(JSON.stringify(value));
function nodes(tree, predicate, result = []) {
  if (Array.isArray(tree)) tree.forEach((child) => nodes(child, predicate, result));
  else if (tree && typeof tree === "object") {
    if (predicate(tree)) result.push(tree);
    (tree.children || []).forEach((child) => nodes(child, predicate, result));
  }
  return result;
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree && typeof tree === "object") return text(tree.children || []);
  return tree == null ? "" : String(tree);
}

async function harness({ status = "stopped", failDelete = false, failStatus = false, selected = false } = {}) {
  let registration, cursor = 0, tree;
  const hooks = [], effects = [], disposers = [], slots = [], menus = [], calls = [], notices = [];
  let config = { version: 2, ui: { visible: true }, commands: copy([command, other]) };
  let runners = [{ commandId: command.id, projectPath, status, title: command.title }];
  let uiState = { collapsedProjects: [], collapsedGlobal: false, projectColors: {}, lastSelected: selected ? { projectPath, commandId: command.id } : null };
  let rejectStatus = false;
  const react = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = typeof initial === "function" ? initial() : initial;
      return [hooks[index], (next) => { hooks[index] = typeof next === "function" ? next(hooks[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return hooks[index] ||= { current: initial }; },
    useEffect(callback, deps) {
      const index = cursor++, previous = hooks[index];
      if (!previous || !deps || deps.some((dep, i) => !Object.is(dep, previous[i]))) {
        hooks[index] = deps;
        effects.push(callback);
      }
    },
    useSyncExternalStore(_subscribe, snapshot) { return snapshot(); },
    memo(component) { return component; }
  };
  const connection = { rpc: { async call(channel, route, payload) {
    assert.equal(channel, "/api");
    const endpoint = route.replace(/^dsh-runner\//, "");
    calls.push({ endpoint, payload: copy(payload) });
    if (endpoint === "project/status" && rejectStatus) return { ok: false, error: { code: "offline", message: "状态读取失败" } };
    if (endpoint === "config/delete") {
      if (failDelete) return { ok: false, error: { code: "io", message: "保存配置失败" } };
      config = { ...config, commands: config.commands.filter((item) => item.id !== payload.id) };
      return { ok: true, value: { config: copy(config), deleted: true } };
    }
    if (endpoint === "ui/update") uiState = { ...uiState, ...payload };
    const value = endpoint === "config/get" ? { config: copy(config) }
      : endpoint.startsWith("ui/") ? { uiState: copy(uiState) }
      : endpoint === "project/status" ? { runners: copy(runners) }
      : endpoint === "project/diagnose" ? { entries: [] }
      : endpoint === "project/log" ? { text: "cached test log", bytes: 15, reset: true, cursor: "cached", path: "test.log", truncated: false }
      : {};
    return { ok: true, value };
  } } };
  const styles = [];
  const sandbox = { window: { __ModuleLoader__: { load(value) { registration = value; } } }, console,
    TextEncoder, TextDecoder, document: {
      hidden: false, addEventListener() {}, removeEventListener() {},
      head: { appendChild(style) { style.parentNode = this; styles.push(style); }, removeChild(style) { styles.splice(styles.indexOf(style), 1); style.parentNode = null; } },
      createElement(tag) { assert.equal(tag, "style"); return { id: "", textContent: "", parentNode: null }; }
    },
    // Timers deliberately never fire: execute initial effects only, not polling loops.
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} };
  vm.runInNewContext(source, sandbox, { filename: "client.js" });
  const exports = registration.factory((name) => { if (name === "react") return react; if (name === 'react-dom') return {createPortal: node => node}; throw new Error("unsupported module " + name); });
  assert.ok(exports.inject.includes("contextMenus"), "client must inject DSH contextMenus");
  exports.apply({
    effect(callback) { const dispose = callback(); if (typeof dispose === "function") disposers.push(dispose); return () => {}; },
    get: (name) => name === "connection" ? connection : undefined,
    logger: { error() {} },
    contextMenus: {
      register(menu) { menus.push(menu); return () => { menus.splice(menus.indexOf(menu), 1); }; },
      notify(message, success) { notices.push({ message, success }); }
    },
    slots: {
      inject(_name, callback) { const dispose = callback(); disposers.push(dispose); return dispose; },
      register(options, component) { slots.push({ options, component }); return () => {}; }
    }
  });
  assert.equal(styles.length, 1, "client effect installs the stylesheet");
  const page = slots.find((item) => item.options.name === "main").component;
  const props = {
    useSessions: () => ({ byId: { test: { id: "test", cwd: projectPath, retainedBy: { mainView: 1 } } } }),
    useContextMenu: () => ({ getTriggerProps: (target) => target ? { "data-test-target": target, onContextMenu() {} } : {} }),
    renderFactorySlot: (name, slotProps) => ({ type: "factory-slot", props: { ...slotProps, name }, children: [] })
  };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  async function render() {
    cursor = 0;
    tree = page(props);
    for (const effect of effects.splice(0)) { const dispose = effect(); if (typeof dispose === "function") disposers.push(dispose); }
    await flush();
    return tree;
  }
  await flush();
  for (let i = 0; i < 4; i++) await render();
  rejectStatus = failStatus;
  const row = (id = command.id) => nodes(tree, (node) => node.props["data-command-id"] === id)[0];
  const action = (name) => nodes(tree, (node) => node.props["data-action"] === name)[0];
  const target = () => row().props["data-test-target"];
  return { calls, menus, notices, render, row, action, target, text: () => text(tree),
    getConfig: () => config, getUi: () => uiState,
    setRunners(next) { runners = next; },
    open() { const item = menus[0].resolve(target().value)[0]; assert.equal(item.disabled, false); item.run(); },
    dispose() { disposers.reverse().forEach((fn) => fn()); assert.equal(styles.length, 0, "client disposal removes stylesheet"); }
  };
}

const completed = [];
// Registration, row target, shared visible menu entry, and cancellation.
{
  const h = await harness();
  assert.equal(h.menus.length, 1, "register once despite rerenders");
  assert.equal(h.menus[0].target, "dsh-runner.command");
  assert.equal(h.target().kind, "dsh-runner.command");
  assert.equal(h.target().value.commandId, command.id);
  assert.equal(h.target().value.projectPath, projectPath);
  const more = nodes(h.row(), (node) => node.props.name === "contextMenu.button")[0];
  assert.ok(more, "row exposes visible DSH more button");
  assert.equal(more.props.className, undefined, "the context-menu button no longer accepts caller className");
  assert.deepEqual(more.props.target, h.target(), "right-click and more button bind same item");
  assert.ok(more.props.label.includes(command.title));
  h.open(); await h.render();
  assert.ok(h.action("confirm-delete")); assert.ok(h.action("cancel-delete"));
  let focused = false;
  h.action("cancel-delete").props.onClick({ currentTarget: { closest: () => ({ focus() { focused = true; } }) } });
  await h.render();
  assert.equal(h.action("confirm-delete"), undefined);
  assert.equal(focused, true);
  assert.equal(h.calls.some((call) => call.endpoint === "config/delete"), false);
  h.dispose(); assert.equal(h.menus.length, 0, "unmount disposes menu registration");
  completed.push("registration / target / more / confirmation cancellation / disposal");
}
for (const status of ["queued", "starting", "running", "stopping"]) {
  const h = await harness({ status });
  const item = h.menus[0].resolve(h.target().value)[0];
  assert.equal(item.disabled, true, status + " must disable deletion");
  assert.match(item.label, /先停止/);
  h.dispose();
}
completed.push("all four active statuses disable deletion");
// Happy path including the persisted selected log.
{
  const h = await harness({ selected: true });
  assert.equal(h.row().props["data-selected"], "true");
  h.open(); await h.render();
  const start = h.calls.length;
  await h.action("confirm-delete").props.onClick(); await h.render();
  const endpoints = h.calls.slice(start).map((call) => call.endpoint);
  assert.equal(endpoints[0], "project/status", "must revalidate status before mutation");
  assert.equal(endpoints[1], "config/delete");
  assert.equal(h.calls.slice(start).find((call) => call.endpoint === "config/delete").payload.id, command.id);
  assert.equal(h.row(), undefined, "deleted config and its inactive history disappear");
  assert.ok(h.row(other.id), "other commands remain");
  assert.equal(h.getUi().lastSelected, null);
  assert.equal(h.notices.length, 1);
  assert.equal(h.notices[0].success, true);
  assert.equal(h.text().includes("cached test log"), false, "selected deleted log clears");
  h.dispose(); completed.push("status-before-delete / selected log and preference cleanup / history hidden");
}
// Status can change after opening the menu, including another project instance.
{
  const h = await harness(); h.open(); await h.render();
  h.setRunners([{ commandId: command.id, projectPath: "H:\\other-project", status: "running" }]);
  const start = h.calls.length;
  await h.action("confirm-delete").props.onClick(); await h.render();
  assert.equal(h.calls.slice(start).some((call) => call.endpoint === "config/delete"), false);
  assert.ok(h.row()); assert.ok(h.action("confirm-delete"));
  assert.match(h.text(), /先停止/);
  h.dispose(); completed.push("fresh status rejects active instance in another project");
}
for (const options of [{ failDelete: true }, { failStatus: true }]) {
  const h = await harness(options); h.open(); await h.render();
  const start = h.calls.length;
  await h.action("confirm-delete").props.onClick(); await h.render();
  assert.ok(h.row(), "failed RPC must not optimistically remove config");
  assert.ok(h.getConfig().commands.some((item) => item.id === command.id));
  assert.ok(h.action("confirm-delete"), "failure keeps confirmation for retry/cancel");
  assert.equal(h.action("confirm-delete").props.disabled, false, "failure releases busy state");
  assert.equal(h.notices.length, 0);
  assert.match(h.text(), options.failDelete ? /保存配置失败/ : /状态读取失败/);
  if (options.failStatus) assert.equal(h.calls.slice(start).some((call) => call.endpoint === "config/delete"), false);
  h.dispose();
}
completed.push("delete and status failures preserve configuration and release busy state");
console.log(JSON.stringify({ ok: true, kind: "offline behavior regression (not visual verification)", completed }, null, 2));
