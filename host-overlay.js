import { spawn as launch } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

export const OVERLAY_STATE_VERSION = 2;
const ACTIONS = new Set(['start', 'stop', 'restart', 'release']);
const HANDSHAKE_TIMEOUT_MS = 5000;
const NAVIGATION_WAIT_MS = 15000;

function defaultState() {
  return { version: OVERLAY_STATE_VERSION, enabled: false, selectedProjectPath: '', windowPosition: null };
}

function normalizePosition(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || !Number.isFinite(value.x) || !Number.isFinite(value.y) ||
      Math.abs(value.x) > 1000000 || Math.abs(value.y) > 1000000) {
    throw new Error('桌面悬浮栏位置无效');
  }
  return { x: Math.round(value.x), y: Math.round(value.y) };
}

async function readState(file) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return defaultState();
    throw error;
  }
  let value;
  try { value = JSON.parse(text); }
  catch { throw new Error('桌面悬浮栏状态文件不是合法 JSON，请修正或移除：' + file); }
  if (value?.version === 1 && typeof value.enabled === 'boolean' && typeof value.selectedProjectPath === 'string') {
    // Version 1 only persisted the switch and selected project.
    return { ...defaultState(), enabled: value.enabled, selectedProjectPath: value.selectedProjectPath };
  }
  if (value?.version !== OVERLAY_STATE_VERSION || typeof value.enabled !== 'boolean' || typeof value.selectedProjectPath !== 'string') {
    throw new Error('桌面悬浮栏状态文件格式无效：' + file);
  }
  let windowPosition;
  try { windowPosition = normalizePosition(value.windowPosition); }
  catch { throw new Error('桌面悬浮栏状态文件格式无效：' + file); }
  return { version: OVERLAY_STATE_VERSION, enabled: value.enabled, selectedProjectPath: value.selectedProjectPath, windowPosition };
}

function reply(socket, value) {
  if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n');
}

function tokenMatches(expected, actual) {
  if (typeof actual !== 'string') return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** One controller per Host. It owns the helper process, state and authenticated pipe. */
export class OverlayController {
  constructor({ statePath, executable, snapshot, perform, report = () => {}, spawnImpl = launch }) {
    this.statePath = statePath;
    this.executable = executable;
    this.snapshot = snapshot;
    this.perform = perform;
    this.report = report;
    this.spawnImpl = spawnImpl;
    this.pipeName = '';
    this.state = defaultState();
    this.child = null;
    this.server = null;
    this.sockets = new Set();
    this.active = false;
    this.error = null;
    this.tail = Promise.resolve();
    this.snapshotTail = Promise.resolve();
    this.closed = false;
    this.expectedExit = false;
    this.ready = null;
    this.handshake = null;
    this.navigationRevision = 0;
    this.navigationEvent = null;
    this.navigationWaiters = new Set();
  }

  status() {
    return { enabled: this.state.enabled, active: this.active, error: this.error,
      selectedProjectPath: this.state.selectedProjectPath };
  }

  async currentStatus() {
    if (this.ready) await this.ready;
    return this.status();
  }

  navigationView() {
    return {
      revision: this.navigationRevision,
      event: this.navigationEvent ? { ...this.navigationEvent } : null,
      active: Boolean(this.active && this.state.enabled && !this.closed)
    };
  }

  finishNavigationWait(waiter, result) {
    clearTimeout(waiter.timer);
    if (!this.navigationWaiters.delete(waiter)) return;
    waiter.resolve(result);
  }

  wakeNavigationWaiters() {
    for (const waiter of [...this.navigationWaiters]) {
      this.finishNavigationWait(waiter, { revision: this.navigationRevision, event: null, active: false });
    }
  }

  publishNavigation(target) {
    this.navigationRevision += 1;
    this.navigationEvent = { projectPath: target.projectPath, commandId: target.commandId };
    const result = this.navigationView();
    for (const waiter of [...this.navigationWaiters]) this.finishNavigationWait(waiter, result);
  }

  // null establishes a fresh cursor; pending waits wake on navigate, disable,
  // helper exit or timeout so no request outlives the overlay.
  waitForNavigation(since) {
    if (since === null || since === undefined) {
      return Promise.resolve({ revision: this.navigationRevision, event: null, active: Boolean(this.active && this.state.enabled && !this.closed) });
    }
    if (!Number.isInteger(since) || since < 0) return Promise.reject(new Error('导航游标无效'));
    const current = this.navigationRevision;
    if (!this.active || !this.state.enabled || this.closed || since > current) {
      return Promise.resolve({ revision: current, event: null, active: Boolean(this.active && this.state.enabled && !this.closed) });
    }
    if (current > since) return Promise.resolve(this.navigationView());
    return new Promise(resolve => {
      const waiter = { resolve, timer: null };
      waiter.timer = setTimeout(() => this.finishNavigationWait(waiter, {
        revision: this.navigationRevision, event: null, active: Boolean(this.active && this.state.enabled && !this.closed)
      }), NAVIGATION_WAIT_MS);
      this.navigationWaiters.add(waiter);
    });
  }

  async writeState() {
    await mkdir(path.dirname(this.statePath), { recursive: true });
    const temp = `${this.statePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(this.state, null, 2), { flag: 'wx', mode: 0o600 });
      await rename(temp, this.statePath);
    } finally { await rm(temp, { force: true }); }
  }

  init() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      try {
        this.state = await readState(this.statePath);
        if (this.state.enabled) await this.startHelper();
      } catch (error) {
        this.error = error.message;
        this.report('初始化桌面悬浮栏失败', error);
      }
      return this.status();
    })();
    return this.ready;
  }

  enqueue(action) {
    const task = this.tail.then(async () => {
      if (this.ready) await this.ready;
      return action();
    });
    this.tail = task.then(() => undefined, () => undefined);
    return task;
  }

  async startHelper() {
    if (process.platform !== 'win32') throw new Error('桌面悬浮栏仅支持 Windows 桌面');
    if (this.active) return;
    await access(this.executable);
    this.error = null;
    this.expectedExit = false;
    const pipeName = `dsh-runner-overlay-${process.pid}-${randomBytes(8).toString('hex')}`;
    const token = randomBytes(24).toString('hex');
    this.pipeName = pipeName;
    const server = net.createServer(socket => this.accept(socket));
    this.server = server;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(`\\\\.\\pipe\\${pipeName}`, resolve);
      });
      const connected = new Promise((resolve, reject) => {
        this.handshake = { token, resolve, reject, timer: null };
        this.handshake.timer = setTimeout(() => {
          if (!this.handshake) return;
          const current = this.handshake;
          this.handshake = null;
          current.reject(new Error('桌面悬浮助手连接超时'));
        }, HANDSHAKE_TIMEOUT_MS);
      });
      connected.catch(() => {});
      const child = this.spawnImpl(this.executable, [pipeName, token], { windowsHide: true, stdio: 'ignore' });
      this.child = child;
      child.on('error', error => this.onExit(child, error));
      child.on('exit', (code, signal) => {
        if (signal === 'SIGKILL' || code !== 0) this.onExit(child, new Error(`桌面悬浮助手退出（${code ?? signal}）`));
        else this.onExit(child);
      });
      await connected;
    } catch (error) {
      await this.stopHelper();
      throw error;
    }
  }

  onExit(child, error) {
    if (this.child !== child) return;
    const wasStarting = this.handshake !== null;
    this.child = null;
    this.active = false;
    this.wakeNavigationWaiters();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    void this.server?.close();
    this.server = null;
    if (error && !this.expectedExit) this.error = error.message;
    if (wasStarting) {
      const pending = this.handshake;
      this.handshake = null;
      clearTimeout(pending.timer);
      pending.reject(error ?? new Error('桌面悬浮助手在连接前退出'));
    } else if (error && !this.expectedExit) {
      this.report(this.error, error);
    }
  }

  async stopHelper() {
    this.expectedExit = true;
    this.active = false;
    this.wakeNavigationWaiters();
    if (this.handshake) {
      const pending = this.handshake;
      this.handshake = null;
      clearTimeout(pending.timer);
      pending.reject(new Error('桌面悬浮栏已停止'));
    }
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (this.server) await new Promise(resolve => this.server.close(resolve));
    this.server = null;
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        child.once('exit', resolve);
        child.kill();
      });
    }
  }

  accept(socket) {
    socket.authorized = false;
    this.sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', text => {
      buffer += text;
      if (buffer.length > 1024 * 1024) { socket.destroy(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { socket.destroy(); return; }
        void this.receive(socket, message).catch(error => {
          reply(socket, { type: 'result', requestId: message.requestId, ok: false, error: error.message });
        });
      }
    });
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => {});
  }

  authenticate(socket, message) {
    const pending = this.handshake;
    if (!pending || message?.type !== 'hello' || !tokenMatches(pending.token, message.token)) {
      socket.destroy();
      return false;
    }
    socket.authorized = true;
    clearTimeout(pending.timer);
    this.handshake = null;
    this.active = true;
    this.error = null;
    pending.resolve();
    return true;
  }

  async receive(socket, message) {
    if (!socket.authorized) {
      if (this.authenticate(socket, message)) reply(socket, { type: 'hello', ok: true });
      return;
    }
    if (message?.type === 'snapshot') {
      if (!this.active || !this.state.enabled) return;
      const task = this.snapshotTail.then(async () => {
        if (!this.active || !this.state.enabled) return;
        const requested = this.state.selectedProjectPath;
        const snapshot = await this.snapshot(requested);
        const canonical = typeof snapshot.selectedProjectPath === 'string' ? snapshot.selectedProjectPath : '';
        // A removed project falls back in the view model. Persist that fallback
        // only if no newer explicit choice was queued while the snapshot ran.
        if (canonical && canonical !== requested) {
          await this.enqueue(async () => {
            if (this.closed || !this.state.enabled || this.state.selectedProjectPath !== requested) return;
            this.state.selectedProjectPath = canonical;
            await this.writeState();
          }).catch(error => this.report('保存悬浮栏所选项目失败', error));
        }
        reply(socket, { ...snapshot, type: 'snapshot', enabled: true,
          selectedProjectPath: canonical || snapshot.selectedProjectPath, windowPosition: this.state.windowPosition });
      });
      this.snapshotTail = task.then(() => undefined, () => undefined);
      await task;
      return;
    }
    if (message?.type === 'action') {
      if (!this.active || !this.state.enabled) throw new Error('桌面悬浮栏未启用');
      if (!ACTIONS.has(message.action) || typeof message.projectPath !== 'string' || typeof message.commandId !== 'string') {
        throw new Error('悬浮栏操作参数无效');
      }
      try {
        await this.perform(message.action, { projectPath: message.projectPath, commandId: message.commandId });
        reply(socket, { type: 'result', requestId: message.requestId, ok: true });
      } catch (error) {
        reply(socket, { type: 'result', requestId: message.requestId, ok: false, error: error.message });
      }
      return;
    }
    if (message?.type === 'selectProject') {
      if (typeof message.projectPath !== 'string' || message.projectPath.trim() === '' || message.projectPath.length > 4096) throw new Error('项目路径无效');
      await this.selectProject(message.projectPath);
      reply(socket, { type: 'result', requestId: message.requestId, ok: true });
      return;
    }
    if (message?.type === 'windowMoved') {
      if (!this.active || !this.state.enabled) throw new Error('桌面悬浮栏未启用');
      let position;
      try { position = normalizePosition({ x: message.x, y: message.y }); }
      catch { throw new Error('悬浮栏位置参数无效'); }
      if (position === null) throw new Error('悬浮栏位置参数无效');
      await this.enqueue(async () => {
        if (this.closed) throw new Error('插件已停止');
        this.state.windowPosition = position;
        await this.writeState();
      });
      reply(socket, { type: 'result', requestId: message.requestId, ok: true });
      return;
    }
    if (message?.type === 'navigate') {
      if (!this.active || !this.state.enabled) throw new Error('桌面悬浮栏未启用');
      if (typeof message.projectPath !== 'string' || message.projectPath.trim() === '' || message.projectPath.length > 4096 ||
          typeof message.commandId !== 'string' || message.commandId.trim() === '' || message.commandId.length > 512) {
        throw new Error('悬浮栏定位参数无效');
      }
      this.publishNavigation({ projectPath: message.projectPath, commandId: message.commandId });
      reply(socket, { type: 'result', requestId: message.requestId, ok: true });
      return;
    }
    if (message?.type === 'disable') {
      await this.enqueue(async () => {
        this.state.enabled = false;
        this.error = null;
        await this.writeState();
      });
      reply(socket, { type: 'result', requestId: message.requestId, ok: true });
      this.expectedExit = true;
      setImmediate(() => { this.child?.kill(); });
      return;
    }
    throw new Error('不支持的悬浮栏请求');
  }

  setEnabled(enabled, projectPath) {
    if (typeof enabled !== 'boolean') return Promise.reject(new Error('enabled 必须是布尔值'));
    if (projectPath !== undefined && typeof projectPath !== 'string') return Promise.reject(new Error('projectPath 必须是字符串'));
    return this.enqueue(async () => {
      if (this.closed) throw new Error('插件已停止');
      if (!enabled) {
        this.state.enabled = false;
        this.error = null;
        this.wakeNavigationWaiters();
        await this.writeState();
        await this.stopHelper();
        return this.status();
      }
      // The first enable seeds the current DSH project. Later enables restore
      // the overlay's own last choice instead of overwriting it with DSH's.
      if (projectPath?.trim() && !this.state.selectedProjectPath) this.state.selectedProjectPath = projectPath.trim();
      this.state.enabled = true;
      await this.writeState();
      try { await this.startHelper(); }
      catch (error) {
        this.state.enabled = false;
        this.error = error.message;
        await this.writeState();
        this.report('启动桌面悬浮栏失败', error);
      }
      return this.status();
    });
  }

  selectProject(projectPath) {
    if (typeof projectPath !== 'string' || projectPath.trim() === '') return Promise.reject(new Error('projectPath 必须是非空字符串'));
    return this.enqueue(async () => {
      if (this.closed) throw new Error('插件已停止');
      this.state.selectedProjectPath = projectPath.trim();
      await this.writeState();
      return this.status();
    });
  }

  async dispose() {
    this.closed = true;
    const stop = this.tail.then(async () => {
      if (this.ready) await this.ready;
      await this.stopHelper();
    });
    this.tail = stop.then(() => undefined, () => undefined);
    await stop;
  }
}
