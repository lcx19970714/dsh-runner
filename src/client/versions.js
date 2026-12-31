import { messageOf } from './messages.js';

export const REPO_SLUG = "lcx19970714/dsh-runner";
export const INSTALL_SPEC = "github:" + REPO_SLUG;
export const UPGRADE_COMMAND = "dsh plugin --profile desktop add " + INSTALL_SPEC;
export const GITHUB_REPO_PAGE = "https://github.com/" + REPO_SLUG;
export const GITHUB_RELEASES_PAGE = GITHUB_REPO_PAGE + "/releases";
export const GITHUB_API_LATEST = "https://api.github.com/repos/" + REPO_SLUG + "/releases/latest";

export const UPDATE_CACHE_KEY = "dsh.limob-runner.update.v1";
export const UPDATE_TTL_MS = 10 * 60 * 1000;

export function parseVersion(text) {
  var match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(text === undefined || text === null ? "" : text).trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split(".")
  };
}

export function compareVersions(left, right) {
  var a = parseVersion(left);
  var b = parseVersion(right);
  if (a === null || b === null) return 0;
  var coreA = [a.major, a.minor, a.patch];
  var coreB = [b.major, b.minor, b.patch];
  for (var i = 0; i < 3; i += 1) {
    if (coreA[i] !== coreB[i]) return coreA[i] > coreB[i] ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1;
  var length = Math.max(a.prerelease.length, b.prerelease.length);
  for (var j = 0; j < length; j += 1) {
    var partA = a.prerelease[j];
    var partB = b.prerelease[j];
    if (partA === undefined) return -1;
    if (partB === undefined) return 1;
    var numericA = /^\d+$/.test(partA);
    var numericB = /^\d+$/.test(partB);
    if (numericA && numericB) {
      if (Number(partA) !== Number(partB)) return Number(partA) > Number(partB) ? 1 : -1;
    } else if (numericA !== numericB) {
      return numericA ? -1 : 1;
    } else if (partA !== partB) {
      return partA > partB ? 1 : -1;
    }
  }
  return 0;
}

export function stripVersionPrefix(text) {
  return String(text === undefined || text === null ? "" : text).trim().replace(/^v/i, "");
}

export function readUpdateCache() {
  try {
    if (typeof localStorage === "undefined") return null;
    var raw = localStorage.getItem(UPDATE_CACHE_KEY);
    if (raw === null) return null;
    var value = JSON.parse(raw);
    if (value === null || typeof value !== "object") return null;
    if (typeof value.checkedAt !== "number" || typeof value.latestVersion !== "string") return null;
    return value;
  } catch (_error) {
    return null;
  }
}

export function writeUpdateCache(value) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(UPDATE_CACHE_KEY, JSON.stringify(value));
  } catch (_error) {
    /* 缓存写失败只影响下次是否重新请求 GitHub，忽略 */
  }
}

export async function fetchLatestVersion() {
  if (typeof fetch !== "function") throw new Error("当前环境没有 fetch，无法检查更新");
  var controller = new AbortController();
  var timer = setTimeout(function () {
    controller.abort();
  }, 8000);
  try {
    var response = await fetch(GITHUB_API_LATEST + "?t=" + Date.now(), {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
      cache: "no-store"
    });

    if (!response.ok) throw new Error('GitHub 返回 HTTP ' + response.status);
    const release = await response.json();
    if (!parseVersion(release.tag_name)) throw new Error('发布版本号无效');
    return { version: stripVersionPrefix(release.tag_name), url: release.html_url };

  } finally {
    clearTimeout(timer);
  }
}

export function createUpdateChecker(PLUGIN_VERSION) {
  async function checkForUpdate(force) {
    var cached = readUpdateCache();
    var now = Date.now();
    if (!force && cached !== null && cached.installedVersion === PLUGIN_VERSION
      && cached.phase === "ready" && now - cached.checkedAt < UPDATE_TTL_MS) {
      return cached;
    }
    try {
      var latest = await fetchLatestVersion();
      var result = {
        phase: "ready",
        installedVersion: PLUGIN_VERSION,
        latestVersion: latest.version,
        available: compareVersions(latest.version, PLUGIN_VERSION) > 0,
        releaseUrl: latest.url,
        checkedAt: now
      };
      writeUpdateCache(result);
      return result;
    } catch (error) {
      return {
        phase: "error",
        installedVersion: PLUGIN_VERSION,
        available: false,
        message: messageOf(error),
        releaseUrl: GITHUB_RELEASES_PAGE,
        checkedAt: now
      };
    }
  }

  var pendingUpdateCheck = null;
  function checkForUpdateShared(force) {
    if (!force && pendingUpdateCheck !== null) return pendingUpdateCheck;
    var promise = checkForUpdate(force);
    pendingUpdateCheck = promise;
    promise.then(function () {
      if (pendingUpdateCheck === promise) pendingUpdateCheck = null;
    }, function () {
      if (pendingUpdateCheck === promise) pendingUpdateCheck = null;
    });
    return promise;
  }
  return checkForUpdateShared;
}
