// dsh-runner 的宿主侧（Host）实现。
//
// 职责：
//   1) 配置存储的 RPC/工具入口（commands.json，配置模型 version 2）；
//   2) 项目级后台进程管理的 RPC/工具入口（ProjectRunnerService）；
//   3) 注册浏览器 RPC（POST /api/dsh-runner/<endpoint>）与两个 AI Tool：
//        dsh_runner_config —— 维护启动命令配置；
//        dsh_runner_run    —— 启动/停止/诊断长驻服务（不要用终端工具）。
//
// 单一事实来源：配置、进程状态、日志都在 Host；Client 只通过 RPC 读写。
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RpcId, clientRequestSchema } from "@deepseek-ai/dsh-client-connection";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { ConfigError } from './host-config.js';
import { ConfigStore } from "./host-config-store.js";
import { LogRequestError } from "./host-log-store.js";
import { ProjectRunnerService, RunnerError } from './host-runner.js';
import { batchTargets, commandMatchesProject, isActiveStatus } from './project-scope.js';
import { loadUiState, saveUiState } from "./host-ui-state.js";
import { OverlayController } from "./host-overlay.js";
import { createOverlaySource } from "./overlay-model.js";

export const name = "dsh-runner";
// tools：注册 AI Tool；connection 在 apply 里按需注入（浏览器 RPC 需要）。
export const inject = ["tools"];

/** 配置文件固定位置：无环境变量覆盖、无旧路径迁移。 */
export const CONFIG_PATH = path.join(os.homedir(), ".dsh", "dsh-runner", "commands.json");
const configStore = new ConfigStore(CONFIG_PATH);
/** 面板 UI 偏好（项目分组的折叠状态）固定与 commands.json 同目录。 */
export const UI_STATE_PATH = path.join(path.dirname(CONFIG_PATH), "ui-state.json");
export const OVERLAY_STATE_PATH = path.join(path.dirname(CONFIG_PATH), "overlay-state.json");
const OVERLAY_EXECUTABLE = fileURLToPath(new URL("./desktop/dsh-runner-overlay.exe", import.meta.url));

const RPC_CHANNEL = "/api";
const RPC_NAMESPACE = "dsh-runner";
const RPC_ENDPOINTS = [
  "config/get",
  "config/create",
  "config/update",
  "config/delete",
  "config/reorder",
  "config/ui",
  "ui/get",
  "ui/update",
  "overlay/status",
  "overlay/set-enabled",
  "overlay/select-project",
  "overlay/next-navigation",
  "project/status",
  "project/start",
  "project/stop",
  "project/restart",
  "project/startAll",
  "project/stopAll",
  "project/diagnose",
  "project/killPort",
  "project/adopt",
  "project/release",
  "project/focus",
  "project/log",
  "project/log/clear"
];

/** RPC 层结构化错误：会被转成 {ok:false, error:{code,message,details}}。 */
class RpcError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.details = details === undefined || details === null ? {} : details;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error === undefined || error === null ? "" : error);
}

function reportHostError(logger, message, error) {
  const suffix = error === undefined ? "" : "：" + messageOf(error);
  const text = "dsh-runner: " + message + suffix;
  if (logger !== undefined && logger !== null && typeof logger.error === "function") {
    try {
      logger.error(text, error);
      return;
    } catch (loggingError) {
      // logger 自身失败时退回 console，保证错误至少被记录一次。
    }
  }
  // eslint-disable-next-line no-console
  console.error(text, error);
}

export function workspaceMainDirectory(registry, workspace) {
  return registry.environments.mainDirectory(workspace.defaultEnvironmentId);
}

export function sessionWorkspacePath(exec, ctx) {
  const session = exec.agent?.session?.header;
  if (!session) return undefined;
  const registry = exec.agent.ctx?.get('workspaceRegistry') ?? ctx.get('workspaceRegistry');
  const owner = registry?.list().find(workspace => workspace.sessionIds.includes(session.id));
  if (!owner) return session.cwd?.trim();
  const directory = workspaceMainDirectory(registry, owner);
  if (!directory) throw new RpcError('missing-directory', '当前工作区未设置主目录');
  return directory;
}


/** 把 Tool 参数里出现的命令字段收集成 patch，避免 undefined 覆盖已有值。 */
function pickCommandPatch(args) {
  const patch = {};
  const fields = [
    "title",
    "command",
    "cwd",
    "scope",
    "projectRoot",
    "enabled",
    "env",
    "ports",
    "readyPort",
    "readyTimeoutMs",
    "openAction",
    "dependsOn"
  ];
  for (const field of fields) {
    if (args[field] !== undefined) patch[field] = args[field];
  }
  return patch;
}

function requireString(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new RpcError("bad-request", field + " 必须是非空字符串", { field: field });
  }
  return value.trim();
}

function optionalProjectPath(payload, endpoint) {
  const raw = payload === null || payload === undefined ? undefined : payload.projectPath;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new RpcError("bad-request", endpoint + " 的 projectPath 必须是字符串", {});
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function requireProjectPath(payload) {
  return requireString(payload.projectPath, "projectPath");
}

function requireCommandId(payload) {
  return requireString(payload.commandId, "commandId");
}

/** 在配置里按 id 找命令并做 not-found/disabled 判定。 */
function findRunnableCommand(config, commandId) {
  const command = config.commands.find((item) => item.id === commandId);
  if (command === undefined) throw new RpcError("not-found", "找不到命令：" + commandId, { commandId: commandId });
  if (command.enabled === false) {
    throw new RpcError("disabled", "命令「" + command.title + "」已停用", { commandId: commandId });
  }
  return command;
}

/** project 作用域命令必须覆盖当前项目路径（global 命令永远可运行）。 */
function assertCommandProject(command, projectPath) {
  if (commandMatchesProject(command, projectPath)) return;
  throw new RpcError(
    "project-mismatch",
    "命令「" + command.title + "」不属于当前项目：" + projectPath,
    { commandId: command.id, projectRoot: command.projectRoot }
  );
}

function ok(value) {
  return { ok: true, value: value };
}

function fail(code, message, details) {
  return { ok: false, error: { code: code, message: message, details: details === undefined ? {} : details } };
}

/**
 * AI Tool 的输出必须是 lossless JSON（DSH 会校验）：
 * 对象里出现 undefined / 非普通对象会被整条判为无效，这里统一做一次 JSON 往返。
 */
function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

/** Tool 侧「等结论」的默认时长与上限：Host 的 start 立刻返回，等待由 Tool 自己轮询完成。 */
const DEFAULT_TOOL_WAIT_MS = 120000;
const MAX_TOOL_WAIT_MS = 1800000;

function resolveWaitMs(value) {
  if (!Number.isInteger(value)) return DEFAULT_TOOL_WAIT_MS;
  return Math.min(Math.max(1000, value), MAX_TOOL_WAIT_MS);
}

/** 把内部错误映射成 RPC 结构化错误（未知错误一律 internal）。 */
function toRpcError(error) {
  if (error instanceof RpcError) return error;
  if (error instanceof ConfigError || error instanceof LogRequestError) return new RpcError("bad-request", error.message);
  if (error instanceof RunnerError) return new RpcError(error.code, error.message, error.details);
  return new RpcError("internal", messageOf(error));
}
// UI 和 AI 的删除约束必须在执行端生效，而不是依赖按钮是否禁用。
async function changeConfig(runner, action, data, workspace) {
  if (action === 'delete') {
    await runner.init();
    await runner.refresh();
    if (runner.list().some(item => item.commandId === data.id && isActiveStatus(item.status))) {
      throw new RpcError('command-active', '命令仍有活动实例，请先停止或解除接管');
    }
  }
  return configStore.change(action, data, workspace);
}


/** RPC 仅负责路由及请求格式。 */
async function dispatch(runner, overlay, endpoint, payload) {
  const data = payload === undefined || payload === null ? {} : payload;
  if (!isPlainObject(data)) throw new RpcError("bad-request", endpoint + " 需要对象参数");

  if (endpoint === "config/get") {
    const loaded = await configStore.read();
    return { config: loaded.config, revision: loaded.revision, filePath: CONFIG_PATH };
  }
  if (endpoint.startsWith("config/")) {
    const action = endpoint.slice("config/".length);
    const result = await changeConfig(runner, action, data);
    return { config: result.config, command: result.command, revision: result.revision };
  }

  if (endpoint === "ui/get") {
    return { uiState: await loadUiState(UI_STATE_PATH) };
  }
  if (endpoint === "overlay/status") return overlay.currentStatus();
  if (endpoint === "overlay/set-enabled") {
    if (typeof data.enabled !== "boolean") throw new RpcError("bad-request", "overlay/set-enabled 需要 enabled 布尔值");
    return overlay.setEnabled(data.enabled, optionalProjectPath(data, "overlay/set-enabled"));
  }
  if (endpoint === "overlay/select-project") {
    return overlay.selectProject(data.projectPath);
  }
  if (endpoint === "overlay/next-navigation") {
    const since = data.since === undefined ? null : data.since;
    if (since !== null && (!Number.isInteger(since) || since < 0)) throw new RpcError("bad-request", "overlay/next-navigation 的 since 必须是非负整数或 null");
    return overlay.waitForNavigation(since);
  }
  if (endpoint === "ui/update") {
    const current = await loadUiState(UI_STATE_PATH);
    const next = {
      version: current.version,
      collapsedProjects: current.collapsedProjects.slice(),
      collapsedGlobal: current.collapsedGlobal,
      projectColors: Object.assign({}, current.projectColors),
      lastSelected: current.lastSelected === undefined ? null : current.lastSelected
    };
    if (data.collapsedProjects !== undefined) {
      if (!Array.isArray(data.collapsedProjects) || data.collapsedProjects.some((item) => typeof item !== "string")) {
        throw new RpcError("bad-request", "ui/update 的 collapsedProjects 必须是字符串数组", {});
      }
      next.collapsedProjects = data.collapsedProjects;
    }
    if (data.collapsedGlobal !== undefined) {
      if (typeof data.collapsedGlobal !== "boolean") {
        throw new RpcError("bad-request", "ui/update 的 collapsedGlobal 必须是布尔值", {});
      }
      next.collapsedGlobal = data.collapsedGlobal;
    }
    if (data.projectColors !== undefined) {
      if (!isPlainObject(data.projectColors)) {
        throw new RpcError("bad-request", "ui/update 的 projectColors 必须是对象", {});
      }
      for (const [rawKey, rawValue] of Object.entries(data.projectColors)) {
        if (typeof rawValue !== "string") {
          throw new RpcError("bad-request", "ui/update 的 projectColors 值必须是字符串", { projectPath: rawKey });
        }
      }
      next.projectColors = data.projectColors;
    }
    if (data.lastSelected !== undefined) {
      if (data.lastSelected === null) {
        next.lastSelected = null;
      } else {
        if (!isPlainObject(data.lastSelected)) {
          throw new RpcError("bad-request", "ui/update 的 lastSelected 必须是对象或 null", {});
        }
        const commandId = typeof data.lastSelected.commandId === "string" ? data.lastSelected.commandId.trim() : "";
        if (commandId === "") {
          throw new RpcError("bad-request", "ui/update 的 lastSelected.commandId 不能为空", {});
        }
        next.lastSelected = {
          projectPath: typeof data.lastSelected.projectPath === "string" ? data.lastSelected.projectPath : "",
          commandId
        };
      }
    }
    return { uiState: await saveUiState(UI_STATE_PATH, next) };
  }
  if (endpoint.startsWith("project/")) return runProjectAction(runner, endpoint.slice(8), data);
  throw new RpcError("bad-request", "未知 endpoint：" + endpoint);
}

/** 面板与 AI 共用同一组运行操作。等待策略只属于调用方。 */
async function runProjectAction(runner, action, data) {
  await runner.init();
  if (action === "status") {
    // projectPath 可省略：省略时返回所有项目的 runner（左侧运行面板的全局视图）。
    const projectPath = optionalProjectPath(data, "project/status");
    await runner.refresh();
    return { runners: runner.list(projectPath), configRevision: configStore.revision };
  }
  if (action === "start" || action === "restart") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    const loaded = await configStore.read();
    const command = findRunnableCommand(loaded.config, commandId);
    assertCommandProject(command, projectPath);
    const started = await runner[action](command, projectPath, { commands: loaded.config.commands });
    return { runner: started, runners: runner.list(projectPath) };
  }
  if (action === "stop") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    const stopped = await runner.stop(projectPath, commandId);
    return { stopped: stopped, runners: runner.list(projectPath) };
  }
  if (action === 'startAll' || action === 'stopAll') {
    const projectPath = requireProjectPath(data);
    const { config: { commands } } = await configStore.read();
    const expected = batchTargets(commands, projectPath, runner.list(projectPath), action);
    if (data.targetIds !== undefined && JSON.stringify(expected) !== JSON.stringify(data.targetIds)) {
      throw new RpcError('plan-changed', '本组操作目标已经变化，请刷新后重新确认');
    }
    if (action === 'startAll') return runner.startAll(commands, projectPath);
    const result = await runner.stopProject(projectPath, commands);
    return { ...result, runners: runner.list(projectPath) };
  }
  if (action === "diagnose") {
    // projectPath 可省略：省略时诊断所有 project 作用域命令（按各自 projectRoot 标注）。
    const projectPath = optionalProjectPath(data, "project/diagnose");
    const loaded = await configStore.read();
    const entries = await runner.diagnose(loaded.config.commands, projectPath);
    return { entries: entries };
  }
  if (action === "killPort") {
    const projectPath = requireProjectPath(data);
    return runner.killPort(projectPath, data.port, data);
  }
  if (action === "adopt") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    const loaded = await configStore.read();
    const command = findRunnableCommand(loaded.config, commandId);
    assertCommandProject(command, projectPath);
    await runner.refresh();
    const adopted = await runner.adopt(command, projectPath, data);
    return { ...adopted, runners: runner.list(projectPath) };
  }
  if (action === "release") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    await runner.refresh();
    const released = await runner.release(projectPath, commandId);
    return { released: released, runners: runner.list(projectPath) };
  }
  if (action === "focus") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    const loaded = await configStore.read();
    const command = loaded.config.commands.find((item) => item.id === commandId);
    if (command === undefined) throw new RpcError("not-found", "找不到命令：" + commandId, { commandId });
    assertCommandProject(command, projectPath);
    if (command.openAction?.type !== "window") throw new RpcError("bad-request", "命令未配置窗口打开动作", { commandId });
    return runner.focusWindow(projectPath, commandId, command.openAction.titleContains);
  }
  if (action === "log") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    return runner.logs.read(projectPath, commandId, data);
  }
  if (action === "log/clear") {
    const projectPath = requireProjectPath(data);
    const commandId = requireCommandId(data);
    return runner.logs.clear(projectPath, commandId);
  }
  throw new RpcError("bad-request", "未知项目操作：" + action);
}

/** 统一的 RPC 响应信封（与 dsh-client-connection 的 client.rpc.call 对应）。 */
function respond(rpcId, result) {
  return Response.json({
    type: "server-response",
    rpcId: RpcId(rpcId),
    result: result
  });
}

/** 注册浏览器 RPC 路由（POST /api/dsh-runner/<endpoint>）。 */
function registerRpc(ctx, runner, overlay) {
  for (const endpoint of RPC_ENDPOINTS) {
    const routePath = RPC_CHANNEL + "/" + RPC_NAMESPACE + "/" + endpoint;
    const method = RPC_NAMESPACE + "/" + endpoint;
    const register = () => {
      return ctx.connection.fetch.register({
        path: routePath,
        methods: ["POST"],
        requestBody: "buffered",
        async fetch(request) {
          let body;
          try {
            body = await request.json();
          } catch (error) {
            return new Response("body is not JSON", { status: 400 });
          }
          const envelope = clientRequestSchema.safeParse(body);
          if (!envelope.success) return new Response("invalid client-request envelope", { status: 400 });
          const message = envelope.data;
          if (message.method !== method) {
            return respond(message.rpcId, fail("bad-request", "method mismatch: " + message.method));
          }
          let result;
          try {
            result = ok(await dispatch(runner, overlay, endpoint, message.payload));
          } catch (error) {
            const rpcError = toRpcError(error);
            result = fail(rpcError.code, rpcError.message, rpcError.details);
          }
          return respond(message.rpcId, result);
        }
      });
    };
    if (typeof ctx.effect === "function") {
      ctx.effect(register, "dsh-runner: rpc " + endpoint);
    } else {
      register();
    }
  }
}

function toToolCommand({ env, ...command }) {
  return { ...command, envKeys: Object.keys(env) };
}

/** 注册给 AI 的配置 Tool。 */
function registerConfigTool(ctx, runner) {
  ctx.tools.register(defineTool({
    name: "dsh_runner_config",
    host: "independent",
    description:
      "Manage dsh-runner launch commands (the commands shown in the run panel and the composer's Run menu). "
      + "action=list to inspect, create to add one, update to edit, delete to remove, reorder to change order. "
      + "When the user asks to add a startup/launch/run command for the current project, call create with command (and optional title); "
      + "scope defaults to project and projectRoot defaults to the workspace that owns the current session, so the command only appears in that project. "
      + "Use scope=global only when the user wants the command in every project. "
      + "env replaces the full environment map. Only envKeys are returned; omit env to preserve existing values. "
      + "ports lists the TCP ports the command listens on; "
      + "readyPort (must be one of ports) makes dsh-runner wait until that port accepts connections; "
      + "readyTimeoutMs defaults to 120000; dependsOn lists ids of commands that must be started first. "
      + "This Tool only saves configuration — it does not execute anything. Use dsh_runner_run to start or stop long-running services (not terminal tools). "
      + "The configuration and process manager run on the local DSH Host and do not follow a selected remote execution host.",
    parameters: {
      action: {
        type: "string",
        required: true,
        enum: ["list", "create", "update", "delete", "reorder"],
        description: "list | create | update | delete | reorder"
      },
      id: { type: "string", description: "Command id for update/delete; get it from action=list." },
      ids: { type: "array", items: { type: "string" }, description: "reorder: complete list of command ids in the desired order." },
      title: { type: "string", description: "Display name of the command." },
      command: { type: "string", description: "The command to run, e.g. pnpm dev." },
      cwd: { type: "string", description: "Absolute working directory; empty means projectRoot (or the current project path for global commands)." },
      scope: { type: "string", enum: ["project", "global"], description: "project (default in a workspace) or global." },
      projectRoot: { type: "string", description: "Project workspace path for scope=project; defaults to the current session workspace." },
      enabled: { type: "boolean", description: "Whether the command is enabled; default true." },
      env: { type: "object", additionalProperties: true, description: "Environment variables as a JSON object; values must be strings, e.g. {\"APP_ENV\":\"dev\"}." },
      ports: { type: "array", items: { type: "integer" }, description: "TCP ports the command listens on; used for a pre-start port check and diagnostics." },
      readyPort: { oneOf: [{ type: "integer" }, { type: "null" }], description: "Port that signals readiness; must be one of ports. Omit/null when not needed." },
      readyTimeoutMs: { type: "integer", description: "Readiness timeout in ms (1000-1800000), default 120000." },
      openAction: {
        oneOf: [
          { type: "null" },
          { type: "object", properties: { type: { type: "string", const: "url", required: true }, urlTemplate: { type: "string", required: true } }, additionalProperties: false },
          { type: "object", properties: { type: { type: "string", const: "window", required: true }, titleContains: { type: "string", required: true } }, additionalProperties: false }
        ],
        description: "Optional action for a running command: HTTP(S) URL template (only {port}, resolved from readyPort or the sole declared port), or a Windows window title substring limited to this managed process tree. Set null to clear. Does not execute a shell."
      },
      dependsOn: { type: "array", items: { type: "string" }, description: "Ids of commands that must be running before this one starts." }
    },
    output: {
      schema: { type: "json" },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }]
    },
    async execute(args, exec) {
      if (args.action === "list") {
        const loaded = await configStore.read();
        return {
          ok: true,
          filePath: CONFIG_PATH,
          exists: loaded.exists,
          commands: loaded.config.commands.map(toToolCommand),
          ui: loaded.config.ui
        };
      }
      const data = args.action === "create" ? { command: pickCommandPatch(args) }
        : args.action === "update" ? { id: args.id, patch: pickCommandPatch(args) }
        : { id: args.id, ids: args.ids };
      const workspace = args.action === "create" ? sessionWorkspacePath(exec, ctx) : undefined;
      const { command } = await changeConfig(runner, args.action, data, workspace);
      if (args.action === "delete") return { ok: true, deletedId: command.id };
      if (args.action === "reorder") return { ok: true, ids: args.ids };
      return { ok: true, command: toToolCommand(command) };
    }
  }));
}

/** 注册给 AI 的运行 Tool（长驻服务入口）。 */
function registerRunTool(ctx, runner) {
  ctx.tools.register(defineTool({
    name: "dsh_runner_run",
    host: "independent",
    description:
      "Start/stop/inspect long-running project services managed by dsh-runner. "
      + "action=status shows the project's runners; start/stop/restart operate one command; "
      + "startAll queues enabled commands owned by the exact project root and their dependencies. stopAll stops owned non-external project instances in reverse dependency order; inspect failures. "
      + "start/restart/startAll wait up to waitMs; timedOut means the wait elapsed, not a service failure. startAll separates pending IDs from failures. "
      + "status/stopping states are reported on the runner record, so failures surface as runner.error rather than exceptions; "
      + "diagnose reports TCP ports occupied by non-managed processes (process name/PID/window title/parent chain); "
      + "adopt takes over an externally running instance of a command (it appears in the run panel and can then be stopped/restarted; "
      + "its stdout cannot be replayed, so use restart to relaunch it under management and get live logs); "
      + "release gives an adopted external instance back without killing it; "
      + "Restart only stops a managed instance. For adopt and killPort specify the confirmed pid and startedAt from diagnose. "
      + "killPort ends a confirmed non-managed port occupant; log returns the tail of a command's log. "
      + "Use this Tool to start and stop long-running services (dev servers, watchers, backends). "
      + "Do NOT use terminal tools for long-running services — terminal tools are for short-lived commands; "
      + "services started in a terminal die with the tool session and have no managed log/port diagnostics. "
      + "Commands are configured with dsh_runner_config. projectPath defaults to the workspace that owns the current session. "
      + "The process manager starts services on the local DSH Host and does not follow a selected remote execution host.",
    parameters: {
      action: {
        type: "string",
        required: true,
        enum: ["status", "start", "stop", "restart", "startAll", "stopAll", "diagnose", "killPort", "adopt", "release", "log"],
        description: "status | start | stop | restart | startAll | stopAll | diagnose | killPort | adopt | release | log"
      },
      projectPath: { type: "string", description: "Project path; defaults to the workspace that owns the current session." },
      commandId: { type: "string", description: "Command id for start/stop/restart/adopt/release/log; get it from dsh_runner_config action=list." },
      port: { type: "integer", description: "killPort only: TCP port whose non-managed occupant should be ended." },
      pid: { type: "integer", description: "killPort/adopt only: expected occupant pid from diagnose; rejects if the port/instance changed hands." },
      startedAt: { type: "string", description: "Required for killPort/adopt: exact occupant.startedAt or processes[].createdAt from diagnose." },
      waitMs: { type: "integer", description: "start/restart/startAll only: how long to wait for the commands to settle (default 120000, max 1800000). The Host returns immediately; this Tool polls until the command is running or failed." },
      maxBytes: { type: "integer", description: "log only: max bytes of the tail to read (1024-1048576), default 65536." },
      cursor: { type: "string", description: "log only: previous cursor for this command. Replace text on reset=true; otherwise append the returned delta." }
    },
    output: {
      schema: { type: "json" },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }]
    },
    async execute(args, exec) {
      const explicitPath = typeof args.projectPath === "string" && args.projectPath.trim() !== "" ? args.projectPath.trim() : undefined;
      const projectPath = explicitPath !== undefined ? explicitPath : sessionWorkspacePath(exec, ctx);
      if (projectPath === undefined || projectPath === "") {
        throw new Error("无法确定项目路径：请在项目会话中调用，或显式传 projectPath");
      }
      const action = args.action;
      const result = await runProjectAction(runner, action, { ...args, projectPath });
      if (action !== "start" && action !== "restart" && action !== "startAll") return jsonSafe(result);

      const ids = action === "startAll" ? result.queued : [result.runner.commandId];
      const timeout = resolveWaitMs(args.waitMs);
      const settled = await Promise.all(ids.map(async id => {
        const record = await runner.settle(projectPath, id, timeout);
        if (!record) throw new RunnerError("instance-changed", "等待期间运行记录已移除", { commandId: id });
        return record;
      }));
      const pending = settled.filter(item => ["queued", "starting", "stopping"].includes(item.status));
      const runners = runner.list(projectPath);
      if (action !== "startAll") {
        const [record] = settled;
        return { ok: record.status === "running", timedOut: pending.length > 0,
          status: record.status, error: record.error, runner: record, runners };
      }
      const failures = settled.filter(item => item.status !== "running" && !pending.includes(item))
        .map(({ commandId, title, status, error }) => ({ commandId, title, status, error }));
      return { ok: !pending.length && !failures.length, queued: ids, runners, failures,
        pending: pending.map(item => item.commandId), timedOut: pending.length > 0 };
    }
  }));
}

export function apply(ctx) {
  const logger = ctx !== undefined && ctx !== null ? ctx.logger : undefined;
  const runner = new ProjectRunnerService({ logger: logger });
  const readOverlaySnapshot = createOverlaySource({ configStore, runner });
  const overlay = new OverlayController({
    statePath: OVERLAY_STATE_PATH,
    executable: OVERLAY_EXECUTABLE,
    snapshot: readOverlaySnapshot,
    perform: (action, payload) => runProjectAction(runner, action, payload),
    report: (message, error) => reportHostError(logger, message, error)
  });
  // 启动对账：接管上次 Host 留下的运行中进程（pid + 命令行标记双重校验）。
  const ready = runner.init().catch((error) => {
    reportHostError(logger, "启动对账失败", error);
  });
  const overlayReady = overlay.init();
  ctx.effect(() => () => {
    // 只落盘，不杀进程：项目级后台任务不因插件卸载/重载而中断。
    void ready;
    void overlayReady;
    void overlay.dispose();
    runner.shutdown();
  }, "dsh-runner: project runner state flush");
  registerConfigTool(ctx, runner);
  registerRunTool(ctx, runner);
  ctx.inject(["connection"], (connectionCtx) => {
    registerRpc(connectionCtx, runner, overlay);
  });
}
