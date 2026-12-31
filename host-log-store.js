import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizePath } from './host-config.js';

export class LogRequestError extends Error {}

function fileStem(id) {
  if (typeof id !== 'string' || !id.trim()) throw new LogRequestError('日志需要命令 ID');
  if (/^[a-z0-9_.-]{1,80}$/.test(id) && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(id)) return id;
  // 与普通 ID 的字符集分离，防止大小写、截断及字符替换造成文件重名。
  return '~' + createHash('sha256').update(id).digest('hex');
}

async function readRange(handle, start, length) {
  const data = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(data, offset, length - offset, start + offset);
    if (!bytesRead) throw new Error('读取期间日志已被截断，请重新读取');
    offset += bytesRead;
  }
  return data;
}

// 窗口起点可能落在多字节字符中，末尾可能尚未写完。只推进到完整字符边界。
function utf8Window(data) {
  let start = 0;
  while (start < data.length && (data[start] & 0xc0) === 0x80) start++;
  let last = data.length - 1;
  while (last >= start && (data[last] & 0xc0) === 0x80) last--;
  const lead = data[last];
  const width = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc2 ? 2 : 1;
  const end = last >= start && last + width > data.length ? last : data.length;
  return { body: data.subarray(start, end), consumed: end };
}

async function anchor(handle, offset) {
  const length = Math.min(32, offset);
  const data = await readRange(handle, offset - length, length);
  return createHash('sha256').update(data).digest('base64url').slice(0, 16);
}

export class LogStore {
  #queues = new Map();
  #versions = new Map();
  #session = randomUUID();

  constructor(directory, rotateBytes = 16 * 1024 * 1024) {
    this.directory = directory;
    this.rotateBytes = rotateBytes;
  }

  pathFor(project, id) {
    const folder = createHash('sha1').update(normalizePath(project)).digest('hex').slice(0, 12);
    return path.join(this.directory, folder, fileStem(id) + '.log');
  }

  // 仅串行化同文件的 Host 操作；服务进程始终直接持有追加句柄。
  async #run(file, action) {
    const previous = this.#queues.get(file) ?? Promise.resolve();
    const result = previous.then(action, action);
    this.#queues.set(file, result);
    try { return await result; }
    finally { if (this.#queues.get(file) === result) this.#queues.delete(file); }
  }

  async #rotate(file, handle) {
    const { size } = await handle.stat();
    if (size < this.rotateBytes) return;
    const tail = await readRange(handle, size - this.rotateBytes, this.rotateBytes);
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, utf8Window(tail).body, { flag: 'wx', mode: 0o600 });
      await rename(temp, file + '.1');
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    // Windows 追加句柄没有截断权限；单独打开可写句柄并核对是否仍是同一文件。
    const writable = await open(file, 'r+');
    try {
      const source = await handle.stat({ bigint: true });
      const current = await writable.stat({ bigint: true });
      if (current.dev !== source.dev || current.ino !== source.ino || current.size !== BigInt(size)) {
        throw new Error('日志已变化，已取消轮转');
      }
      await writable.truncate(0);
    } finally { await writable.close(); }
    this.#versions.set(file, randomUUID());
  }

  openForStart(file, header) {
    return this.#run(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      const handle = await open(file, 'a+', 0o600);
      try {
        await this.#rotate(file, handle);
        await handle.writeFile(header);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    });
  }

  append(file, text) {
    return this.#run(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, { flag: 'a', mode: 0o600 });
    });
  }

  clear(project, id) {
    const file = this.pathFor(project, id);
    return this.#run(file, async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await rm(file + '.1', { force: true });
      await writeFile(file, '', { mode: 0o600 });
      this.#versions.set(file, randomUUID());
      return { text: '', bytes: 0, path: file, truncated: false, reset: true, cursor: 'empty' };
    });
  }

  async read(project, id, { maxBytes = 65536, cursor } = {}) {
    if (!Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 1048576) {
      throw new LogRequestError('maxBytes 必须是 1024–1048576 的整数');
    }
    const file = this.pathFor(project, id);
    return this.#run(file, async () => {
      let handle;
      try { handle = await open(file, 'r'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { text: '', bytes: 0, path: file, truncated: false, reset: cursor !== 'empty', cursor: 'empty' };
      }
      try {
        const info = await handle.stat({ bigint: true });
        const bytes = Number(info.size);
        const version = `${this.#versions.get(file) ?? this.#session}:${info.dev}:${info.ino}:${info.birthtimeNs}:${maxBytes}`;
        const [prior, position, fingerprint] = typeof cursor === 'string' ? cursor.split('/') : [];
        const offset = Number(position);
        const resume = prior === version && Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes
          && bytes - offset <= maxBytes && await anchor(handle, offset) === fingerprint;
        const start = resume ? offset : Math.max(0, bytes - maxBytes);
        const { body, consumed } = utf8Window(await readRange(handle, start, bytes - start));
        const next = start + consumed;
        return { path: file, bytes, truncated: bytes > maxBytes, reset: !resume, text: body.toString('utf8'),
          cursor: resume && next === offset ? cursor : `${version}/${next}/${await anchor(handle, next)}` };
      } finally { await handle.close(); }
    });
  }
}
