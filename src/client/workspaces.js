import { normalizePath } from './commands.js';

export function useActiveSession(hooks) {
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
export function useProjectPath(useWorkspaces, sessionId) {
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
export function workspaceOptionsFrom(useWorkspaces) {
  var workspaces = typeof useWorkspaces === "function" ? useWorkspaces(function (state) { return state; }) : undefined;
  var items = workspaces !== undefined && workspaces !== null && Array.isArray(workspaces.items) ? workspaces.items : [];
  var seen = {};
  var options = [];
  for (var i = 0; i < items.length; i += 1) {
    var workspace = items[i];
    if (workspace === null || workspace === undefined || typeof workspace.path !== "string" || workspace.path === "") continue;
    var key = normalizePath(workspace.path);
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
export function projectTitleOf(path, options) {
  if (path === undefined || path === null || path === "") return "未指定项目";
  var key = normalizePath(path);
  for (var i = 0; i < options.length; i += 1) {
    if (normalizePath(options[i].path) === key) return options[i].title;
  }
  var parts = String(path).split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : String(path);
}
