import { normalizePath } from './commands.js';

export function normalizeLastSelected(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.commandId !== "string" || raw.commandId.trim() === "") return null;
  return {
    projectPath: typeof raw.projectPath === "string" ? normalizePath(raw.projectPath) : "",
    commandId: raw.commandId.trim()
  };
}

export function normalizeUiSnapshot(state) {
  var projectColors = {};
  if (state !== null && state !== undefined && state.projectColors !== null
    && typeof state.projectColors === "object" && !Array.isArray(state.projectColors)) {
    for (var key in state.projectColors) {
      if (!Object.prototype.hasOwnProperty.call(state.projectColors, key)) continue;
      if (typeof state.projectColors[key] === "string" && state.projectColors[key] !== "") {
        projectColors[normalizePath(key)] = state.projectColors[key];
      }
    }
  }
  return {
    collapsedProjects: state !== null && state !== undefined && Array.isArray(state.collapsedProjects) ? state.collapsedProjects : [],
    collapsedGlobal: state !== null && state !== undefined && state.collapsedGlobal === true,
    projectColors: projectColors,
    lastSelected: normalizeLastSelected(state !== null && state !== undefined ? state.lastSelected : undefined)
  };
}

export function createPreferences(rpc) {
  let current = null;
  let loading;
  let revision = 0;
  function save(value) {
    revision++;
    current = normalizeUiSnapshot(value);
    return current;
  }
  function refresh() {
    if (loading) return loading;
    const start = revision;
    loading = rpc('ui/get', {}).then(({uiState}) => start === revision ? save(uiState) : current)
      .finally(() => { loading = undefined; });
    return loading;
  }
  return { get current() { return current; }, save, refresh };
}
