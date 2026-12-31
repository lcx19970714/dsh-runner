import { STATUS_POLL_MS, DIAGNOSE_POLL_MS } from './constants.js';
import { normalizePath } from './commands.js';

// 一个资源共享一个计时器和在途请求。刷新期间的主动提交优先于更早的轮询。
// Window 的原生定时器不能以注入对象作为 this，始终按独立函数调用。
function createFeed(read, delay, visibility, { setTimeout, clearTimeout }) {
  const subscribers = new Set();
  let value, timer, pending;
  const changes = [];
  function publish(next) {
    value = next;
    for (const listener of subscribers) listener.update(next);
  }
  function refresh() {
    if (pending) return pending;
    clearTimeout(timer);
    pending = read().then(next => {
      // 全量请求期间返回的项目快照，只覆盖自己的项目。
      publish(changes.reduce((state, change) => change(state), next));
    }).finally(() => {
      changes.length = 0;
      pending = undefined;
      if (subscribers.size && !visibility.hidden) timer = setTimeout(poll, delay);
    });
    return pending;
  }
  function poll() {
    clearTimeout(timer);
    if (visibility.hidden || pending || !subscribers.size) return;
    refresh().catch(error => {
      for (const listener of subscribers) listener.error(error);
    });
  }
  function subscribe(update, error) {
    const listener = { update, error };
    subscribers.add(listener);
    if (value !== undefined) update(value);
    if (subscribers.size === 1) {
      visibility.addEventListener('visibilitychange', poll);
      poll();
    }
    return () => {
      subscribers.delete(listener);
      if (subscribers.size) return;
      clearTimeout(timer);
      visibility.removeEventListener('visibilitychange', poll);
    };
  }
  function change(update) {
    if (pending) changes.push(update);
    publish(update(value ?? []));
  }
  return { subscribe, refresh, change };
}

export function createRunnerStore(rpc, visibility, clock, observeRevision) {
  const status = createFeed(async () => {
    const {runners, configRevision} = await rpc('project/status', {});
    observeRevision(configRevision);
    return runners;
  }, STATUS_POLL_MS, visibility, clock);
  const operations = new Map();
  const diagnosis = createFeed(async () => (await rpc('project/diagnose', {})).entries, DIAGNOSE_POLL_MS, visibility, clock);
  return {
    subscribe(onStatus, onDiagnosis, onError) {
      const stopStatus = status.subscribe(onStatus, onError);
      const stopDiagnosis = diagnosis.subscribe(onDiagnosis, onError);
      return () => { stopStatus(); stopDiagnosis(); };
    },
    refreshStatus: status.refresh,
    refreshDiagnose: diagnosis.refresh,
    async perform(action, payload) {
      const project = normalizePath(payload.projectPath);
      // 同一项目返回的是完整项目快照，串行提交避免乱序覆盖。不同项目不互相等待。
      const execute = async () => {
        const result = await rpc('project/' + action, payload);
        status.change(previous => [
          ...previous.filter(item => normalizePath(item.projectPath) !== project), ...result.runners
        ]);
        return result;
      };
      const previous = operations.get(project);
      const pending = previous ? previous.then(execute, execute) : execute();
      operations.set(project, pending);
      try { return await pending; }
      finally { if (operations.get(project) === pending) operations.delete(project); }
    }
  };
}
