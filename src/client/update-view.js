import { PLUGIN_NAME } from './constants.js';
import { INSTALL_SPEC, UPGRADE_COMMAND, GITHUB_RELEASES_PAGE } from './versions.js';

export function createLimobUpdateBadge({ react, checkForUpdateShared, h, PLUGIN_VERSION, copyTextToClipboard }) {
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
