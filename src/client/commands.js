import { normalizeProjectPath as normalizePath, isActiveStatus as 命令仍在运行, ownerRoot, samePath } from '../../project-scope.js';
export { normalizePath, 命令仍在运行 };

export function commandsOf(config) {
  return config !== null && config !== undefined && Array.isArray(config.commands) ? config.commands : [];
}

export function uiVisibleOf(config) {
  if (config === null || config === undefined || config.ui === null || config.ui === undefined) return true;
  return config.ui.visible !== false;
}

/** 快捷入口只列最近的显式项目和全局命令，关联目录在顶部独立分组。 */
export function visibleCommandsForProject(config, projectPath) {
  const commands = commandsOf(config);
  const root = ownerRoot(commands, projectPath);
  return commands.filter(command => command.scope === 'global' || samePath(command.projectRoot, root));
}

/** 某条命令的声明端口是否被「非托管」进程占用（按项目 + commandId 定位，用于显示外部运行中）。 */
export function externalOccupancyForCommand(entries, commandId, projectPath) {
  if (!Array.isArray(entries)) return undefined;
  var wantedPath = typeof projectPath === "string" && projectPath !== "" ? normalizePath(projectPath) : null;
  for (var i = 0; i < entries.length; i += 1) {
    var entry = entries[i];
    if (entry === null || entry === undefined) continue;
    if (entry.commandId !== commandId) continue;
    var processEntry = entry.kind === "process" && Array.isArray(entry.processes) && entry.processes.length > 0;
    if (entry.listening !== true && !processEntry) continue;
    if (entry.occupant === null || entry.occupant === undefined) continue;
    if (entry.occupant.managed === true) continue;
    if (wantedPath !== null && typeof entry.projectPath === "string" && normalizePath(entry.projectPath) !== wantedPath) continue;
    return entry;
  }
  return undefined;
}

export function confirmedOccupant(ports) {
  if (ports.length !== 1) return null;
  var owner = ports[0].occupant;
  return owner?.managed === false && Number.isInteger(owner.pid) && owner.pid > 0 && Number.isFinite(Date.parse(owner.startedAt)) ? owner : null;
}

export function adoptionCandidates(entries, commandId, projectPath) {
  var candidates = new Map();
  for (var entry of entries) {
    if (entry.commandId !== commandId || normalizePath(entry.projectPath) !== normalizePath(projectPath)) continue;
    if (entry.kind === "process") {
      for (var item of entry.processes) candidates.set(item.pid, { ...item, startedAt: item.createdAt });
    } else if (entry.listening && entry.occupant?.managed === false) {
      candidates.set(entry.occupant.pid, entry.occupant);
    }
  }
  return Array.from(candidates.values());
}

/**
 * 顶部 chip 的可执行动作。
 * - 外部占用（external）只读：结束进程属于破坏性操作，统一留在「运行」面板里做；
 * - 未运行 → 启动；运行中/启动中 → 停止 + 重启；停止中 → 只显示，不重复操作。
 */
export function headerActionsFor(status, hasRunner, external, enabled = true) {
  const stop = hasRunner && !external && 命令仍在运行(status) && status !== 'stopping';
  return {
    start: enabled && !external && !命令仍在运行(status),
    stop,
    restart: enabled && stop && (status === 'running' || status === 'starting')
  };
}

/**
 * 「运行」面板行内的三个动作（纯函数，便于离线断言）。
 * - 外部运行中：先明确选择进程接管，再按需重启；
 * - 已接管的外部实例：停止 + 重启（重启天然会换成托管进程，之后有实时日志）；
 * - 普通托管：未运行 → 启动；运行中/启动中 → 停止 + 重启；停止中 → 只读。
 */
export function rowActionsFor({ status, hasRunner, external, canAct, disabled, runnerOnly }) {
  const enabled = canAct && !disabled && !runnerOnly;
  const unmanaged = external && !hasRunner;
  const adopt = enabled && unmanaged;
  return { ...headerActionsFor(status, canAct && hasRunner, unmanaged, enabled), adopt, label: adopt ? '接管' : '启动' };
}

/**
 * 全局运行面板分组：project 命令按 projectRoot 分组；global 命令跟随当前项目（无当前项目时单列）。
 * 返回 [{ key, projectPath, global, commands }]，当前项目优先、其余按路径排序、全局最后。
 */
export function buildRunnerSections(config, currentProjectPath) {
  var commands = commandsOf(config);
  var sections = [];
  var byKey = {};
  var currentKey = typeof currentProjectPath === "string" && currentProjectPath !== "" ? normalizePath(currentProjectPath) : null;
  function sectionFor(pathValue) {
    var key = normalizePath(pathValue);
    if (byKey[key] === undefined) {
      var section = { key: key, projectPath: pathValue, global: false, commands: [] };
      byKey[key] = section;
      sections.push(section);
    }
    return byKey[key];
  }
  function globalSection() {
    if (byKey.__global__ === undefined) {
      var section = { key: "__global__", projectPath: undefined, global: true, commands: [] };
      byKey.__global__ = section;
      sections.push(section);
    }
    return byKey.__global__;
  }
  for (var i = 0; i < commands.length; i += 1) {
    var command = commands[i];
    if (command === null || command === undefined) continue;
    if (command.scope === "global") {
      if (currentKey !== null) sectionFor(currentProjectPath).commands.push(command);
      else globalSection().commands.push(command);
      continue;
    }
    var root = typeof command.projectRoot === "string" ? command.projectRoot.trim() : "";
    if (root === "") continue;
    sectionFor(root).commands.push(command);
  }
  sections.sort(function (left, right) {
    if (left.global !== right.global) return left.global ? 1 : -1;
    var leftCurrent = currentKey !== null && left.key === currentKey;
    var rightCurrent = currentKey !== null && right.key === currentKey;
    if (leftCurrent !== rightCurrent) return leftCurrent ? -1 : 1;
    if (left.key < right.key) return -1;
    if (left.key > right.key) return 1;
    return 0;
  });
  return sections;
}

export function isPortBlockingError(error) {
  return error !== null && error !== undefined
    && (error.code === "port-conflict" || error.code === "port-mismatch")
    && error.details !== null && error.details !== undefined && Array.isArray(error.details.ports);
}

export function openActionUrl(command) {
  var action = command && command.openAction;
  if (!action || action.type !== "url") return "";
  var ports = Array.isArray(command.ports) ? command.ports : [];
  var port = Number.isInteger(command.readyPort) ? command.readyPort : (ports.length === 1 ? ports[0] : null);
  if (action.urlTemplate.includes("{port}") && (!Number.isInteger(port) || port < 1)) throw new Error("打开网页需要明确的就绪端口或唯一声明端口");
  var url = new URL(action.urlTemplate.replace(/\{port\}/g, String(port)));
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) throw new Error("仅支持不含凭据的 HTTP(S) 网页");
  return url.href;
}
