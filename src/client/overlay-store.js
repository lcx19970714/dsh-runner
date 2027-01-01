export function createOverlayStore(rpc, { setTimeout, clearTimeout }) {
  const listeners = new Set();
  let timer;
  let pending = false;
  let selecting = 0;
  let epoch = 0;
  let readSeq = 0;
  let state = { enabled: false, active: false, error: '', selectedProjectPath: '', loading: true };

  function publish(next) {
    state = Object.freeze({ ...state, ...next });
    for (const listener of listeners) listener();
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
        }
      };
    },
    snapshot: () => state,
    load,
    setEnabled,
    selectProject
  };
}
