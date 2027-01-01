// dsh-runner 0.32.1 | Generated from src/client by npm run build:client. Do not edit.
(function () {
  'use strict';

  const PLUGIN_NAME = "dsh-runner";

  const PANEL_ID = "dsh-runner";
  const PANEL_LABEL = "运行";

  const STATUS_POLL_MS = 2000;
  const DIAGNOSE_POLL_MS = 6000;
  const LOG_POLL_MS = 1000;
  const LOG_MAX_BYTES = 65536;
  // 顶部 chip 悬停气泡：轮询要快，启动慢的服务才能看到“正在输出”的过程。
  const HEADER_LOG_POLL_MS = 700;
  const HEADER_LOG_MAX_CHARS = 20000;

  function rpcError(code, message, details) {
    var error = new Error(message);
    error.code = code;
    error.details = details;
    return error;
  }

  function createRpc(connection) {
    return async function rpc(endpoint, payload = {}) {
      const result = await connection.rpc.call('/api', PLUGIN_NAME + '/' + endpoint, payload);
      if (!result.ok) {
        const {code, message, details} = result.error;
        throw rpcError(code, message, details);
      }
      return result.value;
    };
  }

  // 同一个实例内按提交顺序发布已确认的 Host 快照；订阅者只看到提交结果。
  function createConfigStore(rpc) {
    const listeners = new Set();
    let current = null;
    let revision;
    let tail = Promise.resolve();
    let loading;

    function commit(endpoint, payload) {
      const result = tail.then(async () => {
        const response = await rpc(endpoint, payload);
        revision = response.revision;
        current = response.config;
        for (const notify of listeners) notify();
        return response;
      });
      tail = result.then(() => undefined, () => undefined);
      return result;
    }

    return {
      get revision() { return revision; },
      snapshot: () => current,
      subscribe(notify) {
        listeners.add(notify);
        return () => listeners.delete(notify);
      },
      load() {
        if (loading) return loading;
        const read = commit('config/get', {}).finally(() => {
          if (loading === read) loading = undefined;
        });
        loading = read;
        return read;
      },
      mutate(endpoint, payload) {
        loading = undefined;
        return commit(endpoint, payload);
      }
    };
  }

  // 同一份规则在 Host 直接导入，在 Client 构建时打包。路径用于比较，不改写执行目录。
  function normalizeProjectPath(value) {
    return String(value ?? '').trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
  }

  const activeStatuses = new Set(['queued', 'starting', 'running', 'stopping', 'stop-failed']);
  function isActiveStatus(status) { return activeStatuses.has(status); }

  function samePath(left, right) {
    const key = normalizeProjectPath(left);
    return key !== '' && key === normalizeProjectPath(right);
  }

  function containsProject(root, path) {
    const parent = normalizeProjectPath(root);
    const child = normalizeProjectPath(path);
    return Boolean(parent && (child === parent || child.startsWith(parent + '\\')));
  }

  // 工作区子目录归属最近的显式项目。绝不把兄弟目录当作操作目标。
  function ownerRoot(commands, path) {
    let owner;
    for (const command of commands) {
      if (command.scope !== 'project' || !containsProject(command.projectRoot, path)) continue;
      if (!owner || normalizeProjectPath(command.projectRoot).length > normalizeProjectPath(owner).length) owner = command.projectRoot;
    }
    return owner;
  }

  // 展示可以关联父子目录，批量权限只能来自项目根精确匹配。全局依赖由调度器处理。
  function batchPlan(commands, projectPath) {
    const owned = commands.filter(c => c.scope === 'project' && samePath(c.projectRoot, projectPath));
    return { startIds: owned.filter(c => c.enabled).map(c => c.id), stopIds: owned.map(c => c.id) };
  }

  function batchTargets(commands, projectPath, runners, action) {
    const plan = batchPlan(commands, projectPath);
    const live = new Map(runners.filter(item => samePath(item.projectPath, projectPath) && isActiveStatus(item.status))
      .map(item => [item.commandId, item]));
    if (action === 'startAll') return plan.startIds.filter(id => !live.has(id));
    if (action !== 'stopAll') throw new Error('未知批量操作');
    return plan.stopIds.filter(id => live.has(id) && !live.get(id).external && live.get(id).status !== 'stopping');
  }

  function commandsOf(config) {
    return config !== null && config !== undefined && Array.isArray(config.commands) ? config.commands : [];
  }

  function uiVisibleOf(config) {
    if (config === null || config === undefined || config.ui === null || config.ui === undefined) return true;
    return config.ui.visible !== false;
  }

  /** 快捷入口只列最近的显式项目和全局命令，关联目录在顶部独立分组。 */
  function visibleCommandsForProject(config, projectPath) {
    const commands = commandsOf(config);
    const root = ownerRoot(commands, projectPath);
    return commands.filter(command => command.scope === 'global' || samePath(command.projectRoot, root));
  }

  /** 某条命令的声明端口是否被「非托管」进程占用（按项目 + commandId 定位，用于显示外部运行中）。 */
  function externalOccupancyForCommand(entries, commandId, projectPath) {
    if (!Array.isArray(entries)) return undefined;
    var wantedPath = typeof projectPath === "string" && projectPath !== "" ? normalizeProjectPath(projectPath) : null;
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      if (entry === null || entry === undefined) continue;
      if (entry.commandId !== commandId) continue;
      var processEntry = entry.kind === "process" && Array.isArray(entry.processes) && entry.processes.length > 0;
      if (entry.listening !== true && !processEntry) continue;
      if (entry.occupant === null || entry.occupant === undefined) continue;
      if (entry.occupant.managed === true) continue;
      if (wantedPath !== null && typeof entry.projectPath === "string" && normalizeProjectPath(entry.projectPath) !== wantedPath) continue;
      return entry;
    }
    return undefined;
  }

  function confirmedOccupant(ports) {
    if (ports.length !== 1) return null;
    var owner = ports[0].occupant;
    return owner?.managed === false && Number.isInteger(owner.pid) && owner.pid > 0 && Number.isFinite(Date.parse(owner.startedAt)) ? owner : null;
  }

  function adoptionCandidates(entries, commandId, projectPath) {
    var candidates = new Map();
    for (var entry of entries) {
      if (entry.commandId !== commandId || normalizeProjectPath(entry.projectPath) !== normalizeProjectPath(projectPath)) continue;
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
  function headerActionsFor(status, hasRunner, external, enabled = true) {
    const stop = hasRunner && !external && isActiveStatus(status) && status !== 'stopping';
    return {
      start: enabled && !external && !isActiveStatus(status),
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
  function rowActionsFor({ status, hasRunner, external, canAct, disabled, runnerOnly }) {
    const enabled = canAct && !disabled && !runnerOnly;
    const unmanaged = external && !hasRunner;
    const adopt = enabled && unmanaged;
    return { ...headerActionsFor(status, canAct && hasRunner, unmanaged, enabled), adopt, label: adopt ? '接管' : '启动' };
  }

  /**
   * 全局运行面板分组：project 命令按 projectRoot 分组；global 命令跟随当前项目（无当前项目时单列）。
   * 返回 [{ key, projectPath, global, commands }]，当前项目优先、其余按路径排序、全局最后。
   */
  function buildRunnerSections(config, currentProjectPath) {
    var commands = commandsOf(config);
    var sections = [];
    var byKey = {};
    var currentKey = typeof currentProjectPath === "string" && currentProjectPath !== "" ? normalizeProjectPath(currentProjectPath) : null;
    function sectionFor(pathValue) {
      var key = normalizeProjectPath(pathValue);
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

  function isPortBlockingError(error) {
    return error !== null && error !== undefined
      && (error.code === "port-conflict" || error.code === "port-mismatch")
      && error.details !== null && error.details !== undefined && Array.isArray(error.details.ports);
  }

  function openActionUrl(command) {
    var action = command && command.openAction;
    if (!action || action.type !== "url") return "";
    var ports = Array.isArray(command.ports) ? command.ports : [];
    var port = Number.isInteger(command.readyPort) ? command.readyPort : (ports.length === 1 ? ports[0] : null);
    if (action.urlTemplate.includes("{port}") && (!Number.isInteger(port) || port < 1)) throw new Error("打开网页需要明确的就绪端口或唯一声明端口");
    var url = new URL(action.urlTemplate.replace(/\{port\}/g, String(port)));
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) throw new Error("仅支持不含凭据的 HTTP(S) 网页");
    return url.href;
  }

  // 一个资源共享一个计时器和在途请求。刷新期间的主动提交优先于更早的轮询。
  // Window 的原生定时器不能以注入对象作为 this，始终按独立函数调用。
  function createFeed(read, delay, visibility, { setTimeout, clearTimeout }) {
    const subscribers = new Set();
    let value, timer, pending;
    const changes = [];
    function publish(next) {
      value = next;
      for (const listener of subscribers) listener.update(next);
    }
    function refresh() {
      if (pending) return pending;
      clearTimeout(timer);
      pending = read().then(next => {
        // 全量请求期间返回的项目快照，只覆盖自己的项目。
        publish(changes.reduce((state, change) => change(state), next));
      }).finally(() => {
        changes.length = 0;
        pending = undefined;
        if (subscribers.size && !visibility.hidden) timer = setTimeout(poll, delay);
      });
      return pending;
    }
    function poll() {
      clearTimeout(timer);
      if (visibility.hidden || pending || !subscribers.size) return;
      refresh().catch(error => {
        for (const listener of subscribers) listener.error(error);
      });
    }
    function subscribe(update, error) {
      const listener = { update, error };
      subscribers.add(listener);
      if (value !== undefined) update(value);
      if (subscribers.size === 1) {
        visibility.addEventListener('visibilitychange', poll);
        poll();
      }
      return () => {
        subscribers.delete(listener);
        if (subscribers.size) return;
        clearTimeout(timer);
        visibility.removeEventListener('visibilitychange', poll);
      };
    }
    function change(update) {
      if (pending) changes.push(update);
      publish(update(value ?? []));
    }
    return { subscribe, refresh, change };
  }

  function createRunnerStore(rpc, visibility, clock, observeRevision) {
    const status = createFeed(async () => {
      const {runners, configRevision} = await rpc('project/status', {});
      observeRevision(configRevision);
      return runners;
    }, STATUS_POLL_MS, visibility, clock);
    const operations = new Map();
    const diagnosis = createFeed(async () => (await rpc('project/diagnose', {})).entries, DIAGNOSE_POLL_MS, visibility, clock);
    return {
      subscribe(onStatus, onDiagnosis, onError) {
        const stopStatus = status.subscribe(onStatus, onError);
        const stopDiagnosis = diagnosis.subscribe(onDiagnosis, onError);
        return () => { stopStatus(); stopDiagnosis(); };
      },
      refreshStatus: status.refresh,
      refreshDiagnose: diagnosis.refresh,
      async perform(action, payload) {
        const project = normalizeProjectPath(payload.projectPath);
        // 同一项目返回的是完整项目快照，串行提交避免乱序覆盖。不同项目不互相等待。
        const execute = async () => {
          const result = await rpc('project/' + action, payload);
          status.change(previous => [
            ...previous.filter(item => normalizeProjectPath(item.projectPath) !== project), ...result.runners
          ]);
          return result;
        };
        const previous = operations.get(project);
        const pending = previous ? previous.then(execute, execute) : execute();
        operations.set(project, pending);
        try { return await pending; }
        finally { if (operations.get(project) === pending) operations.delete(project); }
      }
    };
  }

  function normalizeLastSelected(raw) {
    if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (typeof raw.commandId !== "string" || raw.commandId.trim() === "") return null;
    return {
      projectPath: typeof raw.projectPath === "string" ? normalizeProjectPath(raw.projectPath) : "",
      commandId: raw.commandId.trim()
    };
  }

  function normalizeUiSnapshot(state) {
    var projectColors = {};
    if (state !== null && state !== undefined && state.projectColors !== null
      && typeof state.projectColors === "object" && !Array.isArray(state.projectColors)) {
      for (var key in state.projectColors) {
        if (!Object.prototype.hasOwnProperty.call(state.projectColors, key)) continue;
        if (typeof state.projectColors[key] === "string" && state.projectColors[key] !== "") {
          projectColors[normalizeProjectPath(key)] = state.projectColors[key];
        }
      }
    }
    return {
      collapsedProjects: state !== null && state !== undefined && Array.isArray(state.collapsedProjects) ? state.collapsedProjects : [],
      collapsedGlobal: state !== null && state !== undefined && state.collapsedGlobal === true,
      projectColors: projectColors,
      lastSelected: normalizeLastSelected(state !== null && state !== undefined ? state.lastSelected : undefined)
    };
  }

  function createPreferences(rpc) {
    let current = null;
    let loading;
    let revision = 0;
    function save(value) {
      revision++;
      current = normalizeUiSnapshot(value);
      return current;
    }
    function refresh() {
      if (loading) return loading;
      const start = revision;
      loading = rpc('ui/get', {}).then(({uiState}) => start === revision ? save(uiState) : current)
        .finally(() => { loading = undefined; });
      return loading;
    }
    return { get current() { return current; }, save, refresh };
  }

  function logTailKeyOf(projectPath, commandId) {
    return normalizeProjectPath(projectPath === undefined || projectPath === null ? "" : projectPath)
      + "|" + String(commandId);
  }

  // 游标完全由 Host 解释。客户端只保留一个 UTF-8 字符边界完整的显示窗口。
  function mergeLogTail(previous, delta) {
    if (delta.reset) return delta;
    if (!delta.text && delta.cursor === previous.cursor && delta.bytes === previous.bytes) return previous;
    var text = previous.text + delta.text;
    if (delta.bytes > LOG_MAX_BYTES) {
      var encoded = new TextEncoder().encode(text);
      var start = Math.max(0, encoded.length - LOG_MAX_BYTES);
      while ((encoded[start] & 0xc0) === 0x80) start++;
      text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded.subarray(start));
    }
    return { ...delta, text: text };
  }

  function createLogStreams(rpc, document, { setTimeout, clearTimeout }) {
    // 日志尾部缓存：切走再回来时先渲染上次的内容，再把轮询结果贴上去。
    // 只存最近看过的 8 条命令（每条最多 LOG_MAX_BYTES）：既覆盖来回切换，又不会无限吃内存。
    var logTailCache = new Map();
    var LOG_TAIL_CACHE_LIMIT = 8;

    function rememberLogTail(key, value) {
      if (logTailCache.has(key)) logTailCache.delete(key);
      logTailCache.set(key, value);
      while (logTailCache.size > LOG_TAIL_CACHE_LIMIT) {
        var oldest = logTailCache.keys().next();
        if (oldest.done === true) break;
        logTailCache.delete(oldest.value);
      }
    }

    var logStreams = new Map();
    function logStream({ projectPath, commandId }) {
      var key = logTailKeyOf(projectPath, commandId);
      if (logStreams.has(key)) return logStreams.get(key);
      var request = { projectPath, commandId };
      var listeners = new Set();
      var tail = logTailCache.get(key);
      var timer, reading = false, clearing = false, revision = 0, failed = false;

      function schedule() {
        clearTimeout(timer);
        if (reading || clearing) return;
        if (!listeners.size) logStreams.delete(key);
        else if (!document.hidden) timer = setTimeout(read, Math.min(...Array.from(listeners, item => item.interval)));
      }

      function publish(next) {
        if (next === tail && !failed) return;
        failed = false;
        tail = next;
        rememberLogTail(key, tail);
        listeners.forEach(item => item.update(tail));
      }

      async function read() {
        if (document.hidden || !listeners.size || reading || clearing) return;
        reading = true;
        var version = revision;
        try {
          var payload = { ...request, maxBytes: LOG_MAX_BYTES };
          if (tail) payload.cursor = tail.cursor;
          var delta = await rpc("project/log", payload);
          if (version === revision && listeners.size) publish(mergeLogTail(tail, delta));
        } catch (error) {
          if (version === revision) {
            failed = true;
            listeners.forEach(item => item.error(error));
          }
        } finally {
          reading = false;
          schedule();
        }
      }

      function visibilityChanged() {
        clearTimeout(timer);
        if (!document.hidden) read();
      }

      var stream = {
        subscribe(interval, update, error) {
          var listener = { interval, update, error };
          listeners.add(listener);
          if (tail) update(tail);
          if (listeners.size === 1) {
            document.addEventListener("visibilitychange", visibilityChanged);
            read();
          }
          return function () {
            listeners.delete(listener);
            if (!listeners.size) {
              document.removeEventListener("visibilitychange", visibilityChanged);
              schedule();
            }
          };
        },
        async clear() {
          if (clearing) return;
          clearing = true;
          revision++;
          try {
            publish(await rpc("project/log/clear", request));
          } finally {
            clearing = false;
            schedule();
          }
        }
      };
      logStreams.set(key, stream);
      return stream;
    }
    return {
      stream: logStream,
      peek: target => logTailCache.get(logTailKeyOf(target.projectPath, target.commandId)),
      forget(id) {
        for (const key of logTailCache.keys()) if (key.endsWith('|' + id)) logTailCache.delete(key);
      },
      get activeCount() { return logStreams.size; }
    };
  }

  function createNavigation(selectPanel) {
    let pending = null;
    const listeners = new Set();
    return {
      get pending() { return pending; },
      request({ projectPath, commandId }) {
        const previous = pending;
        pending = { projectPath, commandId };
        try { selectPanel(PANEL_ID); }
        catch (error) { pending = previous; throw error; }
        for (const listener of listeners) listener(pending);
      },
      subscribe(listener) {
        listeners.add(listener);
        listener(pending);
        return () => listeners.delete(listener);
      },
      consume(target) { if (pending === target) pending = null; }
    };
  }

  function createIcons(h) {
    /**
     * 插件图标集：统一 24 网格 / 2px 描边 / round 端点，只用 SVG，不用文字符号或 emoji。
     * 播放、停止是实心（媒体控件惯例），其余为线性图标；颜色一律 currentColor。
     */
    var LIMOB_ICONS = {
      play: { solid: true, paths: ["M8 4.8v14.4L20 12z"] },
      stop: { solid: true, paths: ["M8.2 6h7.6A2.2 2.2 0 0 1 18 8.2v7.6a2.2 2.2 0 0 1-2.2 2.2H8.2A2.2 2.2 0 0 1 6 15.8V8.2A2.2 2.2 0 0 1 8.2 6z"] },
      restart: { paths: ["M1 4v6h6", "M3.5 15a9 9 0 1 0 2.1-9.4L1 10"] },
      refresh: { paths: ["M23 4v6h-6", "M1 20v-6h6", "M3.5 9a9 9 0 0 1 14.9-3.4L23 10", "M1 14l4.6 4.4A9 9 0 0 0 20.5 15"] },
      chevron: { paths: ["M6 9l6 6 6-6"] },
      plus: { paths: ["M12 5v14", "M5 12h14"] },
      close: { paths: ["M6 6l12 12", "M18 6L6 18"] },
      trash: { paths: ["M3.5 6.5h17", "M8.5 6.5V4.8A1.8 1.8 0 0 1 10.3 3h3.4a1.8 1.8 0 0 1 1.8 1.8v1.7", "M6.2 6.5l.9 12a2 2 0 0 0 2 1.9h5.8a2 2 0 0 0 2-1.9l.9-12", "M10 10.5v6.5", "M14 10.5v6.5"] },
      edit: { paths: ["M17.4 3.6a2.2 2.2 0 0 1 3 3L8 19l-4 1 1-4z"] },
      up: { paths: ["M12 19V5", "M5.5 11.5 12 5l6.5 6.5"] },
      down: { paths: ["M12 5v14", "M18.5 12.5 12 19l-6.5-6.5"] },
      sliders: { paths: ["M4 8h3.5", "M11.5 8H20", "M4 16h8", "M16 16h4"], dots: [[9.5, 8], [14, 16]] },
      copy: { paths: ["M20 9h-8.5A2.5 2.5 0 0 0 9 11.5V20a2.5 2.5 0 0 0 2.5 2.5H20A2.5 2.5 0 0 0 22.5 20v-8.5A2.5 2.5 0 0 0 20 9z", "M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5"] },
      external: { paths: ["M14 3h7v7", "M21 3 11 13", "M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"] },
      window: { paths: ["M4 4h16v16H4z", "M4 9h16", "M7 6.5h.01"] },
      terminal: { paths: ["M4 17l6-6-6-6", "M12 19h8"] },
      alert: { paths: ["M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"] },
      check: { paths: ["M20 6 9 17l-5-5"] }
    };

    /** 取一个图标：limobIcon("play", 13)。未知名字返回 null（不渲染）。 */
    function limobIcon(name, size) {
      var spec = LIMOB_ICONS[name];
      if (spec === undefined) return null;
      var pixels = typeof size === "number" && size > 0 ? size : 15;
      var solid = spec.solid === true;
      var children = [];
      for (var i = 0; i < spec.paths.length; i += 1) {
        children.push(h("path", { key: "p" + String(i), d: spec.paths[i] }));
      }
      if (Array.isArray(spec.dots)) {
        for (var j = 0; j < spec.dots.length; j += 1) {
          children.push(h("circle", {
            key: "c" + String(j),
            cx: spec.dots[j][0],
            cy: spec.dots[j][1],
            r: 2.2,
            fill: "currentColor",
            stroke: "none"
          }));
        }
      }
      return h("svg", {
        width: pixels,
        height: pixels,
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        focusable: "false",
        fill: solid ? "currentColor" : "none",
        stroke: solid ? "currentColor" : "currentColor",
        "stroke-width": solid ? "1.2" : "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      }, children);
    }

    /** 左侧导航「运行」面板图标：描边播放三角（props.size），与宿主图标同为线性风格。 */
    function RunnerPanelIcon(props) {
      var size = props !== undefined && props !== null && typeof props.size === "number" ? props.size : 16;
      return h("svg", {
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        "aria-hidden": "true",
        focusable: "false",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.8",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
      }, h("path", { d: "M8.5 4.8v14.4L20 12z" }));
    }
    return { limobIcon, RunnerPanelIcon };
  }

  function messageOf(error) {
    if (error === undefined || error === null) return "未知错误";
    if (typeof error === "string") return error;
    if (error.message) return String(error.message);
    return String(error);
  }

  function createResultAction({ rpc, react, h, limobIcon }) {
    function openRunningResult(command, projectPath) {
      var action = command && command.openAction;
      if (!action) return Promise.reject(new Error("该命令没有配置打开动作"));
      if (action.type === "url") {
        var url = openActionUrl(command);
        window.open(url, "_blank", "noopener,noreferrer");
        return Promise.resolve({ opened: true, url: url });
      }
      return rpc("project/focus", { projectPath: projectPath, commandId: command.id });
    }

    function ResultAction(props) {
      var command = props.command;
      var action = command && command.openAction;
      var pair = react.useState(false), busy = pair[0], setBusy = pair[1];
      var errorPair = react.useState(""), error = errorPair[0], setError = errorPair[1];
      if (!action || (props.status !== "running" && !(props.status === "external" && action.type === "url"))) return null;
      var label = action.type === "url" ? "打开网页" : "显示窗口";
      return h("span", { style: { display: "inline-flex", position: "relative" } },
        h("button", { type: "button", className: "dshLimobIconBtn", "data-action": "open-result",
          title: error || label, "aria-label": label + "：" + command.title, disabled: busy,
          onClick: function (event) {
            event.stopPropagation(); setError("");
            try { setBusy(true); Promise.resolve(openRunningResult(command, props.projectPath)).catch(function (e) { setError(messageOf(e)); }).finally(function () { setBusy(false); }); }
            catch (e) { setBusy(false); setError(messageOf(e)); }
          }
        }, limobIcon(action.type === "url" ? "external" : "window", 14)),
        error ? h("span", { role: "alert", className: "dshRunnerOpenError" }, error) : null);
    }
    return ResultAction;
  }

  function emptyDraft(projectPath) {
    var hasProject = typeof projectPath === "string" && projectPath !== "";
    return {
      id: "",
      title: "",
      command: "",
      cwd: "",
      scope: hasProject ? "project" : "global",
      projectRoot: hasProject ? projectPath : "",
      enabled: true,
      envText: "",
      portsText: "",
      readyPortText: "",
      readyTimeoutText: "120000",
      dependsOn: [],
      openType: "none", openTarget: ""
    };
  }

  function draftFromCommand(command) {
    var env = command.env !== null && command.env !== undefined && typeof command.env === "object" ? command.env : {};
    var envLines = [];
    var envKeys = Object.keys(env);
    for (var i = 0; i < envKeys.length; i += 1) envLines.push(envKeys[i] + "=" + String(env[envKeys[i]]));
    var ports = Array.isArray(command.ports) ? command.ports : [];
    return {
      id: typeof command.id === "string" ? command.id : "",
      title: typeof command.title === "string" ? command.title : "",
      command: typeof command.command === "string" ? command.command : "",
      cwd: typeof command.cwd === "string" ? command.cwd : "",
      scope: command.scope === "project" ? "project" : "global",
      projectRoot: typeof command.projectRoot === "string" ? command.projectRoot : "",
      enabled: command.enabled !== false,
      envText: envLines.join("\n"),
      portsText: ports.join(", "),
      readyPortText: command.readyPort === null || command.readyPort === undefined ? "" : String(command.readyPort),
      readyTimeoutText: typeof command.readyTimeoutMs === "number" ? String(command.readyTimeoutMs) : "120000",
      openType: command.openAction ? command.openAction.type : "none",
      openTarget: command.openAction ? (command.openAction.urlTemplate || command.openAction.titleContains || "") : "",
      dependsOn: Array.isArray(command.dependsOn) ? command.dependsOn.slice() : []
    };
  }

  /**
   * 把表单草稿转成 RPC 的 command/patch。
   * 只做「文本 → 结构」的输入解析（env 行、端口列表），语义校验交给 Host。
   */
  function parseDraft(draft) {
    var title = String(draft.title === undefined || draft.title === null ? "" : draft.title).trim();
    if (title === "") throw new Error("请填写命令名称");
    var command = String(draft.command === undefined || draft.command === null ? "" : draft.command).trim();
    if (command === "") throw new Error("请填写要执行的命令");
    var scope = draft.scope === "project" ? "project" : "global";
    var projectRoot = String(draft.projectRoot === undefined || draft.projectRoot === null ? "" : draft.projectRoot).trim();
    if (scope === "project" && projectRoot === "") throw new Error("「指定项目」必须选择或填写项目根目录");

    var env = {};
    var envLines = String(draft.envText === undefined || draft.envText === null ? "" : draft.envText).split(/\r?\n/);
    for (var i = 0; i < envLines.length; i += 1) {
      var line = envLines[i].trim();
      if (line === "" || line.charAt(0) === "#") continue;
      var matched = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (matched === null) throw new Error("环境变量第 " + (i + 1) + " 行格式错误，应为 KEY=VALUE：" + line);
      env[matched[1]] = matched[2];
    }

    var ports = [];
    var portTexts = String(draft.portsText === undefined || draft.portsText === null ? "" : draft.portsText).split(/[,\s]+/);
    for (var j = 0; j < portTexts.length; j += 1) {
      var portText = portTexts[j].trim();
      if (portText === "") continue;
      var port = Number(portText);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error("端口必须是 0-65535 的整数：" + portText);
      }
      if (ports.indexOf(port) === -1) ports.push(port);
    }

    var readyPortText = String(draft.readyPortText === undefined || draft.readyPortText === null ? "" : draft.readyPortText).trim();
    var readyPort = null;
    if (readyPortText !== "") {
      var parsedReadyPort = Number(readyPortText);
      if (!Number.isInteger(parsedReadyPort) || parsedReadyPort < 0 || parsedReadyPort > 65535) {
        throw new Error("就绪端口必须是 0-65535 的整数：" + readyPortText);
      }
      readyPort = parsedReadyPort;
    }

    var readyTimeoutText = String(draft.readyTimeoutText === undefined || draft.readyTimeoutText === null ? "" : draft.readyTimeoutText).trim();
    var readyTimeoutMs = 120000;
    if (readyTimeoutText !== "") {
      var parsedTimeout = Number(readyTimeoutText);
      if (!Number.isInteger(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 1800000) {
        throw new Error("就绪超时必须是不小于 1000 的整数毫秒（上限 1800000）");
      }
      readyTimeoutMs = parsedTimeout;
    }

    var dependsOn = [];
    if (Array.isArray(draft.dependsOn)) {
      for (var k = 0; k < draft.dependsOn.length; k += 1) {
        var dependency = draft.dependsOn[k];
        if (typeof dependency === "string" && dependency !== "" && dependsOn.indexOf(dependency) === -1) {
          dependsOn.push(dependency);
        }
      }
    }

    return {
      title: title,
      command: command,
      cwd: String(draft.cwd === undefined || draft.cwd === null ? "" : draft.cwd).trim(),
      scope: scope,
      projectRoot: scope === "project" ? projectRoot : "",
      enabled: draft.enabled !== false,
      env: env,
      ports: ports,
      readyPort: readyPort,
      readyTimeoutMs: readyTimeoutMs,
      dependsOn: dependsOn,
      openAction: draft.openType === "url" ? { type: "url", urlTemplate: String(draft.openTarget || "").trim() }
        : draft.openType === "window" ? { type: "window", titleContains: String(draft.openTarget || "").trim() } : null
    };
  }

  function useActiveSession(hooks) {
    var sessions = hooks !== undefined && hooks !== null && typeof hooks.useSessions === "function"
      ? hooks.useSessions(function (state) { return state; })
      : undefined;
    var workspaces = hooks !== undefined && hooks !== null && typeof hooks.useWorkspaces === "function"
      ? hooks.useWorkspaces(function (state) { return state; })
      : undefined;
    var active = null;
    if (sessions !== undefined && sessions !== null && sessions.byId !== undefined && sessions.byId !== null) {
      var ids = Object.keys(sessions.byId);
      for (var i = 0; i < ids.length; i += 1) {
        var record = sessions.byId[ids[i]];
        if (record !== null && record !== undefined && record.retainedBy !== undefined
          && record.retainedBy !== null && (record.retainedBy.mainView || 0) > 0) {
          active = record;
          break;
        }
      }
    }
    var sessionId = active !== null ? (active.id || active.sessionId) : undefined;
    var projectPath = undefined;
    if (sessionId !== undefined && workspaces !== undefined && workspaces !== null
      && Array.isArray(workspaces.items)) {
      for (var j = 0; j < workspaces.items.length; j += 1) {
        var workspace = workspaces.items[j];
        if (workspace !== null && workspace !== undefined && Array.isArray(workspace.sessionIds)
          && workspace.sessionIds.indexOf(sessionId) !== -1) {
          projectPath = workspace.path;
          break;
        }
      }
    }
    if (projectPath === undefined && active !== null && typeof active.cwd === "string") {
      projectPath = active.cwd;
    }
    return {
      sessionId: sessionId,
      projectPath: projectPath,
      sessionTitle: active !== null ? active.title : undefined
    };
  }

  /** 由工作区快照反查某个会话所属工作区路径（composer 按钮用）。 */
  function useProjectPath(useWorkspaces, sessionId) {
    var workspaces = typeof useWorkspaces === "function" ? useWorkspaces(function (state) { return state; }) : undefined;
    if (sessionId === undefined || workspaces === undefined || workspaces === null || !Array.isArray(workspaces.items)) {
      return undefined;
    }
    for (var i = 0; i < workspaces.items.length; i += 1) {
      var workspace = workspaces.items[i];
      if (workspace !== null && workspace !== undefined && Array.isArray(workspace.sessionIds)
        && workspace.sessionIds.indexOf(sessionId) !== -1) {
        return workspace.path;
      }
    }
    return undefined;
  }

  /** 从 useWorkspaces 快照里取出「项目选择器」选项（去重、保留标题）。 */
  function workspaceOptionsFrom(useWorkspaces) {
    var workspaces = typeof useWorkspaces === "function" ? useWorkspaces(function (state) { return state; }) : undefined;
    var items = workspaces !== undefined && workspaces !== null && Array.isArray(workspaces.items) ? workspaces.items : [];
    var seen = {};
    var options = [];
    for (var i = 0; i < items.length; i += 1) {
      var workspace = items[i];
      if (workspace === null || workspace === undefined || typeof workspace.path !== "string" || workspace.path === "") continue;
      var key = normalizeProjectPath(workspace.path);
      if (seen[key] === true) continue;
      seen[key] = true;
      var title = typeof workspace.title === "string" && workspace.title !== ""
        ? workspace.title
        : (workspace.path.split(/[\\/]/).filter(Boolean).pop() || workspace.path);
      options.push({ path: workspace.path, title: title });
    }
    return options;
  }

  /** 在项目选项里找路径对应的标题；找不到返回路径最后一段。 */
  function projectTitleOf(path, options) {
    if (path === undefined || path === null || path === "") return "未指定项目";
    var key = normalizeProjectPath(path);
    for (var i = 0; i < options.length; i += 1) {
      if (normalizeProjectPath(options[i].path) === key) return options[i].title;
    }
    var parts = String(path).split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : String(path);
  }

  function createConfigEditor({ useConfig, react, loadConfig, mutate, h, limobIcon, PLUGIN_VERSION }) {
    function ConfigEditor(props) {
      var config = useConfig();
      var currentProjectPath = props !== undefined ? props.currentProjectPath : undefined;
      var workspaces = props !== undefined && Array.isArray(props.workspaces) ? props.workspaces : [];

      var editingPair = react.useState(null);
      var editing = editingPair[0];
      var setEditing = editingPair[1];
      var busyPair = react.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var errorPair = react.useState("");
      var error = errorPair[0];
      var setError = errorPair[1];
      var noticePair = react.useState("");
      var notice = noticePair[0];
      var setNotice = noticePair[1];
      var deletePair = react.useState(null);
      var pendingDelete = deletePair[0];
      var setPendingDelete = deletePair[1];
      var projectCustomPair = react.useState(false);
      var projectCustom = projectCustomPair[0];
      var setProjectCustom = projectCustomPair[1];

      // 提示 3.5 秒后自动消失。
      react.useEffect(function () {
        if (notice === "") return undefined;
        var timer = setTimeout(function () {
          setNotice("");
        }, 3500);
        return function () {
          clearTimeout(timer);
        };
      }, [notice]);

      // 打开时从 Host 读一次最新配置（AI 可能刚通过 Tool 改过）。
      react.useEffect(function () {
        var alive = true;
        loadConfig().catch(function (loadError) {
          if (alive) setError(messageOf(loadError));
        });
        return function () {
          alive = false;
        };
      }, []);

      /** 项目选择器的选项：已注册工作区 + 当前工作区（若尚未注册，当前工作区排在最前）。 */
      function projectOptions() {
        var list = workspaces.slice();
        if (currentProjectPath !== undefined && currentProjectPath !== null && currentProjectPath !== "") {
          var exists = false;
          for (var i = 0; i < list.length; i += 1) {
            if (normalizeProjectPath(list[i].path) === normalizeProjectPath(currentProjectPath)) {
              exists = true;
              if (i > 0) {
                var moved = list.splice(i, 1)[0];
                list.unshift(moved);
              }
              break;
            }
          }
          if (!exists) list.unshift({ path: currentProjectPath, title: "当前工作区" });
        }
        return list;
      }

      function workspaceFor(path) {
        var list = projectOptions();
        for (var i = 0; i < list.length; i += 1) {
          if (normalizeProjectPath(list[i].path) === normalizeProjectPath(path)) return list[i];
        }
        return undefined;
      }

      function flash(text) {
        setNotice(text);
        setError("");
      }

      function startCreate() {
        setEditing(emptyDraft(currentProjectPath));
        setProjectCustom(false);
        setError("");
      }

      function startEdit(command) {
        var draft = draftFromCommand(command);
        setEditing(draft);
        setProjectCustom(draft.scope === "project" && draft.projectRoot !== "" && workspaceFor(draft.projectRoot) === undefined);
        setError("");
      }

      function updateDraft(field, value) {
        setEditing(function (previous) {
          if (previous === null || previous === undefined) return previous;
          var next = Object.assign({}, previous);
          next[field] = value;
          return next;
        });
      }

      function chooseScope(scope) {
        setEditing(function (previous) {
          if (previous === null || previous === undefined) return previous;
          var next = Object.assign({}, previous);
          next.scope = scope;
          if (scope === "project") {
            if (next.projectRoot === "") next.projectRoot = currentProjectPath !== undefined && currentProjectPath !== null ? currentProjectPath : "";
            if (next.cwd === "" && next.projectRoot !== "") next.cwd = next.projectRoot;
          }
          return next;
        });
        setProjectCustom(false);
      }

      function chooseProject(value) {
        if (value === "__custom__") {
          setProjectCustom(true);
          updateDraft("projectRoot", "");
          return;
        }
        setProjectCustom(false);
        setEditing(function (previous) {
          if (previous === null || previous === undefined) return previous;
          var next = Object.assign({}, previous);
          next.projectRoot = value;
          if (next.cwd === "") next.cwd = value;
          return next;
        });
      }

      function useProjectAsCwd() {
        setEditing(function (previous) {
          if (previous === null || previous === undefined || previous.projectRoot === "") return previous;
          var next = Object.assign({}, previous);
          next.cwd = next.projectRoot;
          return next;
        });
      }

      function toggleDependency(id) {
        setEditing(function (previous) {
          if (previous === null || previous === undefined) return previous;
          var next = Object.assign({}, previous);
          var list = Array.isArray(previous.dependsOn) ? previous.dependsOn.slice() : [];
          var index = list.indexOf(id);
          if (index === -1) list.push(id);
          else list.splice(index, 1);
          next.dependsOn = list;
          return next;
        });
      }

      async function saveDraft() {
        if (editing === null || editing === undefined || busy) return;
        setBusy(true);
        setError("");
        try {
          var payload = parseDraft(editing);
          if (editing.id === "") {
            var created = await mutate("config/create", { command: payload });
            flash("已创建：" + created.command.title);
          } else {
            var updated = await mutate("config/update", { id: editing.id, patch: payload });
            flash("已保存：" + updated.command.title);
          }
          setEditing(null);
          setProjectCustom(false);
        } catch (saveError) {
          setError(messageOf(saveError));
        } finally {
          setBusy(false);
        }
      }

      async function removeCommand(id) {
        setBusy(true);
        setError("");
        try {
          await mutate("config/delete", { id: id });
          if (editing !== null && editing !== undefined && editing.id === id) setEditing(null);
          setPendingDelete(null);
          flash("已删除命令");
        } catch (deleteError) {
          setError(messageOf(deleteError));
        } finally {
          setBusy(false);
        }
      }

      async function moveCommand(index, delta) {
        if (busy) return;
        var commands = commandsOf(config);
        var target = index + delta;
        if (target < 0 || target >= commands.length) return;
        var ids = [];
        for (var i = 0; i < commands.length; i += 1) ids.push(commands[i].id);
        var moved = ids[index];
        ids[index] = ids[target];
        ids[target] = moved;
        setBusy(true);
        setError("");
        try {
          await mutate("config/reorder", { ids: ids });
        } catch (reorderError) {
          setError(messageOf(reorderError));
        } finally {
          setBusy(false);
        }
      }

      async function toggleEnabled(command) {
        if (busy) return;
        setBusy(true);
        setError("");
        try {
          await mutate("config/update", { id: command.id, patch: { enabled: command.enabled === false } });
        } catch (toggleError) {
          setError(messageOf(toggleError));
        } finally {
          setBusy(false);
        }
      }

      async function toggleVisible() {
        if (busy) return;
        var visible = !uiVisibleOf(config);
        setBusy(true);
        setError("");
        try {
          await mutate("config/ui", { visible: visible });
          flash(visible ? "已显示输入框下方的运行按钮" : "已隐藏输入框下方的运行按钮");
        } catch (visibleError) {
          setError(messageOf(visibleError));
        } finally {
          setBusy(false);
        }
      }

      var commands = commandsOf(config);
      var options = projectOptions();
      var projectCount = 0;
      for (var countIndex = 0; countIndex < commands.length; countIndex += 1) {
        if (commands[countIndex].scope === "project") projectCount += 1;
      }
      var currentWorkspace = currentProjectPath !== undefined && currentProjectPath !== null && currentProjectPath !== ""
        ? workspaceFor(currentProjectPath)
        : undefined;
      var statText = ((config !== null) ? commands.length + " 条命令" : "正在读取 Host 配置…")
        + (projectCount > 0 ? " · " + projectCount + " 条项目级" : "")
        + (currentWorkspace !== undefined ? " · 当前 " + currentWorkspace.title : "");

      var selectedProject = editing !== null && editing !== undefined && editing.projectRoot !== ""
        ? workspaceFor(editing.projectRoot)
        : undefined;
      var projectSelectValue = projectCustom
        ? "__custom__"
        : (selectedProject !== undefined
          ? selectedProject.path
          : (editing !== null && editing !== undefined && editing.projectRoot !== ""
            ? "__custom__"
            : (options.length > 0 ? options[0].path : "__custom__")));

      // dependsOn 候选：同一项目（或当前项目）里已启用的其它命令。
      var depProjectPath = editing !== null && editing !== undefined && editing.scope === "project" && editing.projectRoot !== ""
        ? editing.projectRoot
        : currentProjectPath;
      var depCandidates = editing === null || editing === undefined ? [] : visibleCommandsForProject(config, depProjectPath).filter(function (command) {
        return command.id !== editing.id && command.enabled && (command.scope === "global" ||
          (editing.scope === "project" && normalizeProjectPath(command.projectRoot) === normalizeProjectPath(depProjectPath)));
      });

      var form = editing === null || editing === undefined ? null : h("div", { className: "dshLimobCfgForm" },
        h("div", { className: "dshLimobCfgFormTop" },
          h("span", { className: "dshLimobCfgFormTitle" }, editing.id === "" ? "新增命令" : "编辑命令"),
          h("button", {
            type: "button",
            className: "dshLimobIconBtn",
            title: "关闭",
            "aria-label": "关闭",
            onClick: function () { setEditing(null); setError(""); }
          }, limobIcon("close", 15))),
        h("div", { className: "dshLimobFormGrid" },
          h("label", { className: "dshLimobFormField" },
            h("span", null, "名称 *"),
            h("input", {
              className: "dshLimobInput",
              autoFocus: true,
              value: editing.title,
              placeholder: "例如：调试后端",
              onChange: function (event) { updateDraft("title", event.target.value); }
            })),
          h("label", { className: "dshLimobFormField" },
            h("span", null, "触发端口"),
            h("input", {
              className: "dshLimobInput",
              value: editing.portsText,
              placeholder: "8001, 5173",
              onChange: function (event) { updateDraft("portsText", event.target.value); }
            })),
          h("label", { className: "dshLimobFormField", "data-wide": "true" },
            h("span", null, "命令（PowerShell 固定文本）*"),
            h("textarea", {
              className: "dshLimobTextarea",
              value: editing.command,
              placeholder: "python -m uvicorn main:app --port 8001 --reload",
              onChange: function (event) { updateDraft("command", event.target.value); }
            })),
          h("label", { className: "dshLimobFormField", "data-wide": "true" },
            h("span", null, "工作目录（空 = 项目目录）"),
            h("div", { className: "dshLimobFormRow" },
              h("input", {
                className: "dshLimobInput",
                style: { flex: "1 1 220px" },
                value: editing.cwd,
                placeholder: "H:\\项目\\后端",
                onChange: function (event) { updateDraft("cwd", event.target.value); }
              }),
              editing.scope === "project" && editing.projectRoot !== ""
                ? h("button", { type: "button", className: "dshLimobLinkBtn", onClick: useProjectAsCwd }, "使用项目目录")
                : null)),
          h("div", { className: "dshLimobFormField", "data-wide": "true" },
            h("span", null, "作用域"),
            h("div", { className: "dshLimobFormRow" },
              h("div", { className: "dshLimobSegment" },
                h("button", {
                  type: "button",
                  "data-active": editing.scope === "global" ? "true" : "false",
                  onClick: function () { chooseScope("global"); }
                }, "所有项目"),
                h("button", {
                  type: "button",
                  "data-active": editing.scope === "project" ? "true" : "false",
                  onClick: function () { chooseScope("project"); }
                }, "指定项目")),
              editing.scope === "project"
                ? h("select", {
                    className: "dshLimobSelect",
                    value: projectSelectValue,
                    onChange: function (event) { chooseProject(event.target.value); }
                  },
                    options.map(function (option) {
                      return h("option", { key: option.path, value: option.path }, option.title + " · " + option.path);
                    }),
                    h("option", { value: "__custom__" }, "自定义路径…"))
                : h("span", { className: "dshLimobPageSub" }, "所有项目都会显示这条命令")),
            editing.scope === "project" && projectCustom
              ? h("input", {
                  className: "dshLimobInput",
                  style: { marginTop: "5px" },
                  value: editing.projectRoot,
                  placeholder: "项目根目录，例如 H:\\项目",
                  onChange: function (event) { updateDraft("projectRoot", event.target.value); }
                })
              : null,
            editing.scope === "project"
              ? h("span", { className: "dshLimobFieldHint" }, "只在该工作区的会话与运行面板里出现；下拉列表来自 DSH 已注册的工作区。")
              : null),
          h("label", { className: "dshLimobFormField" },
            h("span", null, "运行后快捷打开（可选）"),
            h("select", { className: "dshLimobSelect", value: editing.openType,
              onChange: function (e) { updateDraft("openType", e.target.value); updateDraft("openTarget", ""); }
            }, h("option", { value: "none" }, "不配置"), h("option", { value: "url" }, "网页"), h("option", { value: "window" }, "Windows 窗口"))),
          editing.openType !== "none" ? h("label", { className: "dshLimobFormField" },
            h("span", null, editing.openType === "url" ? "网页地址（支持 {port}）" : "窗口标题包含"),
            h("input", { className: "dshLimobInput", value: editing.openTarget,
              placeholder: editing.openType === "url" ? "http://127.0.0.1:{port}" : "应用窗口标题关键字",
              onChange: function (e) { updateDraft("openTarget", e.target.value); } }),
            h("span", { className: "dshLimobFieldHint" }, editing.openType === "url"
              ? "点击时打开；{port} 使用就绪端口或唯一声明端口。" : "仅匹配本命令的托管进程树；多窗口时请填写更具体的标题。")) : null,
          h("label", { className: "dshLimobFormField", "data-wide": "true" },
            h("span", null, "环境变量（每行 KEY=VALUE）"),
            h("textarea", {
              className: "dshLimobTextarea",
              value: editing.envText,
              placeholder: "APP_ENV=dev\nAPP_PORT=8001",
              onChange: function (event) { updateDraft("envText", event.target.value); }
            })),
          h("label", { className: "dshLimobFormField" },
            h("span", null, "就绪端口（空 = 不等就绪）"),
            h("input", {
              className: "dshLimobInput",
              value: editing.readyPortText,
              placeholder: "8001",
              onChange: function (event) { updateDraft("readyPortText", event.target.value); }
            })),
          h("label", { className: "dshLimobFormField" },
            h("span", null, "就绪超时（毫秒，>=1000）"),
            h("input", {
              className: "dshLimobInput",
              value: editing.readyTimeoutText,
              placeholder: "120000",
              onChange: function (event) { updateDraft("readyTimeoutText", event.target.value); }
            })),
          h("div", { className: "dshLimobFormField", "data-wide": "true" },
            h("span", null, "依赖命令（先启动这些命令）"),
            depCandidates.length === 0
              ? h("span", { className: "dshLimobFieldHint" }, "当前项目没有可选的其它命令")
              : h("div", { className: "dshLimobDepList" },
                  depCandidates.map(function (command) {
                    return h("label", { key: command.id, className: "dshLimobDepItem" },
                      h("input", {
                        type: "checkbox",
                        checked: Array.isArray(editing.dependsOn) && editing.dependsOn.indexOf(command.id) !== -1,
                        onChange: function () { toggleDependency(command.id); }
                      }),
                      h("span", null, command.title));
                  }))),
          h("div", { className: "dshLimobFormRow", "data-wide": "true" },
            h("label", { className: "dshLimobSwitch" },
              h("input", {
                type: "checkbox",
                checked: editing.enabled,
                onChange: function (event) { updateDraft("enabled", event.target.checked); }
              }),
              h("span", { className: "dshLimobSwitchTrack" }),
              h("span", null, "启用")))),
        h("div", { className: "dshLimobFormFoot" },
          error !== "" ? h("span", { className: "dshLimobFormError" }, error) : null,
          h("button", {
            type: "button",
            className: "dshLimobCfgBtn dshLimobCfgBtnGhost",
            onClick: function () { setEditing(null); setError(""); }
          }, "取消"),
          h("button", {
            type: "button",
            className: "dshLimobCfgBtn dshLimobCfgBtnPrimary",
            disabled: busy,
            onClick: saveDraft
          }, busy ? "保存中…" : "保存")));

      var list = commands.length === 0
        ? h("div", { className: "dshLimobCmdList" },
            h("div", { className: "dshLimobCfgEmpty" },
              h("div", { className: "dshRunnerEmptyIcon" }, limobIcon((config !== null) ? "terminal" : "refresh", 18)),
              h("div", { className: "dshRunnerEmptyTitle" }, (config !== null) ? "还没有命令" : "正在读取命令配置"),
              h("div", { className: "dshRunnerEmptyHint" },
                (config !== null) ? "点右上角「新增」添加第一条，或让 AI 用 dsh_runner_config 创建。" : "稍候，Host 返回后会自动刷新。")))
        : h("div", { className: "dshLimobCmdList" },
            commands.map(function (command, index) {
              var projectLabel = command.scope === "project"
                ? "项目 · " + projectTitleOf(command.projectRoot, options)
                : "全局";
              var actions = pendingDelete === command.id
                ? [
                    h("button", {
                      key: "confirm",
                      type: "button",
                      className: "dshLimobCfgBtn dshLimobCfgBtnDanger",
                      disabled: busy,
                      onClick: function () { removeCommand(command.id); }
                    }, "确认删除"),
                    h("button", {
                      key: "cancel",
                      type: "button",
                      className: "dshLimobCfgBtn dshLimobCfgBtnGhost",
                      onClick: function () { setPendingDelete(null); }
                    }, "取消")
                  ]
                : [
                    h("label", { key: "enabled", className: "dshLimobSwitch", title: command.enabled ? "停用" : "启用" },
                      h("input", {
                        type: "checkbox",
                        checked: command.enabled !== false,
                        onChange: function () { toggleEnabled(command); }
                      }),
                      h("span", { className: "dshLimobSwitchTrack" })),
                    h("button", {
                      key: "up",
                      type: "button",
                      className: "dshLimobIconBtn",
                      title: "上移",
                      "aria-label": "上移 " + command.title,
                      disabled: index === 0 || busy,
                      onClick: function () { moveCommand(index, -1); }
                    }, limobIcon("up", 15)),
                    h("button", {
                      key: "down",
                      type: "button",
                      className: "dshLimobIconBtn",
                      title: "下移",
                      "aria-label": "下移 " + command.title,
                      disabled: index === commands.length - 1 || busy,
                      onClick: function () { moveCommand(index, 1); }
                    }, limobIcon("down", 15)),
                    h("button", {
                      key: "edit",
                      type: "button",
                      className: "dshLimobIconBtn",
                      title: "编辑",
                      "aria-label": "编辑 " + command.title,
                      onClick: function () { startEdit(command); }
                    }, limobIcon("edit", 15)),
                    h("button", {
                      key: "delete",
                      type: "button",
                      className: "dshLimobIconBtn",
                      "data-danger": "true",
                      title: "删除",
                      "aria-label": "删除 " + command.title,
                      onClick: function () { setPendingDelete(command.id); }
                    }, limobIcon("trash", 15))
                  ];
              return h("div", {
                key: command.id,
                className: "dshLimobCmdRow",
                "data-disabled": command.enabled === false ? "true" : "false"
              },
                h("div", {
                  className: "dshLimobCmdMain",
                  onClick: function () { startEdit(command); }
                },
                  h("div", { className: "dshLimobCmdTitleLine" },
                    h("span", { className: "dshLimobCmdTitle" }, command.title),
                    h("span", {
                      className: "dshLimobTag",
                      "data-scope": command.scope,
                      title: command.scope === "project" ? String(command.projectRoot) : "所有项目"
                    }, projectLabel),
                    command.enabled === false ? h("span", { className: "dshLimobTag" }, "已停用") : null),
                  h("div", { className: "dshLimobCmdPreview" }, String(command.command))),
                h("div", { className: "dshLimobCmdActions" }, actions));
            }));

      return h("div", { className: "dshLimobCfg" },
        h("div", { className: "dshLimobCfgToolbar" },
          h("span", { className: "dshLimobCfgStat", title: statText }, statText),
          h("label", { className: "dshLimobSwitch", title: "在输入框下方显示「运行」按钮" },
            h("input", { type: "checkbox", checked: uiVisibleOf(config), onChange: toggleVisible }),
            h("span", { className: "dshLimobSwitchTrack" }),
            h("span", null, "运行按钮")),
          h("button", {
            type: "button",
            className: "dshLimobCfgBtn dshLimobCfgBtnPrimary",
            "data-action": "create-command",
            disabled: busy,
            onClick: startCreate
          }, limobIcon("plus", 14), h("span", null, "新增"))),
        notice !== "" ? h("div", { className: "dshLimobCfgNotice", role: "status" }, limobIcon("check", 13), h("span", null, notice)) : null,
        form,
        list,
        error !== "" ? h("div", { className: "dshLimobCfgError", role: "alert" }, error) : null);
    }

    // =====================================================================
    // 十二、设置页 section（Settings 弹窗左侧新增一个 Tab）
    // =====================================================================
    function LimobSettingsSection(props) {
      var active = useActiveSession(props);
      var workspaces = workspaceOptionsFrom(props !== undefined ? props.useWorkspaces : undefined);
      return h("div", { className: "dshLimobCfgPage" },
        h("div", { className: "dshLimobPageHead" },
          h("div", null,
            h("div", { className: "dshLimobPageTitle" }, "dsh-runner"),
            h("div", { className: "dshLimobPageSub" }, "项目运行命令：左侧「运行」面板负责启停与日志，这里编辑命令")),
          h("span", { className: "dshLimobPageVersion" }, "v" + PLUGIN_VERSION)),
        h(ConfigEditor, {
          currentProjectPath: active.projectPath,
          workspaces: workspaces
        }));
    }
    return { ConfigEditor, LimobSettingsSection };
  }

  function compositeKey(projectPath, commandId) {
    return normalizeProjectPath(projectPath) + '\u0000' + commandId;
  }

  function instanceState(runner, diagnose, commandId, projectPath) {
    const external = !isActiveStatus(runner?.status) && projectPath
      ? externalOccupancyForCommand(diagnose, commandId, projectPath) : undefined;
    if (external) return { runner: undefined, external, status: 'external' };
    return { runner, external: undefined, status: runner?.status ?? 'idle' };
  }

  function runnerCommandOf(runner) {
    return { ...runner, id: runner.commandId, scope: 'project', projectRoot: runner.projectPath, enabled: false };
  }

  function panelModel(config, currentProjectPath, runners, diagnose) {
    const allCommands = commandsOf(config);
    const configById = Object.fromEntries(allCommands.map(c => [c.id, c]));
    const runnerByKey = Object.create(null);
    const runnersByCommandId = Object.create(null);
    const sections = buildRunnerSections(config, currentProjectPath);
    const byRoot = new Map(sections.map(section => [section.key, section]));
    const displayed = new Set();
    for (const runner of runners) {
      runnerByKey[compositeKey(runner.projectPath, runner.commandId)] = runner;
      runnersByCommandId[runner.commandId] = runner;
    }
    for (const section of sections) {
      section.rows = section.commands.map(command => {
        const projectPath = section.projectPath;
        const key = compositeKey(projectPath, command.id);
        displayed.add(key);
        return { command, projectPath, ...instanceState(runnerByKey[key], diagnose, command.id, projectPath) };
      });
    }
    // 独立的实例使用真实运行路径，不能把兄弟目录的实例绑定到配置行。
    for (const runner of runners) {
      const { projectPath, commandId, status } = runner;
      if (displayed.has(compositeKey(projectPath, commandId)) || !isActiveStatus(status)) continue;
      const key = normalizeProjectPath(projectPath);
      if (!byRoot.has(key)) {
        const section = { key, projectPath, commands: [], global: false, rows: [] };
        sections.push(section);
        byRoot.set(key, section);
      }
      const command = configById[commandId];
      byRoot.get(key).rows.push({command: command ?? runnerCommandOf(runner), projectPath, runner, status,
        runnerOnly: !command || (command.scope === 'project' && !samePath(command.projectRoot, projectPath))});
    }
    // 独立实例也能建立分组；完整分组建成后再决定当前项目。
    const current = byRoot.has(normalizeProjectPath(currentProjectPath)) ? currentProjectPath : ownerRoot(allCommands, currentProjectPath);
    for (const section of sections) {
      section.current = samePath(section.projectPath, current);
      section.counts = countStatuses(section.rows);
      section.startIds = batchTargets(section.commands, section.projectPath, runners, 'startAll');
      section.stopIds = batchTargets(section.commands, section.projectPath, runners, 'stopAll');
    }
    sections.sort((a, b) => Number(b.current) - Number(a.current) || Number(a.global) - Number(b.global) || a.key.localeCompare(b.key));
    const titleOfCommand = id => configById[id]?.title ?? runnersByCommandId[id]?.title ?? id;
    return { sections, configById, allCommands, titleOfCommand, runnerByKey, runnersByCommandId, runnerCommandOf,
      totals: countStatuses(sections.flatMap(section => section.rows)), projectCount: sections.filter(section => !section.global).length };
  }

  function countStatuses(rows) {
    const counts = { running: 0, failed: 0, external: 0, transitioning: 0 };
    for (const {status} of rows) {
      if (status === 'running') counts.running++;
      else if (status === 'external') counts.external++;
      else if (['failed', 'exited', 'stop-failed'].includes(status)) counts.failed++;
      else if (isActiveStatus(status)) counts.transitioning++;
    }
    return counts;
  }

  /** 项目分组 key 是否在折叠列表里（路径统一规范）。 */
  function isProjectCollapsed(collapsedProjects, projectPath) {
    if (!Array.isArray(collapsedProjects)) return false;
    var key = normalizeProjectPath(projectPath);
    if (key === "") return false;
    for (var i = 0; i < collapsedProjects.length; i += 1) {
      if (normalizeProjectPath(collapsedProjects[i]) === key) return true;
    }
    return false;
  }

  /** 切换某项目分组的折叠状态，返回新的折叠列表（纯函数，持久化用）。 */
  function toggleCollapsedProject(collapsedProjects, projectPath) {
    var key = normalizeProjectPath(projectPath);
    var list = Array.isArray(collapsedProjects) ? collapsedProjects.slice() : [];
    if (key === "") return list;
    for (var i = 0; i < list.length; i += 1) {
      if (normalizeProjectPath(list[i]) === key) {
        list.splice(i, 1);
        return list;
      }
    }
    list.push(key);
    return list;
  }

  // 项目色板：按项目路径自动分配（稳定哈希），可在「运行」面板覆盖；覆盖值持久化在 Host ui-state。
  const PROJECT_COLOR_PALETTE = [
    { id: "blue", accent: "#3b82f6", tint: "rgba(59,130,246,.18)" },
    { id: "cyan", accent: "#06b6d4", tint: "rgba(6,182,212,.18)" },
    { id: "teal", accent: "#14b8a6", tint: "rgba(20,184,166,.18)" },
    { id: "green", accent: "#22c55e", tint: "rgba(34,197,94,.16)" },
    { id: "lime", accent: "#84cc16", tint: "rgba(132,204,22,.16)" },
    { id: "amber", accent: "#f59e0b", tint: "rgba(245,158,11,.18)" },
    { id: "orange", accent: "#f97316", tint: "rgba(249,115,22,.18)" },
    { id: "rose", accent: "#f43f5e", tint: "rgba(244,63,94,.16)" },
    { id: "pink", accent: "#ec4899", tint: "rgba(236,72,153,.16)" },
    { id: "violet", accent: "#8b5cf6", tint: "rgba(139,92,246,.18)" },
    { id: "indigo", accent: "#6366f1", tint: "rgba(99,102,241,.18)" },
    { id: "slate", accent: "#64748b", tint: "rgba(100,116,139,.18)" }
  ];

  /** 稳定哈希：同一项目永远分配同一自动颜色。 */
  function projectColorHash(text) {
    var hash = 2166136261;
    for (var i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  /** 项目颜色：用户覆盖优先，否则按路径哈希从色板取。 */
  function projectColorOf(projectPath, projectColors) {
    var key = normalizeProjectPath(projectPath);
    if (projectColors !== null && projectColors !== undefined && typeof projectColors === "object"
      && typeof projectColors[key] === "string" && projectColors[key] !== "") {
      var overrideId = projectColors[key];
      for (var i = 0; i < PROJECT_COLOR_PALETTE.length; i += 1) {
        if (PROJECT_COLOR_PALETTE[i].id === overrideId) return PROJECT_COLOR_PALETTE[i];
      }
    }
    if (key === "") return PROJECT_COLOR_PALETTE[0];
    return PROJECT_COLOR_PALETTE[projectColorHash(key) % PROJECT_COLOR_PALETTE.length];
  }

  function projectColorPalette() {
    return PROJECT_COLOR_PALETTE;
  }

  function runnerStatusText(status) {
    if (status === "external") return "外部运行中";
    if (status === "queued") return "排队中";
    if (status === "starting") return "启动中";
    if (status === "running") return "运行中";
    if (status === "stopping") return "停止中";
    if (status === 'stop-failed') return '停止未确认';
    if (status === "stopped") return "已停止";
    if (status === "exited") return "已退出";
    if (status === "failed") return "启动失败";
    return "未运行";
  }

  /** 去掉 ANSI 转义（CSI 颜色/光标、OSC 标题/超链接），日志展示用。 */
  function stripAnsi(text) {
    var value = String(text === undefined || text === null ? "" : text);
    return value
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
      .replace(/\u001b[@-_]/g, "");
  }

  function pad2(value) {
    return (value < 10 ? "0" : "") + String(value);
  }

  /** 运行时长：0s / 1m 05s / 1h 02m。 */
  function formatUptime(ms) {
    var number = Number(ms);
    if (!Number.isFinite(number) || number < 0) return "—";
    var total = Math.floor(number / 1000);
    if (total >= 3600) return Math.floor(total / 3600) + "h " + pad2(Math.floor((total % 3600) / 60)) + "m";
    if (total >= 60) return Math.floor(total / 60) + "m " + pad2(total % 60) + "s";
    return total + "s";
  }

  /** 字节数：0 B / 512 B / 64.0 KB / 1.0 MB。 */
  function formatBytes(bytes) {
    var value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return "0 B";
    if (value < 1024) return Math.floor(value) + " B";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
    return (value / (1024 * 1024)).toFixed(1) + " MB";
  }

  /** 错误条里补充的结构化详情（端口冲突 / 依赖失败）。 */
  function errorDetailText(error) {
    if (error === null || error === undefined) return "";
    var details = error.details;
    if ((error.code === "port-conflict" || error.code === "port-mismatch")
      && details !== null && details !== undefined && Array.isArray(details.ports)) {
      var text = details.ports.map(function (item) {
        return "端口 " + String(item.port) + (item.occupant === undefined ? "" : " · " + occupantSummary(item.occupant));
      }).join("；");
      if (Array.isArray(details.actualPorts) && details.actualPorts.length > 0) {
        text += "；实际绑定：" + details.actualPorts.map(String).join("、");
      }
      return text;
    }
    if (error.code === "managed-port" && details !== null && details !== undefined && details.occupant !== undefined) {
      return "端口 " + String(details.port) + " 由托管命令占用：" + occupantSummary(details.occupant);
    }
    if (error.code === "port-changed" && details !== null && details !== undefined && details.occupant !== undefined) {
      return "端口 " + String(details.port) + " 已换成 " + occupantSummary(details.occupant);
    }
    if (error.code === "dependency-failed" && details !== null && details !== undefined && typeof details === "object") {
      return "依赖命令 " + String(details.commandId) + " 启动失败：" + String(details.message);
    }
    if (error.code === "ready-timeout" && details !== null && details !== undefined && typeof details === "object") {
      return "端口 " + String(details.port) + " 未在 " + String(details.timeoutMs) + "ms 内就绪";
    }
    if (details !== null && details !== undefined && typeof details === "object" && Object.keys(details).length > 0) {
      return JSON.stringify(details);
    }
    return "";
  }

  /** 占用者的简短描述：name（PID 1234）。 */
  function occupantSummary(occupant) {
    if (occupant === null || occupant === undefined) return "未知进程";
    var name = typeof occupant.name === "string" && occupant.name !== "" ? occupant.name : "进程";
    var suffix = typeof occupant.pid === "number" ? "（PID " + String(occupant.pid) + "）" : "";
    return name + suffix;
  }

  /** 父进程链：cmd.exe（123）← Code.exe（45，窗口：项目 - Visual Studio Code）；没有祖先时返回空串。 */
  function formatProcessChain(occupant) {
    if (occupant === null || occupant === undefined || !Array.isArray(occupant.ancestors)) return "";
    var parts = [];
    for (var i = 0; i < occupant.ancestors.length; i += 1) {
      var item = occupant.ancestors[i];
      if (item === null || item === undefined) continue;
      var name = typeof item.name === "string" && item.name !== "" ? item.name : "进程";
      var title = typeof item.windowTitle === "string" && item.windowTitle !== "" ? "，窗口：" + item.windowTitle : "";
      var pidText = typeof item.pid === "number" ? String(item.pid) : "?";
      parts.push(name + "（" + pidText + title + "）");
    }
    return parts.join(" ← ");
  }

  /** 子进程摘要：a.exe（12）、b.exe（34），最多 6 个；没有返回空串。 */
  function formatProcessChildren(occupant) {
    if (occupant === null || occupant === undefined || !Array.isArray(occupant.children)) return "";
    var parts = [];
    for (var i = 0; i < occupant.children.length && i < 6; i += 1) {
      var item = occupant.children[i];
      if (item === null || item === undefined) continue;
      var name = typeof item.name === "string" && item.name !== "" ? item.name : "进程";
      parts.push(name + (typeof item.pid === "number" ? "（" + String(item.pid) + "）" : ""));
    }
    if (occupant.children.length > 6) parts.push("…");
    return parts.join("、");
  }

  function createRowRenderer({ h, limobIcon, ResultAction, deletion, selection, actions, menu }) {
    const { pending: 待删除命令, busy: 正在删除, confirm: 确认删除命令, cancelRef: 删除确认按钮 } = deletion;
    const { selected, target: 定位目标, select: setSelected } = selection;
    const { isRowPending, runAction } = actions;
    return function renderRow(row) {
      var command = row.command;
      var projectPath = row.projectPath;
      const { runner: current, external, status } = row;

      var hasRunner = current != null;
      /** 已接管的外部实例：托管状态，但进程不是插件启动的（日志不能回放）。 */
      var adoptedExternal = hasRunner && current.external === true;

      var disabled = command.enabled === false;
      var 显示删除确认 = 待删除命令 !== null && 待删除命令.id === command.id
        && 待删除命令.菜单项目路径 === (projectPath === undefined ? "" : projectPath);
      var rowBusy = isRowPending(projectPath, command.id) || 显示删除确认;
      var 菜单目标 = row.runnerOnly === true ? undefined : {
        kind: "dsh-runner.command", value: { commandId: command.id, projectPath: projectPath === undefined ? "" : projectPath }
      };
      var canAct = projectPath !== undefined && projectPath !== null && projectPath !== "";
      var declaredPorts = Array.isArray(command.ports) ? command.ports : [];
      var actualPorts = current !== null && current !== undefined && Array.isArray(current.actualPorts)
        ? current.actualPorts
        : [];
      var extraPorts = actualPorts.filter(function (port) {
        return declaredPorts.indexOf(port) === -1;
      });
      var missingPorts = actualPorts.length > 0
        ? declaredPorts.filter(function (port) {
            return actualPorts.indexOf(port) === -1;
          })
        : [];
      var rowKey = compositeKey(projectPath === undefined ? "" : projectPath, command.id);
      var meta = [];
      if (current !== null && current !== undefined && current.status === "running" && typeof current.startedAt === "number") {
        meta.push(h("span", { key: "uptime", className: "dshRunnerStatusText" }, "运行 " + formatUptime(Date.now() - current.startedAt)));
      }
      if (current !== null && current !== undefined && (current.status === "exited" || current.status === "failed")
        && typeof current.exitCode === "number") {
        meta.push(h("span", { key: "exit", className: "dshRunnerStatusText" }, "退出码 " + current.exitCode));
      }
      if (!hasRunner && external !== undefined) {
        var externalOccupant = external.occupant;
        var externalText = "外部进程"
          + (externalOccupant !== undefined && typeof externalOccupant.pid === "number" ? " PID " + externalOccupant.pid : "")
          + (externalOccupant !== undefined && externalOccupant.related === true ? " · 疑似同项目旧实例" : "");
        meta.push(h("span", {
          key: "external",
          className: "dshRunnerStatusText",
          "data-status": "external",
          title: externalOccupant !== undefined && typeof externalOccupant.commandLine === "string" ? externalOccupant.commandLine : ""
        }, externalText));
        if (externalOccupant !== undefined && typeof externalOccupant.windowTitle === "string" && externalOccupant.windowTitle !== "") {
          meta.push(h("span", { key: "external-window", className: "dshRunnerStatusText", title: externalOccupant.windowTitle }, "窗口：" + externalOccupant.windowTitle));
        }
      }
      if (adoptedExternal && typeof current.pid === "number") {
        meta.push(h("span", {
          key: "adopted-pid",
          className: "dshRunnerStatusText",
          title: "这个进程是插件外部启动的，插件只接管了它的归属（可按 PID 停止/重启）"
        }, "外部 PID " + String(current.pid)));
      }
      var rowActions = rowActionsFor({
        status: status,
        hasRunner: hasRunner,
        external: external !== undefined,
        canAct: canAct,
        disabled: disabled,
        runnerOnly: row.runnerOnly === true
      });
      function rowButton(action, iconName, iconSize, label, title, handler) {
        return h("button", {
          type: "button",
          className: action === 'restart' ? 'dshLimobIconBtn' : 'dshRunnerMiniBtn',
          "data-action": action,
          title: title,
          "aria-label": label + "：" + String(command.title),
          disabled: 正在删除 || rowBusy,
          onClick: function (event) {
            event.stopPropagation();
            handler();
          }
        }, limobIcon(iconName, iconSize), action !== 'restart' && h('span', null, label));
      }
      // 每行只保留「一个带文字的主操作 + 至多一个图标次要操作」，避免三连按钮的噪音。
      var primaryAction = null;
      if (rowActions.adopt) {
        primaryAction = rowButton("adopt", "play", 12, "接管", "选择要纳入管理的进程，不结束它", function () {
          actions.chooseInstance(command.id, projectPath);
        });
      } else if (rowActions.start) {
        primaryAction = rowButton("start", "play", 12, "启动", "启动命令", function () {
          runAction("start", command.id, projectPath);
        });
      } else if (rowActions.stop) {
        primaryAction = rowButton("stop", "stop", 10, status === 'stop-failed' ? '重试停止' : '停止', "停止命令", function () {
          runAction("stop", command.id, projectPath);
        });
      }
      var secondaryAction = rowActions.restart
        ? rowButton("restart", "restart", 13, "重启", "先停止再重新启动", function () {
            runAction("restart", command.id, projectPath);
          })
        : null;
      return h("div", {
        key: rowKey,
        className: "dshRunnerRow",
        ...menu.trigger(菜单目标),
        ref: function (元素) {
          if (元素 === null || 定位目标 === null || selected === null) return;
          if (selected.commandId !== 定位目标.commandId
            || normalizeProjectPath(selected.projectPath) !== normalizeProjectPath(定位目标.projectPath)) return;
          if (command.id !== 定位目标.commandId
            || normalizeProjectPath(projectPath) !== normalizeProjectPath(定位目标.projectPath)) return;
          var 分组标题 = 元素.closest(".dshRunnerSection").querySelector(".dshRunnerSectionHead");
          元素.style.scrollMarginTop = 分组标题.getBoundingClientRect().height + "px";
          元素.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          元素.focus({ preventScroll: true });
          selection.consume(定位目标);
        },
        "data-command-id": command.id,
        "data-project-path": projectPath === undefined ? "" : projectPath,
        "data-status": status,
        "data-selected": selected !== null && selected !== undefined
          && selected.commandId === command.id
          && normalizeProjectPath(selected.projectPath) === normalizeProjectPath(projectPath) ? "true" : "false",
        "data-disabled": disabled ? "true" : "false",
        onClick: function () {
          if (canAct) setSelected({ projectPath: projectPath, commandId: command.id });
        }
      },
        h("div", { className: "dshRunnerRowMain" },
          h("div", {
            className: "dshRunnerRowTitle",
            title: String(command.title)
              + (typeof command.command === "string" && command.command !== "" ? "\n运行命令：" + command.command : "")
          },
            h("span", { className: "dshRunnerDot", "data-status": status, "aria-hidden": "true" }),
            h("span", { className: "dshRunnerRowTitleText" }, String(command.title)),
            command.scope === "global" ? h("span", { className: "dshLimobTag" }, "全局") : null,
            disabled ? h("span", { className: "dshLimobTag" }, "已停用") : null,
            adoptedExternal
              ? h("span", {
                  className: "dshRunnerTagExternal",
                  title: "该实例不是本插件启动的，已纳入托管：可以停止/重启，但无法回放它的输出"
                }, "外部接管")
              : null),
          h("div", { className: "dshRunnerRowMetaLine" },
            h("span", { className: "dshRunnerRowStatus", "data-status": status }, runnerStatusText(status)),
            declaredPorts.length + extraPorts.length + missingPorts.length + meta.length === 0 ? null : h("div", { className: "dshRunnerRowMeta" },
              declaredPorts.map(function (port) {
                return h("span", { key: "declared-" + String(port), className: "dshRunnerPort", title: "声明端口 " + String(port) }, ":" + String(port));
              }),
              extraPorts.map(function (port) {
                return h("span", {
                  key: "actual-" + String(port),
                  className: "dshRunnerPort dshRunnerPortWarn",
                  title: "实际监听端口（未在声明 ports 中）"
                }, "实际 :" + String(port));
              }),
              missingPorts.map(function (port) {
                return h("span", {
                  key: "missing-" + String(port),
                  className: "dshRunnerPort dshRunnerPortWarn",
                  title: "声明端口当前未被本命令的进程监听"
                }, "未绑定 :" + String(port));
              }),
              meta)),
          !显示删除确认 ? null : h("div", {
            className: "dshRunnerDeleteConfirm",
            role: "group",
            "aria-label": "确认删除 " + command.title,
            onClick: function (事件) { 事件.stopPropagation(); },
            onKeyDown: function (事件) {
              if (事件.key === "Escape" && deletion.cancel()) {
                事件.stopPropagation();
                事件.currentTarget.closest(".dshRunnerRow").focus();
              }
            }
          },
            h("span", null, "删除「" + command.title + "」的命令配置？不会删除项目文件。"
              + (command.scope === "global" ? "这是全局命令，所有项目均会移除。" : "")
              + (external !== undefined ? "不会结束正在运行的外部进程。" : "")
              + (deletion.hasDependents(command.id)
                ? "其他命令对它的依赖也会移除。" : "")),
            h("button", {
              type: "button", className: "dshLimobCfgBtn dshLimobCfgBtnDanger",
              "data-action": "confirm-delete",
              disabled: 正在删除, onClick: 确认删除命令
            }, 正在删除 ? "删除中…" : "确认删除"),
            h("button", {
              type: "button", className: "dshLimobCfgBtn",
              "data-action": "cancel-delete", ref: 删除确认按钮, disabled: 正在删除,
              onClick: function (事件) {
                if (deletion.cancel()) 事件.currentTarget.closest(".dshRunnerRow").focus();
              }
            }, "取消"))),
        h("div", { className: "dshRunnerRowActions" },
          h(ResultAction, { command: command, projectPath: projectPath, status: status }),
          primaryAction,
          secondaryAction,
          菜单目标 === undefined ? null : menu.button({
            target: 菜单目标, label: "更多操作：" + command.title, size: "sm"
          })));
    };
  }

  function createGroupRenderer({ h, limobIcon, uiState, workspaceOptions, toggleSection, colorPicker, setColorPicker, 正在删除, flow, runGroup, setProjectColor, renderRow }) {
    return function renderSection(section) {
      const { rows, counts: { running: runningCount, failed: failedCount, external: externalCount } } = section;

      var collapsed = section.global === true
        ? uiState.collapsedGlobal === true
        : isProjectCollapsed(uiState.collapsedProjects, section.projectPath);
      var sectionTitle = section.global === true
        ? "全局命令"
        : projectTitleOf(section.projectPath, workspaceOptions);
      const isCurrent = section.current;
      function batchButton(action, ids, label, icon) {
        const title = `${label} ${ids.length} 项`;
        const names = section.commands.filter(command => ids.includes(command.id)).map(command => command.title);
        return h('button', { type: 'button', className: 'dshRunnerMiniBtn',
          'data-action': icon === 'play' ? 'start-all' : 'stop-all',
          title: `${title}：${names.join('、') || '无目标'}${icon === 'play' ? '（含自动启动依赖）' : '（不含外部接管）'}`,
          'aria-label': sectionTitle + '：' + title, disabled: 正在删除 || flow !== null || !ids.length,
          onClick: () => runGroup(action, section.projectPath, ids) }, limobIcon(icon, 12), title);
      }
      var sectionColor = projectColorOf(section.projectPath, uiState !== null && uiState !== undefined ? uiState.projectColors : undefined);
      return h("div", {
        key: section.key,
        className: "dshRunnerSection",
        "data-project-path": section.global === true ? "" : section.projectPath,
        "data-current": isCurrent ? "true" : "false",
        "data-collapsed": collapsed ? "true" : "false",
        style: { "--drr-group": sectionColor.accent }
      },
        h("div", { className: "dshRunnerSectionHead" },
          h("button", {
            type: "button",
            className: "dshRunnerSectionToggle",
            "data-action": "toggle-section",
            "aria-expanded": collapsed ? "false" : "true",
            "aria-label": (collapsed ? "展开 " : "折叠 ") + sectionTitle,
            title: collapsed ? "展开该工作区" : "折叠该工作区",
            onClick: function () { toggleSection(section); }
          }, limobIcon("chevron", 14)),
          h("div", { className: "dshRunnerSectionInfo" },
            h("div", { className: "dshRunnerSectionTitleLine" },
              h("span", { className: "dshRunnerSectionTitle", title: section.projectPath === undefined ? "" : section.projectPath }, sectionTitle),
              isCurrent ? h("span", { className: "dshLimobTag", "data-current": "true", title: "当前会话所在项目" }, "当前") : null,
              h("span", {
                className: "dshRunnerSectionCount",
                "data-tone": runningCount > 0 ? "active" : "idle",
                title: String(runningCount) + " 个运行中 / 共 " + String(rows.length) + " 条命令"
              }, String(runningCount) + " / " + String(rows.length)),
              section.counts.transitioning > 0 && h('span', {className:'dshRunnerSectionIssue'}, `${section.counts.transitioning} 处理中`),
              externalCount > 0 ? h("span", { className: "dshRunnerSectionIssue", title: "有端口被插件之外的进程占用" }, "外部 " + String(externalCount)) : null,
              failedCount > 0 ? h("span", { className: "dshRunnerSectionIssue", title: "有命令启动失败或已退出" }, "异常 " + String(failedCount)) : null),
            h("span", { className: "dshRunnerSectionPath", title: section.projectPath === undefined ? "" : section.projectPath },
              section.projectPath === undefined ? "未选择项目会话" : section.projectPath)),
          section.global === true ? null : h("div", { className: "dshRunnerSectionActions" },
            h("button", {
              type: "button",
              className: "dshLimobIconBtn",
              "data-action": "project-color",
              "aria-label": "设置 " + sectionTitle + " 的项目颜色",
              "aria-expanded": colorPicker === section.key,
              title: "设置分组底色",
              onClick: function () { setColorPicker(colorPicker === section.key ? null : section.key); }
            }, limobIcon("sliders", 14)),
            batchButton('startAll', section.startIds, '启动', 'play'),
            batchButton('stopAll', section.stopIds, '停止', 'stop'))),
        section.global === true || colorPicker !== section.key ? null : h("div", { className: "dshRunnerColorRow" },
          h("span", { className: "dshRunnerColorLabel" }, "项目颜色"),
          projectColorPalette().map(function (color) {
            return h("button", {
              key: color.id,
              type: "button",
              className: "dshRunnerColorChip",
              "data-color": color.id,
              title: color.id,
              "aria-label": "使用 " + color.id + " 色",
              style: { background: color.accent, color: color.accent },
              onClick: function () { setProjectColor(section.projectPath, color.id); }
            });
          }),
          h("button", {
            type: "button",
            className: "dshRunnerColorAuto",
            title: "恢复按项目路径自动配色",
            onClick: function () { setProjectColor(section.projectPath, null); }
          }, "自动")),
        collapsed
          ? null
          : (rows.length === 0
            ? h("div", { className: "dshRunnerSectionEmpty" },
                section.global === true ? "进入项目会话后可启动全局命令。" : "该项目暂无命令。")
            : rows.map(renderRow)));
    };
  }

  function renderLogViewer({ h, limobIcon, selected, configById, runnersByCommandId, runnerCommandOf, logState, runnerByKey, diagnose, logRef, handleLogScroll, isRowPending, releaseAdopted, copied, copyLog, flow, clearLog }) {
    var selectedCommand = selected === null || selected === undefined
      ? undefined
      : (configById[selected.commandId] !== undefined
        ? configById[selected.commandId]
        : (runnersByCommandId[selected.commandId] !== undefined ? runnerCommandOf(runnersByCommandId[selected.commandId]) : undefined));
    var selectedTitle = selected === null || selected === undefined
      ? ""
      : (selectedCommand !== undefined && typeof selectedCommand.title === "string" ? selectedCommand.title : String(selected.commandId));
    var selectedProjectPath = selected !== null && selected !== undefined && typeof selected.projectPath === "string" ? selected.projectPath : "";
    var logText = logState !== null && logState !== undefined && typeof logState.text === "string" ? stripAnsi(logState.text) : "";
    var logBytes = logState !== null && logState !== undefined && typeof logState.bytes === "number" ? logState.bytes : 0;
    var logTruncated = logState !== null && logState !== undefined && logState.truncated === true;
    // 「还没读到」和「读到了但是空」是两件事：前者说读取中，后者才说暂无日志
    var logPending = selected !== null && selected !== undefined && (logState === null || logState === undefined);
    var logMeta = formatBytes(logBytes) + (logTruncated ? " · 仅显示末尾 " + formatBytes(LOG_MAX_BYTES) : "");
    // 选中的命令是「外部接管」实例时，日志区必须说清楚：这段内容不是它的实时输出。
    const {runner: selectedRunner, status: selectedStatus} = selected
      ? instanceState(runnerByKey[compositeKey(selectedProjectPath, selected.commandId)], diagnose, selected.commandId, selectedProjectPath)
      : {status: 'idle'};
    var selectedAdoptedExternal = selectedRunner !== undefined && selectedRunner.external === true;
    var selectedAdoptedPid = selectedAdoptedExternal && typeof selectedRunner.pid === "number" ? selectedRunner.pid : null;

    var logBody;
    if (selected === null || selected === undefined) {
      logBody = h("div", { className: "dshRunnerLogEmpty" },
        h("div", { className: "dshRunnerEmptyIcon" }, limobIcon("terminal", 19)),
        h("div", { className: "dshRunnerEmptyTitle" }, "选择一条命令查看日志"),
        h("div", { className: "dshRunnerEmptyHint" }, "点左侧任意命令行，这里会显示它的实时输出。"));
    } else if (logPending) {
      logBody = h("div", { className: "dshRunnerLogEmpty" },
        h("div", { className: "dshRunnerLoadingLine", style: { width: "140px" } }),
        h("div", { className: "dshRunnerEmptyHint" }, "正在读取日志…"));
    } else if (logText === "") {
      logBody = h("div", { className: "dshRunnerLogEmpty" },
        h("div", { className: "dshRunnerEmptyIcon" }, limobIcon("terminal", 19)),
        h("div", { className: "dshRunnerEmptyTitle" }, "还没有日志输出"),
        h("div", { className: "dshRunnerEmptyHint" }, "服务启动后打印的内容会实时出现在这里。"));
    } else {
      logBody = h("pre", {
        className: "dshRunnerPre",
        "data-dsh-runner-log": "1",
        ref: logRef,
        onScroll: handleLogScroll
      }, logText);
    }

    var logPane = h("div", { className: "dshRunnerLogPane" },
      h("div", { className: "dshRunnerLogHead" },
        h("span", { className: "dshRunnerLogTitle", title: selectedProjectPath === "" ? selectedTitle : selectedProjectPath },
          selected === null || selected === undefined ? null : h("span", { className: "dshRunnerDot", "data-status": selectedStatus }),
          h("span", null, selectedTitle === "" ? "日志" : selectedTitle)),
        selected === null || selected === undefined ? null : h("span", { className: "dshRunnerState", "data-status": selectedStatus }, runnerStatusText(selectedStatus)),
        selectedProjectPath === "" ? null : h("span", { className: "dshRunnerLogMeta", "data-path": "true", title: selectedProjectPath }, selectedProjectPath),
        selected === null || selected === undefined ? null : h("span", { className: "dshRunnerLogMeta" }, logMeta),
        h("div", { className: "dshRunnerLogTools" },
          selectedAdoptedExternal ? h("button", {
            type: "button",
            className: "dshRunnerMiniBtn",
            "data-action": "release-takeover",
            disabled: selected === null || selected === undefined || isRowPending(selectedProjectPath, selected.commandId),
            title: "不结束进程，只把这条命令移出托管；之后它重新显示为「外部运行中」",
            onClick: function () { releaseAdopted(selectedProjectPath, selected.commandId); }
          }, "取消接管") : null,
          h("button", {
            type: "button",
            className: "dshLimobIconBtn",
            title: copied ? "已复制到剪贴板" : "复制日志",
            "aria-label": "复制日志",
            disabled: logText === "" || copied,
            onClick: copyLog
          }, limobIcon(copied ? "check" : "copy", 14)),
          h("button", {
            type: "button",
            className: "dshLimobIconBtn",
            title: "清空这条命令的日志文件",
            "aria-label": "清空日志",
            disabled: selected === null || selected === undefined || flow !== null,
            onClick: clearLog
          }, limobIcon("trash", 14))),
        selectedAdoptedExternal ? h("div", { className: "dshRunnerLogNote", "data-external-log": "1" },
          limobIcon("alert", 13),
          h("span", null,
            "外部接管实例" + (selectedAdoptedPid === null ? "" : "（PID " + String(selectedAdoptedPid) + "）")
              + "：它不是插件启动的，输出无法回放，下面只是此前托管运行留下的日志。点「重启」改由插件启动后即可看实时日志。")) : null),
      logBody);
    return logPane;
  }

  function showRunnerDialog(dialog) {
    if (dialog && !dialog.open) dialog.showModal();
  }

  function renderConflictDialog({ h, conflict, conflictBusy, setConflict, titleOfCommand, resolveConflict, conflictError }) {
    function renderConflictEntry(item, index) {
      var occupant = item !== null && item !== undefined && item.occupant !== null && item.occupant !== undefined
        ? item.occupant
        : undefined;
      var windowTitle = occupant !== undefined && typeof occupant.windowTitle === "string" ? occupant.windowTitle : "";
      var commandLine = occupant !== undefined && typeof occupant.commandLine === "string" ? occupant.commandLine : "";
      var chain = formatProcessChain(occupant);
      var children = formatProcessChildren(occupant);
      var managed = occupant !== undefined && occupant.managed === true;
      return h("div", { key: "conflict-" + String(index), className: "dshRunnerConflictEntry", "data-port": item.port },
        h("div", { className: "dshRunnerConflictHead" },
          h("span", { className: "dshRunnerConflictPort" }, "端口 " + String(item.port)),
          h("span", null, occupantSummary(occupant)),
          h("span", { className: "dshRunnerConflictTag" }, managed ? "本插件托管" : "外部进程"),
          occupant !== undefined && occupant.related === true
            ? h("span", { className: "dshRunnerConflictTag" }, "疑似同项目旧实例")
            : null,
          windowTitle !== "" ? h("span", { className: "dshRunnerConflictTag", title: windowTitle }, "窗口：" + windowTitle) : null),
        managed && occupant !== undefined
          ? h("div", { className: "dshRunnerConflictMeta" },
              "该端口由已托管命令「" + occupant.runnerTitle + "」占用，请先在对应项目中停止它。")
          : null,
        commandLine !== "" ? h("div", { className: "dshRunnerConflictCode", title: commandLine }, commandLine) : null,
        chain !== "" ? h("div", { className: "dshRunnerConflictMeta" }, "父进程链：" + chain) : null,
        children !== "" ? h("div", { className: "dshRunnerConflictMeta" }, "子进程：" + children) : null);
    }

    var choosing = conflict?.kind === "adopt";
    var target = conflict && !choosing ? confirmedOccupant(conflict.ports) : null;
    var conflictDialog = !conflict ? null : h("dialog", {
      className: "dshRunnerDialog", "data-dsh-runner-conflict": "1",
      ref: showRunnerDialog, "aria-labelledby": "dsh-runner-conflict-heading",
      onCancel: function (event) { if (conflictBusy) event.preventDefault(); },
      onClose: function () { setConflict(null); }
    },
      h("h1", { className: "dshRunnerDialogHead", id: "dsh-runner-conflict-heading" },
        choosing ? "选择要接管的进程" : "端口未就绪"),
      h("div", { className: "dshRunnerDialogSub" }, titleOfCommand(conflict.commandId), " · ", conflict.projectPath),
      choosing ? h("div", { className: "dshRunnerDialogSub" }, "只接管所选进程，不结束它。需要实时日志时，请在接管后重启。")
        : h("div", { className: "dshRunnerDialogSub" },
            conflict.actualPorts.length ? "实际监听：" + conflict.actualPorts.join("、") + "。" : "",
            target ? "确认后将结束下方外部进程并重新启动本命令。" : "请先释放端口或修改配置，再重试启动。"),
      choosing ? conflict.candidates.map(function (candidate) {
        var valid = Number.isFinite(Date.parse(candidate.startedAt));
        return h("div", { key: candidate.pid, className: "dshRunnerConflictEntry" },
          h("div", { className: "dshRunnerConflictHead" }, candidate.name, " · PID ", candidate.pid,
            h("button", { type: "button", className: "dshLimobCfgBtn", disabled: conflictBusy || !valid,
              onClick: function () { resolveConflict(candidate); } }, valid ? "接管 PID " + candidate.pid : "无法验证创建时间")),
          h("div", { className: "dshRunnerConflictCode" }, candidate.commandLine || candidate.executablePath));
      }) : conflict.ports.map(renderConflictEntry),
      conflictError && h("div", { className: "dshRunnerDialogError", role: "alert" }, messageOf(conflictError)),
      h("div", { className: "dshRunnerDialogActions" },
        h("form", { method: "dialog" }, h("button", { type: "submit", autoFocus: true, className: "dshLimobCfgBtn",
          "data-action": "cancel-conflict", disabled: conflictBusy }, "取消")),
        !choosing && h("button", { type: "button", disabled: conflictBusy,
          className: target ? "dshLimobCfgBtn dshLimobCfgBtnDangerSolid" : "dshLimobCfgBtn",
          "data-action": target ? "kill-and-start" : "retry-start",
          onClick: function () { resolveConflict(target); }
        }, conflictBusy ? "处理中…" : target ? "结束 PID " + target.pid + " 并启动" : "重试启动")));
    return conflictDialog;
  }

  function createRunnerPage({ react, navigation, contextMenus, useConfig, preferences, logs, rpc, mutate, loadConfig, runnerStore, copyTextToClipboard, h, limobIcon, ResultAction, ConfigEditor }) {
    function RunnerPage(props) {
      const [定位目标, 设置定位目标] = react.useState(navigation.pending);
      react.useEffect(() => navigation.subscribe(设置定位目标), []);

      var 菜单绑定 = props.useContextMenu();
      var 删除确认状态 = react.useState(null);
      var 待删除命令 = 删除确认状态[0];
      var 设置待删除命令 = 删除确认状态[1];
      var 删除忙状态 = react.useState(false);
      var 正在删除 = 删除忙状态[0];
      var 设置正在删除 = 删除忙状态[1];
      var 删除锁 = react.useRef(false);
      var 菜单上下文 = react.useRef(null);
      var 删除确认按钮 = react.useRef(null);
      react.useEffect(function () {
        return contextMenus.register({
          id: "dsh-runner.command.delete",
          target: "dsh-runner.command",
          order: 10,
          resolve: function (目标) {
            var 当前 = 菜单上下文.current;
            var 命令 = commandsOf(当前.config).find(function (项) { return 项.id === 目标.commandId; });
            if (命令 === undefined) return [];
            var 运行中 = 当前.runners.some(function (项) { return 项.commandId === 命令.id && isActiveStatus(项.status); });
            return [{
              id: "delete",
              label: 运行中 ? "删除命令（请先停止）" : "删除命令",
              danger: true,
              disabled: 运行中 || 当前.正在删除 || 当前.flow !== null || Object.keys(当前.pending).length > 0,
              run: function () { 设置待删除命令(Object.assign({}, 命令, { 菜单项目路径: 目标.projectPath })); }
            }];
          }
        });
      }, []);
      react.useEffect(function () {
        if (待删除命令 !== null && 删除确认按钮.current !== null) 删除确认按钮.current.focus();
      }, [待删除命令]);
      var active = useActiveSession(props);
      var config = useConfig();
      var currentProjectPath = active !== null && active !== undefined
        && typeof active.projectPath === "string" && active.projectPath !== ""
        ? active.projectPath
        : undefined;
      var workspaceOptions = workspaceOptionsFrom(props !== undefined ? props.useWorkspaces : undefined);

      var runnersPair = react.useState([]);
      var runners = runnersPair[0].filter(function (项) {
        return isActiveStatus(项.status) || commandsOf(config).some(function (命令) { return 命令.id === 项.commandId; });
      });
      var setRunners = runnersPair[1];
      var diagnosePair = react.useState([]);
      var diagnose = diagnosePair[0];
      var setDiagnose = diagnosePair[1];
      // 首帧就用缓存里的「上次那条日志」：选中项和日志尾巴都同步取，
      // 这样切回面板时既不会先闪「请选择命令」，也不会先闪「暂无日志」。
      var restoredSelection = preferences.current !== null && preferences.current.lastSelected !== null
        && preferences.current.lastSelected !== undefined
        ? { projectPath: preferences.current.lastSelected.projectPath, commandId: preferences.current.lastSelected.commandId }
        : null;
      const restoredTail = restoredSelection ? logs.peek(restoredSelection) : undefined;

      var selectedPair = react.useState(restoredSelection);
      var selected = selectedPair[0];
      var setSelected = selectedPair[1];
      var logPair = react.useState(restoredTail === undefined ? null : restoredTail);
      var logState = logPair[0];
      var setLogState = logPair[1];
      var errorPair = react.useState(null);
      var error = errorPair[0];
      var setError = errorPair[1];
      // 并发模型（0.25.0）：
      //   pending  —— 按命令（projectPath+commandId）记「这一行正在请求中」，只禁用这一行；
      //   flow     —— 面板级长流程（刷新 / 本组启动 / 本组停止 / 清空日志），只禁用面板级按钮。
      // 旧的单一 busy 会把所有行一起锁死，点「运行后端」时前端/官网都点不动。
      var pendingPair = react.useState({});
      var pending = pendingPair[0];
      var setPending = pendingPair[1];
      var flowPair = react.useState(null);
      var flow = flowPair[0];
      var setFlow = flowPair[1];
      菜单上下文.current = { config: config, runners: runners, pending: pending, flow: flow, 正在删除: 正在删除 };

      async function 确认删除命令() {
        if (待删除命令 === null || 删除锁.current) return;
        var 命令 = 待删除命令;
        删除锁.current = true;
        设置正在删除(true);
        setError(null);
        try {
          var 状态 = await rpc("project/status", {});
          if (状态.runners.some(function (项) { return 项.commandId === 命令.id && isActiveStatus(项.status); })) {
            throw new Error("「" + 命令.title + "」仍在运行，请先停止所有实例再删除。");
          }
          await mutate("config/delete", { id: 命令.id });
          设置待删除命令(null);
          logs.forget(命令.id);

          setRunners(状态.runners);
          if (selected !== null && selected.commandId === 命令.id) {
            setSelected(function (当前选择) { return 当前选择 !== null && 当前选择.commandId === 命令.id ? null : 当前选择; });
            setLogState(null);
          }
          var 上次选择 = uiStateRef.current.lastSelected;
          if (上次选择 !== null && 上次选择 !== undefined && 上次选择.commandId === 命令.id) {
            applyUiState(Object.assign({}, uiStateRef.current, { lastSelected: null }));
            try {
              await rpc("ui/update", { lastSelected: null });
            } catch (偏好错误) {
              setError(new Error("命令已删除，但上次查看记录保存失败：" + messageOf(偏好错误)));
            }
          }
          contextMenus.notify("已删除命令「" + 命令.title + "」", true);
        } catch (删除错误) {
          setError(删除错误);
        } finally {
          删除锁.current = false;
          设置正在删除(false);
        }
      }

      var conflictPair = react.useState(null);
      var conflict = conflictPair[0];
      var setConflict = conflictPair[1];
      var conflictBusyPair = react.useState(false);
      var conflictBusy = conflictBusyPair[0];
      var setConflictBusy = conflictBusyPair[1];
      var conflictErrorPair = react.useState(null);
      var conflictError = conflictErrorPair[0];
      var setConflictError = conflictErrorPair[1];
      var editorPair = react.useState(false);
      var editorOpen = editorPair[0];
      var setEditorOpen = editorPair[1];
      var copiedPair = react.useState(false);
      var copied = copiedPair[0];
      var setCopied = copiedPair[1];
      var colorPickerPair = react.useState(null);
      var colorPicker = colorPickerPair[0];
      var setColorPicker = colorPickerPair[1];
      var uiStatePair = react.useState(preferences.current);
      var uiState = uiStatePair[0];
      var setUiState = uiStatePair[1];
      var uiLoadedPair = react.useState(preferences.current !== null);
      var uiLoaded = uiLoadedPair[0];
      var setUiLoaded = uiLoadedPair[1];
      var configReadyPair = react.useState(config !== null);
      var configReady = configReadyPair[0];
      var setConfigReady = configReadyPair[1];
      var uiStateRef = react.useRef(preferences.current !== null ? preferences.current : { collapsedProjects: [], collapsedGlobal: false, projectColors: {}, lastSelected: null });
      var uiSeqRef = react.useRef(0);
      function applyUiState(next) {
        var snapshot = preferences.save(next);
        uiStateRef.current = snapshot;
        setUiState(snapshot);
      }
      var logRef = react.useRef(null);
      var stickRef = react.useRef(true);

      // 日志自动滚到底部：只有用户停留在底部时才跟随，上滚后不强制。
      react.useEffect(function () {
        var pre = logRef.current;
        if (pre === null || pre === undefined) return;
        if (stickRef.current !== true) return;
        pre.scrollTop = pre.scrollHeight;
      }, [logState]);

      // 读配置 + 面板 UI 偏好（折叠状态由 Host 持久化，跨会话/重启保留）。
      react.useEffect(function () {
        var alive = true;
        var 加载时序 = uiSeqRef.current;
        loadConfig().then(function () {
          if (alive) setConfigReady(true);
        }, function (loadError) {
          if (alive) {
            setConfigReady(true);
            setError(loadError);
          }
        });
        if (preferences.current !== null) {
          // 已有缓存：首帧就按记忆状态渲染；后台再校准一次（多客户端/其他窗口改过）。
          applyUiState(preferences.current);
          setUiLoaded(true);
          preferences.refresh().then(function (snapshot) {
            if (alive && uiSeqRef.current === 加载时序) applyUiState(snapshot);
          }, function () {
            // 后台校准失败不打断已展示的缓存；用户下次切换折叠时会重新持久化。
          });
        } else {
          preferences.refresh().then(function (snapshot) {
            if (!alive) return;
            applyUiState(snapshot);
            setUiLoaded(true);
          }, function (uiError) {
            if (!alive) return;
            setUiLoaded(true);
            setError(uiError);
          });
        }
        return function () {
          alive = false;
        };
      }, []);

      // 上次查看的日志（切走再回来、或重开 Host 都恢复到同一条命令）。
      // 恢复只在「当前没有选择」时做一次；记忆只在「真的换了命令」时写 Host，
      // 所以恢复动作本身不会产生写回，也不会把用户刚点的选择覆盖掉。
      react.useEffect(function () {
        if (!uiLoaded || !configReady) return;
        if (selected !== null && selected !== undefined) return;
        var last = uiStateRef.current.lastSelected;
        if (last === null || last === undefined) return;
        var allCommands = commandsOf(config);
        for (var index = 0; index < allCommands.length; index += 1) {
          if (allCommands[index].id === last.commandId) {
            setSelected({ projectPath: last.projectPath, commandId: last.commandId });
            return;
          }
        }
        // 命令已被删除：这条记忆失效，保持「未选择」；下次选择会覆盖它。
      }, [uiLoaded, configReady, config, selected]);

      react.useEffect(function () {
        if (!uiLoaded) return;
        if (selected === null || selected === undefined) return;
        var previous = uiStateRef.current;
        var pair = {
          projectPath: normalizeProjectPath(selected.projectPath === undefined || selected.projectPath === null ? "" : selected.projectPath),
          commandId: selected.commandId
        };
        var last = previous.lastSelected;
        if (last !== null && last !== undefined
          && last.commandId === pair.commandId
          && normalizeProjectPath(last.projectPath) === pair.projectPath) return;
        applyUiState({
          collapsedProjects: previous.collapsedProjects,
          collapsedGlobal: previous.collapsedGlobal,
          projectColors: previous.projectColors,
          lastSelected: pair
        });
        var 选择时序 = uiSeqRef.current;
        rpc("ui/update", { lastSelected: pair }).then(function (value) {
          var saved = value !== null && value !== undefined ? value.uiState : undefined;
          if (saved !== null && saved !== undefined && uiSeqRef.current === 选择时序) applyUiState(saved);
        }, function () {
          // 偏好写失败不影响日志查看：下一次选择会重试。
        });
      }, [selected, uiLoaded]);

      react.useEffect(() => runnerStore.subscribe(setRunners, setDiagnose, setError), []);

      // 运行期失败是「状态」而不是异常：Host 把它落在 runner.error 上，这里按类型呈现。
      // 端口类（port-conflict / port-mismatch）直接打开原来的端口冲突对话框，其它进错误条；
      // 用 code+message 做签名去重，同一个错误不会每 2s 弹一次。
      var surfacedErrorsRef = react.useRef({});
      react.useEffect(function () {
        var seen = {};
        var conflictToShow = null;
        var firstFailure = null;
        for (var runnerIndex = 0; runnerIndex < runners.length; runnerIndex += 1) {
          var runner = runners[runnerIndex];
          if (runner === null || runner === undefined || typeof runner.commandId !== "string") continue;
          var failure = runner.error === null || runner.error === undefined ? null : runner.error;
          if (failure === null) continue;
          var runnerKey = compositeKey(runner.projectPath === undefined ? "" : runner.projectPath, runner.commandId);
          var signature = String(failure.code) + "|" + String(failure.message);
          seen[runnerKey] = signature;
          if (surfacedErrorsRef.current[runnerKey] === signature) continue;
          var details = failure.details === null || failure.details === undefined ? {} : failure.details;
          if (isPortBlockingError(failure)) {
            if (conflictToShow === null) conflictToShow = { runner: runner, failure: failure, details: details };
          } else if (firstFailure === null) {
            firstFailure = failure;
          }
        }
        surfacedErrorsRef.current = seen;
        if (conflictToShow !== null && !conflict) {
          setConflictError(null);
          setConflict({
            projectPath: conflictToShow.runner.projectPath,
            commandId: conflictToShow.runner.commandId,
            kind: conflictToShow.failure.code,
            ports: conflictToShow.details.ports,
            actualPorts: Array.isArray(conflictToShow.details.actualPorts) ? conflictToShow.details.actualPorts : []
          });
          return;
        }
        if (firstFailure !== null) {
          setError(rpcError(String(firstFailure.code), String(firstFailure.message), firstFailure.details));
        }
      }, [runners]);

      // 切换订阅只改变展示目标；清空和迟到的响应只通知原目标的订阅者。
      react.useEffect(function () {
        setLogState(null);
        if (!selected) return;
        stickRef.current = true;
        return logs.stream(selected).subscribe(LOG_POLL_MS, setLogState, setError);
      }, [selected?.projectPath, selected?.commandId]);

      async function toggleSection(section) {
        var seq = uiSeqRef.current + 1;
        uiSeqRef.current = seq;
        var previous = uiStateRef.current;
        var next;
        if (section.global === true) {
          next = {
            collapsedProjects: Array.isArray(previous.collapsedProjects) ? previous.collapsedProjects.slice() : [],
            collapsedGlobal: previous.collapsedGlobal !== true,
            projectColors: previous.projectColors !== undefined && previous.projectColors !== null ? previous.projectColors : {},
            lastSelected: previous.lastSelected === undefined ? null : previous.lastSelected
          };
        } else {
          next = {
            collapsedProjects: toggleCollapsedProject(previous.collapsedProjects, section.projectPath),
            collapsedGlobal: previous.collapsedGlobal === true,
            projectColors: previous.projectColors !== undefined && previous.projectColors !== null ? previous.projectColors : {},
            lastSelected: previous.lastSelected === undefined ? null : previous.lastSelected
          };
        }
        // 连续快速点击不同分组时：同步更新 ref，后一次请求会把前一次的折叠一起带上；
        // 只用「最新一次」的响应覆盖本地状态，避免慢响应回滚新状态。
        applyUiState(next);
        try {
          var value = await rpc("ui/update", {
            collapsedProjects: next.collapsedProjects,
            collapsedGlobal: next.collapsedGlobal,
            projectColors: next.projectColors
          });
          if (uiSeqRef.current !== seq) return;
          var saved = value !== null && value !== undefined ? value.uiState : undefined;
          if (saved !== null && saved !== undefined) {
            applyUiState({
              collapsedProjects: Array.isArray(saved.collapsedProjects) ? saved.collapsedProjects : next.collapsedProjects,
              collapsedGlobal: saved.collapsedGlobal === true,
              projectColors: saved.projectColors !== undefined && saved.projectColors !== null ? saved.projectColors : next.projectColors,
              lastSelected: saved.lastSelected === undefined ? next.lastSelected : saved.lastSelected
            });
          }
        } catch (uiError) {
          if (uiSeqRef.current === seq) applyUiState(previous);
          setError(uiError);
        }
      }

      async function setProjectColor(projectPath, colorId) {
        if (projectPath === undefined || projectPath === null || projectPath === "") return;
        var seq = uiSeqRef.current + 1;
        uiSeqRef.current = seq;
        var previous = uiStateRef.current;
        var previousColors = previous.projectColors !== undefined && previous.projectColors !== null ? previous.projectColors : {};
        var nextColors = {};
        for (var colorKey in previousColors) {
          if (Object.prototype.hasOwnProperty.call(previousColors, colorKey)) nextColors[colorKey] = previousColors[colorKey];
        }
        var normalizedKey = normalizeProjectPath(projectPath);
        if (colorId === null || colorId === undefined || colorId === "") delete nextColors[normalizedKey];
        else nextColors[normalizedKey] = String(colorId);
        var next = {
          collapsedProjects: Array.isArray(previous.collapsedProjects) ? previous.collapsedProjects.slice() : [],
          collapsedGlobal: previous.collapsedGlobal === true,
          projectColors: nextColors,
          lastSelected: previous.lastSelected === undefined ? null : previous.lastSelected
        };
        applyUiState(next);
        setColorPicker(null);
        try {
          var value = await rpc("ui/update", { projectColors: nextColors });
          if (uiSeqRef.current !== seq) return;
          var saved = value !== null && value !== undefined ? value.uiState : undefined;
          if (saved !== null && saved !== undefined) applyUiState(saved);
        } catch (uiError) {
          if (uiSeqRef.current === seq) applyUiState(previous);
          setError(uiError);
        }
      }

      const { refreshStatus, refreshDiagnose } = runnerStore;

      /** 按命令维度加/清「这一行正在请求中」的标记（只锁这一行）。 */
      function setRowPending(projectPath, commandId, value) {
        var rowKey = compositeKey(projectPath === undefined ? "" : projectPath, commandId);
        setPending(function (current) {
          var next = Object.assign({}, current === null || current === undefined ? {} : current);
          if (value === true) next[rowKey] = true;
          else delete next[rowKey];
          return next;
        });
      }

      function isRowPending(projectPath, commandId) {
        return pending[compositeKey(projectPath === undefined ? "" : projectPath, commandId)] === true;
      }

      async function refresh() {
        if (flow !== null) return;
        setFlow("refresh");
        setError(null);
        try {
          await loadConfig();
          await refreshStatus();
          await refreshDiagnose();
        } catch (refreshError) {
          setError(refreshError);
        } finally {
          setFlow(null);
        }
      }

      /**
       * 行内动作：start / stop / restart。
       * Host 的 start 是「命令即返回」（实测 < 30ms），所以这里 await 的只是一次短请求；
       * queued -> starting -> running 的状态推进由 2s 状态轮询画出来，不需要在这里等。
       * 运行期失败不再走 catch：它落在 runner.error 上，由下面的错误观察 effect 统一呈现。
       */
      async function runAction(action, commandId, projectPath) {
        if (projectPath === undefined || projectPath === null || projectPath === "") return;
        if (isRowPending(projectPath, commandId)) return;
        setRowPending(projectPath, commandId, true);
        setError(null);
        try {
          await runnerStore.perform(action, { projectPath, commandId });
          if (action === 'start' || action === 'restart') setSelected({ projectPath, commandId });
        } catch (actionError) {
          setError(actionError);
        } finally {
          setRowPending(projectPath, commandId, false);
        }
      }

      /** 解除接管：只把实例移出托管，不结束进程（点错接管时用）。 */
      const releaseAdopted = (projectPath, commandId) => runAction('release', commandId, projectPath);
      async function runGroup(action, projectPath, targetIds) {
        if (!projectPath || flow !== null) return;
        setFlow(action);
        setError(null);
        try {
          const result = await runnerStore.perform(action, { projectPath, targetIds });
          if (result.failures?.length) setError(new Error(result.failures.map(item => `${titleOfCommand(item.commandId)}：${item.message}`).join('；')));
        } catch (error) {
          setError(error);
        } finally {
          setFlow(null);
        }
      }

      async function clearLog() {
        if (selected === null || selected === undefined || flow !== null) return;
        setFlow("logClear");
        setError(null);
        try {
          stickRef.current = true;
          await logs.stream(selected).clear();
        } catch (clearError) {
          setError(clearError);
        } finally {
          setFlow(null);
        }
      }

      async function copyLog() {
        try {
          await copyTextToClipboard(stripAnsi(logState.text));
          setCopied(true);
        } catch (error) { setError(error); }
      }

      function handleLogScroll(event) {
        var pre = event !== null && event !== undefined ? event.currentTarget : undefined;
        if (pre === null || pre === undefined) return;
        stickRef.current = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 32;
      }

      async function resolveConflict(candidate) {
        if (!conflict || conflictBusy) return;
        var payload = { projectPath: conflict.projectPath, commandId: conflict.commandId };
        setConflictBusy(true);
        setConflictError(null);
        try {
          if (conflict.kind === "adopt") {
            await runnerStore.perform('adopt', { ...payload, pid: candidate.pid, startedAt: candidate.startedAt });
          } else {
            if (candidate) await rpc("project/killPort", { projectPath: payload.projectPath, port: conflict.ports[0].port,
              pid: candidate.pid, startedAt: candidate.startedAt });
            await runnerStore.perform('start', payload);
          }
          setSelected(payload);
          setConflict(null);
        } catch (error) {
          setConflictError(error);
        } finally {
          setConflictBusy(false);
        }
      }

      // ── 派生数据：全部项目的 runner / 命令分组 ────────────────────────────
      const { sections, configById, allCommands, titleOfCommand, runnerByKey, runnersByCommandId, runnerCommandOf, totals, projectCount } =
          panelModel(config, currentProjectPath, runners, diagnose);

      react.useEffect(function () {
        if (定位目标 === null || !uiLoaded || !configReady) return;
        var 命令 = configById[定位目标.commandId];
        const 分组路径 = 定位目标.projectPath;
        uiSeqRef.current += 1;
        var 折叠项目 = uiStateRef.current.collapsedProjects.filter(function (路径) {
          return normalizeProjectPath(路径) !== normalizeProjectPath(分组路径);
        });
        var 新状态 = Object.assign({}, uiStateRef.current, {
          collapsedProjects: 折叠项目,
          collapsedGlobal: 命令 !== undefined && 命令.scope === "global" ? false : uiStateRef.current.collapsedGlobal
        });
        applyUiState(新状态);
        setSelected({ projectPath: 定位目标.projectPath, commandId: 定位目标.commandId });
        rpc("ui/update", { collapsedProjects: 新状态.collapsedProjects, collapsedGlobal: 新状态.collapsedGlobal })
          .catch(function (错误) { setError(错误); });
      }, [定位目标, uiLoaded, configReady, config]);

      const { running: runningTotal, failed: failedTotal, external: externalTotal } = totals;

      function summaryChip(tone, text, title) {
        return h("span", { className: "dshRunnerSummary", "data-tone": tone, title: title }, [
          h("span", { key: "dot", className: "dshRunnerSummaryDot" }),
          h("span", { key: "text" }, text)
        ]);
      }
      var summaryDots = [];
      if (runningTotal > 0) summaryDots.push(summaryChip('running', `${runningTotal} 运行中`, '已进入运行状态'));
      if (totals.transitioning) summaryDots.push(summaryChip('starting', `${totals.transitioning} 处理中`, '排队、启动或停止中'));
      if (failedTotal > 0) summaryDots.push(summaryChip('failed', `${failedTotal} 异常`, '启动失败、已退出或停止未确认'));
      if (externalTotal > 0) summaryDots.push(summaryChip("external", String(externalTotal) + " 外部", String(externalTotal) + " 个端口/进程由插件之外的实例占用"));

      var errorBar = error === null || error === undefined ? null : h("div", {
        className: "dshRunnerError",
        "data-dsh-runner-error": "1",
        role: "alert"
      },
        h("span", { className: "dshRunnerErrorIcon" }, limobIcon("alert", 14)),
        h("span", { className: "dshRunnerErrorText" }, "错误：" + messageOf(error)),
        h("button", {
          type: "button",
          className: "dshLimobCfgBtnGhost dshLimobCfgBtn",
          onClick: function () { setError(null); }
        }, "关闭"),
        errorDetailText(error) !== "" ? h("span", { className: "dshRunnerErrorDetail" }, errorDetailText(error)) : null);

      const renderRow = createRowRenderer({ h, limobIcon, ResultAction,
        deletion: {
          pending: 待删除命令, busy: 正在删除, confirm: 确认删除命令, cancelRef: 删除确认按钮,
          hasDependents: id => allCommands.some(command => command.dependsOn?.includes(id)),
          cancel() {
            if (删除锁.current) return false;
            设置待删除命令(null);
            return true;
          }
        },
        selection: { selected, target: 定位目标, select: setSelected,
          consume(target) { navigation.consume(target); 设置定位目标(null); } },
        actions: { isRowPending, runAction,
          chooseInstance(commandId, projectPath) {
            setConflictError(null);
            setConflict({ kind: 'adopt', commandId, projectPath, candidates: adoptionCandidates(diagnose, commandId, projectPath) });
          }
        },
        menu: { trigger: target => 菜单绑定.getTriggerProps(target),
          button: options => props.renderFactorySlot('contextMenu.button', options) }
      });

      const renderSection = createGroupRenderer({ h, limobIcon, uiState, workspaceOptions, toggleSection, colorPicker, setColorPicker, 正在删除, flow, runGroup, setProjectColor, renderRow });

      var logPane = renderLogViewer({ h, limobIcon, selected, configById, runnersByCommandId, runnerCommandOf, logState, runnerByKey, diagnose, logRef, handleLogScroll, isRowPending, releaseAdopted, copied, copyLog, flow, clearLog });

      var conflictDialog = renderConflictDialog({ h, conflict, conflictBusy, setConflict, titleOfCommand, resolveConflict, conflictError });

      var editorModal = !editorOpen ? null : h("div", {
        className: "dshLimobCfgModalBackdrop",
        onMouseDown: function (event) {
          if (event.target === event.currentTarget) setEditorOpen(false);
        }
      },
        h("div", { className: "dshLimobCfgModal", role: "dialog", "aria-modal": "true", "aria-label": "命令配置" },
          h("div", { className: "dshLimobCfgModalHead" },
            h("div", { className: "dshLimobCfgModalTitle" },
              h("span", null, "命令配置"),
              h("span", null, "dsh-runner · 新增、编辑、排序与启停")),
            h("button", {
              type: "button",
              className: "dshLimobIconBtn",
              title: "关闭",
              "aria-label": "关闭",
              onClick: function () { setEditorOpen(false); }
            }, limobIcon("close", 15))),
          h("div", { className: "dshLimobCfgModalBody" },
            h(ConfigEditor, {
              currentProjectPath: currentProjectPath,
              workspaces: workspaceOptions
            }))));

      return h("div", { className: "dshRunnerPage", "data-dsh-runner-page": "1" },
        h("div", { className: "dshRunnerHead" },
          h("div", { className: "dshRunnerHeadMain" },
            h("span", { className: "dshRunnerTitle" }, "运行"),
            h("div", { className: "dshRunnerSub" },
              h("span", { className: "dshRunnerProject" }, "全部项目"),
              h("span", { className: "dshRunnerSepDot" }),
              h("span", null, String(projectCount) + " 个项目"),
              summaryDots.length > 0 ? h("span", { className: "dshRunnerSepDot" }) : null,
              summaryDots)),
          h("div", { className: "dshRunnerToolbar" },
            h("button", {
              type: "button",
              className: "dshLimobCfgBtn dshLimobCfgBtnGhost",
              "data-action": "refresh",
              disabled: 正在删除 || flow !== null,
              title: "重新读取命令配置与运行状态",
              onClick: refresh
            }, limobIcon("refresh", 14), h("span", null, flow === "refresh" ? "刷新中…" : "刷新")),
            h("button", {
              type: "button",
              className: "dshLimobCfgBtn",
              "data-action": "manage",
              title: "新增 / 编辑 / 排序 / 删除命令",
              onClick: function () { setEditorOpen(true); }
            }, limobIcon("sliders", 14), h("span", null, "管理命令")))),
        errorBar,
        h("div", { className: "dshRunnerBody" },
          !(uiLoaded && configReady)
            ? h("div", { className: "dshRunnerList", "data-dsh-runner-all": "1" },
                h("div", { className: "dshRunnerLoading", "aria-busy": "true" },
                  h("div", { className: "dshRunnerLoadingLine", style: { width: "48%" } }),
                  h("div", { className: "dshRunnerLoadingLine", style: { width: "72%" } }),
                  h("div", { className: "dshRunnerLoadingLine", style: { width: "58%" } }),
                  h("div", { className: "dshRunnerLoadingLine", style: { width: "66%" } }),
                  h("div", { className: "dshRunnerEmptyHint", style: { marginTop: "10px" } }, "正在读取运行面板状态…")))
            : (sections.length === 0
              ? h("div", { className: "dshRunnerList", "data-dsh-runner-all": "1" },
                  h("div", { className: "dshRunnerEmpty" },
                    h("div", { className: "dshRunnerEmptyIcon" }, limobIcon("terminal", 19)),
                    h("div", { className: "dshRunnerEmptyTitle" }, "还没有配置任何命令"),
                    h("div", { className: "dshRunnerEmptyHint" }, "点右上角「管理命令」新增，或在「设置 → dsh-runner」里编辑。")))
              : h("div", { className: "dshRunnerList", "data-dsh-runner-all": "1" }, sections.map(renderSection))),
          logPane),
        conflictDialog,
        editorModal);
    }
    return RunnerPage;
  }

  function shortProject(path) {
    return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  }

  function overlayProjectAvailable(groups, projectPath) {
    const key = normalizeProjectPath(projectPath);
    return Boolean(key) && groups.some(group => group.key === key);
  }

  function asItem({ command, runnerOnly, runner, projectPath, status, external }) {
    return {
      key: compositeKey(projectPath, command.id), commandId: command.id, projectPath,
      title: command.title, status, ports: command.ports, enabled: command.enabled,
      runnerOnly: Boolean(runnerOnly), hasRunner: Boolean(runner), external: Boolean(external)
    };
  }

  // 先从完整目录构建分组，最后才筛选常驻入口。运行记录只提供状态，不能决定菜单成员。
  function headerModel(config, currentPath, runners, diagnosis) {
    const { sections, configById } = panelModel(config, currentPath, runners, diagnosis);
    const allGroups = [];
    for (const section of sections) {
      if (section.global) continue;
      const items = section.rows.filter(row =>
        (!row.runnerOnly && row.command.enabled) || isActiveStatus(row.status)
      ).map(asItem);
      if (!items.length) continue;
      const { running, ...counts } = countStatuses(items);
      allGroups.push({ key: section.key, projectPath: section.projectPath, title: shortProject(section.projectPath),
        items, active: running, ...counts, current: section.current, relatedKeys: [] });
    }
    const current = allGroups.find(group => group.current);
    const names = new Map();
    for (const group of allGroups) names.set(group.title, (names.get(group.title) ?? 0) + 1);
    for (const group of allGroups) {
      if (names.get(group.title) > 1) group.title = group.projectPath;
      group.relatedKeys = allGroups.filter(other => other !== group &&
        (containsProject(group.projectPath, other.projectPath) || containsProject(other.projectPath, group.projectPath))
      ).map(other => other.key);
    }
    const headerGroups = allGroups.filter(group => group.current || group.active || group.transitioning || group.external || group.items.some(item => item.status === 'stop-failed') ||
      (!current && containsProject(currentPath, group.projectPath)));
    headerGroups.sort((a, b) => Number(b.current) - Number(a.current));
    return { items: allGroups.flatMap(group => group.items), headerGroups, allGroups, configById };
  }

  function headerMenuPlacement(rect, viewportWidth, viewportHeight) {
    var margin = 12, gap = 8;
    var width = Math.max(0, Math.min(420, viewportWidth - margin * 2));
    var below = Math.max(0, viewportHeight - rect.bottom - gap - margin);
    var above = Math.max(0, rect.top - gap - margin);
    var useBelow = below >= Math.min(220, viewportHeight * 0.5) || below >= above;
    var maxHeight = Math.min(560, useBelow ? below : above);
    return {
      width: width,
      left: Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, viewportWidth - width - margin)),
      top: useBelow ? rect.bottom + gap : Math.max(margin, rect.top - gap - maxHeight),
      maxHeight: maxHeight
    };
  }

  const DIRECTORY = 'all-projects';

  // 顶栏只占可用宽度。超出的项目进入常驻目录，不依赖横向滚动。
  function useTitlePosition(react) {
    const [position, setPosition] = react.useState(null);
    react.useEffect(() => {
      const overlay = navigator.windowControlsOverlay;
      const observer = new ResizeObserver(measure);
      let header;
      function measure() {
        const nextHeader = document.querySelector('header[data-window-drag]');
        if (header !== nextHeader) {
          observer.disconnect();
          header = nextHeader;
          if (header) observer.observe(header);
        }
        const rect = overlay?.visible ? overlay.getTitlebarAreaRect() : header?.getBoundingClientRect();
        if (!rect?.width) return setPosition(null);
        const top = rect.top + (overlay?.visible ? rect.height / 2 : Math.min(25, Math.max(12, rect.height / 2)));
        const left = overlay?.visible ? window.innerWidth / 2 : rect.left + rect.width / 2;
        const maxWidth = Math.min(760, window.innerWidth - 24, Math.max(116, rect.width - 260));
        setPosition(previous => previous?.top === top && previous.left === left && previous.maxWidth === maxWidth
          ? previous : { top, left, maxWidth });
      }
      measure();
      window.addEventListener('resize', measure);
      overlay?.addEventListener('geometrychange', measure);
      // 会话切换时宿主可能替换标题栏节点，旧节点的 ResizeObserver 无法跟踪新节点。
      const timer = setInterval(measure, 1500);
      return () => {
        clearInterval(timer);
        observer.disconnect();
        window.removeEventListener('resize', measure);
        overlay?.removeEventListener('geometrychange', measure);
      };
    }, []);
    return position;
  }

  function matchingGroups(groups, query) {
    const needle = query.trim().toLowerCase();
    if (!needle) return groups;
    return groups.flatMap(group => {
      if (`${group.title} ${group.projectPath}`.toLowerCase().includes(needle)) return [group];
      const items = group.items.filter(item => `${item.title} ${item.ports.map(port => ':' + port).join(' ')}`.toLowerCase().includes(needle));
      return items.length ? [{ ...group, items }] : [];
    });
  }

  function createRunnerHeaderStatus({ useConfig, useOverlay, overlay, loadConfig, openPanel, react, logs, runnerStore, report, h, limobIcon, navigation, ResultAction, preferences, portal }) {
    return function RunnerHeaderStatus(props) {
      const config = useConfig();
      const desktop = useOverlay();
      const { projectPath } = useActiveSession(props);
      const [runners, setRunners] = react.useState([]);
      const [diagnoses, setDiagnoses] = react.useState([]);
      const pos = useTitlePosition(react);
      const [openKey, setOpenKey] = react.useState(null);
      const [rect, setRect] = react.useState(null);
      const [query, setQuery] = react.useState('');
      const [expanded, setExpanded] = react.useState(null);
      const [previewKey, setPreviewKey] = react.useState(null);
      const [log, setLog] = react.useState(null);
      const [error, setError] = react.useState(null);
      const [configError, setConfigError] = react.useState('');
      const [pending, setPending] = react.useState(new Set());
      const triggers = react.useRef(new Map());
      const menuRef = react.useRef(null);
      const follow = react.useRef(true);
      const logRef = react.useRef(null);
      const previousProject = react.useRef(projectPath);
      const desktopProject = react.useRef(projectPath);
      const { headerGroups, configById, allGroups } = headerModel(config, projectPath, runners, diagnoses);
      const capacity = pos ? Math.max(0, Math.floor((pos.maxWidth - 246) / 184)) : 0;
      const directory = openKey === DIRECTORY;
      const quick = headerGroups.slice(0, capacity);
      // 最后一条服务停止后仍保留已打开的项目，直到用户关闭菜单。
      const pinned = allGroups.find(group => group.key === openKey);
      if (capacity && pinned && !quick.some(group => group.key === openKey)) {
        quick.splice(capacity - 1, 1, pinned);
      }
      const active = quick.find(group => group.key === openKey);
      const groups = directory ? matchingGroups(allGroups, query) : !active ? [] : [active,
        ...allGroups.filter(group => group.key !== active.key && active.relatedKeys.includes(group.key))];
      const preview = previewKey && groups.flatMap(group => group.items).find(item => item.key === previewKey);

      function close() {
        setOpenKey(null);
        setPreviewKey(null);
        setQuery('');
        setExpanded(null);
        setError(null);
      }
      function measureMenu(key) {
        const trigger = triggers.current.get(key);
        if (trigger) setRect(headerMenuPlacement(trigger.getBoundingClientRect(), window.innerWidth, window.innerHeight));
      }
      async function refresh() {
        try { await loadConfig(); setConfigError(''); }
        catch (cause) { setConfigError('读取命令失败：' + messageOf(cause)); }
      }
      function toggle(key) {
        close();
        if (key === openKey) return;
        measureMenu(key);
        setOpenKey(key);
        refresh();
      }
      react.useEffect(() => runnerStore.subscribe(setRunners, setDiagnoses, report), []);
      react.useEffect(() => {
        const changed = desktopProject.current !== projectPath;
        desktopProject.current = projectPath;
        if (!changed || !projectPath || !(desktop.enabled && desktop.active)) return;
        // Switching DSH to a project without any overlay command must not erase
        // the last usable overlay project with a fallback to the first group.
        if (!overlayProjectAvailable(allGroups, projectPath)) return;
        overlay.selectProject(projectPath).catch(report);
      }, [projectPath, desktop.enabled, desktop.active]);
      react.useEffect(() => {
        if (previousProject.current !== projectPath || !pos || (openKey && !directory && !active)) close();
        previousProject.current = projectPath;
      }, [projectPath, pos, openKey, directory, active?.key]);
      react.useEffect(() => {
        if (!openKey) return;
        const outside = event => {
          if (!menuRef.current?.contains(event.target) && !triggers.current.get(openKey)?.contains(event.target)) close();
        };
        const reposition = () => measureMenu(openKey);
        const escape = event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          close();
          triggers.current.get(openKey)?.focus();
        };
        reposition();
        menuRef.current?.querySelector('input, .dshRunnerHeaderRowMain, button')?.focus();
        document.addEventListener('pointerdown', outside);
        document.addEventListener('focusin', outside);
        document.addEventListener('keydown', escape);
        window.addEventListener('resize', reposition);
        return () => {
          document.removeEventListener('pointerdown', outside);
          document.removeEventListener('focusin', outside);
          document.removeEventListener('keydown', escape);
          window.removeEventListener('resize', reposition);
        };
      }, [openKey]);
      react.useEffect(() => {
        setLog(null);
        follow.current = true;
        if (!preview) return;
        return logs.stream(preview).subscribe(HEADER_LOG_POLL_MS, value => {
          const text = stripAnsi(value.text);
          setLog({ key: preview.key, bytes: value.bytes, text: text.length > HEADER_LOG_MAX_CHARS
            ? '…（仅显示末尾）\n' + text.slice(-HEADER_LOG_MAX_CHARS) : text });
        }, cause => setLog({ key: preview.key, error: messageOf(cause) }));
      }, [preview?.key]);
      react.useEffect(() => {
        if (follow.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      }, [log]);

      async function perform(item, action) {
        if (pending.has(item.key)) return;
        setPending(keys => new Set(keys).add(item.key));
        setError(null);
        try { await runnerStore.perform(action, { projectPath: item.projectPath, commandId: item.commandId }); }
        catch (cause) { setError({ key: item.key, message: `${item.title}：${messageOf(cause)}` }); }
        finally { setPending(keys => { const next = new Set(keys); next.delete(item.key); return next; }); }
      }
      function locate(item) {
        try { navigation.request(item); close(); }
        catch (cause) { setError({ key: item.key, message: messageOf(cause) }); }
      }
      async function toggleDesktop() {
        close();
        try { await overlay.setEnabled(!(desktop.enabled && desktop.active), projectPath); }
        catch { /* overlay store owns the user-facing error */ }
      }
      function actionButton(item, action, icon, label) {
        return h('button', { type: 'button', className: 'dshRunnerHeaderBtn', 'data-action': action,
          title: label, 'aria-label': label + '：' + item.title, disabled: pending.has(item.key),
          onClick: () => action === 'locate' ? locate(item) : perform(item, action) }, limobIcon(icon, 12));
      }
      function renderItem(item) {
        const status = runnerStatusText(item.status);
        const enabled = item.enabled && !item.runnerOnly;
        const actions = headerActionsFor(item.status, item.hasRunner, item.external, enabled);
        const selected = item.key === previewKey;
        return h('div', { key: item.key, className: 'dshRunnerHeaderRow', 'data-status': item.status,
          'data-selected': selected, 'data-command-id': item.commandId,
          onDoubleClick(event) {
            if (event.target.closest('.dshRunnerHeaderRowActions')) return;
            event.preventDefault(); event.stopPropagation(); locate(item);
          } },
          h('button', { type: 'button', className: 'dshRunnerHeaderRowMain', 'aria-expanded': selected,
            title: `${item.projectPath} · ${item.title} · 单击查看日志，双击定位`,
            'aria-label': `查看 ${item.title} 日志；${status}；按 Enter 定位`,
            onKeyDown(event) {
              if (event.key !== 'Enter' || event.repeat || event.isComposing) return;
              event.preventDefault(); event.stopPropagation(); locate(item);
            },
            onClick: () => setPreviewKey(selected ? null : item.key) },
            h('span', { className: 'dshRunnerHeaderRowName' }, item.title,
              item.ports.length ? h('small', null, item.ports.map(port => ':' + port).join(' ')) : null),
            h('span', { className: 'dshRunnerHeaderRowState', 'data-status': item.status },
              error?.key === item.key ? '失败' : pending.has(item.key) ? '提交中' : status)),
          h('span', { className: 'dshRunnerHeaderRowActions' },
            actionButton(item, 'locate', 'terminal', '定位到运行面板'),
            enabled && h(ResultAction, { command: configById[item.commandId], projectPath: item.projectPath, status: item.status }),
            actions.start && actionButton(item, 'start', 'play', '启动'),
            actions.stop && actionButton(item, 'stop', 'stop', '停止'),
            actions.restart && actionButton(item, 'restart', 'restart', '重启')));
      }
      function renderPreview() {
        const current = log?.key === preview.key ? log : null;
        return h('div', { className: 'dshRunnerLogBubble', 'data-dsh-runner-log-bubble': '1' },
          h('div', { className: 'dshRunnerLogBubbleHead' },
            h('span', { className: 'dshRunnerLogBubbleTitle', title: preview.projectPath }, preview.title),
            current && !current.error && h('span', { className: 'dshRunnerLogBubbleMeta' }, formatBytes(current.bytes)),
            h('button', { type: 'button', className: 'dshRunnerHeaderBtn', 'aria-label': '关闭日志', onClick: () => setPreviewKey(null) }, limobIcon('close', 12))),
          current?.error ? h('div', { className: 'dshRunnerLogBubbleError', role: 'alert' }, current.error)
            : h('pre', { ref: logRef, className: 'dshRunnerLogBubbleBody', tabIndex: 0, 'aria-label': preview.title + ' 日志',
              onScroll({currentTarget: el}) { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28; }
            }, !current ? '正在读取日志…' : current.text || '暂无日志输出'));
      }
      function renderGroup(group) {
        const collapsible = directory && !query.trim();
        const show = !collapsible || expanded === group.key;
        const heading = h(collapsible ? 'button' : 'div', { className: 'dshRunnerHeaderGroupHead',
          ...(collapsible && { type: 'button', 'data-action': 'toggle-project', 'aria-expanded': show,
            onClick: () => { setPreviewKey(null); setExpanded(show ? null : group.key); } }) },
          h('span', { className: 'dshRunnerHeaderGroupName' }, group.title,
            h('small', null, group.projectPath)),
          group.current && h('span', { className: 'dshLimobTag' }, '当前'),
          h('span', { className: 'dshRunnerHeaderGroupCount' }, query.trim() ? `${group.items.length} 项` : `${group.active}/${group.items.length} 运行`),
          !query.trim() && group.transitioning > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue' }, `${group.transitioning} 处理中`),
          !query.trim() && group.external > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue' }, `${group.external} 外部`),
          !query.trim() && group.failed > 0 && h('span', { className: 'dshRunnerHeaderGroupIssue', 'data-tone': 'error' }, `${group.failed} 异常`),
          collapsible && limobIcon('chevron', 12));
        return h('section', { key: group.key, className: 'dshRunnerHeaderGroup', 'data-project-path': group.projectPath,
          style: { '--drr-group': projectColorOf(group.projectPath, preferences.current?.projectColors).accent } },
          heading, show && group.items.map(renderItem));
      }
      function renderTrigger(group) {
        const key = group ? group.key : DIRECTORY;
        const title = group ? group.title : '全部项目';
        const isOpen = openKey === key;
        return h('div', { key, className: 'dshRunnerHeaderGroupWrap', 'data-header-project': key },
          h('button', { type: 'button', className: 'dshRunnerHeaderSummary', 'data-project-group': key,
            'data-action': group ? 'project' : DIRECTORY, 'aria-expanded': isOpen,
            style: { '--drr-chip': group ? projectColorOf(group.projectPath, preferences.current?.projectColors).accent : 'var(--drr-brand)' },
            ref: el => { if (el) triggers.current.set(key, el); else triggers.current.delete(key); },
            title: group ? `${group.title} · ${group.projectPath}` : `全部项目（${allGroups.length}）`,
            onClick: () => toggle(key),
            onKeyDown(event) {
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              if (!isOpen) toggle(key);
              else menuRef.current?.querySelector('input, button')?.focus();
            } },
            h('span', { className: 'dshRunnerHeaderSummaryProject' }, title),
            group && h('span', { className: 'dshRunnerHeaderSummaryCount' }, `${group.active}/${group.items.length} 运行`),
            !group && headerGroups.length > quick.length && h('span', { className: 'dshRunnerHeaderSummaryCount' }, `+${headerGroups.length - quick.length}`),
            group?.failed > 0 && h('span', { className: 'dshRunnerHeaderSummaryIssue' }, `${group.failed} 异常`),
            h('span', { className: 'dshRunnerHeaderSummaryCaret' }, limobIcon('chevron', 12))));
      }
      if (!pos) return null;
      const menu = openKey && h('div', { className: 'dshRunnerHeaderMenu', ref: menuRef, 'data-dsh-runner-header-menu': '1',
        'data-open-group': openKey, role: 'region', 'aria-label': directory ? '全部项目' : '项目命令',
        style: rect && { top: rect.top, left: rect.left, width: rect.width, maxHeight: rect.maxHeight } },
        directory && h('input', { type: 'search', className: 'dshRunnerHeaderSearch', value: query,
          'aria-label': '搜索项目、命令或端口', placeholder: '搜索项目、命令或端口',
          onChange: event => { setQuery(event.target.value); setPreviewKey(null); } }),
        configError && h('div', { className: 'dshRunnerHeaderMenuError', role: 'alert' }, configError,
          h('button', { type: 'button', onClick: refresh }, '重试')),
        h('div', { className: 'dshRunnerHeaderProjects' }, groups.length ? groups.map(renderGroup)
          : h('div', { className: 'dshRunnerHeaderEmpty' }, query.trim() ? '没有匹配的项目或命令' : '暂无可运行命令')),
        error && h('div', { className: 'dshRunnerHeaderMenuError', role: 'alert' }, error.message),
        preview && renderPreview(),
        h('button', { type: 'button', className: 'dshRunnerHeaderOpen', 'data-action': 'open-panel',
          onClick: () => { openPanel(); close(); } }, '打开运行面板'));
      const desktopOn = desktop.enabled && desktop.active;
      const desktopToggle = h('button', { type: 'button', role: 'switch', className: 'dshRunnerDesktopToggle',
        'data-action': 'desktop-overlay', 'aria-checked': desktopOn ? 'true' : 'false', 'aria-label': '桌面悬浮菜单',
        'data-active': desktopOn ? 'true' : 'false', disabled: desktop.loading,
        title: desktop.error || (desktopOn ? '关闭桌面悬浮菜单' : '开启桌面悬浮菜单，切换到其他窗口或最小化 DSH 后仍可使用'),
        onClick: toggleDesktop },
        h('span', { className: 'dshRunnerDesktopLabel' }, desktop.loading ? '连接中' : '桌面悬浮'),
        h('span', { className: 'dshRunnerDesktopTrack', 'aria-hidden': 'true' }, h('span', { className: 'dshRunnerDesktopKnob' })));
      const desktopError = desktop.error && h('div', { className: 'dshRunnerDesktopError', role: 'alert',
        style: { top: pos.top + 24 + 'px', left: pos.left + 'px' } }, desktop.error);
      return h('div', { className: 'dshRunnerHeaderFloat', 'data-dsh-runner-header': '1',
        style: { top: pos.top, left: pos.left, maxWidth: pos.maxWidth } }, quick.map(renderTrigger), renderTrigger(null),
        desktopToggle, portal(menu), portal(desktopError));
    };
  }

  function createLimobComposerButton({ useConfig, react, loadConfig, h, limobIcon, ResultAction, portal, runnerStore }) {
    function LimobComposerButton(props) {
      var config = useConfig();
      var sessionId = props !== undefined && props.sessionId !== undefined
        ? props.sessionId
        : (props !== undefined && props.session !== undefined && props.session !== null ? props.session.sessionId : undefined);
      var projectPath = useProjectPath(props !== undefined ? props.useWorkspaces : undefined, sessionId);
      var hasProject = projectPath !== undefined && projectPath !== null && projectPath !== "";

      var menuPair = react.useState(false);
      var menuOpen = menuPair[0];
      var setMenuOpen = menuPair[1];
      var menuPosPair = react.useState(null);
      var menuPos = menuPosPair[0];
      var setMenuPos = menuPosPair[1];
      var busyPair = react.useState(null);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var statusPair = react.useState(null);
      var status = statusPair[0];
      var setStatus = statusPair[1];
      var runnersPair = react.useState([]);
      var runners = runnersPair[0];
      var setRunners = runnersPair[1];
      var rootRef = react.useRef(null);
      var buttonRef = react.useRef(null);

      const [diagnosis, setDiagnosis] = react.useState([]);
      const {allGroups, configById} = menuOpen ? headerModel(config, projectPath, runners, diagnosis) : {allGroups: []};
      const current = allGroups.find(group => group.current);
      const groups = allGroups.filter(group => group.current || current?.relatedKeys.includes(group.key) ||
        (!current && containsProject(projectPath, group.projectPath)));

      // 状态提示 6 秒后自动消失。
      react.useEffect(function () {
        if (status === null) return undefined;
        var timer = setTimeout(function () {
          setStatus(null);
        }, 6000);
        return function () {
          clearTimeout(timer);
        };
      }, [status]);

      // 点菜单外部 / Esc 关闭菜单。
      react.useEffect(function () {
        if (!menuOpen) return undefined;
        function onPointerDown(event) {
          var root = rootRef.current;
          var target = event.target;
          var inMenu = target !== null && target !== undefined && typeof target.closest === "function"
            && target.closest(".dshLimobRunMenu") !== null;
          if (!inMenu && root !== null && root !== undefined && !root.contains(target)) setMenuOpen(false);
        }
        function onKeyDown(event) {
          if (event.key === "Escape") setMenuOpen(false);
        }
        document.addEventListener("mousedown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return function () {
          document.removeEventListener("mousedown", onPointerDown);
          document.removeEventListener("keydown", onKeyDown);
        };
      }, [menuOpen]);

      react.useEffect(() => {
        if (!menuOpen) return;
        return runnerStore.subscribe(setRunners, setDiagnosis, error => setStatus({phase:'error',text:messageOf(error)}));
      }, [menuOpen]);

      function toggleMenu() {
        if (!menuOpen) {
          // AI 可能刚改过配置，打开菜单先读一次 Host 配置。
          loadConfig().catch(function (loadError) {
            setStatus({ phase: "error", text: "读取配置失败：" + messageOf(loadError) });
          });
          const rect = buttonRef.current.getBoundingClientRect();
          const width = Math.min(400, window.innerWidth - 16);
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
          setMenuPos({ left, bottom: window.innerHeight - rect.top + 8, maxHeight: Math.max(160, rect.top - 24) });
        }
        setMenuOpen(!menuOpen);
      }

      async function runAction(action, command, projectPath) {
        if (busy !== null) return;
        if (!hasProject) {
          setStatus({ phase: "error", text: "请先进入一个项目会话" });
          return;
        }
        var label = action === "start" ? "启动" : action === "stop" ? "停止" : "重启";
        setBusy(command.id);
        setStatus({ phase: "starting", text: "正在" + label + "：" + command.title });
        try {
          await runnerStore.perform(action, { projectPath, commandId: command.id });
          setStatus({ phase: action === "stop" ? "idle" : "running", text: action === "stop" ? "已停止：" + command.title : "已提交：" + command.title });
        } catch (actionError) {
          setStatus({ phase: "error", text: label + "失败：" + messageOf(actionError) });
        } finally {
          setBusy(null);
        }
      }

      if (!uiVisibleOf(config)) return null;

      function renderMenuRow(item) {
        const {projectPath, status: rowStatus} = item;
        const command = configById[item.commandId];
        const actions = headerActionsFor(rowStatus, item.hasRunner, item.external, item.enabled && !item.runnerOnly);
        function menuAction(action, iconName, size, label, disabled) {
          return h("button", {
            type: "button",
            className: "dshLimobIconBtn",
            "data-action": action,
            title: label + " " + command.title,
            "aria-label": label + " " + command.title,
            disabled: disabled,
            onClick: () => runAction(action, command, projectPath)
          }, limobIcon(iconName, size));
        }
        return h('div', { key: item.key, className: 'dshLimobRunRow' },
          h("span", { className: "dshLimobRunRowMain" },
            h("span", { className: "dshLimobRunItemTitleLine" },
              h("span", { className: "dshRunnerDot", "data-status": rowStatus }),
              h("span", { className: "dshLimobRunItemTitle" }, command.title)),
            h("span", { className: "dshLimobRunItemCmd" },
              h("span", { className: "dshLimobRunItemState", "data-status": rowStatus }, runnerStatusText(rowStatus)),
              " · " + String(command.command))),
          h("span", { className: "dshLimobRunRowActions" },
            h(ResultAction, { command: command, projectPath: projectPath, status: rowStatus }),
            actions.start && menuAction('start', 'play', 12, '启动', busy !== null),
            actions.stop && menuAction('stop', 'stop', 11, '停止', busy !== null),
            actions.restart && menuAction('restart', 'restart', 13, '重启', busy !== null)));
      }

      var menuStyle = menuPos !== null
        ? {
            position: "fixed",
            left: menuPos.left + "px",
            bottom: menuPos.bottom + "px",
            top: "auto",
            right: "auto",
            maxHeight: menuPos.maxHeight + "px"
          }
        : { left: "0" };

      var menuElement = menuOpen
        ? h("div", { className: "dshLimobRunMenu", style: menuStyle, role: "menu" },
            h("div", { className: "dshLimobRunMenuTitle" },
              h("span", null, "运行命令"),
              h("span", null, hasProject ? String(projectPath) : "当前会话")),
            groups.length === 0
              ? h("div", { className: "dshLimobRunEmpty" },
                  h("span", { className: "dshRunnerEmptyIcon" }, limobIcon("terminal", 18)),
                  h("span", null, hasProject
                    ? "当前项目没有可用命令：到「设置 → dsh-runner」或左侧「运行 → 管理命令」里添加。"
                    : "请先进入一个项目会话。"))
              : groups.map(group => h('section', { key: group.key },
                  h('div', {className:'dshLimobRunHint', title:group.projectPath}, group.projectPath),
                  group.items.map(renderMenuRow))),
            h("div", { className: "dshLimobRunSep" }),
            h("div", { className: "dshLimobRunHint" }, "完整面板见左侧「运行」"))
        : null;

      const menu = portal(menuElement);

      return h("div", { ref: rootRef, className: "dshLimobRunDock" },
        h("button", {
          ref: buttonRef,
          type: "button",
          className: "dshLimobRunBtn",
          "data-busy": busy !== null ? "true" : "false",
          "aria-haspopup": "menu",
          "aria-expanded": menuOpen ? "true" : "false",
          title: "项目运行：启动/停止/重启（完整面板见左侧「运行」）",
          "aria-label": "运行",
          onClick: function () {
            if (busy !== null) return;
            toggleMenu();
          }
        },
          limobIcon("play", 13),
          h("span", null, "运行")),
        status !== null ? h("span", {
          className: "dshLimobRunStatus",
          "data-phase": status.phase || "idle",
          title: status.text
        }, status.text) : null,
        menu);
    }
    return LimobComposerButton;
  }

  const REPO_SLUG = "lcx19970714/dsh-runner";
  const INSTALL_SPEC = "github:" + REPO_SLUG;
  const UPGRADE_COMMAND = "dsh plugin --profile desktop add " + INSTALL_SPEC;
  const GITHUB_REPO_PAGE = "https://github.com/" + REPO_SLUG;
  const GITHUB_RELEASES_PAGE = GITHUB_REPO_PAGE + "/releases";
  const GITHUB_API_LATEST = "https://api.github.com/repos/" + REPO_SLUG + "/releases/latest";

  const UPDATE_CACHE_KEY = "dsh.limob-runner.update.v1";
  const UPDATE_TTL_MS = 10 * 60 * 1000;

  function parseVersion(text) {
    var match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(text === undefined || text === null ? "" : text).trim());
    if (match === null) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease: match[4] === undefined ? [] : match[4].split(".")
    };
  }

  function compareVersions(left, right) {
    var a = parseVersion(left);
    var b = parseVersion(right);
    if (a === null || b === null) return 0;
    var coreA = [a.major, a.minor, a.patch];
    var coreB = [b.major, b.minor, b.patch];
    for (var i = 0; i < 3; i += 1) {
      if (coreA[i] !== coreB[i]) return coreA[i] > coreB[i] ? 1 : -1;
    }
    if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
    if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1;
    var length = Math.max(a.prerelease.length, b.prerelease.length);
    for (var j = 0; j < length; j += 1) {
      var partA = a.prerelease[j];
      var partB = b.prerelease[j];
      if (partA === undefined) return -1;
      if (partB === undefined) return 1;
      var numericA = /^\d+$/.test(partA);
      var numericB = /^\d+$/.test(partB);
      if (numericA && numericB) {
        if (Number(partA) !== Number(partB)) return Number(partA) > Number(partB) ? 1 : -1;
      } else if (numericA !== numericB) {
        return numericA ? -1 : 1;
      } else if (partA !== partB) {
        return partA > partB ? 1 : -1;
      }
    }
    return 0;
  }

  function stripVersionPrefix(text) {
    return String(text === undefined || text === null ? "" : text).trim().replace(/^v/i, "");
  }

  function readUpdateCache() {
    try {
      if (typeof localStorage === "undefined") return null;
      var raw = localStorage.getItem(UPDATE_CACHE_KEY);
      if (raw === null) return null;
      var value = JSON.parse(raw);
      if (value === null || typeof value !== "object") return null;
      if (typeof value.checkedAt !== "number" || typeof value.latestVersion !== "string") return null;
      return value;
    } catch (_error) {
      return null;
    }
  }

  function writeUpdateCache(value) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(value));
    } catch (_error) {
      /* 缓存写失败只影响下次是否重新请求 GitHub，忽略 */
    }
  }

  async function fetchLatestVersion() {
    if (typeof fetch !== "function") throw new Error("当前环境没有 fetch，无法检查更新");
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, 8000);
    try {
      var response = await fetch(GITHUB_API_LATEST + "?t=" + Date.now(), {
        headers: { Accept: "application/vnd.github+json" },
        signal: controller.signal,
        cache: "no-store"
      });

      if (!response.ok) throw new Error('GitHub 返回 HTTP ' + response.status);
      const release = await response.json();
      if (!parseVersion(release.tag_name)) throw new Error('发布版本号无效');
      return { version: stripVersionPrefix(release.tag_name), url: release.html_url };

    } finally {
      clearTimeout(timer);
    }
  }

  function createUpdateChecker(PLUGIN_VERSION) {
    async function checkForUpdate(force) {
      var cached = readUpdateCache();
      var now = Date.now();
      if (!force && cached !== null && cached.installedVersion === PLUGIN_VERSION
        && cached.phase === "ready" && now - cached.checkedAt < UPDATE_TTL_MS) {
        return cached;
      }
      try {
        var latest = await fetchLatestVersion();
        var result = {
          phase: "ready",
          installedVersion: PLUGIN_VERSION,
          latestVersion: latest.version,
          available: compareVersions(latest.version, PLUGIN_VERSION) > 0,
          releaseUrl: latest.url,
          checkedAt: now
        };
        writeUpdateCache(result);
        return result;
      } catch (error) {
        return {
          phase: "error",
          installedVersion: PLUGIN_VERSION,
          available: false,
          message: messageOf(error),
          releaseUrl: GITHUB_RELEASES_PAGE,
          checkedAt: now
        };
      }
    }

    var pendingUpdateCheck = null;
    function checkForUpdateShared(force) {
      if (!force && pendingUpdateCheck !== null) return pendingUpdateCheck;
      var promise = checkForUpdate(force);
      pendingUpdateCheck = promise;
      promise.then(function () {
        if (pendingUpdateCheck === promise) pendingUpdateCheck = null;
      }, function () {
        if (pendingUpdateCheck === promise) pendingUpdateCheck = null;
      });
      return promise;
    }
    return checkForUpdateShared;
  }

  function createLimobUpdateBadge({ react, checkForUpdateShared, h, PLUGIN_VERSION, copyTextToClipboard }) {
    function useUpdateStatus() {
      var pair = react.useState({ phase: "checking" });
      var state = pair[0];
      var setState = pair[1];
      react.useEffect(function () {
        var alive = true;
        var timer = setTimeout(function () {
          checkForUpdateShared(false).then(function (result) {
            if (alive) setState(result);
          });
        }, 900);
        return function () {
          alive = false;
          clearTimeout(timer);
        };
      }, []);
      return [state, setState];
    }

    function isOwnBundleSubject(subject) {
      return subject !== undefined && subject !== null && subject.kind === "bundle"
        && subject.pkg !== undefined && subject.pkg !== null && subject.pkg.name === PLUGIN_NAME;
    }

    /** 插件详情页标题旁：只有发现新版本时才显示。 */
    function LimobUpdateBadge(props) {
      if (!isOwnBundleSubject(props && props.subject)) return null;
      var pair = useUpdateStatus();
      var update = pair[0];
      if (update === undefined || update === null || !update.available) return null;
      return h("span", {
        className: "dshLimobUpdateBadge",
        title: "发现新版本 v" + update.latestVersion + "，打开本插件详情查看升级方式"
      }, "可更新 v" + update.latestVersion);
    }

    /** 插件详情页底部：版本、检查按钮、升级命令与发布页。 */
    function LimobUpdateSection(props) {
      var subject = props && props.subject;
      if (!isOwnBundleSubject(subject)) return null;
      var updatePair = useUpdateStatus();
      var update = updatePair[0];
      var setUpdate = updatePair[1];
      var copiedPair = react.useState(false);
      var copied = copiedPair[0];
      var setCopied = copiedPair[1];
      var installed = subject.pkg !== undefined && subject.pkg !== null && typeof subject.pkg.version === "string"
        ? subject.pkg.version
        : PLUGIN_VERSION;
      var checking = update !== undefined && update !== null && update.phase === "checking";
      var latest = update !== undefined && update !== null && typeof update.latestVersion === "string"
        ? ("v" + update.latestVersion)
        : (checking ? "检查中…" : "未知");
      var hint;
      if (update !== undefined && update !== null && update.phase === "error") {
        hint = "检查失败：" + update.message + "（不影响运行面板）";
      } else if (update !== undefined && update !== null && update.available) {
        hint = "发现新版本 v" + update.latestVersion + "，建议升级。";
      } else if (update !== undefined && update !== null && update.phase === "ready") {
        hint = "已是最新版本。";
      } else {
        hint = "正在检查 GitHub 更新…";
      }
      function handleCheckNow() {
        setUpdate({ phase: "checking" });
        checkForUpdateShared(true).then(function (result) {
          setUpdate(result);
        });
      }
      return h("section", { className: "dshLimobDetailSection" },
        h("div", { className: "dshLimobDetailTitle" }, "dsh-runner 更新"),
        h("div", { className: "dshLimobDetailMuted" }, "当前版本 v" + installed + " · GitHub 最新 " + latest),
        h("div", null, hint),
        h("div", { className: "dshLimobDetailMuted" },
          "升级方式：退出 DeepSeek Harness 后在 profile 目录执行下面的命令；或在「插件 → 添加插件」里粘贴 "
            + INSTALL_SPEC + " 重新安装（先卸载旧版）。"),
        h("code", { className: "dshLimobDetailCode" }, UPGRADE_COMMAND),
        h("div", { className: "dshLimobDetailActions" },
          h("button", { type: "button", className: "dshLimobDetailBtn", disabled: checking, onClick: handleCheckNow },
            checking ? "检查中…" : "检查更新"),
          h("button", {
            type: "button",
            className: "dshLimobDetailBtn",
            onClick: async () => {
              try { await copyTextToClipboard(UPGRADE_COMMAND); setCopied(true); }
              catch { setCopied('failed'); }
            }
          }, copied === 'failed' ? '复制失败，点击重试' : copied ? "已复制" : "复制升级命令"),
          h("a", {
            className: "dshLimobDetailBtn",
            href: GITHUB_RELEASES_PAGE,
            target: "_blank",
            rel: "noreferrer"
          }, "打开发布页")));
    }
    return { LimobUpdateBadge, LimobUpdateSection };
  }

  function createOverlayStore(rpc, { setTimeout, clearTimeout }, onNavigate = () => {}) {
    const listeners = new Set();
    let timer;
    let pending = false;
    let selecting = 0;
    let epoch = 0;
    let readSeq = 0;
    let navigationGeneration = 0;
    let navigationRunning = false;
    let navigationRetry;
    let state = { enabled: false, active: false, error: '', selectedProjectPath: '', loading: true };

    function navigationWanted() {
      return listeners.size > 0 && state.enabled && state.active;
    }
    async function navigationLoop(generation) {
      let since = null;
      try {
        while (generation === navigationGeneration && navigationWanted()) {
          const next = await rpc('overlay/next-navigation', { since });
          if (generation !== navigationGeneration) return;
          if (!Number.isInteger(next?.revision) || next.revision < 0) throw new Error('悬浮栏导航响应无效');
          since = next.revision;
          if (next.active === false) return;
          if (next.event) {
            try { onNavigate({ projectPath: next.event.projectPath, commandId: next.event.commandId }); }
            catch (error) { publish({ error: error.message }); }
          }
        }
      } catch {
        if (generation !== navigationGeneration || !navigationWanted()) return;
        navigationRetry = setTimeout(() => {
          navigationRetry = undefined;
          if (generation !== navigationGeneration || !navigationWanted()) return;
          navigationRunning = true;
          runNavigationLoop(generation);
        }, 1500);
      }
    }
    function runNavigationLoop(generation) {
      void navigationLoop(generation).finally(() => {
        if (generation === navigationGeneration) navigationRunning = false;
      });
    }
    function startNavigationWatcher() {
      if (navigationRunning || navigationRetry !== undefined || !navigationWanted()) return;
      navigationRunning = true;
      runNavigationLoop(++navigationGeneration);
    }
    function stopNavigationWatcher() {
      navigationGeneration += 1;
      navigationRunning = false;
      if (navigationRetry !== undefined) {
        clearTimeout(navigationRetry);
        navigationRetry = undefined;
      }
    }
    function syncNavigationWatcher() {
      if (navigationWanted()) startNavigationWatcher();
      else stopNavigationWatcher();
    }

    function publish(next) {
      state = Object.freeze({ ...state, ...next });
      for (const listener of listeners) listener();
      syncNavigationWatcher();
    }
    async function load() {
      if (pending || selecting) return state;
      const ticket = epoch;
      const seq = ++readSeq;
      try {
        const next = await rpc('overlay/status', {});
        if (ticket !== epoch || seq !== readSeq || pending || selecting) return state;
        publish({ ...next, error: next.error ?? '', loading: false });
      } catch (error) {
        if (ticket !== epoch || seq !== readSeq || pending || selecting) return state;
        publish({ error: error.message, loading: false });
      }
      return state;
    }
    async function setEnabled(enabled, projectPath) {
      if (pending) return state;
      pending = true;
      const ticket = ++epoch;
      publish({ error: '', loading: true });
      try {
        const next = await rpc('overlay/set-enabled', { enabled, projectPath });
        if (ticket !== epoch) return state;
        publish({ ...next, error: next.error ?? '', loading: false });
        if (next.error) throw new Error(next.error);
        return state;
      } catch (error) {
        if (ticket === epoch && !state.error) publish({ error: error.message, loading: false });
        throw error;
      } finally {
        pending = false;
        if (ticket === epoch) publish({});
      }
    }
    async function selectProject(projectPath) {
      const ticket = ++epoch;
      selecting += 1;
      try {
        const next = await rpc('overlay/select-project', { projectPath });
        if (ticket !== epoch) return state;
        publish({ ...next, error: next.error ?? '', loading: false });
        return state;
      } catch (error) {
        if (ticket !== epoch) return state;
        publish({ error: error.message });
        throw error;
      } finally {
        selecting -= 1;
      }
    }
    return {
      subscribe(listener) {
        listeners.add(listener);
        syncNavigationWatcher();
        if (!timer) {
          const poll = () => {
            timer = setTimeout(() => { if (listeners.size) { void load(); poll(); } }, 3000);
          };
          poll();
        }
        return () => {
          listeners.delete(listener);
          if (!listeners.size) {
            clearTimeout(timer);
            timer = undefined;
            syncNavigationWatcher();
          }
        };
      },
      snapshot: () => state,
      load,
      setEnabled,
      selectProject
    };
  }

  // 每次 apply 独立组装。组件只拿到所需接口，不保存 DSH 全局上下文。
  function createApplication({ react, portal, rpc, contextMenus, selectPanel, report, copyTextToClipboard,
    visibility, clock, version }) {
    const config = createConfigStore(rpc);
    const preferences = createPreferences(rpc);
    const navigation = createNavigation(selectPanel);
    const logs = createLogStreams(rpc, visibility, clock);
    const overlay = createOverlayStore(rpc, clock, target => {
      try { navigation.request(target); }
      catch (error) { report(error); }
    });
    const runnerStore = createRunnerStore(rpc, visibility, clock, revision => {
      if (revision !== config.revision) config.load().catch(report);
    });
    const { limobIcon, RunnerPanelIcon } = createIcons(react.createElement);
    const ui = { react, h: react.createElement, limobIcon };
    const useConfig = () => react.useSyncExternalStore(config.subscribe, config.snapshot);
    const useOverlay = () => react.useSyncExternalStore(overlay.subscribe, overlay.snapshot);
    const ResultAction = createResultAction({ ...ui, rpc });
    const editor = { ...ui, useConfig, loadConfig: config.load, mutate: config.mutate };
    const { ConfigEditor, LimobSettingsSection } = createConfigEditor({ ...editor, PLUGIN_VERSION: version });
    const Page = createRunnerPage({ ...editor, navigation, contextMenus, preferences, logs, rpc, runnerStore,
      copyTextToClipboard, ResultAction, ConfigEditor });
    const Header = createRunnerHeaderStatus({ ...ui, useConfig, logs, runnerStore, report, navigation,
      loadConfig: config.load, openPanel: () => selectPanel(PANEL_ID), ResultAction, preferences, portal, useOverlay, overlay });
    const Composer = createLimobComposerButton({ ...ui, portal, useConfig, loadConfig: config.load, ResultAction, runnerStore });
    const updates = createLimobUpdateBadge({ ...ui, checkForUpdateShared: createUpdateChecker(version),
      PLUGIN_VERSION: version, copyTextToClipboard });
    return { Page, Header, Composer, RunnerPanelIcon, LimobSettingsSection, ...updates,
      navigation, preferences, config, logs, overlay };
  }

  var css = "/* ============================================================================\n * dsh-runner 视觉系统（0.26.0）\n *\n * 设计原则：\n *  1. 只用 DSH 主题 token 推导表面/描边/文字色，深色与浅色同一套规则；\n *  2. 层级靠「留白 + 中性填充」表达，不靠彩色背景条和重描边；\n *  3. 状态色只用于状态（运行/失败/外部/警告），主按钮用品牌单色；\n *  4. 图标全部是 16 网格线性 SVG，不用文字符号当图标；\n *  5. 4px 间距节奏，控件尺寸统一（22/26/28px），焦点态、禁用态、加载态齐全。\n * ========================================================================== */\n\n/* ---- 0. 令牌 ---- */\n.dshRunnerPage,\n.dshRunnerHeaderFloat,\n.dshRunnerHeaderMenu,\n.dshRunnerLogBubble,\n.dshRunnerDialog,\n.dshLimobCfgPage,\n.dshLimobCfgModal,\n.dshLimobRunDock,\n.dshLimobRunMenu,\n.dshLimobDetailSection {\n  --drr-surface: var(--dsw-alias-bg-base);\n  --drr-raised: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, var(--dsw-alias-bg-base));\n  --drr-fill-1: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);\n  --drr-fill-2: color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);\n  --drr-fill-3: color-mix(in srgb, var(--dsw-alias-label-primary) 15%, transparent);\n  --drr-line: var(--dsw-alias-border-l1);\n  --drr-line-2: var(--dsw-alias-border-l2);\n  --drr-line-3: var(--dsw-alias-border-l3);\n  --drr-text: var(--dsw-alias-label-primary);\n  --drr-text-2: var(--dsw-alias-label-secondary);\n  --drr-text-3: var(--dsw-alias-label-tertiary);\n  --drr-brand: var(--dsw-alias-brand-primary);\n  --drr-on-brand: var(--dsw-alias-bg-base);\n  --drr-ok: var(--dsw-alias-state-success-primary);\n  --drr-warn: var(--dsw-alias-state-warn-primary);\n  --drr-error: var(--dsw-alias-state-error-primary);\n  --drr-idle: var(--dsw-alias-state-idle-primary);\n  --drr-ok-ink: color-mix(in srgb, var(--drr-ok) 52%, var(--drr-text));\n  --drr-warn-ink: color-mix(in srgb, var(--drr-warn) 55%, var(--drr-text));\n  --drr-error-ink: color-mix(in srgb, var(--drr-error) 70%, var(--drr-text));\n  --drr-r-xs: 6px;\n  --drr-r-sm: 8px;\n  --drr-r-md: 10px;\n  --drr-r-lg: 14px;\n  --drr-mono: ui-monospace, \"SF Mono\", \"Cascadia Mono\", \"Segoe UI Mono\", Consolas, \"Liberation Mono\", monospace;\n  --drr-ease: cubic-bezier(.22, .61, .36, 1);\n  --drr-ease-in-out: cubic-bezier(.4, 0, .2, 1);\n  /* 阴影只声明一次：颜色随 color-scheme 走，浅色下更轻，深色下更深 */\n  --drr-shadow-1: light-dark(rgba(15, 17, 21, .16), rgba(0, 0, 0, .55));\n  --drr-shadow-2: light-dark(rgba(15, 17, 21, .09), rgba(0, 0, 0, .35));\n  --drr-shadow-pop: 0 18px 44px -14px var(--drr-shadow-1), 0 4px 12px -6px var(--drr-shadow-2);\n  --drr-shadow-sm: 0 1px 2px light-dark(rgba(15, 17, 21, .12), rgba(0, 0, 0, .25));\n}\n\n/* ---- 1. 通用交互底座 ---- */\n.dshRunnerPage,\n.dshRunnerDialog,\n.dshLimobCfgPage,\n.dshLimobRunDock,\n.dshLimobDetailSection {\n  font-family: inherit;\n  -webkit-font-smoothing: antialiased;\n  color: var(--drr-text);\n}\n.dshRunnerPage *,\n.dshRunnerDialog *,\n.dshLimobCfgPage *,\n.dshLimobCfgModal *,\n.dshLimobRunDock *,\n.dshLimobRunMenu *,\n.dshRunnerHeaderFloat *,\n.dshRunnerLogBubble *,\n.dshLimobDetailSection * { box-sizing: border-box; }\n\n.dshRunnerPage ::selection,\n.dshRunnerDialog ::selection,\n.dshLimobCfgPage ::selection,\n.dshLimobCfgModal ::selection,\n.dshLimobRunMenu ::selection,\n.dshRunnerLogBubble ::selection,\n.dshLimobDetailSection ::selection {\n  background: color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);\n}\n\n/* 细滚动条，深浅主题都跟随文字色 */\n.dshRunnerList,\n.dshRunnerPre,\n.dshLimobRunMenu,\n.dshLimobCfgModal,\n.dshRunnerDialog,\n.dshRunnerLogBubbleBody,\n.dshLimobTextarea,\n.dshRunnerHeaderFloat { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--drr-text) 20%, transparent) transparent; }\n.dshRunnerList::-webkit-scrollbar,\n.dshRunnerPre::-webkit-scrollbar,\n.dshLimobRunMenu::-webkit-scrollbar,\n.dshLimobCfgModal::-webkit-scrollbar,\n.dshRunnerDialog::-webkit-scrollbar,\n.dshRunnerLogBubbleBody::-webkit-scrollbar { width: 10px; height: 10px; }\n.dshRunnerList::-webkit-scrollbar-thumb,\n.dshRunnerPre::-webkit-scrollbar-thumb,\n.dshLimobRunMenu::-webkit-scrollbar-thumb,\n.dshLimobCfgModal::-webkit-scrollbar-thumb,\n.dshRunnerDialog::-webkit-scrollbar-thumb,\n.dshRunnerLogBubbleBody::-webkit-scrollbar-thumb {\n  background: color-mix(in srgb, var(--drr-text) 18%, transparent);\n  background-clip: content-box;\n  border: 3px solid transparent;\n  border-radius: 999px;\n}\n.dshRunnerList::-webkit-scrollbar-thumb:hover,\n.dshRunnerPre::-webkit-scrollbar-thumb:hover,\n.dshLimobRunMenu::-webkit-scrollbar-thumb:hover,\n.dshLimobCfgModal::-webkit-scrollbar-thumb:hover,\n.dshRunnerDialog::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--drr-text) 30%, transparent); background-clip: content-box; }\n.dshRunnerList::-webkit-scrollbar-track,\n.dshRunnerPre::-webkit-scrollbar-track,\n.dshLimobRunMenu::-webkit-scrollbar-track,\n.dshLimobCfgModal::-webkit-scrollbar-track,\n.dshRunnerDialog::-webkit-scrollbar-track { background: transparent; }\n\n.dshRunnerPage button:focus-visible,\n.dshRunnerDialog button:focus-visible,\n.dshLimobCfgPage button:focus-visible,\n.dshLimobCfgModal button:focus-visible,\n.dshLimobRunDock button:focus-visible,\n.dshLimobRunMenu button:focus-visible,\n.dshRunnerHeaderFloat button:focus-visible,\n.dshRunnerLogBubble button:focus-visible,\n.dshLimobDetailSection a:focus-visible,\n.dshRunnerDialog [tabindex]:focus-visible {\n  outline: 2px solid color-mix(in srgb, var(--drr-brand) 55%, transparent);\n  outline-offset: 2px;\n}\n\n@keyframes drr-pop { from { opacity: 0; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } }\n@keyframes drr-fade { from { opacity: 0; } to { opacity: 1; } }\n@keyframes drr-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .35; } }\n@keyframes drr-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }\n\n/* ---- 2. 按钮 ---- */\n.dshLimobCfgBtn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  height: 28px;\n  padding: 0 11px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: var(--drr-r-sm);\n  background: transparent;\n  color: var(--drr-text);\n  font: inherit;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color .14s var(--drr-ease), border-color .14s var(--drr-ease), color .14s var(--drr-ease), opacity .14s var(--drr-ease);\n}\n.dshLimobCfgBtn > svg { width: 14px; height: 14px; flex: none; }\n.dshLimobCfgBtn:hover:not([disabled]) { background: var(--drr-fill-1); }\n.dshLimobCfgBtn:active:not([disabled]) { background: var(--drr-fill-2); }\n.dshLimobCfgBtn[disabled] { opacity: .42; cursor: default; }\n.dshLimobCfgBtnPrimary {\n  border-color: transparent;\n  background: var(--drr-brand);\n  color: var(--drr-on-brand);\n  font-weight: 600;\n}\n.dshLimobCfgBtnPrimary:hover:not([disabled]) { background: color-mix(in srgb, var(--drr-brand) 88%, transparent); }\n.dshLimobCfgBtnPrimary:active:not([disabled]) { background: color-mix(in srgb, var(--drr-brand) 78%, transparent); }\n.dshLimobCfgBtnDanger { border-color: color-mix(in srgb, var(--drr-error) 38%, transparent); color: var(--drr-error-ink); }\n.dshLimobCfgBtnDanger:hover:not([disabled]) { background: color-mix(in srgb, var(--drr-error) 12%, transparent); }\n.dshLimobCfgBtnDangerSolid { border-color: transparent; background: color-mix(in srgb, var(--drr-error) 80%, #000); color: #fff; font-weight: 600; }\n.dshLimobCfgBtnDangerSolid:hover:not([disabled]) { background: color-mix(in srgb, var(--drr-error) 68%, #000); }\n.dshLimobCfgBtnGhost { height: 26px; padding: 0 8px; border-color: transparent; color: var(--drr-text-2); }\n.dshLimobCfgBtnGhost:hover:not([disabled]) { color: var(--drr-text); background: var(--drr-fill-1); }\n\n.dshLimobIconBtn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 26px;\n  height: 26px;\n  padding: 0;\n  border: 0;\n  border-radius: 7px;\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  line-height: 1;\n  cursor: pointer;\n  transition: background-color .14s var(--drr-ease), color .14s var(--drr-ease), opacity .14s var(--drr-ease);\n}\n.dshLimobIconBtn > svg { width: 15px; height: 15px; }\n.dshLimobIconBtn:hover:not([disabled]) { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshLimobIconBtn:active:not([disabled]) { background: var(--drr-fill-2); }\n.dshLimobIconBtn[disabled] { opacity: .28; cursor: default; }\n.dshLimobIconBtn[data-danger=\"true\"]:hover:not([disabled]) { background: color-mix(in srgb, var(--drr-error) 14%, transparent); color: var(--drr-error-ink); }\n\n.dshRunnerMiniBtn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 4px;\n  height: 24px;\n  padding: 0 8px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: 7px;\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  font-size: 11px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color .14s var(--drr-ease), color .14s var(--drr-ease), border-color .14s var(--drr-ease), opacity .14s var(--drr-ease);\n}\n.dshRunnerMiniBtn > svg { width: 13px; height: 13px; flex: none; }\n.dshRunnerMiniBtn:hover:not([disabled]) { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshRunnerMiniBtn[disabled] { opacity: .35; cursor: default; }\n.dshRunnerMiniBtn[data-action=\"stop\"]:hover:not([disabled]) { color: var(--drr-error-ink); background: color-mix(in srgb, var(--drr-error) 12%, transparent); border-color: color-mix(in srgb, var(--drr-error) 30%, transparent); }\n.dshRunnerMiniBtn[data-action=\"adopt\"]:hover:not([disabled]) { color: var(--drr-warn-ink); background: color-mix(in srgb, var(--drr-warn) 12%, transparent); border-color: color-mix(in srgb, var(--drr-warn) 32%, transparent); }\n\n.dshRunnerOpenError { position: absolute; z-index: 10002; right: 0; top: 100%; width: 240px; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-state-error-primary); box-shadow: 0 6px 20px rgba(0,0,0,.2); font-size: 11px; line-height: 16px; white-space: normal; }\n/* ---- 3. 标签 / 开关 / 表单控件 ---- */\n.dshLimobTag {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 17px;\n  padding: 0 6px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: 999px;\n  background: transparent;\n  color: var(--drr-text-2);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n  max-width: 16em;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n.dshLimobTag[data-scope=\"project\"] { background: var(--drr-fill-1); color: var(--drr-text-2); }\n.dshLimobTag[data-current=\"true\"] { border-color: transparent; background: var(--drr-fill-2); color: var(--drr-text); font-weight: 600; }\n\n.dshLimobSwitch {\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  font-size: 11.5px;\n  line-height: 16px;\n  color: var(--drr-text-2);\n  user-select: none;\n  cursor: pointer;\n  position: relative;\n  white-space: nowrap;\n}\n.dshLimobSwitch input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }\n.dshLimobSwitchTrack {\n  width: 36px;\n  height: 20px;\n  border-radius: 999px;\n  background: var(--drr-fill-3);\n  position: relative;\n  flex: none;\n  transition: background-color .16s var(--drr-ease);\n}\n.dshLimobSwitchTrack::after {\n  content: \"\";\n  position: absolute;\n  top: 2px;\n  left: 2px;\n  width: 16px;\n  height: 16px;\n  border-radius: 50%;\n  background: var(--drr-surface);\n  box-shadow: var(--drr-shadow-sm);\n  transition: transform .16s var(--drr-ease);\n}\n.dshLimobSwitch input:checked + .dshLimobSwitchTrack { background: var(--drr-brand); }\n.dshLimobSwitch input:checked + .dshLimobSwitchTrack::after { transform: translateX(16px); background: var(--drr-on-brand); }\n.dshLimobSwitch input:focus-visible + .dshLimobSwitchTrack { outline: 2px solid color-mix(in srgb, var(--drr-brand) 55%, transparent); outline-offset: 2px; }\n.dshLimobSwitch:hover .dshLimobSwitchTrack { background: var(--drr-fill-3); }\n.dshLimobSwitch:hover input:checked + .dshLimobSwitchTrack { background: color-mix(in srgb, var(--drr-brand) 88%, transparent); }\n\n.dshLimobInput,\n.dshLimobTextarea,\n.dshLimobSelect {\n  width: 100%;\n  box-sizing: border-box;\n  min-width: 0;\n  border: 1px solid var(--drr-line-2);\n  border-radius: var(--drr-r-sm);\n  background: color-mix(in srgb, var(--drr-text) 3%, var(--drr-surface));\n  color: var(--drr-text);\n  font: inherit;\n  font-size: 12px;\n  line-height: 18px;\n  padding: 5px 9px;\n  transition: border-color .14s var(--drr-ease), box-shadow .14s var(--drr-ease), background-color .14s var(--drr-ease);\n}\n.dshLimobInput { height: 30px; }\n.dshLimobTextarea {\n  min-height: 66px;\n  resize: vertical;\n  font-family: var(--drr-mono);\n  font-size: 11.5px;\n  line-height: 17px;\n  padding: 7px 9px;\n}\n.dshLimobInput::placeholder,\n.dshLimobTextarea::placeholder { color: var(--drr-text-3); }\n.dshLimobInput:hover,\n.dshLimobTextarea:hover,\n.dshLimobSelect:hover { border-color: var(--drr-line-3); }\n.dshLimobInput:focus,\n.dshLimobTextarea:focus,\n.dshLimobSelect:focus {\n  outline: none;\n  border-color: color-mix(in srgb, var(--drr-brand) 55%, transparent);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-brand) 10%, transparent);\n}\n.dshLimobSelect { height: 30px; padding-right: 6px; }\n.dshLimobCfgModal input[type=\"checkbox\"],\n.dshLimobCfgPage input[type=\"checkbox\"] { accent-color: var(--drr-brand); }\n\n.dshLimobSegment {\n  display: inline-flex;\n  gap: 2px;\n  padding: 2px;\n  border: 0;\n  border-radius: var(--drr-r-sm);\n  background: var(--drr-fill-1);\n  flex: none;\n}\n.dshLimobSegment button {\n  border: 0;\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  font-size: 11.5px;\n  font-weight: 500;\n  line-height: 1;\n  height: 24px;\n  padding: 0 11px;\n  border-radius: 6px;\n  cursor: pointer;\n  transition: background-color .14s var(--drr-ease), color .14s var(--drr-ease);\n}\n.dshLimobSegment button:hover { color: var(--drr-text); }\n.dshLimobSegment button[data-active=\"true\"] { background: var(--drr-fill-3); color: var(--drr-text); font-weight: 600; }\n\n.dshLimobLinkBtn {\n  border: 0;\n  background: transparent;\n  color: var(--drr-brand);\n  font: inherit;\n  font-size: 11px;\n  font-weight: 500;\n  line-height: 16px;\n  padding: 0;\n  cursor: pointer;\n  text-decoration: underline;\n  text-underline-offset: 2px;\n  text-decoration-color: color-mix(in srgb, var(--drr-brand) 35%, transparent);\n}\n.dshLimobLinkBtn:hover { text-decoration-color: currentColor; }\n\n/* ---- 4. 输入框下方的「运行」按钮与快捷菜单 ---- */\n.dshLimobRunDock { position: relative; display: flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }\n.dshLimobRunBtn {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 26px;\n  padding: 0 9px 0 8px;\n  border: 0;\n  border-radius: var(--drr-r-sm);\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  font-size: 11.5px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  white-space: nowrap;\n  user-select: none;\n  transition: background-color .14s var(--drr-ease), color .14s var(--drr-ease);\n}\n.dshLimobRunBtn > svg { width: 13px; height: 13px; flex: none; }\n.dshLimobRunBtn:hover { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshLimobRunBtn:active { background: var(--drr-fill-2); }\n.dshLimobRunBtn[data-busy=\"true\"] { cursor: progress; color: var(--drr-text-3); }\n.dshLimobRunStatus {\n  display: inline-flex;\n  align-items: center;\n  min-width: 0;\n  font-size: 11px;\n  line-height: 16px;\n  color: var(--drr-text-3);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n.dshLimobRunStatus[data-phase=\"error\"] { color: var(--drr-error-ink); }\n\n.dshLimobRunMenu {\n  position: fixed;\n  z-index: 1000;\n  box-sizing: border-box;\n  min-width: 300px;\n  max-width: min(420px, 92vw);\n  max-height: min(58vh, 520px);\n  overflow: auto;\n  padding: 7px;\n  border: 0;\n  border-radius: var(--drr-r-md);\n  background: var(--dsw-alias-bg-layer-1);\n  box-shadow: var(--drr-shadow-pop);\n  color: var(--drr-text);\n  font-family: inherit;\n  font-size: 12px;\n  line-height: 18px;\n  animation: drr-pop .16s var(--drr-ease);\n}\n.dshLimobRunMenuTitle {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 6px 8px 7px;\n  font-size: 11.5px;\n  font-weight: 600;\n  color: var(--drr-text);\n  user-select: none;\n  min-width: 0;\n}\n.dshLimobRunMenuTitle > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dshLimobRunMenuTitle > span:last-child { font-weight: 400; font-size: 10.5px; color: var(--drr-text-3); font-family: var(--drr-mono); }\n.dshLimobRunRow {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  box-sizing: border-box;\n  padding: 7px 8px;\n  border-radius: var(--drr-r-sm);\n  min-width: 0;\n  transition: background-color .12s var(--drr-ease);\n}\n.dshLimobRunRow:hover { background: var(--drr-fill-1); }\n.dshLimobRunRowMain { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }\n.dshLimobRunItemTitleLine { display: flex; align-items: center; gap: 6px; min-width: 0; }\n.dshLimobRunItemTitleLine .dshRunnerDot { margin-top: 0; width: 6px; height: 6px; align-self: center; }\n.dshLimobRunItemTitle { font-size: 12.5px; font-weight: 500; line-height: 17px; color: var(--drr-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }\n.dshLimobRunItemState { font-family: inherit; color: var(--drr-text-3); }\n.dshLimobRunItemState[data-status=\"running\"] { color: var(--drr-ok-ink); }\n.dshLimobRunItemState[data-status=\"starting\"], .dshLimobRunItemState[data-status=\"stopping\"], .dshLimobRunItemState[data-status=\"external\"] { color: var(--drr-warn-ink); }\n.dshLimobRunItemState:is([data-status=\"failed\"], [data-status=\"stop-failed\"]), .dshLimobRunItemState[data-status=\"exited\"] { color: var(--drr-error-ink); }\n.dshLimobRunItemCmd { font-size: 11px; line-height: 14px; color: var(--drr-text-3); font-family: var(--drr-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshLimobRunRowActions { display: flex; align-items: center; gap: 1px; flex: none; }\n.dshLimobRunRowActions .dshLimobIconBtn { width: 24px; height: 24px; border-radius: 6px; }\n.dshLimobRunSep { height: 1px; margin: 6px 4px; background: var(--drr-line); }\n.dshLimobRunHint { padding: 6px 8px 4px; font-size: 10.5px; line-height: 15px; color: var(--drr-text-3); user-select: none; }\n.dshLimobRunEmpty { display: flex; flex-direction: column; gap: 6px; padding: 12px 10px; font-size: 11.5px; line-height: 17px; color: var(--drr-text-3); }\n\n/* ---- 5. 设置页 / 配置编辑器 ---- */\n.dshLimobCfgPage {\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  width: 100%;\n  max-width: 940px;\n  padding: 18px 20px 28px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--drr-text);\n}\n.dshLimobPageHead { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 0 0 14px; border-bottom: 1px solid var(--drr-line); }\n.dshLimobPageTitle { font-size: 15px; font-weight: 600; line-height: 21px; letter-spacing: -.01em; }\n.dshLimobPageSub { margin-top: 3px; font-size: 11.5px; line-height: 16px; color: var(--drr-text-3); }\n.dshLimobPageVersion { flex: none; padding-top: 3px; font-size: 10.5px; line-height: 16px; color: var(--drr-text-3); font-family: var(--drr-mono); }\n.dshLimobCfg { display: flex; flex-direction: column; gap: 12px; min-width: 0; }\n.dshLimobCfgToolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-width: 0; }\n.dshLimobCfgStat { flex: 1 1 200px; min-width: 0; font-size: 11.5px; line-height: 16px; color: var(--drr-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }\n.dshLimobCmdList {\n  display: flex;\n  flex-direction: column;\n  border: 1px solid var(--drr-line);\n  border-radius: var(--drr-r-md);\n  overflow: hidden;\n  background: var(--drr-surface);\n}\n.dshLimobCmdRow {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  padding: 10px 10px 10px 14px;\n  border-bottom: 1px solid var(--drr-line);\n  min-width: 0;\n  transition: background-color .12s var(--drr-ease);\n}\n.dshLimobCmdRow:last-child { border-bottom: 0; }\n.dshLimobCmdRow:hover { background: var(--drr-fill-1); }\n.dshLimobCmdRow[data-disabled=\"true\"] { opacity: .5; }\n.dshLimobCmdMain { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; cursor: pointer; }\n.dshLimobCmdTitleLine { display: flex; align-items: center; gap: 7px; min-width: 0; }\n.dshLimobCmdTitle { font-size: 13px; font-weight: 500; line-height: 17px; color: var(--drr-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshLimobCmdPreview { font-size: 11px; line-height: 14px; color: var(--drr-text-3); font-family: var(--drr-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshLimobCmdActions { display: flex; align-items: center; gap: 2px; flex: none; }\n.dshLimobCmdActions .dshLimobIconBtn { width: 25px; height: 25px; }\n.dshLimobCfgEmpty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 30px 14px; text-align: center; font-size: 11.5px; line-height: 17px; color: var(--drr-text-3); }\n.dshLimobCfgForm {\n  display: flex;\n  flex-direction: column;\n  gap: 13px;\n  padding: 16px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: var(--drr-r-md);\n  background: var(--drr-raised);\n  animation: drr-pop .16s var(--drr-ease);\n}\n.dshLimobCfgFormTop { display: flex; align-items: center; justify-content: space-between; gap: 10px; }\n.dshLimobCfgFormTitle { font-size: 13px; font-weight: 600; line-height: 18px; letter-spacing: -.005em; }\n.dshLimobFormGrid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px 14px; }\n.dshLimobFormField { display: flex; flex-direction: column; gap: 5px; min-width: 0; }\n.dshLimobFormField[data-wide=\"true\"] { grid-column: 1 / -1; }\n.dshLimobFormField > span { font-size: 11px; line-height: 14px; font-weight: 500; color: var(--drr-text-2); }\n.dshLimobFormRow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }\n.dshLimobFormRow .dshLimobSelect { flex: 1 1 200px; }\n.dshLimobFormFoot { position: sticky; bottom: 0; z-index: 2; display: flex; align-items: center; gap: 8px; justify-content: flex-end; min-height: 40px; margin: 0 -16px -16px; padding: 8px 16px 10px; border-top: 1px solid var(--drr-line); border-radius: 0 0 var(--drr-r-md) var(--drr-r-md); background: var(--drr-raised); }\n.dshLimobFormError { margin-right: auto; color: var(--drr-error-ink); font-size: 11.5px; line-height: 16px; word-break: break-word; }\n.dshLimobCfgError { color: var(--drr-error-ink); font-size: 11.5px; line-height: 16px; word-break: break-word; }\n.dshLimobCfgNotice { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; padding: 5px 10px; border-radius: 999px; color: var(--drr-ok-ink); background: color-mix(in srgb, var(--drr-ok) 12%, transparent); font-size: 11.5px; line-height: 16px; animation: drr-fade .16s var(--drr-ease); }\n.dshLimobFieldHint { font-size: 10.5px; line-height: 15px; color: var(--drr-text-3); }\n.dshLimobDepList { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 2px; }\n.dshLimobDepItem {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  max-width: 100%;\n  height: 26px;\n  padding: 0 9px 0 6px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: 999px;\n  font-size: 11.5px;\n  line-height: 1;\n  color: var(--drr-text-2);\n  cursor: pointer;\n  transition: background-color .12s var(--drr-ease), border-color .12s var(--drr-ease), color .12s var(--drr-ease);\n}\n.dshLimobDepItem:hover { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshLimobDepItem:has(input:checked) { border-color: color-mix(in srgb, var(--drr-brand) 40%, transparent); background: color-mix(in srgb, var(--drr-brand) 10%, transparent); color: var(--drr-text); }\n.dshLimobDepItem input { margin: 0; }\n.dshLimobDepItem span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n\n/* 命令配置弹窗 */\n.dshLimobCfgModalBackdrop {\n  pointer-events: auto;\n  position: fixed;\n  inset: 0;\n  z-index: 1000;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 24px;\n  background: color-mix(in srgb, #000 44%, transparent);\n  animation: drr-fade .14s var(--drr-ease);\n}\n.dshLimobCfgModal {\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n  width: min(800px, 94vw);\n  max-height: min(88vh, 860px);\n  overflow: auto;\n  border: 0;\n  border-radius: var(--drr-r-lg);\n  background: var(--dsw-alias-bg-layer-1);\n  box-shadow: var(--drr-shadow-pop);\n  animation: drr-pop .18s var(--drr-ease);\n}\n.dshLimobCfgModalHead {\n  position: sticky;\n  top: 0;\n  z-index: 3;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 13px 14px 13px 20px;\n  border-bottom: 1px solid var(--drr-line);\n  background: var(--dsw-alias-bg-layer-1);\n}\n.dshLimobCfgModalTitle { display: flex; flex-direction: column; gap: 1px; min-width: 0; }\n.dshLimobCfgModalTitle > span:first-child { font-size: 13.5px; font-weight: 600; line-height: 19px; }\n.dshLimobCfgModalTitle > span:last-child { font-size: 10.5px; line-height: 14px; color: var(--drr-text-3); }\n.dshLimobCfgModalBody { padding: 16px 20px 20px; }\n\n/* ---- 6. 运行面板 ---- */\n.dshRunnerPage {\n  display: flex;\n  flex-direction: column;\n  box-sizing: border-box;\n  width: 100%;\n  height: 100%;\n  min-height: 0;\n  padding: 16px 18px 12px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--drr-text);\n}\n.dshRunnerHead { display: flex; align-items: flex-start; gap: 16px; flex: none; padding: 0 2px 13px; min-width: 0; }\n.dshRunnerHeadMain { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }\n.dshRunnerTitle { font-size: 17px; font-weight: 600; line-height: 22px; letter-spacing: -.012em; color: var(--drr-text); }\n.dshRunnerSub { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; min-width: 0; font-size: 11.5px; line-height: 16px; color: var(--drr-text-3); }\n.dshRunnerProject { font-size: 11.5px; font-weight: 500; color: var(--drr-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 32ch; }\n.dshRunnerSepDot { width: 2px; height: 2px; border-radius: 50%; background: currentColor; opacity: .55; flex: none; }\n.dshRunnerSummary { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }\n.dshRunnerSummaryDot { width: 6px; height: 6px; border-radius: 50%; background: var(--drr-idle); flex: none; }\n.dshRunnerSummary[data-tone=\"running\"] .dshRunnerSummaryDot { background: var(--drr-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-ok) 16%, transparent); }\n.dshRunnerSummary[data-tone=\"failed\"] .dshRunnerSummaryDot { background: var(--drr-error); }\n.dshRunnerSummary[data-tone=\"external\"] .dshRunnerSummaryDot { background: var(--drr-warn); }\n.dshRunnerToolbar { display: flex; align-items: center; gap: 8px; flex: none; }\n.dshRunnerBody { display: grid; grid-template-columns: minmax(300px, 43%) minmax(0, 1fr); gap: 16px; flex: 1; min-height: 0; }\n@media (max-width: 900px) {\n  .dshRunnerBody { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1.35fr) minmax(0, 1fr); }\n  .dshRunnerList { padding-right: 2px; }\n}\n\n.dshRunnerList { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: auto; padding: 0 6px 20px 2px; }\n.dshRunnerSection { --drr-section-bg: color-mix(in srgb, var(--drr-group) 10%, var(--drr-surface)); display: flex; flex-direction: column; gap: 1px; flex: none; min-width: 0; padding: 6px; border-radius: 12px; background: var(--drr-section-bg); }\n.dshRunnerSection + .dshRunnerSection { margin-top: 10px; }\n@media (forced-colors: active) { .dshRunnerSection { outline: 1px solid CanvasText; } }\n.dshRunnerSectionHead {\n  position: sticky;\n  top: 0;\n  z-index: 2;\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 7px;\n  padding: 5px 6px 7px 2px;\n  min-width: 0;\n  background: var(--drr-section-bg);\n  border-radius: 8px;\n}\n.dshRunnerSectionToggle {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 20px;\n  height: 20px;\n  padding: 0;\n  border: 0;\n  border-radius: var(--drr-r-xs);\n  background: transparent;\n  color: var(--drr-text-3);\n  cursor: pointer;\n  transition: background-color .12s var(--drr-ease), color .12s var(--drr-ease);\n}\n.dshRunnerSectionToggle > svg { width: 14px; height: 14px; transition: transform .16s var(--drr-ease); }\n.dshRunnerSectionToggle[aria-expanded=\"false\"] > svg { transform: rotate(-90deg); }\n.dshRunnerSectionToggle:hover { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshRunnerColorRow { display: flex; align-items: center; gap: 5px; padding: 4px 8px 8px; flex-wrap: wrap; }\n.dshRunnerColorLabel { margin-right: 3px; font-size: 10.5px; line-height: 1; color: var(--drr-text-3); }\n.dshRunnerColorChip { width: 16px; height: 16px; padding: 0; border: 0; border-radius: 50%; cursor: pointer; opacity: .9; transition: transform .14s var(--drr-ease), box-shadow .14s var(--drr-ease); }\n.dshRunnerColorChip:hover { transform: scale(1.12); box-shadow: 0 0 0 2px var(--drr-surface), 0 0 0 3.5px currentColor; }\n.dshRunnerColorAuto {\n  height: 20px;\n  margin-left: 2px;\n  padding: 0 8px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: 999px;\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  font-size: 10.5px;\n  line-height: 1;\n  cursor: pointer;\n}\n.dshRunnerColorAuto:hover { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshRunnerSectionInfo { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 150px; }\n.dshRunnerSectionTitleLine { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }\n.dshRunnerSectionTitle { font-size: 13px; font-weight: 600; line-height: 17px; color: var(--drr-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerSectionPath { font-size: 11px; line-height: 14px; color: var(--drr-text-3); font-family: var(--drr-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerSectionCount {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 16px;\n  padding: 0 6px;\n  border-radius: 999px;\n  background: var(--drr-fill-1);\n  color: var(--drr-text-2);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n.dshRunnerSectionCount[data-tone=\"active\"] { background: color-mix(in srgb, var(--drr-ok) 14%, transparent); color: var(--drr-ok-ink); }\n.dshRunnerSectionIssue {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 16px;\n  padding: 0 6px;\n  border-radius: 999px;\n  background: color-mix(in srgb, var(--drr-warn) 12%, transparent);\n  color: var(--drr-warn-ink);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n}\n.dshRunnerSectionActions { display: flex; align-items: center; gap: 6px; flex: none; margin-inline-start: auto; }\n.dshRunnerSectionActions .dshLimobIconBtn { width: 26px; height: 26px; border-radius: 7px; color: var(--drr-text-2); }\n.dshRunnerSectionActions .dshLimobIconBtn:hover:not([disabled]) { background: var(--drr-fill-1); color: var(--drr-text); }\n.dshRunnerSectionEmpty { padding: 10px 6px 12px; font-size: 11px; line-height: 16px; color: var(--drr-text-3); }\n\n.dshRunnerRow {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-height: 48px;\n  padding: 9px 8px 9px 10px;\n  border-bottom: 1px solid var(--drr-line);\n  border-radius: var(--drr-r-sm);\n  min-width: 0;\n  cursor: pointer;\n  transition: background-color .12s var(--drr-ease), box-shadow .12s var(--drr-ease);\n}\n.dshRunnerDeleteConfirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; line-height: 1.5; color: var(--drr-text-2); }\n.dshRunnerDeleteConfirm > span { flex-basis: 100%; overflow-wrap: anywhere; }\n.dshRunnerRow:focus-visible { outline: 2px solid var(--drr-brand); outline-offset: -2px; }\n.dshRunnerRow:last-child { border-bottom-color: transparent; }\n.dshRunnerRow:hover { background: var(--drr-fill-1); }\n.dshRunnerRow:active { background: var(--drr-fill-2); }\n.dshRunnerRow[data-selected=\"true\"] { background: color-mix(in srgb, var(--drr-brand) 7%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--drr-brand) 36%, var(--drr-line-2)); }\n.dshRunnerRow[data-disabled=\"true\"] { opacity: .5; }\n.dshRunnerRow .dshRunnerDot { margin-top: 0; }\n.dshRunnerDot {\n  flex: none;\n  width: 7px;\n  height: 7px;\n  margin-top: 6px;\n  border-radius: 50%;\n  background: transparent;\n  box-shadow: inset 0 0 0 1.5px var(--drr-idle);\n  transition: background-color .16s var(--drr-ease), box-shadow .16s var(--drr-ease);\n}\n.dshRunnerDot[data-status=\"queued\"] { background: var(--drr-text-3); box-shadow: none; }\n.dshRunnerDot[data-status=\"starting\"],\n.dshRunnerDot[data-status=\"stopping\"] { background: var(--drr-warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-warn) 18%, transparent); animation: drr-pulse 1.6s ease-in-out infinite; }\n.dshRunnerDot[data-status=\"external\"] { background: var(--drr-warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-warn) 18%, transparent); }\n.dshRunnerDot[data-status=\"running\"] { background: var(--drr-ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-ok) 18%, transparent); }\n.dshRunnerDot:is([data-status=\"failed\"], [data-status=\"stop-failed\"]),\n.dshRunnerDot[data-status=\"exited\"] { background: var(--drr-error); box-shadow: 0 0 0 3px color-mix(in srgb, var(--drr-error) 16%, transparent); }\n.dshRunnerRowMain { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }\n.dshRunnerRowTitle { display: flex; align-items: center; gap: 8px; min-width: 0; }\n.dshRunnerRowTitleText { font-size: 13px; font-weight: 600; line-height: 18px; letter-spacing: -.005em; color: var(--drr-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }\n.dshRunnerRowTitle .dshLimobTag { height: 16px; padding: 0 5px; border-color: var(--drr-line); color: var(--drr-text-3); font-size: 10px; }\n.dshRunnerRowTitle .dshRunnerTagExternal { height: 16px; font-size: 10px; }\n.dshRunnerState {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 18px;\n  padding: 0 7px;\n  border-radius: 999px;\n  background: var(--drr-fill-1);\n  color: var(--drr-text-2);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n}\n.dshRunnerState[data-status=\"running\"] { background: color-mix(in srgb, var(--drr-ok) 13%, transparent); color: var(--drr-ok-ink); }\n.dshRunnerState[data-status=\"queued\"] { color: var(--drr-text-2); }\n.dshRunnerState[data-status=\"starting\"],\n.dshRunnerState[data-status=\"stopping\"] { background: color-mix(in srgb, var(--drr-warn) 13%, transparent); color: var(--drr-warn-ink); }\n.dshRunnerState[data-status=\"external\"] { background: color-mix(in srgb, var(--drr-warn) 13%, transparent); color: var(--drr-warn-ink); }\n.dshRunnerState:is([data-status=\"failed\"], [data-status=\"stop-failed\"]),\n.dshRunnerState[data-status=\"exited\"] { background: color-mix(in srgb, var(--drr-error) 12%, transparent); color: var(--drr-error-ink); }\n.dshRunnerRowMetaLine { display: flex; align-items: center; gap: 8px; min-width: 0; padding-left: 15px; overflow: hidden; }\n.dshRunnerRowStatus { flex: none; font-size: 11px; font-weight: 500; line-height: 15px; color: var(--drr-text-3); white-space: nowrap; }\n.dshRunnerRowStatus[data-status=\"running\"] { color: var(--drr-ok-ink); }\n.dshRunnerRowStatus[data-status=\"queued\"] { color: var(--drr-text-2); }\n.dshRunnerRowStatus[data-status=\"starting\"],\n.dshRunnerRowStatus[data-status=\"stopping\"],\n.dshRunnerRowStatus[data-status=\"external\"] { color: var(--drr-warn-ink); }\n.dshRunnerRowStatus:is([data-status=\"failed\"], [data-status=\"stop-failed\"]),\n.dshRunnerRowStatus[data-status=\"exited\"] { color: var(--drr-error-ink); }\n.dshRunnerRowMeta { display: flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 11px; line-height: 14px; font-variant-numeric: tabular-nums; }\n.dshRunnerRow .dshRunnerStatusText { min-width: 0; overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerStatusText { color: var(--drr-text-3); white-space: nowrap; }\n.dshRunnerStatusText[data-status=\"external\"] { color: var(--drr-warn-ink); }\n.dshRunnerPort {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 16px;\n  padding: 0 5px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: 5px;\n  color: var(--drr-text-2);\n  font-family: var(--drr-mono);\n  font-size: 10.5px;\n  line-height: 1;\n  white-space: nowrap;\n}\n.dshRunnerPortWarn { border-color: color-mix(in srgb, var(--drr-warn) 42%, transparent); background: color-mix(in srgb, var(--drr-warn) 10%, transparent); color: var(--drr-warn-ink); }\n.dshRunnerRowActions { display: flex; align-items: center; gap: 6px; flex: none; align-self: center; }\n.dshRunnerRowActions .dshLimobIconBtn { width: 24px; height: 24px; border-radius: 7px; }\n.dshRunnerTagExternal {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 17px;\n  padding: 0 6px;\n  border-radius: 999px;\n  border: 1px solid color-mix(in srgb, var(--drr-warn) 38%, transparent);\n  background: color-mix(in srgb, var(--drr-warn) 10%, transparent);\n  color: var(--drr-warn-ink);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n  max-width: 16em;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.dshRunnerEmpty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 44px 18px; text-align: center; color: var(--drr-text-3); }\n.dshRunnerEmptyIcon { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 38px; border-radius: 12px; background: var(--drr-fill-1); color: var(--drr-text-3); }\n.dshRunnerEmptyIcon > svg { width: 19px; height: 19px; }\n.dshRunnerEmptyTitle { font-size: 12.5px; font-weight: 500; line-height: 18px; color: var(--drr-text-2); }\n.dshRunnerEmptyHint { font-size: 11.5px; line-height: 17px; color: var(--drr-text-3); max-width: 34ch; }\n.dshRunnerLoading { display: flex; flex-direction: column; gap: 8px; padding: 32px 18px; }\n.dshRunnerLoadingLine { height: 10px; border-radius: 999px; background: linear-gradient(90deg, var(--drr-fill-1) 25%, var(--drr-fill-2) 50%, var(--drr-fill-1) 75%); background-size: 200% 100%; animation: drr-shimmer 1.4s linear infinite; }\n\n/* ---- 7. 日志面板 ---- */\n.dshRunnerLogPane {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n  min-height: 0;\n  border: 1px solid var(--drr-line);\n  border-radius: var(--drr-r-md);\n  background: var(--drr-raised);\n  overflow: hidden;\n}\n.dshRunnerLogHead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 9px 8px 9px 12px; border-bottom: 1px solid var(--drr-line); min-width: 0; flex: none; }\n.dshRunnerLogTitle { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 0 1 auto; font-size: 13px; font-weight: 600; line-height: 17px; color: var(--drr-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerLogTitle .dshRunnerDot { margin-top: 0; align-self: center; }\n.dshRunnerLogTitle > span:not(.dshRunnerDot) { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n.dshRunnerLogMeta { flex: none; font-size: 11px; line-height: 14px; color: var(--drr-text-3); white-space: nowrap; font-variant-numeric: tabular-nums; }\n.dshRunnerLogMeta[data-path=\"true\"] { flex: 0 1 auto; min-width: 0; max-width: 42%; font-family: var(--drr-mono); overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerLogTools { display: flex; align-items: center; gap: 1px; flex: none; margin-left: auto; }\n.dshRunnerLogTools .dshLimobIconBtn { width: 25px; height: 25px; border-radius: 6px; }\n.dshRunnerLogNote { display: flex; align-items: flex-start; gap: 7px; flex: 1 1 100%; min-width: 0; padding: 7px 9px; border-radius: var(--drr-r-xs); background: color-mix(in srgb, var(--drr-warn) 10%, transparent); color: var(--drr-warn-ink); font-size: 10.5px; line-height: 15px; white-space: normal; word-break: break-word; }\n.dshRunnerLogNote > svg { flex: none; width: 13px; height: 13px; margin-top: 1px; }\n.dshRunnerPre {\n  flex: 1;\n  min-height: 140px;\n  margin: 0;\n  padding: 12px 14px;\n  overflow: auto;\n  font-family: var(--drr-mono);\n  font-size: 11.5px;\n  line-height: 1.65;\n  white-space: pre-wrap;\n  word-break: break-word;\n  color: var(--drr-text-2);\n  background: color-mix(in srgb, var(--drr-text) 4%, transparent);\n  user-select: text;\n  tab-size: 2;\n}\n.dshRunnerLogEmpty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; flex: 1; min-height: 140px; padding: 24px 18px; text-align: center; background: color-mix(in srgb, var(--drr-text) 4%, transparent); color: var(--drr-text-3); }\n\n/* ---- 8. 顶部项目、命令目录和固定日志预览 ---- */\n.dshRunnerHeaderFloat {\n  position: fixed;\n  transform: translate(-50%, -50%);\n  z-index: 9999;\n  display: flex;\n  flex-wrap: nowrap;\n  align-items: center;\n  justify-content: flex-start;\n  width: max-content;\n  max-width: min(760px, calc(100vw - 32px));\n  gap: 6px;\n  overflow: visible;\n  pointer-events: auto;\n  -webkit-app-region: no-drag;\n}\n.dshRunnerHeaderSummary {\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  max-width: 100%;\n  min-width: 0;\n  height: 26px;\n  padding: 0 9px;\n  border: 0;\n  border-radius: 8px;\n  background: color-mix(in srgb, var(--drr-chip) 12%, var(--drr-surface));\n  color: var(--drr-text-2);\n  font: inherit;\n  font-size: 11px;\n  line-height: 1;\n  cursor: pointer;\n  pointer-events: auto;\n  -webkit-app-region: no-drag;\n  transition: background-color .14s var(--drr-ease), color .14s var(--drr-ease);\n}\n.dshRunnerHeaderSummary:hover,\n.dshRunnerHeaderSummary[aria-expanded=\"true\"] { background: color-mix(in srgb, var(--drr-chip, var(--drr-text)) 12%, transparent); color: var(--drr-text); }\n.dshRunnerHeaderSummary:focus-visible { outline: 2px solid color-mix(in srgb, var(--drr-brand) 55%, transparent); outline-offset: 2px; }\n.dshRunnerHeaderSummary > svg { width: 13px; height: 13px; flex: none; color: var(--drr-text-3); }\n.dshRunnerHeaderSummaryCount { color: var(--drr-text); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }\n.dshRunnerHeaderSummaryProject { min-width: 0; max-width: 132px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--drr-text); font-weight: 500; }\n.dshRunnerHeaderSummaryIssue { flex: none; color: var(--drr-error-ink); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }\n.dshRunnerHeaderSummaryIssue[data-tone=\"warning\"] { color: var(--drr-warn-ink); }\n.dshRunnerHeaderSummary .dshRunnerHeaderSummaryCaret { width: 12px; height: 12px; flex: none; color: var(--drr-text-3); transition: transform .14s var(--drr-ease); }\n.dshRunnerHeaderSummary[aria-expanded=\"true\"] .dshRunnerHeaderSummaryCaret { transform: rotate(180deg); }\n.dshRunnerHeaderGroupWrap { position: relative; display: inline-flex; flex: 0 1 auto; min-width: 0; max-width: 178px; pointer-events: auto; }\n.dshRunnerHeaderGroupWrap[data-header-project=\"all-projects\"] { flex: none; }\n.dshRunnerDesktopToggle {\n  flex: none; display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 8px 0 10px;\n  border: 1px solid color-mix(in srgb, var(--drr-text) 9%, transparent); border-radius: 999px;\n  background: color-mix(in srgb, var(--drr-text) 3%, var(--drr-surface)); color: var(--drr-text-2);\n  font: inherit; font-size: 11px; line-height: 1; white-space: nowrap; cursor: pointer;\n  pointer-events: auto; -webkit-app-region: no-drag;\n  transition: background-color .16s var(--drr-ease), border-color .16s var(--drr-ease), color .16s var(--drr-ease);\n}\n.dshRunnerDesktopToggle:hover:not([disabled]) { background: var(--drr-fill-1); color: var(--drr-text); border-color: color-mix(in srgb, var(--drr-text) 16%, transparent); }\n.dshRunnerDesktopToggle[aria-checked=\"true\"] { color: var(--drr-text); border-color: color-mix(in srgb, var(--drr-brand) 24%, transparent); }\n.dshRunnerDesktopToggle[disabled] { cursor: default; opacity: .62; }\n.dshRunnerDesktopToggle:focus-visible { outline: 2px solid var(--drr-brand); outline-offset: 2px; }\n.dshRunnerDesktopTrack { position: relative; display: inline-flex; align-items: center; width: 24px; height: 14px; padding: 2px; border-radius: 999px; background: color-mix(in srgb, var(--drr-text) 18%, transparent); transition: background-color .18s var(--drr-ease); }\n.dshRunnerDesktopKnob { width: 10px; height: 10px; border-radius: 50%; background: var(--drr-surface); box-shadow: 0 1px 2px rgba(0, 0, 0, .18); transition: transform .18s cubic-bezier(.22, 1, .36, 1); }\n.dshRunnerDesktopToggle[aria-checked=\"true\"] .dshRunnerDesktopTrack { background: var(--drr-brand); }\n.dshRunnerDesktopToggle[aria-checked=\"true\"] .dshRunnerDesktopKnob { transform: translateX(10px); }\n.dshRunnerDesktopError { position: fixed; transform: translateX(-50%); z-index: 10002; max-width: min(380px, calc(100vw - 32px)); padding: 7px 11px; border: 1px solid color-mix(in srgb, var(--drr-error) 22%, transparent); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-shadow: var(--drr-shadow-pop); color: var(--drr-error-ink); font-family: inherit; font-size: 11px; line-height: 16px; pointer-events: none; }\n@media (prefers-reduced-motion: reduce) {\n  .dshRunnerDesktopToggle, .dshRunnerDesktopTrack, .dshRunnerDesktopKnob { transition: none; }\n}\n.dshRunnerHeaderMenu {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  z-index: 10000;\n  box-sizing: border-box;\n  font-family: inherit;\n  position: fixed;\n  top: 40px;\n  left: 12px;\n  width: min(420px, calc(100vw - 24px));\n  max-height: min(68vh, 560px);\n  overflow: auto;\n  padding: 6px;\n  border: 0;\n  border-radius: var(--drr-r-md);\n  background: var(--dsw-alias-bg-layer-1);\n  box-shadow: var(--drr-shadow-pop);\n  color: var(--drr-text);\n  pointer-events: auto;\n  -webkit-app-region: no-drag;\n  animation: drr-pop .14s var(--drr-ease);\n  scrollbar-width: thin;\n  scrollbar-color: color-mix(in srgb, var(--drr-text) 20%, transparent) transparent;\n}\n.dshRunnerHeaderMenu * { box-sizing: border-box; }\n.dshRunnerHeaderMenu :focus-visible { outline: 2px solid var(--drr-brand); outline-offset: -2px; }\n.dshRunnerHeaderSearch { flex: none; width: 100%; color: var(--drr-text); background: var(--drr-fill-1); border: 1px solid var(--drr-line); padding: 7px 10px; border-radius: var(--drr-r-sm); font: inherit; font-size: 12px; }\n.dshRunnerHeaderProjects { min-height: 65px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }\n.dshRunnerHeaderOpen, button.dshRunnerHeaderGroupHead { color: var(--drr-text); background: transparent; border: 0; cursor: pointer; font: inherit; border-radius: var(--drr-r-sm); width: 100%; text-align: left; }\n.dshRunnerHeaderOpen { flex: none; font-size: 12px; color: var(--drr-brand); padding: 7px 9px; text-align: center; }\n.dshRunnerHeaderOpen:hover, button.dshRunnerHeaderGroupHead:hover { background: var(--drr-fill-1); }\n.dshRunnerHeaderGroupHead[aria-expanded=\"true\"] > svg { transform: rotate(180deg); }\n.dshRunnerHeaderGroup { padding: 4px; border-radius: 8px; background: color-mix(in srgb, var(--drr-group) 10%, var(--drr-surface)); }\n.dshRunnerHeaderGroup + .dshRunnerHeaderGroup { margin-top: 4px; border-top: 1px solid var(--drr-line); padding-top: 6px; }\n.dshRunnerHeaderGroupHead { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 5px 8px 6px; }\n.dshRunnerHeaderGroupName { min-width: 0; flex: 1; overflow-wrap: anywhere; font-size: 12px; font-weight: 600; color: var(--drr-text); }\n.dshRunnerHeaderGroupName small, .dshRunnerHeaderRowName small { display: block; margin-top: 2px; color: var(--drr-text-2); font-size: 10.5px; font-weight: 400; }\n.dshRunnerHeaderGroupCount { flex: none; color: var(--drr-text-3); font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }\n.dshRunnerHeaderGroupIssue { flex: none; color: var(--drr-warn-ink); font-size: 10px; font-variant-numeric: tabular-nums; white-space: nowrap; }\n.dshRunnerHeaderGroupIssue[data-tone=\"error\"] { color: var(--drr-error-ink); }\n.dshRunnerHeaderRow { display: flex; align-items: center; gap: 7px; min-width: 0; min-height: 30px; padding: 3px 6px 3px 10px; border-radius: 7px; transition: background-color .12s var(--drr-ease); }\n.dshRunnerHeaderRow:hover, .dshRunnerHeaderRow[data-selected=\"true\"] { background: var(--drr-fill-1); }\n.dshRunnerHeaderRowMain { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; border: 0; padding: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }\n.dshRunnerHeaderRowMain:focus-visible { outline: 2px solid color-mix(in srgb, var(--drr-brand) 48%, transparent); outline-offset: 1px; border-radius: 4px; }\n.dshRunnerHeaderRowName { min-width: 0; flex: 1; overflow-wrap: anywhere; white-space: normal; font-size: 12px; font-weight: 500; color: var(--drr-text); }\n.dshRunnerHeaderRowState { flex: none; max-width: 92px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--drr-text-3); font-size: 10px; }\n.dshRunnerHeaderRowState[data-status=\"running\"] { color: var(--drr-ok-ink); }\n.dshRunnerHeaderRowState[data-status=\"queued\"],\n.dshRunnerHeaderRowState[data-status=\"starting\"],\n.dshRunnerHeaderRowState[data-status=\"stopping\"],\n.dshRunnerHeaderRowState[data-status=\"external\"] { color: var(--drr-warn-ink); }\n.dshRunnerHeaderRowState:is([data-status=\"failed\"], [data-status=\"stop-failed\"]),\n.dshRunnerHeaderRowState[data-status=\"exited\"] { color: var(--drr-error-ink); }\n.dshRunnerHeaderRowActions { display: inline-flex; align-items: center; gap: 1px; flex: none; }\n.dshRunnerHeaderBtn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 22px;\n  height: 22px;\n  padding: 0;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--drr-text-2);\n  font: inherit;\n  line-height: 1;\n  cursor: pointer;\n  -webkit-app-region: no-drag;\n  transition: background-color .12s var(--drr-ease), color .12s var(--drr-ease), opacity .12s var(--drr-ease);\n}\n.dshRunnerHeaderBtn > svg { width: 12px; height: 12px; }\n.dshRunnerHeaderBtn:hover { background: var(--drr-fill-2); color: var(--drr-text); }\n.dshRunnerHeaderBtn[data-action=\"stop\"]:hover { color: var(--drr-error-ink); }\n.dshRunnerHeaderBtn:disabled { opacity: .4; cursor: default; background: transparent; }\n.dshRunnerHeaderEmpty { padding: 14px 10px; color: var(--drr-text-3); font-size: 11px; line-height: 16px; text-align: center; }\n.dshRunnerHeaderMenuError { margin: 3px 4px 5px; padding: 6px 8px; border-radius: 6px; background: color-mix(in srgb, var(--drr-error) 9%, transparent); color: var(--drr-error-ink); font-size: 10px; line-height: 14px; word-break: break-word; }\n\n.dshRunnerLogBubble {\n  flex: none;\n  display: flex;\n  flex-direction: column;\n  max-height: min(32vh, 230px);\n  border-top: 1px solid var(--drr-line);\n  background: var(--dsw-alias-bg-layer-1);\n  overflow: hidden;\n  -webkit-app-region: no-drag;\n  font-size: 11.5px;\n  line-height: 16px;\n  color: var(--drr-text);\n  text-align: left;\n}\n.dshRunnerLogBubbleHead { display: flex; align-items: center; gap: 7px; min-width: 0; flex: none; padding: 9px 11px; border-bottom: 1px solid var(--drr-line); white-space: nowrap; }\n.dshRunnerLogBubbleTitle { flex: 0 1 auto; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerLogBubbleMeta { flex: 0 1 auto; min-width: 0; font-size: 10.5px; color: var(--drr-text-3); overflow: hidden; text-overflow: ellipsis; }\n.dshRunnerLogBubbleHead .dshRunnerHeaderBtn { margin-left: auto; flex: none; }\n.dshRunnerLogBubbleBody {\n  flex: 1 1 auto;\n  min-height: 0;\n  margin: 0;\n  padding: 10px 11px;\n  overflow: auto;\n  font-family: var(--drr-mono);\n  font-size: 10.5px;\n  line-height: 15px;\n  white-space: pre-wrap;\n  word-break: break-word;\n  background: color-mix(in srgb, var(--drr-text) 4%, transparent);\n  color: var(--drr-text-2);\n  user-select: text;\n}\n.dshRunnerLogBubbleError { padding: 12px; font-size: 11px; line-height: 16px; color: var(--drr-error-ink); word-break: break-word; }\n\n/* ---- 9. 错误条 / 端口冲突对话框 ---- */\n.dshRunnerError {\n  display: flex;\n  align-items: flex-start;\n  gap: 9px;\n  flex-wrap: wrap;\n  flex: none;\n  padding: 9px 11px;\n  border: 1px solid color-mix(in srgb, var(--drr-error) 30%, transparent);\n  border-radius: var(--drr-r-sm);\n  background: color-mix(in srgb, var(--drr-error) 8%, transparent);\n  color: var(--drr-error-ink);\n  font-size: 11.5px;\n  line-height: 16px;\n}\n.dshRunnerErrorIcon { flex: none; width: 14px; height: 14px; margin-top: 1px; }\n.dshRunnerErrorText { flex: 1 1 220px; min-width: 0; word-break: break-word; }\n.dshRunnerErrorDetail { flex: 0 0 100%; font-family: var(--drr-mono); font-size: 10.5px; line-height: 15px; color: var(--drr-text-2); word-break: break-word; opacity: .9; }\ndialog.dshRunnerDialog::backdrop {\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: color-mix(in srgb, #000 44%, transparent);\n}\ndialog.dshRunnerDialog[open] {\n  margin: auto;\n  overscroll-behavior: contain;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  width: min(720px, 100%);\n  max-height: min(84vh, 800px);\n  overflow: auto;\n  padding: 20px 22px;\n  border: 0;\n  border-radius: var(--drr-r-lg);\n  background: var(--dsw-alias-bg-layer-1);\n  box-shadow: var(--drr-shadow-pop);\n  animation: drr-pop .18s var(--drr-ease);\n}\n.dshRunnerDialogHead { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 600; line-height: 22px; letter-spacing: -.01em; }\n.dshRunnerDialogSub { font-size: 11.5px; line-height: 17px; color: var(--drr-text-2); }\n.dshRunnerDialogSub strong { color: var(--drr-text); font-weight: 600; }\n.dshRunnerConflictEntry {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  padding: 11px 12px;\n  border-radius: var(--drr-r-sm);\n  background: var(--drr-fill-1);\n  font-size: 11.5px;\n  line-height: 16px;\n}\n.dshRunnerConflictHead { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-weight: 600; color: var(--drr-text); }\n.dshRunnerConflictPort { font-family: var(--drr-mono); font-size: 11.5px; color: var(--drr-warn-ink); }\n.dshRunnerConflictMeta { color: var(--drr-text-2); word-break: break-word; }\n.dshRunnerConflictCode {\n  padding: 7px 9px;\n  border-radius: var(--drr-r-xs);\n  background: color-mix(in srgb, var(--drr-text) 6%, transparent);\n  color: var(--drr-text-2);\n  font-family: var(--drr-mono);\n  font-size: 10.5px;\n  line-height: 15px;\n  word-break: break-all;\n  max-height: 56px;\n  overflow: auto;\n  user-select: text;\n}\n.dshRunnerConflictTag {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  height: 17px;\n  padding: 0 6px;\n  border-radius: 999px;\n  border: 1px solid color-mix(in srgb, var(--drr-warn) 34%, transparent);\n  color: var(--drr-warn-ink);\n  font-size: 10px;\n  font-weight: 500;\n  line-height: 1;\n}\n.dshRunnerDialogActions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; padding-top: 2px; }\n.dshRunnerDialogError { padding: 8px 10px; border-radius: var(--drr-r-xs); background: color-mix(in srgb, var(--drr-error) 10%, transparent); color: var(--drr-error-ink); font-size: 11.5px; line-height: 16px; word-break: break-word; }\n\n/* ---- 10. 插件详情页更新区 ---- */\n.dshLimobUpdateBadge {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 20px;\n  padding: 0 8px;\n  border-radius: 999px;\n  border: 1px solid color-mix(in srgb, var(--drr-warn) 34%, transparent);\n  background: color-mix(in srgb, var(--drr-warn) 12%, transparent);\n  color: var(--drr-warn-ink);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1;\n  white-space: nowrap;\n}\n.dshLimobDetailSection {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 16px 18px;\n  border: 1px solid var(--drr-line);\n  border-radius: var(--drr-r-md);\n  background: var(--drr-surface);\n  font-size: 12px;\n  line-height: 18px;\n}\n.dshLimobDetailTitle { font-size: 13px; font-weight: 600; line-height: 18px; }\n.dshLimobDetailMuted { color: var(--drr-text-3); }\n.dshLimobDetailCode {\n  display: block;\n  padding: 9px 11px;\n  border-radius: var(--drr-r-xs);\n  background: color-mix(in srgb, var(--drr-text) 5%, transparent);\n  font-family: var(--drr-mono);\n  font-size: 11px;\n  line-height: 16px;\n  word-break: break-all;\n  user-select: text;\n}\n.dshLimobDetailActions { display: flex; flex-wrap: wrap; gap: 8px; }\n.dshLimobDetailBtn {\n  display: inline-flex;\n  align-items: center;\n  height: 28px;\n  padding: 0 11px;\n  border: 1px solid var(--drr-line-2);\n  border-radius: var(--drr-r-sm);\n  background: transparent;\n  color: var(--drr-text);\n  font: inherit;\n  font-size: 12px;\n  font-weight: 500;\n  line-height: 1;\n  text-decoration: none;\n  cursor: pointer;\n  transition: background-color .14s var(--drr-ease), border-color .14s var(--drr-ease), opacity .14s var(--drr-ease);\n}\n.dshLimobDetailBtn:hover { background: var(--drr-fill-1); }\n.dshLimobDetailBtn[disabled] { opacity: .55; cursor: default; }\n\n/* ---- 11. 动效降级 ---- */\n@media (prefers-reduced-motion: reduce) {\n  .dshRunnerPage *,\n  .dshRunnerDialog *,\n  .dshLimobCfgPage *,\n  .dshLimobCfgModal *,\n  .dshLimobRunDock *,\n  .dshLimobRunMenu *,\n  .dshRunnerHeaderFloat *,\n  .dshRunnerLogBubble * {\n    animation-duration: .01ms !important;\n    animation-iteration-count: 1 !important;\n    transition-duration: .01ms !important;\n  }\n}\n";

  const version = "0.32.1";

  window.__ModuleLoader__.load({
    id: PLUGIN_NAME,
    factory(require) {
      const react = require('react');
      const { createPortal } = require('react-dom');
      function apply(ctx) {
        const report = error => ctx.logger.error('dsh-runner', error);
        const app = createApplication({ react, rpc: createRpc(ctx.get('connection')), version, report,
          selectPanel: id => ctx.layout.selectPanel(id), contextMenus: ctx.contextMenus,
          visibility: document, clock: {setTimeout, clearTimeout},
          portal: node => node == null ? null : createPortal(node, document.body),
          copyTextToClipboard: text => navigator.clipboard.writeText(text)
        });
        ctx.effect(() => {
          const style = document.createElement('style');
          style.id = 'dsh-limob-runner-css';
          style.textContent = css;
          document.head.appendChild(style);
          return () => style.parentNode.removeChild(style);
        }, 'dsh-runner stylesheet');
        app.preferences.refresh().catch(report);
        app.config.load().catch(report);
        void app.overlay.load();
        function register(name, options, component) {
          ctx.slots.inject(name, () => ctx.slots.register({name, ...options}, component));
        }
        register('sidebar.panellist', { id: PANEL_ID, order: 20, label: PANEL_LABEL }, app.RunnerPanelIcon);
        register('main', { key: PANEL_ID }, app.Page);
        register('shell.overlay', { id: 'dsh-runner-status', order: 40 }, app.Header);
        register('conversation.composer.dock', { id: 'dsh-runner-run', order: 40 }, app.Composer);
        register('settings.section', { id: PANEL_ID, order: 60, label: PLUGIN_NAME }, app.LimobSettingsSection);
        register('plugins.detail.badge', { id: 'dsh-runner-update', order: 100 }, app.LimobUpdateBadge);
        register('plugins.detail.section', { id: 'dsh-runner-update', order: 100 }, app.LimobUpdateSection);
      }
      return { name: PLUGIN_NAME, inject: ['slots', 'connection', 'contextMenus', 'layout'], apply };
    }
  });

})();
