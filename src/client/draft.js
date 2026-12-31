export function emptyDraft(projectPath) {
  var hasProject = typeof projectPath === "string" && projectPath !== "";
  return {
    id: "",
    title: "",
    command: "",
    cwd: "",
    scope: hasProject ? "project" : "global",
    projectRoot: hasProject ? projectPath : "",
    enabled: true,
    envText: "",
    portsText: "",
    readyPortText: "",
    readyTimeoutText: "120000",
    dependsOn: [],
    openType: "none", openTarget: ""
  };
}

export function draftFromCommand(command) {
  var env = command.env !== null && command.env !== undefined && typeof command.env === "object" ? command.env : {};
  var envLines = [];
  var envKeys = Object.keys(env);
  for (var i = 0; i < envKeys.length; i += 1) envLines.push(envKeys[i] + "=" + String(env[envKeys[i]]));
  var ports = Array.isArray(command.ports) ? command.ports : [];
  return {
    id: typeof command.id === "string" ? command.id : "",
    title: typeof command.title === "string" ? command.title : "",
    command: typeof command.command === "string" ? command.command : "",
    cwd: typeof command.cwd === "string" ? command.cwd : "",
    scope: command.scope === "project" ? "project" : "global",
    projectRoot: typeof command.projectRoot === "string" ? command.projectRoot : "",
    enabled: command.enabled !== false,
    envText: envLines.join("\n"),
    portsText: ports.join(", "),
    readyPortText: command.readyPort === null || command.readyPort === undefined ? "" : String(command.readyPort),
    readyTimeoutText: typeof command.readyTimeoutMs === "number" ? String(command.readyTimeoutMs) : "120000",
    openType: command.openAction ? command.openAction.type : "none",
    openTarget: command.openAction ? (command.openAction.urlTemplate || command.openAction.titleContains || "") : "",
    dependsOn: Array.isArray(command.dependsOn) ? command.dependsOn.slice() : []
  };
}

/**
 * 把表单草稿转成 RPC 的 command/patch。
 * 只做「文本 → 结构」的输入解析（env 行、端口列表），语义校验交给 Host。
 */
export function parseDraft(draft) {
  var title = String(draft.title === undefined || draft.title === null ? "" : draft.title).trim();
  if (title === "") throw new Error("请填写命令名称");
  var command = String(draft.command === undefined || draft.command === null ? "" : draft.command).trim();
  if (command === "") throw new Error("请填写要执行的命令");
  var scope = draft.scope === "project" ? "project" : "global";
  var projectRoot = String(draft.projectRoot === undefined || draft.projectRoot === null ? "" : draft.projectRoot).trim();
  if (scope === "project" && projectRoot === "") throw new Error("「指定项目」必须选择或填写项目根目录");

  var env = {};
  var envLines = String(draft.envText === undefined || draft.envText === null ? "" : draft.envText).split(/\r?\n/);
  for (var i = 0; i < envLines.length; i += 1) {
    var line = envLines[i].trim();
    if (line === "" || line.charAt(0) === "#") continue;
    var matched = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (matched === null) throw new Error("环境变量第 " + (i + 1) + " 行格式错误，应为 KEY=VALUE：" + line);
    env[matched[1]] = matched[2];
  }

  var ports = [];
  var portTexts = String(draft.portsText === undefined || draft.portsText === null ? "" : draft.portsText).split(/[,\s]+/);
  for (var j = 0; j < portTexts.length; j += 1) {
    var portText = portTexts[j].trim();
    if (portText === "") continue;
    var port = Number(portText);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error("端口必须是 0-65535 的整数：" + portText);
    }
    if (ports.indexOf(port) === -1) ports.push(port);
  }

  var readyPortText = String(draft.readyPortText === undefined || draft.readyPortText === null ? "" : draft.readyPortText).trim();
  var readyPort = null;
  if (readyPortText !== "") {
    var parsedReadyPort = Number(readyPortText);
    if (!Number.isInteger(parsedReadyPort) || parsedReadyPort < 0 || parsedReadyPort > 65535) {
      throw new Error("就绪端口必须是 0-65535 的整数：" + readyPortText);
    }
    readyPort = parsedReadyPort;
  }

  var readyTimeoutText = String(draft.readyTimeoutText === undefined || draft.readyTimeoutText === null ? "" : draft.readyTimeoutText).trim();
  var readyTimeoutMs = 120000;
  if (readyTimeoutText !== "") {
    var parsedTimeout = Number(readyTimeoutText);
    if (!Number.isInteger(parsedTimeout) || parsedTimeout < 1000 || parsedTimeout > 1800000) {
      throw new Error("就绪超时必须是不小于 1000 的整数毫秒（上限 1800000）");
    }
    readyTimeoutMs = parsedTimeout;
  }

  var dependsOn = [];
  if (Array.isArray(draft.dependsOn)) {
    for (var k = 0; k < draft.dependsOn.length; k += 1) {
      var dependency = draft.dependsOn[k];
      if (typeof dependency === "string" && dependency !== "" && dependsOn.indexOf(dependency) === -1) {
        dependsOn.push(dependency);
      }
    }
  }

  return {
    title: title,
    command: command,
    cwd: String(draft.cwd === undefined || draft.cwd === null ? "" : draft.cwd).trim(),
    scope: scope,
    projectRoot: scope === "project" ? projectRoot : "",
    enabled: draft.enabled !== false,
    env: env,
    ports: ports,
    readyPort: readyPort,
    readyTimeoutMs: readyTimeoutMs,
    dependsOn: dependsOn,
    openAction: draft.openType === "url" ? { type: "url", urlTemplate: String(draft.openTarget || "").trim() }
      : draft.openType === "window" ? { type: "window", titleContains: String(draft.openTarget || "").trim() } : null
  };
}
