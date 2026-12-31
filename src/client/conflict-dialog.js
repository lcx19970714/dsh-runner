import { formatProcessChain, formatProcessChildren, occupantSummary } from './format.js';
import { confirmedOccupant } from './commands.js';
import { messageOf } from './messages.js';

export function showRunnerDialog(dialog) {
  if (dialog && !dialog.open) dialog.showModal();
}

export function renderConflictDialog({ h, conflict, conflictBusy, setConflict, titleOfCommand, resolveConflict, conflictError }) {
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
