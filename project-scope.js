// 同一份规则在 Host 直接导入，在 Client 构建时打包。路径用于比较，不改写执行目录。
export function normalizeProjectPath(value) {
  return String(value ?? '').trim().replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

const activeStatuses = new Set(['queued', 'starting', 'running', 'stopping', 'stop-failed']);
export function isActiveStatus(status) { return activeStatuses.has(status); }

export function samePath(left, right) {
  const key = normalizeProjectPath(left);
  return key !== '' && key === normalizeProjectPath(right);
}

export function containsProject(root, path) {
  const parent = normalizeProjectPath(root);
  const child = normalizeProjectPath(path);
  return Boolean(parent && (child === parent || child.startsWith(parent + '\\')));
}

export function commandMatchesProject(command, projectPath) {
  return command.scope === 'global' || (command.scope === 'project' && containsProject(command.projectRoot, projectPath));
}

// 工作区子目录归属最近的显式项目。绝不把兄弟目录当作操作目标。
export function ownerRoot(commands, path) {
  let owner;
  for (const command of commands) {
    if (command.scope !== 'project' || !containsProject(command.projectRoot, path)) continue;
    if (!owner || normalizeProjectPath(command.projectRoot).length > normalizeProjectPath(owner).length) owner = command.projectRoot;
  }
  return owner;
}

// 展示可以关联父子目录，批量权限只能来自项目根精确匹配。全局依赖由调度器处理。
export function batchPlan(commands, projectPath) {
  const owned = commands.filter(c => c.scope === 'project' && samePath(c.projectRoot, projectPath));
  return { startIds: owned.filter(c => c.enabled).map(c => c.id), stopIds: owned.map(c => c.id) };
}

export function batchTargets(commands, projectPath, runners, action) {
  const plan = batchPlan(commands, projectPath);
  const live = new Map(runners.filter(item => samePath(item.projectPath, projectPath) && isActiveStatus(item.status))
    .map(item => [item.commandId, item]));
  if (action === 'startAll') return plan.startIds.filter(id => !live.has(id));
  if (action !== 'stopAll') throw new Error('未知批量操作');
  return plan.stopIds.filter(id => live.has(id) && !live.get(id).external && live.get(id).status !== 'stopping');
}
