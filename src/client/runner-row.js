import { compositeKey } from './panel-model.js';
import { formatUptime, runnerStatusText } from './format.js';
import { rowActionsFor, normalizePath } from './commands.js';

export function createRowRenderer({ h, limobIcon, ResultAction, deletion, selection, actions, menu }) {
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
          || normalizePath(selected.projectPath) !== normalizePath(定位目标.projectPath)) return;
        if (command.id !== 定位目标.commandId
          || normalizePath(projectPath) !== normalizePath(定位目标.projectPath)) return;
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
        && normalizePath(selected.projectPath) === normalizePath(projectPath) ? "true" : "false",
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
