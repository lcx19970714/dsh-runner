export function runnerStatusText(status) {
  if (status === "external") return "外部运行中";
  if (status === "queued") return "排队中";
  if (status === "starting") return "启动中";
  if (status === "running") return "运行中";
  if (status === "stopping") return "停止中";
  if (status === 'stop-failed') return '停止未确认';
  if (status === "stopped") return "已停止";
  if (status === "exited") return "已退出";
  if (status === "failed") return "启动失败";
  return "未运行";
}

/** 去掉 ANSI 转义（CSI 颜色/光标、OSC 标题/超链接），日志展示用。 */
export function stripAnsi(text) {
  var value = String(text === undefined || text === null ? "" : text);
  return value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "");
}

export function pad2(value) {
  return (value < 10 ? "0" : "") + String(value);
}

/** 运行时长：0s / 1m 05s / 1h 02m。 */
export function formatUptime(ms) {
  var number = Number(ms);
  if (!Number.isFinite(number) || number < 0) return "—";
  var total = Math.floor(number / 1000);
  if (total >= 3600) return Math.floor(total / 3600) + "h " + pad2(Math.floor((total % 3600) / 60)) + "m";
  if (total >= 60) return Math.floor(total / 60) + "m " + pad2(total % 60) + "s";
  return total + "s";
}

/** 字节数：0 B / 512 B / 64.0 KB / 1.0 MB。 */
export function formatBytes(bytes) {
  var value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "0 B";
  if (value < 1024) return Math.floor(value) + " B";
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " KB";
  return (value / (1024 * 1024)).toFixed(1) + " MB";
}

/** 错误条里补充的结构化详情（端口冲突 / 依赖失败）。 */
export function errorDetailText(error) {
  if (error === null || error === undefined) return "";
  var details = error.details;
  if ((error.code === "port-conflict" || error.code === "port-mismatch")
    && details !== null && details !== undefined && Array.isArray(details.ports)) {
    var text = details.ports.map(function (item) {
      return "端口 " + String(item.port) + (item.occupant === undefined ? "" : " · " + occupantSummary(item.occupant));
    }).join("；");
    if (Array.isArray(details.actualPorts) && details.actualPorts.length > 0) {
      text += "；实际绑定：" + details.actualPorts.map(String).join("、");
    }
    return text;
  }
  if (error.code === "managed-port" && details !== null && details !== undefined && details.occupant !== undefined) {
    return "端口 " + String(details.port) + " 由托管命令占用：" + occupantSummary(details.occupant);
  }
  if (error.code === "port-changed" && details !== null && details !== undefined && details.occupant !== undefined) {
    return "端口 " + String(details.port) + " 已换成 " + occupantSummary(details.occupant);
  }
  if (error.code === "dependency-failed" && details !== null && details !== undefined && typeof details === "object") {
    return "依赖命令 " + String(details.commandId) + " 启动失败：" + String(details.message);
  }
  if (error.code === "ready-timeout" && details !== null && details !== undefined && typeof details === "object") {
    return "端口 " + String(details.port) + " 未在 " + String(details.timeoutMs) + "ms 内就绪";
  }
  if (details !== null && details !== undefined && typeof details === "object" && Object.keys(details).length > 0) {
    return JSON.stringify(details);
  }
  return "";
}

/** 占用者的简短描述：name（PID 1234）。 */
export function occupantSummary(occupant) {
  if (occupant === null || occupant === undefined) return "未知进程";
  var name = typeof occupant.name === "string" && occupant.name !== "" ? occupant.name : "进程";
  var suffix = typeof occupant.pid === "number" ? "（PID " + String(occupant.pid) + "）" : "";
  return name + suffix;
}

/** 父进程链：cmd.exe（123）← Code.exe（45，窗口：项目 - Visual Studio Code）；没有祖先时返回空串。 */
export function formatProcessChain(occupant) {
  if (occupant === null || occupant === undefined || !Array.isArray(occupant.ancestors)) return "";
  var parts = [];
  for (var i = 0; i < occupant.ancestors.length; i += 1) {
    var item = occupant.ancestors[i];
    if (item === null || item === undefined) continue;
    var name = typeof item.name === "string" && item.name !== "" ? item.name : "进程";
    var title = typeof item.windowTitle === "string" && item.windowTitle !== "" ? "，窗口：" + item.windowTitle : "";
    var pidText = typeof item.pid === "number" ? String(item.pid) : "?";
    parts.push(name + "（" + pidText + title + "）");
  }
  return parts.join(" ← ");
}

/** 子进程摘要：a.exe（12）、b.exe（34），最多 6 个；没有返回空串。 */
export function formatProcessChildren(occupant) {
  if (occupant === null || occupant === undefined || !Array.isArray(occupant.children)) return "";
  var parts = [];
  for (var i = 0; i < occupant.children.length && i < 6; i += 1) {
    var item = occupant.children[i];
    if (item === null || item === undefined) continue;
    var name = typeof item.name === "string" && item.name !== "" ? item.name : "进程";
    parts.push(name + (typeof item.pid === "number" ? "（" + String(item.pid) + "）" : ""));
  }
  if (occupant.children.length > 6) parts.push("…");
  return parts.join("、");
}
