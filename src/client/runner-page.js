import { commandsOf, 命令仍在运行, normalizePath, isPortBlockingError, adoptionCandidates } from './commands.js';
import { useActiveSession, workspaceOptionsFrom } from './workspaces.js';
import { messageOf } from './messages.js';
import { compositeKey, panelModel } from './panel-model.js';
import { rpcError } from './transport.js';
import { LOG_POLL_MS } from './constants.js';
import { toggleCollapsedProject } from './project-style.js';
import { stripAnsi, errorDetailText } from './format.js';
import { createRowRenderer } from './runner-row.js';
import { createGroupRenderer } from './project-group.js';
import { renderLogViewer } from './log-viewer.js';
import { renderConflictDialog } from './conflict-dialog.js';

export function createRunnerPage({ react, navigation, contextMenus, useConfig, preferences, logs, rpc, mutate, loadConfig, runnerStore, copyTextToClipboard, h, limobIcon, ResultAction, ConfigEditor }) {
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
          var 运行中 = 当前.runners.some(function (项) { return 项.commandId === 命令.id && 命令仍在运行(项.status); });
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
      return 命令仍在运行(项.status) || commandsOf(config).some(function (命令) { return 命令.id === 项.commandId; });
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
        if (状态.runners.some(function (项) { return 项.commandId === 命令.id && 命令仍在运行(项.status); })) {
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
        projectPath: normalizePath(selected.projectPath === undefined || selected.projectPath === null ? "" : selected.projectPath),
        commandId: selected.commandId
      };
      var last = previous.lastSelected;
      if (last !== null && last !== undefined
        && last.commandId === pair.commandId
        && normalizePath(last.projectPath) === pair.projectPath) return;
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
      var normalizedKey = normalizePath(projectPath);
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
        return normalizePath(路径) !== normalizePath(分组路径);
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
