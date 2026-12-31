// Host 侧配置存储（commands.json version 2）的离线冒烟测试。
//
// 覆盖 SPEC 第 1 节与第 5 节 host-smoke：
//   - 默认配置为空；
//   - 配置校验（env key、ports、readyPort∈ports、dependsOn 存在/环、拒绝未知字段）；
//   - CRUD / reorder / ui；
//   - 异常配置不可改写，串行提交不会丢失更新；
//   - 路径归一化与原子写入后的文件内容。
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { defaultUiState, loadUiState, normalizeUiState, saveUiState } from "../host-ui-state.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { ConfigStore } from "../host-config-store.js";
import {
  CONFIG_VERSION,
  ConfigError,
  cleanProjectPath,
  createCommand,
  defaultConfig,
  deleteCommand,
  validateConfig,
  normalizePath,
  reorderCommands,
  setUi,
  updateCommand
} from "../host-config.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "dsh-runner-host-smoke-"));
const file = path.join(dir, "commands.json");
const store = new ConfigStore(file);

function isConfigError(error) {
  return error instanceof ConfigError;
}

try {
  // ── 1. 默认配置为空（不再内置任何命令） ───────────────────────────────
  assert.equal(CONFIG_VERSION, 2);
  assert.deepEqual(defaultConfig(), { version: 2, ui: { visible: true }, commands: [] });

  const missing = await store.read();
  assert.equal(missing.exists, false);
  assert.deepEqual(missing.config, defaultConfig());

  // ── 2. 合法命令的缺省值与 trim/归一化 ─────────────────
  const base = createCommand(defaultConfig(), {
    title: " 调试后端 ",
    command: " python -m uvicorn main:app --port 8001 ",
    scope: "project",
    projectRoot: "H:/proj/",
    cwd: "H:/proj/backend/",
    env: { APP_ENV: "dev" },
    ports: [8001, 8001]
  }).command;
  assert.equal(base.title, "调试后端");
  assert.equal(base.command, "python -m uvicorn main:app --port 8001");
  assert.equal(base.projectRoot, "H:\\proj");
  assert.equal(base.cwd, "H:\\proj\\backend");
  assert.deepEqual(base.ports, [8001], "ports 去重");
  assert.equal(base.readyPort, null);
  assert.equal(base.readyTimeoutMs, 120000);
  assert.deepEqual(base.env, { APP_ENV: "dev" });
  assert.deepEqual(base.dependsOn, []);
  assert.equal(base.enabled, true);
  assert.match(base.id, /^cmd-[a-f0-9-]{36}$/);

  // Optional open actions reject executable/non-HTTP targets.
  assert.equal(base.openAction, null);
  const actionBase = { title: "open", command: "echo", scope: "global", cwd: "", ports: [8123] };
  for (const openAction of [null, { type: "url", urlTemplate: "http://localhost:{port}/app" }, { type: "window", titleContains: "My app ' 窗口" }]) {
    const actions = new ConfigStore(path.join(dir, `action-${openAction?.type ?? "empty"}.json`));
    const result = await actions.change("create", { command: { ...actionBase, openAction } });
    assert.deepEqual(result.command.openAction, openAction);
    assert.deepEqual((await actions.read()).config.commands[0].openAction, openAction);
    assert.equal(updateCommand(result.config, result.command.id, { openAction: null }).command.openAction, null);
  }
  const invalidActions = [
    "http://localhost", { type: "shell", command: "calc" },
    { type: "url", urlTemplate: "javascript:alert(1)" },
    { type: "url", urlTemplate: "file:///C:/test" },
    { type: "url", urlTemplate: "https://name:secret@example.com" },
    { type: "url", urlTemplate: "http://localhost:{other}" },
    { type: "url", urlTemplate: "http://localhost:{port" },
    { type: "url", urlTemplate: "http://local\nhost" },
    { type: "window", titleContains: " " }, { type: "window", titleContains: "x\u007f" }
  ];
  for (const openAction of invalidActions) assert.throws(() => createCommand(defaultConfig(), { ...actionBase, openAction }), ConfigError);
  const portAction = { type: "url", urlTemplate: "http://localhost:{port}" };
  for (const ports of [[], [8123, 8124]]) {
    assert.throws(() => createCommand(defaultConfig(), { ...actionBase, ports, openAction: portAction }), ConfigError);
  }
  assert.ok(createCommand(defaultConfig(), { ...actionBase, ports: [8123, 8124], readyPort: 8124, openAction: portAction }));

  // 非法命令必须拒绝整份配置
  const invalidCommands = [
    { command: "echo hi", scope: "global", cwd: "" }, // 缺 title
    { title: "x", command: "", scope: "global", cwd: "" }, // 空 command
    { title: "x", command: "echo", scope: "bad", cwd: "" }, // 非法 scope
    { title: "x", command: "echo", scope: "global", cwd: "relative/path" }, // cwd 非绝对
    { title: "x", command: "echo", scope: "project", projectRoot: "", cwd: "" }, // 项目缺 projectRoot
    { title: "x", command: "echo", scope: "project", projectRoot: "relative", cwd: "" }, // projectRoot 非绝对
    { title: "x", command: "echo", scope: "global", cwd: "", env: { "1BAD": "x" } }, // env key 非法
    { title: "x", command: "echo", scope: "global", cwd: "", env: { OK: 1 } }, // env value 非字符串
    { title: "x", command: "echo", scope: "global", cwd: "", env: ["A=1"] }, // env 非对象
    { title: "x", command: "echo", scope: "global", cwd: "", ports: [70000] }, // 端口越界
    { title: "x", command: "echo", scope: "global", cwd: "", ports: [1.5] }, // 端口非整数
    { title: "x", command: "echo", scope: "global", cwd: "", ports: [8001], readyPort: 8002 }, // readyPort 不在 ports
    { title: "x", command: "echo", scope: "global", cwd: "", readyTimeoutMs: 500 }, // 超时越界
    { id: "self-dep", title: "x", command: "echo", scope: "global", cwd: "", dependsOn: ["self-dep"] } // 依赖自身
  ];
  for (const entry of invalidCommands) {
    assert.throws(() => validateConfig({ ...defaultConfig(), commands: [{ id: "x", ...entry }] }), ConfigError);
  }

  const globalDep = { id: "a", title: "A", command: "echo a", scope: "global" };
  const projectDep = { ...base, id: "b", dependsOn: ["a", "a"] };
  const graph = validateConfig({ ...defaultConfig(), commands: [projectDep, globalDep] });
  assert.deepEqual(graph.commands[0].dependsOn, ["a"]);
  assert.throws(() => updateCommand(graph, "a", { dependsOn: ["b"] }), /跨项目/);
  assert.throws(() => createCommand(graph, { command: "other", dependsOn: ["b"] }, "H:/other"), /跨项目/);
  assert.throws(() => updateCommand(graph, "A", { title: "not id" }), /找不到命令/);
  for (const bad of [null, "bad", {}, {version: 1, commands: []}, {version: 2, commands: null}, {version: 2, commands: [actionBase]}]) {
    assert.throws(() => validateConfig(bad), ConfigError);
  }

  // 面板 UI 偏好（折叠状态）：默认值、路径规范化、原子读写、损坏文件重置
  const uiPath = path.join(dir, "ui-state.json");
  assert.deepEqual(await loadUiState(uiPath), defaultUiState(), "UI 状态文件不存在时应返回默认值");
  const savedUi = await saveUiState(uiPath, { collapsedProjects: ["H:\\A", "h:/a/", "H:\\B"], collapsedGlobal: true });
  assert.deepEqual(savedUi.collapsedProjects, ["h:\\a", "h:\\b"], "折叠项目应规范化并去重");
  assert.equal(savedUi.collapsedGlobal, true);
  assert.deepEqual(await loadUiState(uiPath), savedUi, "UI 状态应可往返读取");
  const savedColors = await saveUiState(uiPath, {
    collapsedProjects: [],
    collapsedGlobal: false,
    projectColors: { "H:\\A": "rose", "h:/a/": "teal", "H:\\B": "bad color!" }
  });
  assert.deepEqual(savedColors.projectColors, { "h:\\a": "teal" }, "项目颜色应规范化、去重并丢弃非法值");
  assert.deepEqual((await loadUiState(uiPath)).projectColors, { "h:\\a": "teal" }, "项目颜色应可往返读取");
  await writeFile(uiPath, "{broken", "utf8");
  assert.deepEqual(await loadUiState(uiPath), defaultUiState(), "损坏的 UI 状态应回到默认值");
  assert.deepEqual(normalizeUiState({ collapsedProjects: "x", collapsedGlobal: "yes" }), defaultUiState());
  assert.deepEqual(normalizeUiState(null), defaultUiState());

  assert.throws(() => validateConfig({
    version: 2,
    commands: [
      { id: "a", title: "A", command: "echo", scope: "global", cwd: "", dependsOn: ["b"] },
      { id: "b", title: "B", command: "echo", scope: "global", cwd: "", dependsOn: ["a"] },
      { id: "c", title: "C", command: "echo", scope: "global", cwd: "", dependsOn: ["a"] },
      { id: "d", title: "D", command: "echo", scope: "global", cwd: "" }
    ]
  }), /存在环/);

  // 端口契约：同一作用域（同一 projectRoot / 全局）端口不允许重复声明
  const dupPortConfig = {
    version: 2,
    ui: { visible: true },
    commands: [
      { id: "p1", title: "P1", command: "echo", scope: "project", projectRoot: "H:\\A", ports: [9000] },
      { id: "p2", title: "P2", command: "echo", scope: "project", projectRoot: "H:\\A", ports: [9000] },
      { id: "p3", title: "P3", command: "echo", scope: "project", projectRoot: "H:\\B", ports: [9000] },
      { id: "g1", title: "G1", command: "echo", scope: "global", cwd: "", ports: [9001] },
      { id: "g2", title: "G2", command: "echo", scope: "global", cwd: "", ports: [9001] }
    ]
  };
  assert.throws(() => validateConfig(dupPortConfig), /端口/);
  const [p1, , p3, g1, g2] = dupPortConfig.commands;
  assert.throws(() => validateConfig({ ...defaultConfig(), commands: [g1, g2] }), /端口/);
  assert.equal(validateConfig({ ...defaultConfig(), commands: [p1, p3] }).commands.length, 2);

  // 读取失败时不能把部分有效的配置当成完整快照保存。
  const rawPath = path.join(dir, "raw.json");
  await writeFile(rawPath, JSON.stringify({
    version: 2,
    ui: { visible: true },
    commands: [
      {
        id: "ok",
        title: "OK",
        command: "echo ok",
        scope: "global",
        cwd: ""
      },
      { id: "bad-env", title: "Bad", command: "echo", scope: "global", cwd: "", env: { "1x": "v" } }
    ]
  }), "utf8");
  const rawStore = new ConfigStore(rawPath);
  const original = await readFile(rawPath, "utf8");
  await assert.rejects(rawStore.read(), /env 键/);
  await assert.rejects(rawStore.change("create", { command: actionBase }), /env 键/);
  assert.equal(await readFile(rawPath, "utf8"), original);

  const corruptPath = path.join(dir, "corrupt.json");
  await writeFile(corruptPath, "{not json", "utf8");
  await assert.rejects(new ConfigStore(corruptPath).read(), /不是合法 JSON/);

  // ── 5. createCommand：默认作用域/projectRoot/cwd/新字段 ─────────────────
  const created = createCommand(defaultConfig(), { title: "启动开发服务器", command: "pnpm dev" }, "H:\\Limob-windows");
  assert.equal(created.command.scope, "project");
  assert.equal(created.command.projectRoot, "H:\\Limob-windows");
  assert.equal(created.command.cwd, "H:\\Limob-windows");

  const created2 = createCommand(created.config, {
    command: "python app.py",
    scope: "project",
    projectRoot: "H:/limob-windows/",
    ports: [8123],
    readyPort: 8123,
    readyTimeoutMs: 5000,
    env: { APP_PORT: "8123" },
    dependsOn: [created.command.id]
  }, undefined);
  assert.equal(created2.command.scope, "project");
  assert.equal(created2.command.projectRoot, "H:\\limob-windows");
  assert.equal(created2.command.cwd, "H:\\limob-windows");
  assert.throws(() => updateCommand(created2.config, created.command.id, { projectRoot: "H:/other" }), /跨项目/);
  assert.deepEqual(created2.command.ports, [8123]);
  assert.equal(created2.command.readyPort, 8123);
  assert.equal(created2.command.readyTimeoutMs, 5000);
  assert.deepEqual(created2.command.env, { APP_PORT: "8123" });
  assert.deepEqual(created2.command.dependsOn, [created.command.id]);

  const globalCreated = createCommand(defaultConfig(), { command: "pnpm dev", scope: "global" }, undefined);
  assert.equal(globalCreated.command.scope, "global");
  assert.equal(globalCreated.command.projectRoot, "");
  assert.equal(globalCreated.command.cwd, "");

  assert.throws(
    () => createCommand(defaultConfig(), { command: "x", scope: "project" }, undefined),
    isConfigError,
    "project 作用域没有 projectRoot/工作区时必须抛错"
  );
  assert.throws(() => createCommand(defaultConfig(), { title: "x" }, undefined), isConfigError, "create 缺 command 必须抛错");

  // ── 6. updateCommand：id 不可改、依赖校验 ──────────────────────────────
  const updated = updateCommand(created2.config, created.command.id, { title: "改名", ports: [9000], readyPort: null });
  assert.equal(updated.command.id, created.command.id);
  assert.equal(updated.command.title, "改名");
  assert.deepEqual(updated.command.ports, [9000]);
  assert.equal(updated.command.readyPort, null);

  const idIgnored = updateCommand(updated.config, created.command.id, { id: "hacked" });
  assert.equal(idIgnored.command.id, created.command.id, "id 创建后不可改");

  assert.throws(() => updateCommand(updated.config, created.command.id, { dependsOn: ["nope"] }), isConfigError);
  assert.throws(
    () => updateCommand(updated.config, created.command.id, { dependsOn: [created2.command.id] }),
    isConfigError,
    "A 依赖 B、B 依赖 A 时应检测到环"
  );

  // ── 7. deleteCommand：级联清理 dependsOn，整份配置仍合法 ────────────────
  const deleted = deleteCommand(updated.config, created.command.id);
  assert.equal(deleted.command.id, created.command.id);
  assert.equal(deleted.config.commands.some((command) => command.id === created.command.id), false);
  const survivor = deleted.config.commands.find((command) => command.id === created2.command.id);
  assert.deepEqual(survivor.dependsOn, [], "删除被依赖命令时应级联移除 dependsOn");

  // ── 8. reorderCommands / setUi / 保存读回 ──────────────────────────────
  const three = createCommand(deleted.config, { command: "echo third", scope: "global" }, undefined).config;
  const ids = three.commands.map((command) => command.id);
  const reordered = reorderCommands(three, [...ids].reverse());
  assert.deepEqual(reordered.config.commands.map((command) => command.id), [...ids].reverse());
  assert.throws(() => reorderCommands(three, ids.slice(1)), isConfigError, "缺 id 的排列非法");
  assert.throws(() => reorderCommands(three, [...ids.slice(1), ids[1]]), isConfigError, "重复 id 的排列非法");

  const hidden = setUi(three, { visible: false }).config;
  assert.equal(hidden.ui.visible, false);
  assert.throws(() => setUi(three, { visible: "yes" }), isConfigError);
  assert.throws(() => setUi(three, {}), isConfigError);

  await writeFile(file, JSON.stringify(three));
  const { config: saved } = await store.change("ui", { visible: false });
  const raw = JSON.parse(await readFile(file, "utf8"));
  assert.equal(raw.version, 2);
  assert.equal(raw.ui.visible, false);
  assert.deepEqual(saved.commands.map((command) => command.id), ids);
  const reloaded = await store.read();
  assert.equal(reloaded.exists, true);
  assert.deepEqual(reloaded.config, saved);

  // ── 9. 非法保存：整份配置非法直接抛错，不写盘 ──────────────────────────
  const validCommand = { id: "x", title: "X", command: "echo x", scope: "global", cwd: "" };
  const badConfigs = [
    { ...defaultConfig(), extra: true },
    { ...defaultConfig(), ui: { visible: true, extra: true } },
    { ...defaultConfig(), commands: [{ ...validCommand, extra: true }] },
    { ...defaultConfig(), commands: [{ ...validCommand, openAction: { type: "window", titleContains: "test", extra: true } }] },
    { version: 2, commands: [validCommand, { ...validCommand, id: "y", env: { "bad-key": "1" } }] },
    { version: 2, commands: [validCommand, { ...validCommand, id: "y", ports: [8001], readyPort: 8002 }] },
    { version: 2, commands: [validCommand, { ...validCommand, id: "y", dependsOn: ["nope"] }] },
    {
      version: 2,
      commands: [
        { ...validCommand, id: "a", dependsOn: ["b"] },
        { ...validCommand, id: "b", dependsOn: ["a"] }
      ]
    },
    { version: 2, commands: [validCommand, { ...validCommand, id: "dupe" }, { ...validCommand, id: "dupe" }] },
    { version: 2, ui: { visible: "yes" }, commands: [validCommand] },
    { version: 2, commands: [{ ...validCommand, cwd: "relative" }] }
  ];
  for (const bad of badConfigs) {
    const target = path.join(dir, "bad-" + Math.random().toString(36).slice(2) + ".json");
    const text = JSON.stringify(bad);
    await writeFile(target, text);
    await assert.rejects(new ConfigStore(target).change("ui", { visible: false }), ConfigError);
    assert.equal(await readFile(target, "utf8"), text);
  }

  // 同一队列中的读改写保留全部更新，失败不影响后续变更。
  const writes = Array.from({ length: 100 }, (_, i) => store.change("create", { command: { command: `echo ${i}` } }));
  const barrier = store.read();
  await Promise.all(writes);
  assert.equal((await barrier).config.commands.length, ids.length + writes.length);
  const badWrite = store.change("delete", { id: "unknown" });
  const first = store.change("update", { id: ids[0], patch: { title: "title" } });
  const last = store.change("update", { id: ids[0], patch: { enabled: false } });
  await assert.rejects(badWrite, ConfigError);
  await first;
  assert.equal((await last).command.title, "title");
  assert.equal((await store.read()).config.commands[0].enabled, false);
  assert.equal(normalizePath("H:/Proj/Sub/"), "h:\\proj\\sub");
  assert.equal(normalizePath(""), "");
  assert.equal(cleanProjectPath("H:/Proj/Sub/"), "H:\\Proj\\Sub");
  assert.equal(cleanProjectPath("H:\\"), "H:\\");
  assert.equal(cleanProjectPath("H:/"), "H:\\");
  assert.equal(cleanProjectPath(""), "");

  console.log(JSON.stringify({
    ok: true,
    concurrentCreates: writes.length,
    file,
    commandsSaved: saved.commands.length,
    invalidCommandCases: invalidCommands.length,
    invalidSaveCases: badConfigs.length
  }, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
