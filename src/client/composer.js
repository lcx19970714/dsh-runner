import { useProjectPath } from './workspaces.js';
import { headerActionsFor, uiVisibleOf } from './commands.js';
import { headerModel } from './header-model.js';
import { containsProject } from '../../project-scope.js';
import { messageOf } from './messages.js';
import { runnerStatusText } from './format.js';

export function createLimobComposerButton({ useConfig, react, loadConfig, h, limobIcon, ResultAction, portal, runnerStore }) {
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
