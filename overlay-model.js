import { panelModel } from './src/client/panel-model.js';
import { containsProject, samePath } from './project-scope.js';

// Native overlay consumes a view model, not raw config or process operations.
export function overlaySnapshot(config, selectedPath, runners, diagnosis = []) {
  const model = panelModel(config, selectedPath, runners, diagnosis);
  const groups = model.sections.filter(section => !section.global).map(section => ({
    projectPath: section.projectPath,
    title: section.title ?? section.projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? section.projectPath,
    current: section.current,
    related: Boolean(selectedPath) && !samePath(section.projectPath, selectedPath) &&
      (containsProject(selectedPath, section.projectPath) || containsProject(section.projectPath, selectedPath)),
    running: section.counts.running,
    failed: section.counts.failed,
    transitioning: section.counts.transitioning,
    items: section.rows.filter(row => row.command.scope === 'project' &&
      (row.status === 'external' || row.runner !== undefined || (row.command.enabled && !row.runnerOnly)))
      .map(row => ({
        commandId: row.command.id,
        projectPath: row.projectPath,
        title: row.command.title,
        status: row.status,
        enabled: !row.runnerOnly && row.command.enabled !== false,
        runnerOnly: Boolean(row.runnerOnly),
        external: Boolean(row.external),
        ports: row.command.ports ?? [],
        error: row.runner?.error ? { code: row.runner.error.code, message: row.runner.error.message } : null
      }))
  }));
  const selected = groups.find(group => group.current) ?? groups[0];
  return { version: 1, selectedProjectPath: selected?.projectPath ?? '', groups };
}

// Host-side read model: reuse the existing runner refresh/diagnosis policy and
// keep the parsed configuration while its committed revision is unchanged.
export function createOverlaySource({ configStore, runner }) {
  let revision;
  let cachedConfig;
  return async function readOverlaySnapshot(selectedPath) {
    await runner.init();
    await runner.refresh();
    if (revision !== configStore.revision) {
      cachedConfig = (await configStore.read()).config;
      revision = configStore.revision;
    }
    const diagnosis = await runner.diagnose(cachedConfig.commands);
    return overlaySnapshot(cachedConfig, selectedPath, runner.list(), diagnosis);
  };
}
