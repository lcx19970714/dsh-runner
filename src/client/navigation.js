import { PANEL_ID } from './constants.js';

export function createNavigation(selectPanel) {
  let pending = null;
  const listeners = new Set();
  return {
    get pending() { return pending; },
    request({ projectPath, commandId }) {
      const previous = pending;
      pending = { projectPath, commandId };
      try { selectPanel(PANEL_ID); }
      catch (error) { pending = previous; throw error; }
      for (const listener of listeners) listener(pending);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(pending);
      return () => listeners.delete(listener);
    },
    consume(target) { if (pending === target) pending = null; }
  };
}
