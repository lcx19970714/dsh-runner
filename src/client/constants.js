export const PLUGIN_NAME = "dsh-runner";

export const PANEL_ID = "dsh-runner";
export const PANEL_LABEL = "运行";

export const STATUS_POLL_MS = 2000;
export const DIAGNOSE_POLL_MS = 6000;
export const LOG_POLL_MS = 1000;
export const LOG_MAX_BYTES = 65536;
// 顶部 chip 悬停气泡：轮询要快，启动慢的服务才能看到“正在输出”的过程。
export const HEADER_LOG_POLL_MS = 700;
export const HEADER_LOG_MAX_CHARS = 20000;
