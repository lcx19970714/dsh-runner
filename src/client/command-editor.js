import { messageOf } from './messages.js';
import { normalizePath, commandsOf, uiVisibleOf, visibleCommandsForProject } from './commands.js';
import { emptyDraft, draftFromCommand, parseDraft } from './draft.js';
import { projectTitleOf, useActiveSession, workspaceOptionsFrom } from './workspaces.js';

export function createConfigEditor({ useConfig, react, loadConfig, mutate, h, limobIcon, PLUGIN_VERSION }) {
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
          if (normalizePath(list[i].path) === normalizePath(currentProjectPath)) {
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
        if (normalizePath(list[i].path) === normalizePath(path)) return list[i];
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
        (editing.scope === "project" && normalizePath(command.projectRoot) === normalizePath(depProjectPath)));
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
