import { normalizePath, commandsOf, buildRunnerSections, externalOccupancyForCommand, 命令仍在运行 } from './commands.js';
import { batchTargets, ownerRoot, samePath } from '../../project-scope.js';

export function compositeKey(projectPath, commandId) {
  return normalizePath(projectPath) + '\u0000' + commandId;
}

export function instanceState(runner, diagnose, commandId, projectPath) {
  const external = !命令仍在运行(runner?.status) && projectPath
    ? externalOccupancyForCommand(diagnose, commandId, projectPath) : undefined;
  if (external) return { runner: undefined, external, status: 'external' };
  return { runner, external: undefined, status: runner?.status ?? 'idle' };
}

function runnerCommandOf(runner) {
  return { ...runner, id: runner.commandId, scope: 'project', projectRoot: runner.projectPath, enabled: false };
}

export function panelModel(config, currentProjectPath, runners, diagnose) {
  const allCommands = commandsOf(config);
  const configById = Object.fromEntries(allCommands.map(c => [c.id, c]));
  const runnerByKey = Object.create(null);
  const runnersByCommandId = Object.create(null);
  const sections = buildRunnerSections(config, currentProjectPath);
  const byRoot = new Map(sections.map(section => [section.key, section]));
  const displayed = new Set();
  for (const runner of runners) {
    runnerByKey[compositeKey(runner.projectPath, runner.commandId)] = runner;
    runnersByCommandId[runner.commandId] = runner;
  }
  for (const section of sections) {
    section.rows = section.commands.map(command => {
      const projectPath = section.projectPath;
      const key = compositeKey(projectPath, command.id);
      displayed.add(key);
      return { command, projectPath, ...instanceState(runnerByKey[key], diagnose, command.id, projectPath) };
    });
  }
  // 独立的实例使用真实运行路径，不能把兄弟目录的实例绑定到配置行。
  for (const runner of runners) {
    const { projectPath, commandId, status } = runner;
    if (displayed.has(compositeKey(projectPath, commandId)) || !命令仍在运行(status)) continue;
    const key = normalizePath(projectPath);
    if (!byRoot.has(key)) {
      const section = { key, projectPath, commands: [], global: false, rows: [] };
      sections.push(section);
      byRoot.set(key, section);
    }
    const command = configById[commandId];
    byRoot.get(key).rows.push({command: command ?? runnerCommandOf(runner), projectPath, runner, status,
      runnerOnly: !command || (command.scope === 'project' && !samePath(command.projectRoot, projectPath))});
  }
  // 独立实例也能建立分组；完整分组建成后再决定当前项目。
  const current = byRoot.has(normalizePath(currentProjectPath)) ? currentProjectPath : ownerRoot(allCommands, currentProjectPath);
  for (const section of sections) {
    section.current = samePath(section.projectPath, current);
    section.counts = countStatuses(section.rows);
    section.startIds = batchTargets(section.commands, section.projectPath, runners, 'startAll');
    section.stopIds = batchTargets(section.commands, section.projectPath, runners, 'stopAll');
  }
  sections.sort((a, b) => Number(b.current) - Number(a.current) || Number(a.global) - Number(b.global) || a.key.localeCompare(b.key));
  const titleOfCommand = id => configById[id]?.title ?? runnersByCommandId[id]?.title ?? id;
  return { sections, configById, allCommands, titleOfCommand, runnerByKey, runnersByCommandId, runnerCommandOf,
    totals: countStatuses(sections.flatMap(section => section.rows)), projectCount: sections.filter(section => !section.global).length };
}

export function countStatuses(rows) {
  const counts = { running: 0, failed: 0, external: 0, transitioning: 0 };
  for (const {status} of rows) {
    if (status === 'running') counts.running++;
    else if (status === 'external') counts.external++;
    else if (['failed', 'exited', 'stop-failed'].includes(status)) counts.failed++;
    else if (命令仍在运行(status)) counts.transitioning++;
  }
  return counts;
}
