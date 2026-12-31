import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ConfigError, createCommand, defaultConfig, deleteCommand, reorderCommands,
  setUi, updateCommand, validateConfig
} from "./host-config.js";

async function readSnapshot(filePath) {
  let text;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { exists: false, config: defaultConfig() };
    throw error;
  }
  try {
    return { exists: true, config: validateConfig(JSON.parse(text)) };
  } catch (error) {
    // JSON.parse 的原始报错可能包含敏感值片段。
    if (error instanceof SyntaxError) throw new ConfigError(`配置文件不是合法 JSON：${filePath}`);
    if (error instanceof ConfigError) throw new ConfigError(`${filePath}：${error.message}`);
    throw error;
  }
}

async function commit(filePath, config) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 });
    await rename(temp, filePath);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function changeConfig(config, action, data, workspacePath) {
  switch (action) {
    case "create": return createCommand(config, data.command, workspacePath);
    case "update": return updateCommand(config, data.id, data.patch);
    case "delete": return deleteCommand(config, data.id);
    case "reorder": return reorderCommands(config, data.ids);
    case "ui": return setUi(config, data);
    default: throw new ConfigError(`未知配置操作：${action}`);
  }
}

/** 一个 Host 共用一个实例。队列覆盖读取、变更和原子替换，不只排队写盘。 */
export class ConfigStore {
  #tail = Promise.resolve();
  #filePath;
  #revision = randomUUID();

  get revision() { return this.#revision; }

  constructor(filePath) {
    this.#filePath = filePath;
  }

  async read() {
    await this.#tail;
    const revision = this.#revision;
    return { ...await readSnapshot(this.#filePath), revision };
  }

  change(action, data, workspacePath) {
    const result = this.#tail.then(async () => {
      const { config } = await readSnapshot(this.#filePath);
      const next = changeConfig(config, action, data, workspacePath);
      await commit(this.#filePath, next.config);
      this.#revision = randomUUID();
      return { ...next, revision: this.#revision };
    });
    // 本次错误由 result 交还请求方；串行屏障仅记录完成，不传播给下一位调用者。
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
}
