import { containsProject } from '../../project-scope.js';
import { 命令仍在运行, normalizePath } from './commands.js';
import { compositeKey, panelModel, countStatuses } from './panel-model.js';

export function shortProject(path) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function overlayProjectAvailable(groups, projectPath) {
  const key = normalizePath(projectPath);
  return Boolean(key) && groups.some(group => group.key === key);
}

function asItem({ command, runnerOnly, runner, projectPath, status, external }) {
  return {
    key: compositeKey(projectPath, command.id), commandId: command.id, projectPath,
    title: command.title, status, ports: command.ports, enabled: command.enabled,
    runnerOnly: Boolean(runnerOnly), hasRunner: Boolean(runner), external: Boolean(external)
  };
}

// 先从完整目录构建分组，最后才筛选常驻入口。运行记录只提供状态，不能决定菜单成员。
export function headerModel(config, currentPath, runners, diagnosis) {
  const { sections, configById } = panelModel(config, currentPath, runners, diagnosis);
  const allGroups = [];
  for (const section of sections) {
    if (section.global) continue;
    const items = section.rows.filter(row =>
      (!row.runnerOnly && row.command.enabled) || 命令仍在运行(row.status)
    ).map(asItem);
    if (!items.length) continue;
    const { running, ...counts } = countStatuses(items);
    allGroups.push({ key: section.key, projectPath: section.projectPath, title: shortProject(section.projectPath),
      items, active: running, ...counts, current: section.current, relatedKeys: [] });
  }
  const current = allGroups.find(group => group.current);
  const names = new Map();
  for (const group of allGroups) names.set(group.title, (names.get(group.title) ?? 0) + 1);
  for (const group of allGroups) {
    if (names.get(group.title) > 1) group.title = group.projectPath;
    group.relatedKeys = allGroups.filter(other => other !== group &&
      (containsProject(group.projectPath, other.projectPath) || containsProject(other.projectPath, group.projectPath))
    ).map(other => other.key);
  }
  const headerGroups = allGroups.filter(group => group.current || group.active || group.transitioning || group.external || group.items.some(item => item.status === 'stop-failed') ||
    (!current && containsProject(currentPath, group.projectPath)));
  headerGroups.sort((a, b) => Number(b.current) - Number(a.current));
  return { items: allGroups.flatMap(group => group.items), headerGroups, allGroups, configById };
}
