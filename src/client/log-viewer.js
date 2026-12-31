import { stripAnsi, formatBytes, runnerStatusText } from './format.js';
import { LOG_MAX_BYTES } from './constants.js';
import { compositeKey, instanceState } from './panel-model.js';

export function renderLogViewer({ h, limobIcon, selected, configById, runnersByCommandId, runnerCommandOf, logState, runnerByKey, diagnose, logRef, handleLogScroll, isRowPending, releaseAdopted, copied, copyLog, flow, clearLog }) {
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
