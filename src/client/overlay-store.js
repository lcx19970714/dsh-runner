export function createOverlayStore(rpc, { setTimeout, clearTimeout }, onNavigate = () => {}) {
  const listeners = new Set();
  let timer;
  let pending = false;
  let selecting = 0;
  let epoch = 0;
  let readSeq = 0;
  let navigationGeneration = 0;
  let navigationRunning = false;
  let navigationRetry;
  let state = { enabled: false, active: false, error: '', selectedProjectPath: '', loading: true };

  function navigationWanted() {
    return listeners.size > 0 && state.enabled && state.active;
  }
  async function navigationLoop(generation) {
    let since = null;
    try {
      while (generation === navigationGeneration && navigationWanted()) {
        const next = await rpc('overlay/next-navigation', { since });
        if (generation !== navigationGeneration) return;
        if (!Number.isInteger(next?.revision) || next.revision < 0) throw new Error('悬浮栏导航响应无效');
        since = next.revision;
        if (next.active === false) return;
        if (next.event) {
          try { onNavigate({ projectPath: next.event.projectPath, commandId: next.event.commandId }); }
          catch (error) { publish({ error: error.message }); }
        }
      }
    } catch {
      if (generation !== navigationGeneration || !navigationWanted()) return;
      navigationRetry = setTimeout(() => {
        navigationRetry = undefined;
        if (generation !== navigationGeneration || !navigationWanted()) return;
        navigationRunning = true;
        runNavigationLoop(generation);
      }, 1500);
    }
  }
  function runNavigationLoop(generation) {
    void navigationLoop(generation).finally(() => {
      if (generation === navigationGeneration) navigationRunning = false;
    });
  }
  function startNavigationWatcher() {
    if (navigationRunning || navigationRetry !== undefined || !navigationWanted()) return;
    navigationRunning = true;
    runNavigationLoop(++navigationGeneration);
  }
  function stopNavigationWatcher() {
    navigationGeneration += 1;
    navigationRunning = false;
    if (navigationRetry !== undefined) {
      clearTimeout(navigationRetry);
      navigationRetry = undefined;
    }
  }
  function syncNavigationWatcher() {
    if (navigationWanted()) startNavigationWatcher();
    else stopNavigationWatcher();
  }

  function publish(next) {
    state = Object.freeze({ ...state, ...next });
    for (const listener of listeners) listener();
    syncNavigationWatcher();
  }
  async function load() {
    if (pending || selecting) return state;
    const ticket = epoch;
    const seq = ++readSeq;
    try {
      const next = await rpc('overlay/status', {});
      if (ticket !== epoch || seq !== readSeq || pending || selecting) return state;
      publish({ ...next, error: next.error ?? '', loading: false });
    } catch (error) {
      if (ticket !== epoch || seq !== readSeq || pending || selecting) return state;
      publish({ error: error.message, loading: false });
    }
    return state;
  }
  async function setEnabled(enabled, projectPath) {
    if (pending) return state;
    pending = true;
    const ticket = ++epoch;
    publish({ error: '', loading: true });
    try {
      const next = await rpc('overlay/set-enabled', { enabled, projectPath });
      if (ticket !== epoch) return state;
      publish({ ...next, error: next.error ?? '', loading: false });
      if (next.error) throw new Error(next.error);
      return state;
    } catch (error) {
      if (ticket === epoch && !state.error) publish({ error: error.message, loading: false });
      throw error;
    } finally {
      pending = false;
      if (ticket === epoch) publish({});
    }
  }
  async function selectProject(projectPath) {
    const ticket = ++epoch;
    selecting += 1;
    try {
      const next = await rpc('overlay/select-project', { projectPath });
      if (ticket !== epoch) return state;
      publish({ ...next, error: next.error ?? '', loading: false });
      return state;
    } catch (error) {
      if (ticket !== epoch) return state;
      publish({ error: error.message });
      throw error;
    } finally {
      selecting -= 1;
    }
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      syncNavigationWatcher();
      if (!timer) {
        const poll = () => {
          timer = setTimeout(() => { if (listeners.size) { void load(); poll(); } }, 3000);
        };
        poll();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearTimeout(timer);
          timer = undefined;
          syncNavigationWatcher();
        }
      };
    },
    snapshot: () => state,
    load,
    setEnabled,
    selectProject
  };
}
