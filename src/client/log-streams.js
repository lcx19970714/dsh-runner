import { normalizePath } from './commands.js';
import { LOG_MAX_BYTES } from './constants.js';

export function logTailKeyOf(projectPath, commandId) {
  return normalizePath(projectPath === undefined || projectPath === null ? "" : projectPath)
    + "|" + String(commandId);
}

// 游标完全由 Host 解释。客户端只保留一个 UTF-8 字符边界完整的显示窗口。
export function mergeLogTail(previous, delta) {
  if (delta.reset) return delta;
  if (!delta.text && delta.cursor === previous.cursor && delta.bytes === previous.bytes) return previous;
  var text = previous.text + delta.text;
  if (delta.bytes > LOG_MAX_BYTES) {
    var encoded = new TextEncoder().encode(text);
    var start = Math.max(0, encoded.length - LOG_MAX_BYTES);
    while ((encoded[start] & 0xc0) === 0x80) start++;
    text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded.subarray(start));
  }
  return { ...delta, text: text };
}

export function createLogStreams(rpc, document, { setTimeout, clearTimeout }) {
  // 日志尾部缓存：切走再回来时先渲染上次的内容，再把轮询结果贴上去。
  // 只存最近看过的 8 条命令（每条最多 LOG_MAX_BYTES）：既覆盖来回切换，又不会无限吃内存。
  var logTailCache = new Map();
  var LOG_TAIL_CACHE_LIMIT = 8;

  function rememberLogTail(key, value) {
    if (logTailCache.has(key)) logTailCache.delete(key);
    logTailCache.set(key, value);
    while (logTailCache.size > LOG_TAIL_CACHE_LIMIT) {
      var oldest = logTailCache.keys().next();
      if (oldest.done === true) break;
      logTailCache.delete(oldest.value);
    }
  }

  var logStreams = new Map();
  function logStream({ projectPath, commandId }) {
    var key = logTailKeyOf(projectPath, commandId);
    if (logStreams.has(key)) return logStreams.get(key);
    var request = { projectPath, commandId };
    var listeners = new Set();
    var tail = logTailCache.get(key);
    var timer, reading = false, clearing = false, revision = 0, failed = false;

    function schedule() {
      clearTimeout(timer);
      if (reading || clearing) return;
      if (!listeners.size) logStreams.delete(key);
      else if (!document.hidden) timer = setTimeout(read, Math.min(...Array.from(listeners, item => item.interval)));
    }

    function publish(next) {
      if (next === tail && !failed) return;
      failed = false;
      tail = next;
      rememberLogTail(key, tail);
      listeners.forEach(item => item.update(tail));
    }

    async function read() {
      if (document.hidden || !listeners.size || reading || clearing) return;
      reading = true;
      var version = revision;
      try {
        var payload = { ...request, maxBytes: LOG_MAX_BYTES };
        if (tail) payload.cursor = tail.cursor;
        var delta = await rpc("project/log", payload);
        if (version === revision && listeners.size) publish(mergeLogTail(tail, delta));
      } catch (error) {
        if (version === revision) {
          failed = true;
          listeners.forEach(item => item.error(error));
        }
      } finally {
        reading = false;
        schedule();
      }
    }

    function visibilityChanged() {
      clearTimeout(timer);
      if (!document.hidden) read();
    }

    var stream = {
      subscribe(interval, update, error) {
        var listener = { interval, update, error };
        listeners.add(listener);
        if (tail) update(tail);
        if (listeners.size === 1) {
          document.addEventListener("visibilitychange", visibilityChanged);
          read();
        }
        return function () {
          listeners.delete(listener);
          if (!listeners.size) {
            document.removeEventListener("visibilitychange", visibilityChanged);
            schedule();
          }
        };
      },
      async clear() {
        if (clearing) return;
        clearing = true;
        revision++;
        try {
          publish(await rpc("project/log/clear", request));
        } finally {
          clearing = false;
          schedule();
        }
      }
    };
    logStreams.set(key, stream);
    return stream;
  }
  return {
    stream: logStream,
    peek: target => logTailCache.get(logTailKeyOf(target.projectPath, target.commandId)),
    forget(id) {
      for (const key of logTailCache.keys()) if (key.endsWith('|' + id)) logTailCache.delete(key);
    },
    get activeCount() { return logStreams.size; }
  };
}
