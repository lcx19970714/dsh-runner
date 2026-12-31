import { isProjectCollapsed, projectColorOf, projectColorPalette } from './project-style.js';
import { projectTitleOf } from './workspaces.js';

export function createGroupRenderer({ h, limobIcon, uiState, workspaceOptions, toggleSection, colorPicker, setColorPicker, 正在删除, flow, runGroup, setProjectColor, renderRow }) {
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
