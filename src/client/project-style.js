import { normalizePath } from './commands.js';

/** 项目分组 key 是否在折叠列表里（路径统一规范）。 */
export function isProjectCollapsed(collapsedProjects, projectPath) {
  if (!Array.isArray(collapsedProjects)) return false;
  var key = normalizePath(projectPath);
  if (key === "") return false;
  for (var i = 0; i < collapsedProjects.length; i += 1) {
    if (normalizePath(collapsedProjects[i]) === key) return true;
  }
  return false;
}

/** 切换某项目分组的折叠状态，返回新的折叠列表（纯函数，持久化用）。 */
export function toggleCollapsedProject(collapsedProjects, projectPath) {
  var key = normalizePath(projectPath);
  var list = Array.isArray(collapsedProjects) ? collapsedProjects.slice() : [];
  if (key === "") return list;
  for (var i = 0; i < list.length; i += 1) {
    if (normalizePath(list[i]) === key) {
      list.splice(i, 1);
      return list;
    }
  }
  list.push(key);
  return list;
}

// 项目色板：按项目路径自动分配（稳定哈希），可在「运行」面板覆盖；覆盖值持久化在 Host ui-state。
export const PROJECT_COLOR_PALETTE = [
  { id: "blue", accent: "#3b82f6", tint: "rgba(59,130,246,.18)" },
  { id: "cyan", accent: "#06b6d4", tint: "rgba(6,182,212,.18)" },
  { id: "teal", accent: "#14b8a6", tint: "rgba(20,184,166,.18)" },
  { id: "green", accent: "#22c55e", tint: "rgba(34,197,94,.16)" },
  { id: "lime", accent: "#84cc16", tint: "rgba(132,204,22,.16)" },
  { id: "amber", accent: "#f59e0b", tint: "rgba(245,158,11,.18)" },
  { id: "orange", accent: "#f97316", tint: "rgba(249,115,22,.18)" },
  { id: "rose", accent: "#f43f5e", tint: "rgba(244,63,94,.16)" },
  { id: "pink", accent: "#ec4899", tint: "rgba(236,72,153,.16)" },
  { id: "violet", accent: "#8b5cf6", tint: "rgba(139,92,246,.18)" },
  { id: "indigo", accent: "#6366f1", tint: "rgba(99,102,241,.18)" },
  { id: "slate", accent: "#64748b", tint: "rgba(100,116,139,.18)" }
];

/** 稳定哈希：同一项目永远分配同一自动颜色。 */
export function projectColorHash(text) {
  var hash = 2166136261;
  for (var i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 项目颜色：用户覆盖优先，否则按路径哈希从色板取。 */
export function projectColorOf(projectPath, projectColors) {
  var key = normalizePath(projectPath);
  if (projectColors !== null && projectColors !== undefined && typeof projectColors === "object"
    && typeof projectColors[key] === "string" && projectColors[key] !== "") {
    var overrideId = projectColors[key];
    for (var i = 0; i < PROJECT_COLOR_PALETTE.length; i += 1) {
      if (PROJECT_COLOR_PALETTE[i].id === overrideId) return PROJECT_COLOR_PALETTE[i];
    }
  }
  if (key === "") return PROJECT_COLOR_PALETTE[0];
  return PROJECT_COLOR_PALETTE[projectColorHash(key) % PROJECT_COLOR_PALETTE.length];
}

export function projectColorPalette() {
  return PROJECT_COLOR_PALETTE;
}
