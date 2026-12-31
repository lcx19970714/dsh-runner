// 命令配置模型：读取与变更遵守同一套完整性约束，不修剪有问题的依赖图。
import { randomUUID } from "node:crypto";
import path from "node:path";
import { normalizeProjectPath as normalizePath } from './project-scope.js';
export { normalizePath };

export const CONFIG_VERSION = 2;
const DEFAULT_READY_TIMEOUT_MS = 120000;
const MIN_READY_TIMEOUT_MS = 1000;
const MAX_READY_TIMEOUT_MS = 1800000;
const MAX_PORT = 65535;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SCOPES = new Set(["project", "global"]);

/** 配置校验错误（调用方据此返回 bad-request；普通 I/O 错误不会用它）。 */
export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejectUnknownFields(raw, normalized, context) {
  for (const key of Object.keys(raw)) {
    if (!Object.hasOwn(normalized, key)) throw new ConfigError(`${context} 存在未知字段：${key}`);
  }
}

/**
 * 存储用路径形态：统一反斜杠、去掉非根目录的末尾斜杠、保留大小写。
 * 盘符根目录保留为 "H:\"，与 normalizePath 的 "h:" 不同（后者只用于比较）。
 */
export function cleanProjectPath(value) {
  const text = String(value === undefined || value === null ? "" : value).trim().replace(/\//g, "\\");
  if (text === "") return "";
  if (/^[a-zA-Z]:\\?$/.test(text)) return text.slice(0, 2) + "\\";
  return text.replace(/\\+$/g, "");
}

/** 是否绝对路径（Windows 盘符/UNC/根路径都算；相对路径拒绝）。 */
function isAbsolutePath(value) {
  return typeof value === "string" && value !== "" && path.isAbsolute(value);
}

function normalizeEnv(raw) {
  if (raw === undefined || raw === null) return { env: {} };
  if (!isPlainObject(raw)) return { error: "env 必须是对象（Record<string,string>）" };
  for (const [key, value] of Object.entries(raw)) {
    if (!ENV_KEY_PATTERN.test(key)) {
      return { error: "env 键不合法：" + key + "（必须匹配 " + ENV_KEY_PATTERN.source + "）" };
    }
    if (typeof value !== "string") {
      return { error: "env[" + key + "] 必须是字符串（数字/布尔请由调用方转成字符串）" };
    }
  }
  return { env: { ...raw } };
}

function normalizePorts(raw) {
  if (raw === undefined || raw === null) return { ports: [] };
  if (!Array.isArray(raw)) return { error: "ports 必须是整数数组" };
  const ports = [];
  for (const value of raw) {
    if (!Number.isInteger(value) || value < 0 || value > MAX_PORT) {
      return { error: "ports 的每一项必须是 0–" + MAX_PORT + " 的整数（收到 " + String(value) + "）" };
    }
    if (ports.indexOf(value) === -1) ports.push(value);
  }
  return { ports };
}

function normalizeReadyPort(raw, ports) {
  if (raw === undefined || raw === null) return { readyPort: null };
  if (!Number.isInteger(raw) || raw < 0 || raw > MAX_PORT) {
    return { error: "readyPort 必须是 0–" + MAX_PORT + " 的整数或 null" };
  }
  if (ports.indexOf(raw) === -1) {
    return { error: "readyPort " + raw + " 必须出现在 ports 里" };
  }
  return { readyPort: raw };
}

function normalizeReadyTimeoutMs(raw) {
  if (raw === undefined || raw === null) return { readyTimeoutMs: DEFAULT_READY_TIMEOUT_MS };
  if (!Number.isInteger(raw) || raw < MIN_READY_TIMEOUT_MS || raw > MAX_READY_TIMEOUT_MS) {
    return { error: "readyTimeoutMs 必须是 " + MIN_READY_TIMEOUT_MS + "–" + MAX_READY_TIMEOUT_MS + " 的整数" };
  }
  return { readyTimeoutMs: raw };
}

/** 可选的运行后动作。只接受受限 URL 模板或窗口标题匹配，不执行任意命令。 */
function normalizeOpenAction(raw, ports, readyPort) {
  if (raw === undefined || raw === null) return { openAction: null };
  if (!isPlainObject(raw)) return { error: "openAction 必须是 url/window 对象或 null" };
  if (raw.type === "url") {
    if (typeof raw.urlTemplate !== "string") return { error: "openAction.urlTemplate 必须是字符串" };
    const urlTemplate = raw.urlTemplate.trim();
    if (urlTemplate === "" || urlTemplate.length > 2048 || /[\u0000-\u0020\u007f]/.test(urlTemplate) || !/^https?:\/\//i.test(urlTemplate)) return { error: "网页 URL 模板必须是 1–2048 个字符的 HTTP(S) URL，且不能含空白或控制字符" };
    const matches = [...urlTemplate.matchAll(/\{([^{}]*)\}/g)];
    if (matches.some((match) => match[1] !== "port") || /[{}]/.test(urlTemplate.replace(/\{port\}/g, ""))) {
      return { error: "URL 模板只支持 {port} 占位符" };
    }
    let port = readyPort;
    if (urlTemplate.includes("{port}")) {
      if (!Number.isInteger(port)) {
        if (ports.length !== 1 || ports[0] < 1) return { error: "URL 使用 {port} 时需要 readyPort 或且仅一个非零声明端口" };
        port = ports[0];
      }
      if (port < 1 || port > MAX_PORT) return { error: "URL 模板中的端口必须是 1–65535" };
    }
    let parsed;
    try {
      parsed = new URL(urlTemplate.replace(/\{port\}/g, String(Number.isInteger(port) ? port : 3000)));
    } catch (error) {
      return { error: "网页 URL 模板必须是有效的绝对 URL" };
    }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "") {
      return { error: "打开网页只支持不含凭据的 HTTP 或 HTTPS URL" };
    }
    return { openAction: { type: "url", urlTemplate: urlTemplate } };
  }
  if (raw.type === "window") {
    if (typeof raw.titleContains !== "string") return { error: "openAction.titleContains 必须是字符串" };
    const titleContains = raw.titleContains.trim();
    if (titleContains === "" || titleContains.length > 160 || /[\u0000-\u001f\u007f]/.test(titleContains)) {
      return { error: "窗口标题匹配文本必须是 1–160 个可见字符" };
    }
    return { openAction: { type: "window", titleContains: titleContains } };
  }
  return { error: "openAction.type 必须是 url 或 window" };
}

function normalizeDependsOn(raw, selfId) {
  if (raw === undefined || raw === null) return { dependsOn: [] };
  if (!Array.isArray(raw)) return { error: "dependsOn 必须是命令 id 数组" };
  const dependsOn = [];
  for (const value of raw) {
    if (typeof value !== "string" || value.trim() === "") {
      return { error: "dependsOn 的每一项必须是非空命令 id" };
    }
    const id = value.trim();
    if (id === selfId) return { error: "dependsOn 不能包含自身" };
    if (dependsOn.indexOf(id) === -1) dependsOn.push(id);
  }
  return { dependsOn };
}

/**
 * 把单个命令对象归一化成稳定结构。
 * 返回 {command} 或 {error}（error 是可读的非法原因）。
 * 依赖引用及环检测由整份配置统一校验。
 */
function normalizeCommandDetailed(raw) {
  if (!isPlainObject(raw)) return { error: "命令必须是对象" };
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (title === "") return { error: "title 必须是非空字符串" };
  const commandText = typeof raw.command === "string" ? raw.command.trim() : "";
  if (commandText === "") return { error: "command 必须是非空字符串" };
  if (typeof raw.scope !== "string" || !SCOPES.has(raw.scope)) {
    return { error: "scope 必须是 \"project\" 或 \"global\"" };
  }
  const scope = raw.scope;
  if (typeof raw.id !== "string" || raw.id.trim() === "") {
    return { error: "id 必须是非空字符串" };
  }
  const id = raw.id.trim();

  let projectRoot = "";
  if (scope === "project") {
    if (raw.projectRoot !== undefined && raw.projectRoot !== null && typeof raw.projectRoot !== "string") {
      return { error: "projectRoot 必须是字符串" };
    }
    projectRoot = cleanProjectPath(raw.projectRoot);
    if (projectRoot === "") return { error: "项目作用域命令必须提供 projectRoot" };
    if (!isAbsolutePath(projectRoot)) return { error: "projectRoot 必须是绝对路径：" + projectRoot };
  }

  if (raw.cwd !== undefined && raw.cwd !== null && typeof raw.cwd !== "string") {
    return { error: "cwd 必须是字符串" };
  }
  const cwdRaw = typeof raw.cwd === "string" ? raw.cwd.trim() : "";
  const cwd = cwdRaw === "" ? "" : cleanProjectPath(cwdRaw);
  if (cwd !== "" && !isAbsolutePath(cwd)) return { error: "cwd 必须是绝对路径或空字符串：" + cwd };

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    return { error: "enabled 必须是布尔值" };
  }
  const enabled = raw.enabled !== false;

  const envResult = normalizeEnv(raw.env);
  if (envResult.error !== undefined) return { error: envResult.error };
  const portsResult = normalizePorts(raw.ports);
  if (portsResult.error !== undefined) return { error: portsResult.error };
  const readyPortResult = normalizeReadyPort(raw.readyPort, portsResult.ports);
  if (readyPortResult.error !== undefined) return { error: readyPortResult.error };
  const timeoutResult = normalizeReadyTimeoutMs(raw.readyTimeoutMs);
  if (timeoutResult.error !== undefined) return { error: timeoutResult.error };
  const openActionResult = normalizeOpenAction(raw.openAction, portsResult.ports, readyPortResult.readyPort);
  if (openActionResult.error !== undefined) return { error: openActionResult.error };
  const dependsResult = normalizeDependsOn(raw.dependsOn, id);
  if (dependsResult.error !== undefined) return { error: dependsResult.error };

  return {
    command: {
      id: id,
      title: title,
      command: commandText,
      cwd: cwd,
      scope: scope,
      projectRoot: projectRoot,
      enabled: enabled,
      env: envResult.env,
      ports: portsResult.ports,
      readyPort: readyPortResult.readyPort,
      readyTimeoutMs: timeoutResult.readyTimeoutMs,
      openAction: openActionResult.openAction,
      dependsOn: dependsResult.dependsOn
    }
  };
}

function validateDependencies(byId) {
  const visiting = new Set();
  const done = new Set();
  function visit(command) {
    if (done.has(command.id)) return;
    if (visiting.has(command.id)) {
      throw new ConfigError(`dependsOn 存在环：${[...visiting, command.id].join(" → ")}`);
    }
    visiting.add(command.id);
    for (const id of command.dependsOn) {
      const dependency = byId.get(id);
      if (!dependency) throw new ConfigError(`命令「${command.title}」引用了不存在的命令：${id}`);
      if (dependency.scope === "project" && (command.scope !== "project" ||
          normalizePath(dependency.projectRoot) !== normalizePath(command.projectRoot))) {
        throw new ConfigError(`命令「${command.title}」不能跨项目依赖「${dependency.title}」`);
      }
      visit(dependency);
    }
    visiting.delete(command.id);
    done.add(command.id);
  }
  for (const command of byId.values()) visit(command);
}

export function validateConfig(raw) {
  if (!isPlainObject(raw)) throw new ConfigError("配置根节点必须是对象");
  if (raw.version !== CONFIG_VERSION) throw new ConfigError(`配置 version 必须为 ${CONFIG_VERSION}`);
  if (!Array.isArray(raw.commands)) throw new ConfigError("commands 必须是数组");
  if (raw.ui !== undefined && (!isPlainObject(raw.ui) || typeof raw.ui.visible !== "boolean")) {
    throw new ConfigError("ui.visible 必须是布尔值");
  }
  const config = defaultConfig();
  rejectUnknownFields(raw, config, "配置");
  if (raw.ui !== undefined) {
    rejectUnknownFields(raw.ui, config.ui, "ui");
    config.ui.visible = raw.ui.visible;
  }
  const byId = new Map();
  const ports = new Map();
  for (const [index, entry] of raw.commands.entries()) {
    const { command, error } = normalizeCommandDetailed(entry);
    if (error) throw new ConfigError(`第 ${index + 1} 条命令：${error}`);
    rejectUnknownFields(entry, command, `命令「${command.title}」`);
    if (command.openAction) rejectUnknownFields(entry.openAction, command.openAction, "openAction");
    if (byId.has(command.id)) throw new ConfigError(`命令 id 重复：${command.id}`);
    byId.set(command.id, command);
    for (const port of command.ports) {
      const key = `${command.scope}:${normalizePath(command.projectRoot)}|${port}`;
      const owner = ports.get(key);
      if (owner) throw new ConfigError(`命令「${command.title}」与「${owner.title}」在同一作用域重复声明端口 ${port}`);
      ports.set(key, command);
    }
  }
  validateDependencies(byId);
  config.commands = [...byId.values()];
  return config;
}

/** 默认配置：空命令列表 + 运行按钮显示（不再内置任何默认命令）。 */
export function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    ui: { visible: true },
    commands: []
  };
}

/**
 * 新增命令。
 * scope 默认 project（有 workspacePath 时）否则 global；project 的 projectRoot 默认 workspacePath；
 * cwd 默认 projectRoot（global 默认空，运行时用当前项目路径）。
 */
export function createCommand(config, input, workspacePath) {
  if (!isPlainObject(input)) throw new ConfigError("create 需要参数对象");
  const commandText = typeof input.command === "string" ? input.command.trim() : "";
  if (commandText === "") throw new ConfigError("create 需要 command（要执行的命令）");
  if (input.scope !== undefined && (typeof input.scope !== "string" || !SCOPES.has(input.scope))) {
    throw new ConfigError("scope 必须是 \"project\" 或 \"global\"");
  }
  const workspace = typeof workspacePath === "string" && workspacePath.trim() !== ""
    ? cleanProjectPath(workspacePath)
    : "";
  const scope = input.scope !== undefined ? input.scope : (workspace !== "" ? "project" : "global");

  if (scope === "project" && input.projectRoot !== undefined && input.projectRoot !== null && typeof input.projectRoot !== "string") {
    throw new ConfigError("projectRoot 必须是字符串");
  }
  let projectRoot = "";
  if (scope === "project") {
    projectRoot = cleanProjectPath(input.projectRoot);
    if (projectRoot === "") projectRoot = workspace;
    if (projectRoot === "") {
      throw new ConfigError("项目作用域需要 projectRoot：请从当前工作区调用，或显式传 projectRoot");
    }
  }

  if (input.cwd !== undefined && input.cwd !== null && typeof input.cwd !== "string") {
    throw new ConfigError("cwd 必须是字符串");
  }
  const cwdInput = typeof input.cwd === "string" ? input.cwd.trim() : "";
  const cwd = cwdInput !== "" ? cleanProjectPath(cwdInput) : (scope === "project" ? projectRoot : "");

  const title = typeof input.title === "string" && input.title.trim() !== "" ? input.title : commandText.slice(0, 24);
  const candidate = {
    ...input,
    id: "cmd-" + randomUUID(),
    title,
    command: commandText,
    cwd,
    scope,
    projectRoot
  };
  const next = validateConfig({ ...config, commands: [...config.commands, candidate] });
  return { config: next, command: next.commands.at(-1) };
}

function requireCommand(config, id) {
  const command = config.commands.find((item) => item.id === id);
  if (!command) throw new ConfigError(`找不到命令：${id}`);
  return command;
}

/** 修改命令；id 不可改，未提供的字段保持原值。 */
export function updateCommand(config, id, patch) {
  const target = requireCommand(config, id);
  if (!isPlainObject(patch)) throw new ConfigError("update 需要 patch 对象");
  const merged = { ...target, ...patch, id };
  const next = validateConfig({
    ...config,
    commands: config.commands.map((command) => (command.id === id ? merged : command))
  });
  return { config: next, command: requireCommand(next, id) };
}

/**
 * 删除命令；同时从其它命令的 dependsOn 里移除被删 id（否则整份配置会因悬空依赖而非法）。
 */
export function deleteCommand(config, id) {
  const target = requireCommand(config, id);
  const commands = config.commands
    .filter((command) => command.id !== target.id)
    .map((command) => {
      if (command.dependsOn.indexOf(target.id) === -1) return command;
      return { ...command, dependsOn: command.dependsOn.filter((dependencyId) => dependencyId !== target.id) };
    });
  return { config: validateConfig({ ...config, commands: commands }), command: target };
}

/** 重排命令；ids 必须是现有 id 的完整排列。 */
export function reorderCommands(config, ids) {
  if (!Array.isArray(ids)) throw new ConfigError("reorder 需要 ids 数组");
  const currentIds = config.commands.map((command) => command.id);
  if (ids.length !== currentIds.length) {
    throw new ConfigError("reorder 的 ids 必须是现有命令 id 的完整排列");
  }
  const seen = new Set();
  for (const id of ids) {
    if (typeof id !== "string" || currentIds.indexOf(id) === -1) {
      throw new ConfigError("reorder 的 ids 包含未知命令：" + String(id));
    }
    if (seen.has(id)) throw new ConfigError("reorder 的 ids 有重复：" + id);
    seen.add(id);
  }
  const byId = new Map(config.commands.map((command) => [command.id, command]));
  return { config: { ...config, commands: ids.map((id) => byId.get(id)) } };
}

/** 设置 UI 状态（只接受布尔 visible）。 */
export function setUi(config, patch) {
  if (!isPlainObject(patch)) throw new ConfigError("ui 需要 {visible} 对象");
  if (patch.visible === undefined) throw new ConfigError("ui 需要 visible（布尔值）");
  if (typeof patch.visible !== "boolean") throw new ConfigError("visible 必须是布尔值");
  return { config: { ...config, ui: { visible: patch.visible } } };
}
