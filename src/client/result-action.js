import { openActionUrl } from './commands.js';
import { messageOf } from './messages.js';

export function createResultAction({ rpc, react, h, limobIcon }) {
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
