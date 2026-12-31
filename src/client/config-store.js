// 同一个实例内按提交顺序发布已确认的 Host 快照；订阅者只看到提交结果。
export function createConfigStore(rpc) {
  const listeners = new Set();
  let current = null;
  let revision;
  let tail = Promise.resolve();
  let loading;

  function commit(endpoint, payload) {
    const result = tail.then(async () => {
      const response = await rpc(endpoint, payload);
      revision = response.revision;
      current = response.config;
      for (const notify of listeners) notify();
      return response;
    });
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  return {
    get revision() { return revision; },
    snapshot: () => current,
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    load() {
      if (loading) return loading;
      const read = commit('config/get', {}).finally(() => {
        if (loading === read) loading = undefined;
      });
      loading = read;
      return read;
    },
    mutate(endpoint, payload) {
      loading = undefined;
      return commit(endpoint, payload);
    }
  };
}
