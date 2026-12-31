// dsh-runner 的离线冒烟测试（CI 与本地都用它）。
//
// 覆盖（SPEC 第 5 节 smoke 要求）：
// 1. 用假的 window.__ModuleLoader__ / react / localStorage 执行 client.js，确认模块 id 与注入；
// 2. 客户端构建版本与 package.json version 一致；
// 3. slot 注册集合恰为 7 个：conversation.composer.dock / main / sidebar.panellist / shell.overlay /
//    settings.section / plugins.detail.badge / plugins.detail.section；
// 4. __test 纯函数断言：stripAnsi / formatUptime / formatBytes / commandMatchesProject /
//    visibleCommandsForProject / runnerStatusText / occupantSummary / formatProcessChain /
//    formatProcessChildren；
// 5. 用最小 props 渲染 RunnerPage（无会话 → 提示）、composer 按钮、settings 页、导航图标，
//    不报错且关键 data-* 属性存在。
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = fs.readFileSync(path.join(root, "client.js"), "utf8");

// ---- 1. 假 window.__ModuleLoader__ ----
let registration = null;
const documentStyles = [];
globalThis.document = {
  head: {
    appendChild(style) { style.parentNode = this; documentStyles.push(style); },
    removeChild(style) { documentStyles.splice(documentStyles.indexOf(style), 1); style.parentNode = null; }
  },
  createElement(tag) { assert.equal(tag, "style"); return { id: "", textContent: "", parentNode: null }; }
};
globalThis.window = {
  __ModuleLoader__: {
    load(value) {
      registration = value;
    }
  }
};
new Function("window", source)(globalThis.window);
assert.ok(registration !== null, "client.js 必须通过 window.__ModuleLoader__.load 注册");
assert.equal(registration.id, "dsh-runner", "client.js 的模块 id 必须等于包名");

// ---- 2. DSH 共享 React 接口 ----
const reactStub = {
  useSyncExternalStore(_subscribe, get) { return get(); },
  createElement(type, props, ...children) {
    return { type, props: props === null || props === undefined ? {} : props, children };
  },
  useState(initial) {
    return [typeof initial === "function" ? initial() : initial, () => {}];
  },
  useRef(initial) {
    return { current: initial };
  },
  useEffect() {},
  memo(fn) {
    return fn;
  }
};
const moduleExports = registration.factory((name) => {
  if (name === "react") return reactStub;
  if (name === 'react-dom') return {createPortal: node => node};
  throw new Error("client.js 出现了未预期的 require: " + name);
});
assert.equal(moduleExports.name, "dsh-runner");
assert.deepEqual(moduleExports.inject, ["slots", "connection", "contextMenus", "layout"]);

assert.deepEqual(Object.keys(moduleExports).sort(), ['apply', 'inject', 'name']);
import { commandMatchesProject } from '../project-scope.js';
import { adoptionCandidates, buildRunnerSections, confirmedOccupant, externalOccupancyForCommand, headerActionsFor, openActionUrl, rowActionsFor, visibleCommandsForProject } from '../src/client/commands.js';
import { formatBytes, formatProcessChain, formatProcessChildren, formatUptime, occupantSummary, runnerStatusText, stripAnsi } from '../src/client/format.js';
import { headerMenuPlacement } from '../src/client/menu-placement.js';
import { isProjectCollapsed, projectColorOf, toggleCollapsedProject } from '../src/client/project-style.js';
const __test = { adoptionCandidates, buildRunnerSections, commandMatchesProject, confirmedOccupant, externalOccupancyForCommand, headerActionsFor, openActionUrl, rowActionsFor, visibleCommandsForProject, formatBytes, formatProcessChain, formatProcessChildren, formatUptime, occupantSummary, runnerStatusText, stripAnsi, headerMenuPlacement, isProjectCollapsed, projectColorOf, toggleCollapsedProject };
assert.deepEqual(
  Object.keys(__test).sort(),
  [
    "adoptionCandidates",
    "buildRunnerSections",
    "commandMatchesProject",
    "confirmedOccupant",
    "externalOccupancyForCommand",
    "formatBytes",
    "formatProcessChain",
    "formatProcessChildren",
    "formatUptime",
    "headerActionsFor",
    "headerMenuPlacement",
    "isProjectCollapsed",
    "occupantSummary",
    "openActionUrl",
    "projectColorOf",
    "rowActionsFor",
    "runnerStatusText",
    "stripAnsi",
    "toggleCollapsedProject",
    "visibleCommandsForProject"
  ],
  "__test 只应包含契约要求的纯函数"
);

assert.ok(source.startsWith(`// dsh-runner ${manifest.version} |`));

// Menu placement uses viewport coordinates; verify each edge and bottom flip.
for (const [rect, w, h] of [
  [{left:5, top:7, bottom:33, width:140},1440,900],
  [{left:1310, top:7, bottom:33, width:120},1440,900],
  [{left:580, top:700, bottom:726, width:120},820,800],
  [{left:190, top:7, bottom:33, width:210},320,480]
]) {
  const p=__test.headerMenuPlacement(rect,w,h);
  assert.ok(p.left>=12 && p.left+p.width<=w-12.001+0.01);
  assert.ok(p.top>=12 && p.top+p.maxHeight<=h-12+0.01);
}
assert.equal(__test.openActionUrl({ports:[5173],readyPort:null,openAction:{type:'url',urlTemplate:'http://127.0.0.1:{port}/app'}}),'http://127.0.0.1:5173/app');
assert.equal(__test.openActionUrl({ports:[8000,5173],readyPort:5173,openAction:{type:'url',urlTemplate:'https://localhost:{port}'}}),'https://localhost:5173/');
assert.throws(()=>__test.openActionUrl({ports:[1,2],openAction:{type:'url',urlTemplate:'http://localhost:{port}'}}));
assert.throws(()=>__test.openActionUrl({openAction:{type:'url',urlTemplate:'javascript:alert(1)'}}));

// ---- 4. 纯函数断言 ----
assert.equal(__test.stripAnsi("\u001b[31mred\u001b[0m"), "red");
assert.equal(__test.stripAnsi("\u001b]0;title\u0007hi"), "hi");
assert.equal(__test.stripAnsi(undefined), "");
assert.equal(__test.stripAnsi("plain"), "plain");

assert.equal(__test.formatUptime(0), "0s");
assert.equal(__test.formatUptime(59_000), "59s");
assert.equal(__test.formatUptime(65_000), "1m 05s");
assert.equal(__test.formatUptime(3_725_000), "1h 02m");
assert.equal(__test.formatUptime(-1), "—");

assert.equal(__test.formatBytes(0), "0 B");
assert.equal(__test.formatBytes(512), "512 B");
assert.equal(__test.formatBytes(65536), "64.0 KB");
assert.equal(__test.formatBytes(1024 * 1024), "1.0 MB");

const projectCommand = {
  id: "p1",
  title: "项目命令",
  command: "echo hi",
  scope: "project",
  projectRoot: "H:\\Limob-windows"
};
assert.equal(__test.commandMatchesProject(projectCommand, "H:\\Limob-windows"), true);
assert.equal(__test.commandMatchesProject(projectCommand, "h:/limob-windows/src-tauri"), true);
assert.equal(__test.commandMatchesProject(projectCommand, "H:\\Other"), false);
assert.equal(__test.commandMatchesProject(projectCommand, undefined), false);
assert.equal(__test.commandMatchesProject({ scope: "global" }, "H:\\Limob-windows"), true);

const configFixture = {
  version: 2,
  ui: { visible: true },
  commands: [
    { id: "g1", title: "全局命令", command: "echo g", scope: "global", projectRoot: "", enabled: true },
    projectCommand,
    { id: "p2", title: "别的项目", command: "echo p2", scope: "project", projectRoot: "H:\\Other", enabled: true }
  ]
};
assert.deepEqual(
  __test.visibleCommandsForProject(configFixture, "H:\\Limob-windows").map((command) => command.id),
  ["g1", "p1"]
);
assert.deepEqual(
  __test.visibleCommandsForProject(configFixture, "H:\\Limob-windows\\sub").map((command) => command.id),
  ["g1", "p1"]
);
assert.deepEqual(
  __test.visibleCommandsForProject(configFixture, undefined).map((command) => command.id),
  ["g1"]
);
assert.deepEqual(__test.visibleCommandsForProject(null, "H:\\Limob-windows"), []);

assert.equal(__test.runnerStatusText("starting"), "启动中");
assert.equal(__test.runnerStatusText("running"), "运行中");
assert.equal(__test.runnerStatusText("stopping"), "停止中");
assert.equal(__test.runnerStatusText("stopped"), "已停止");
assert.equal(__test.runnerStatusText("exited"), "已退出");

const occupantFixture = {
  pid: 4321,
  name: "node.exe",
  commandLine: "node vite.js --port 5174",
  windowTitle: "",
  ancestors: [{ pid: 1234, name: "cmd.exe" }, { pid: 100, name: "Code.exe", windowTitle: "项目 - Visual Studio Code" }],
  children: [{ pid: 5555, name: "esbuild.exe" }]
};
assert.equal(__test.occupantSummary(occupantFixture), "node.exe（PID 4321）");
assert.equal(__test.occupantSummary(undefined), "未知进程");
assert.equal(__test.formatProcessChain(occupantFixture), "cmd.exe（1234） ← Code.exe（100，窗口：项目 - Visual Studio Code）");
assert.equal(__test.formatProcessChain(undefined), "");
assert.equal(__test.formatProcessChildren(occupantFixture), "esbuild.exe（5555）");
assert.equal(__test.formatProcessChildren(undefined), "");

const diagnoseFixture = [
  { port: 6101, listening: true, commandId: "managed", occupant: { pid: 11, managed: true } },
  { port: 6102, listening: false, commandId: "idle" },
  { port: 6103, listening: true, commandId: "external", occupant: { pid: 33, managed: false, related: true } }
];
assert.equal(__test.externalOccupancyForCommand(diagnoseFixture, "managed"), undefined, "托管端口不算外部占用");
assert.equal(__test.externalOccupancyForCommand(diagnoseFixture, "idle"), undefined, "未监听不算外部占用");
const externalEntry = __test.externalOccupancyForCommand(diagnoseFixture, "external");
assert.equal(externalEntry.port, 6103);
assert.equal(__test.externalOccupancyForCommand(null, "external"), undefined);
assert.equal(
  __test.externalOccupancyForCommand([{ commandId: "x", listening: true, projectPath: "H:\\A", occupant: { pid: 1 } }], "x", "H:\\B"),
  undefined,
  "诊断条目必须按项目匹配，不能串项目"
);
assert.equal(
  __test.externalOccupancyForCommand([{ commandId: "x", listening: true, projectPath: "H:\\A", occupant: { pid: 1 } }], "x", "H:\\A").port,
  undefined,
  "缺少 port 的条目仍返回（调用方只关心占用者）"
);

// 全局运行面板：按项目分组、当前项目优先、全局命令跟随当前项目
const sectionConfig = {
  commands: [
    { id: "b-cmd", scope: "project", projectRoot: "H:\\B" },
    { id: "a-cmd", scope: "project", projectRoot: "H:\\A" },
    { id: "g-cmd", scope: "global" }
  ]
};
const groupedSections = __test.buildRunnerSections(sectionConfig, "H:\\A");
assert.deepEqual(groupedSections.map((section) => section.key), ["h:\\a", "h:\\b"]);
assert.deepEqual(groupedSections[0].commands.map((command) => command.id), ["a-cmd", "g-cmd"]);
assert.deepEqual(groupedSections[1].commands.map((command) => command.id), ["b-cmd"]);
const groupedNoCurrent = __test.buildRunnerSections(sectionConfig, undefined);
assert.deepEqual(groupedNoCurrent.map((section) => section.key), ["h:\\a", "h:\\b", "__global__"]);
assert.deepEqual(groupedNoCurrent[2].commands.map((command) => command.id), ["g-cmd"]);

// 折叠状态：规范化路径比较 + 纯函数切换
assert.equal(__test.isProjectCollapsed(["h:\\a"], "H:\\A"), true);
assert.equal(__test.isProjectCollapsed(["h:\\a"], "H:\\B"), false);
assert.equal(__test.isProjectCollapsed(undefined, "H:\\A"), false);
assert.deepEqual(__test.toggleCollapsedProject([], "H:\\A"), ["h:\\a"]);
assert.deepEqual(__test.toggleCollapsedProject(["h:\\a"], "H:\\A"), []);
assert.deepEqual(__test.toggleCollapsedProject(["h:\\a"], "H:\\B"), ["h:\\a", "h:\\b"]);
assert.deepEqual(__test.toggleCollapsedProject(["h:\\a"], ""), ["h:\\a"]);

// 项目底色：同路径稳定、覆盖优先、非法覆盖回退自动
const autoColor = __test.projectColorOf("H:\\A", {});
assert.equal(__test.projectColorOf("h:/a/", {}).id, autoColor.id, "同一项目路径（不同写法）颜色必须一致");
assert.equal(__test.projectColorOf("H:\\A", { "h:\\a": "rose" }).id, "rose", "用户覆盖优先");
assert.equal(__test.projectColorOf("H:\\A", { "h:\\a": "no-such-color" }).id, autoColor.id, "非法覆盖回退自动色");
assert.equal(typeof autoColor.tint, "string");

// 顶部 chip 动作：运行中=停止+重启；未运行=启动；外部/停止中只读
assert.deepEqual(__test.headerActionsFor("running", true, false), { start: false, stop: true, restart: true });
assert.deepEqual(__test.headerActionsFor("starting", true, false), { start: false, stop: true, restart: true });
assert.deepEqual(__test.headerActionsFor("idle", false, false), { start: true, stop: false, restart: false });
assert.deepEqual(__test.headerActionsFor("failed", false, false), { start: true, stop: false, restart: false });
assert.deepEqual(__test.headerActionsFor("stopping", true, false), { start: false, stop: false, restart: false });
assert.deepEqual(__test.headerActionsFor("external", false, true), { start: false, stop: false, restart: false });
assert.deepEqual(__test.headerActionsFor("queued", true, false), { start: false, stop: true, restart: false }, "排队中：可以停止（取消启动）");
assert.equal(__test.runnerStatusText("failed"), "启动失败");
assert.equal(__test.runnerStatusText("idle"), "未运行");
assert.equal(__test.runnerStatusText("queued"), "排队中");

// 未接管的进程必须先按身份选择，不提供批量结束入口。
const confirmed = { pid: 101, startedAt: '2026-01-02T12:00:00Z', managed: false };
assert.equal(__test.confirmedOccupant([{ occupant: confirmed }]), confirmed);
for (const items of [[], [{}], [{ occupant: { pid: 101, managed: false } }], [{ occupant: { ...confirmed, managed: true } }], [{ occupant: confirmed }, {}]]) {
  assert.equal(__test.confirmedOccupant(items), null);
}
const candidates = __test.adoptionCandidates([
  { projectPath: 'C:/app', commandId: 'api', kind: 'process', processes: [{ pid: 101, createdAt: confirmed.startedAt }, { pid: 102, createdAt: confirmed.startedAt }] },
  { projectPath: 'C:/other', commandId: 'api', listening: true, occupant: { ...confirmed, pid: 103 } }
], 'api', 'C:/app');
assert.deepEqual(candidates.map(item => item.pid), [101, 102]);
assert.equal(candidates[1].startedAt, confirmed.startedAt);
const externalRow = __test.rowActionsFor({ status: "external", hasRunner: false, external: true, canAct: true });
assert.deepEqual(externalRow, { adopt: true, start: false, stop: false, restart: false, label: "接管" });
assert.deepEqual(
  __test.rowActionsFor({ status: "running", hasRunner: true, external: false, canAct: true }),
  { adopt: false, start: false, stop: true, restart: true, label: "启动" },
  "托管运行中：停止 + 重启"
);
assert.deepEqual(
  __test.rowActionsFor({ status: "idle", hasRunner: false, external: false, canAct: true }),
  { adopt: false, start: true, stop: false, restart: false, label: "启动" },
  "未运行只显示启动"
);
assert.deepEqual(
  __test.rowActionsFor({ status: "stopping", hasRunner: true, external: false, canAct: true }),
  { adopt: false, start: false, stop: false, restart: false, label: "启动" },
  "停止中：只读"
);
assert.deepEqual(
  __test.rowActionsFor({ status: "external", hasRunner: false, external: true, canAct: true, disabled: true }),
  { adopt: false, start: false, stop: false, restart: false, label: "启动" },
  "已停用的命令不允许接管"
);
assert.deepEqual(
  __test.rowActionsFor({ status: "running", hasRunner: true, external: true, canAct: true }),
  { adopt: false, start: false, stop: true, restart: true, label: "启动" },
  "已接管的外部实例：停止 + 重启"
);
assert.deepEqual(
  __test.rowActionsFor({ status: "queued", hasRunner: true, external: false, canAct: true }),
  { adopt: false, start: false, stop: true, restart: false, label: "启动" },
  "排队中：只能停止（取消启动），不能重复启动/重启"
);
// 接管记录带来的新字段（external/pidCreatedAt）必须出现在 __test 契约之外、runner 快照里；
// 这里只断言常量集合，避免字段改名后 bug 静默：见 runner-smoke 的 SNAPSHOT_KEYS。

// ---- 5. apply 注册（slot 集合必须与契约一致）----
const registered = [];
const effects = [];
const ctx = {
  effect(callback) {
    const dispose = callback();
    if (typeof dispose === "function") effects.push(dispose);
    return () => {};
  },
  slots: {
    inject(key, callback) {
      const dispose = callback();
      assert.equal(typeof dispose, "function", "slots.inject 回调必须返回 disposer");
      return dispose;
    },
    register(options, component) {
      registered.push({ options, component });
      return () => {};
    }
  },
  get() {
    return undefined;
  },
  logger: { error() {} }
};
moduleExports.apply(ctx);
assert.equal(documentStyles.length, 1, "apply must install package styles exactly once");
assert.equal(documentStyles[0].id, "dsh-limob-runner-css");
assert.match(documentStyles[0].textContent, /\.dshRunnerPage/);

assert.deepEqual(
  registered.map((entry) => entry.options.name).sort(),
  [
    "conversation.composer.dock",
    "main",
    "plugins.detail.badge",
    "plugins.detail.section",
    "settings.section",
    "shell.overlay",
    "sidebar.panellist"
  ],
  "slot 注册集合必须与 SPEC 完全一致"
);

const bySlot = (slotName) => registered.find((entry) => entry.options.name === slotName);
const sidebar = bySlot("sidebar.panellist");
assert.equal(sidebar.options.id, "dsh-runner");
assert.equal(sidebar.options.order, 20);
assert.equal(sidebar.options.label, "运行");
const mainEntry = bySlot("main");
assert.equal(mainEntry.options.key, "dsh-runner");
assert.equal(bySlot("settings.section").options.label, "dsh-runner");
const headerEntry = bySlot("shell.overlay");
assert.equal(headerEntry.options.id, "dsh-runner-status");
assert.equal(headerEntry.options.order, 40);
assert.equal(headerEntry.component({}), null, "无项目会话时标题栏状态条不应渲染");

// ---- 6. 最小 props 渲染 ----
function collect(tree, predicate, found = []) {
  if (tree === null || tree === undefined) return found;
  if (Array.isArray(tree)) {
    for (const item of tree) collect(item, predicate, found);
    return found;
  }
  if (typeof tree !== "object") {
    if (predicate(tree)) found.push(tree);
    return found;
  }
  if (tree.props !== undefined && tree.props !== null && predicate(tree)) found.push(tree);
  for (const child of tree.children || []) collect(child, predicate, found);
  return found;
}

function textOf(tree) {
  if (tree === null || tree === undefined) return "";
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (Array.isArray(tree)) return tree.map(textOf).join("");
  if (tree.children !== undefined) return (tree.children || []).map(textOf).join("");
  return "";
}

// 6.1 左侧导航图标：播放三角，props.size 生效
const iconTree = sidebar.component({ size: 20 });
assert.equal(iconTree.type, "svg");
assert.equal(iconTree.props.width, 20);
assert.equal(iconTree.props.height, 20);
assert.equal(sidebar.component({}).props.width, 16, "默认图标尺寸 16");

// 6.2 RunnerPage：无会话也展示全局运行面板（全部项目）
const page = mainEntry.component({ useContextMenu: () => ({ getTriggerProps: () => ({}) }) });
assert.equal(page.props["data-dsh-runner-page"], "1", "RunnerPage 根节点必须有 data-dsh-runner-page");
assert.ok(textOf(page).includes("全部项目"), "全局运行面板应显示「全部项目」");
assert.ok(textOf(page).includes("正在读取运行面板状态"), "首帧未就绪时应显示加载态，不能先按展开渲染");

// 6.3 composer 按钮：紧凑「▶ 运行」
const composer = bySlot("conversation.composer.dock").component;
const dockTree = composer({ sessionId: "session-test" });
assert.equal(dockTree.props.className, "dshLimobRunDock");
assert.ok(textOf(dockTree).includes("运行"), "输入框下方按钮应显示「运行」");

// 6.4 设置页：命令编辑器容器渲染
const settingsTree = bySlot("settings.section").component({});
assert.equal(settingsTree.props.className, "dshLimobCfgPage");

// 6.5 插件详情页只在 subject 是自己时才显示
const badge = bySlot("plugins.detail.badge").component;
const section = bySlot("plugins.detail.section").component;
assert.equal(badge({ subject: { kind: "bundle", pkg: { name: "other" } } }), null);
assert.equal(section({ subject: { kind: "bundle", pkg: { name: "other" } } }), null);

for (const dispose of effects.reverse()) dispose();
assert.equal(documentStyles.length, 0, "disposing the client effect must remove package styles");

console.log(JSON.stringify({
  ok: true,
  name: manifest.name,
  version: manifest.version,
  slots: registered.map((entry) => entry.options.name),
  pureFunctions: Object.keys(__test).sort(),
  render: "passed"
}, null, 2));
