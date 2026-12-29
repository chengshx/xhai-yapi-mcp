// 配置读取：环境变量优先，其次配置文件（--config / YAPI_CONFIG_FILE / ~/.config/xhai-yapi-mcp/config.json）
// 任何输出、错误、日志都不得包含 token / password。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { YapiConfigError } from "./errors.mjs";

const PKG = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

export const PKG_NAME = PKG.name || "xhai-yapi-mcp";
export const PKG_VERSION = PKG.version || "0.0.0";
export const CREATOR = "程少 (xhai)";
export const FORMAT_VERSION = "1.0";
export const DEFAULT_TIMEOUT_MS = 15000;
export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 120000;
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MIN_MAX_RESPONSE_BYTES = 16 * 1024;
export const MAX_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
export const MERGE_MODES = ["good", "merge"];
export const DEFAULT_MERGE_MODE = "good";
export const DEFAULT_OWNER = "程少";
export const DEFAULT_CATEGORY = "默认分类";

export function configDir(env = process.env) {
  const override = env.YAPI_CONFIG_DIR;
  if (override && String(override).trim()) return path.resolve(String(override).trim());
  return path.join(os.homedir(), ".config", "xhai-yapi-mcp");
}

// 待审核草稿目录默认值：win32 -> %LOCALAPPDATA%\xhai-yapi-mcp\yapi-pending；其它平台 -> ~/.config/xhai-yapi-mcp/pending
export function defaultPendingDir(env = process.env, platform = process.platform) {
  if (platform === "win32") {
    const localAppData =
      (env.LOCALAPPDATA && String(env.LOCALAPPDATA).trim()) ||
      path.join(os.homedir(), "AppData", "Local");
    return path.join(localAppData, "xhai-yapi-mcp", "yapi-pending");
  }
  return path.join(os.homedir(), ".config", "xhai-yapi-mcp", "pending");
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function parseBool(raw, label, defaultValue = false) {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") return raw;
  const value = String(raw).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  throw new YapiConfigError(
    `${label} 仅支持 true / false（或 1 / 0、yes / no、on / off），当前值无效`,
  );
}

function parseInteger(raw, label, defaultValue, min, max) {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") {
    throw new YapiConfigError(`${label} 必须是 ${min}~${max} 的整数`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new YapiConfigError(`${label} 必须是 ${min}~${max} 的整数，当前值无效`);
  }
  return n;
}

function parseProjectId(raw, label) {
  if (raw === undefined || raw === null || raw === "") return 0;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text) || Number(text) <= 0) {
    throw new YapiConfigError(`${label} 必须是正整数（YApi 项目 ID），当前值无效`);
  }
  return Number(text);
}

export function safeUrlText(raw) {
  try {
    const url = new URL(String(raw));
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return String(raw ?? "")
      .replace(/\/\/[^/@\s]+@/g, "//***@")
      .replace(/([?&](?:token|password|passwd|pwd|secret)=)[^&\s]*/gi, "$1***")
      .slice(0, 200);
  }
}

export function normalizeHttpUrl(raw, label) {
  let text = String(raw ?? "").trim();
  if (!text) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new YapiConfigError(`${label} 不是合法的 URL：${safeUrlText(raw)}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new YapiConfigError(`${label} 仅支持 http:// 或 https:// 地址`);
  }
  // 丢弃 URL 里的账号密码、查询参数与 hash，避免凭据进入日志/错误信息
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function pick(fileCfg, names) {
  for (const name of names) {
    if (fileCfg[name] !== undefined && fileCfg[name] !== null) return fileCfg[name];
  }
  return undefined;
}

function envOrFile(env, envName, fileCfg, fileNames) {
  if (env[envName] !== undefined) return env[envName];
  return pick(fileCfg, fileNames);
}

function readConfigFile(file, { explicit }) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      if (explicit) throw new YapiConfigError(`配置文件不存在：${file}`);
      return { data: {}, error: "", exists: false };
    }
    throw new YapiConfigError(`无法读取配置文件（${error?.code || "IO_ERROR"}）：${file}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (explicit) throw new YapiConfigError(`配置文件不是合法 JSON：${file}`);
    return { data: {}, error: "配置文件不是合法 JSON，已忽略其中的配置", exists: true };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (explicit) throw new YapiConfigError(`配置文件顶层必须是 JSON 对象：${file}`);
    return { data: {}, error: "配置文件顶层必须是 JSON 对象，已忽略其中的配置", exists: true };
  }
  return { data: parsed, error: "", exists: true };
}

export function loadConfig({ env = process.env, configFile = "" } = {}) {
  const explicit = Boolean(configFile);
  const dir = configDir(env);
  const file =
    explicit
      ? path.resolve(String(configFile))
      : env.YAPI_CONFIG_FILE && String(env.YAPI_CONFIG_FILE).trim()
        ? path.resolve(String(env.YAPI_CONFIG_FILE).trim())
        : path.join(dir, "config.json");
  const { data: fileCfg, error: configFileError, exists: configExists } = readConfigFile(file, {
    explicit: explicit || Boolean(env.YAPI_CONFIG_FILE && String(env.YAPI_CONFIG_FILE).trim()),
  });

  let baseUrl = normalizeHttpUrl(
    envOrFile(env, "YAPI_BASE_URL", fileCfg, ["base_url", "baseUrl", "yapi_base_url"]),
    "YAPI_BASE_URL",
  );
  // 容错：如果误把 /api 或 /login 后缀带进来，也不在这里擅自改写，只做尾斜杠清理。

  const projectId = parseProjectId(
    envOrFile(env, "YAPI_PROJECT_ID", fileCfg, ["project_id", "projectId", "yapi_project_id"]),
    "YAPI_PROJECT_ID / project_id",
  );

  const token = String(
    envOrFile(env, "YAPI_TOKEN", fileCfg, ["token", "yapi_token"]) ?? "",
  ).trim();
  const email = String(
    envOrFile(env, "YAPI_EMAIL", fileCfg, ["email", "yapi_email"]) ?? "",
  ).trim();
  const password = String(
    envOrFile(env, "YAPI_PASSWORD", fileCfg, ["password", "yapi_password"]) ?? "",
  );

  const autoSync = parseBool(
    envOrFile(env, "YAPI_AUTO_SYNC", fileCfg, ["auto_sync", "autoSync", "yapi_auto_sync"]),
    "YAPI_AUTO_SYNC / auto_sync",
    false,
  );
  const requireReview = parseBool(
    envOrFile(env, "YAPI_REQUIRE_REVIEW", fileCfg, [
      "require_review",
      "requireReview",
      "yapi_require_review",
    ]),
    "YAPI_REQUIRE_REVIEW / require_review",
    true,
  );
  const ownerRaw = String(
    envOrFile(env, "YAPI_OWNER", fileCfg, ["owner", "yapi_owner"]) ?? "",
  ).trim();
  const owner = ownerRaw || DEFAULT_OWNER;
  const ownerList = owner
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);

  const rawMerge = String(
    envOrFile(env, "YAPI_MERGE_MODE", fileCfg, ["merge_mode", "mergeMode", "yapi_merge_mode"]) ||
      DEFAULT_MERGE_MODE,
  )
    .trim()
    .toLowerCase();
  if (!MERGE_MODES.includes(rawMerge)) {
    throw new YapiConfigError(
      `YAPI_MERGE_MODE / merge_mode 仅支持 ${MERGE_MODES.join(" 或 ")}（good=智能合并，merge=完全覆盖已有接口字段），当前值无效`,
    );
  }

  const pendingDirRaw = String(
    envOrFile(env, "YAPI_PENDING_DIR", fileCfg, [
      "pending_dir",
      "pendingDir",
      "yapi_pending_dir",
    ]) ?? "",
  ).trim();
  const pendingDir = pendingDirRaw ? path.resolve(pendingDirRaw) : defaultPendingDir(env);

  const timeoutMs = parseInteger(
    envOrFile(env, "YAPI_TIMEOUT_MS", fileCfg, ["timeout_ms", "timeoutMs", "yapi_timeout_ms"]),
    "YAPI_TIMEOUT_MS / timeout_ms",
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  const maxResponseBytes = parseInteger(
    envOrFile(env, "YAPI_MAX_RESPONSE_BYTES", fileCfg, [
      "max_response_bytes",
      "maxResponseBytes",
    ]),
    "YAPI_MAX_RESPONSE_BYTES / max_response_bytes",
    DEFAULT_MAX_RESPONSE_BYTES,
    MIN_MAX_RESPONSE_BYTES,
    MAX_MAX_RESPONSE_BYTES,
  );
  const skipSsl = parseBool(
    envOrFile(env, "YAPI_SKIP_SSL", fileCfg, ["skip_ssl", "skipSsl", "yapi_skip_ssl"]),
    "YAPI_SKIP_SSL / skip_ssl",
    false,
  );

  return {
    baseUrl,
    projectId,
    token,
    email,
    password,
    autoSync,
    requireReview,
    owner,
    ownerList,
    mergeMode: rawMerge,
    pendingDir,
    timeoutMs,
    maxResponseBytes,
    skipSsl,
    configDir: dir,
    configFile: file,
    configFileExplicit: explicit,
    configFileExists: configExists,
    configFileError,
    hasToken: Boolean(token),
    hasLogin: Boolean(email && password),
  };
}

export function buildSecrets(config) {
  const secrets = [];
  if (config && typeof config.token === "string" && config.token.length >= 3) {
    secrets.push(config.token);
  }
  if (config && typeof config.password === "string" && config.password.length >= 3) {
    secrets.push(config.password);
  }
  return secrets;
}

// 兜底脱敏：替换已知凭据、URL 凭据与常见的 token/password 参数
export function redactText(value, configOrSecrets) {
  let text = value === undefined || value === null ? "" : String(value);
  const secrets = Array.isArray(configOrSecrets) ? configOrSecrets : buildSecrets(configOrSecrets);
  for (const secret of secrets) {
    if (!secret) continue;
    text = text.split(secret).join("***");
  }
  text = text.replace(/\/\/[^/@\s]+@/g, "//***@");
  text = text.replace(/([?&](?:token|password|passwd|pwd|secret|access_token)=)[^&\s#]*/gi, "$1***");
  text = text.replace(
    /((?:"|')?(?:token|password|passwd|pwd|secret)(?:"|')?\s*[:=]\s*(?:"|')?)[^"'&\s,}]*/gi,
    "$1***",
  );
  return text;
}

export function maskEmail(email) {
  const text = String(email || "").trim();
  if (!text) return "";
  const at = text.indexOf("@");
  if (at <= 0) return "***";
  const name = text.slice(0, at);
  const domain = text.slice(at);
  const head = name.slice(0, 1);
  return `${head}***${domain}`;
}

export function publicConfigSummary(config) {
  return {
    baseUrl: config.baseUrl || "",
    baseUrlConfigured: Boolean(config.baseUrl),
    projectId: config.projectId || null,
    projectIdConfigured: Boolean(config.projectId),
    tokenConfigured: Boolean(config.token),
    loginConfigured: Boolean(config.email && config.password),
    emailConfigured: Boolean(config.email),
    emailMasked: config.email ? maskEmail(config.email) : "",
    autoSync: Boolean(config.autoSync),
    requireReview: Boolean(config.requireReview),
    owner: config.owner,
    mergeMode: config.mergeMode,
    pendingDir: config.pendingDir,
    timeoutMs: config.timeoutMs,
    skipSsl: Boolean(config.skipSsl),
    configFile: config.configFile,
    configFileExists: Boolean(config.configFileExists),
    configFileError: config.configFileError || "",
  };
}

export function missingAuthMessage(config) {
  const where = config?.configFile || "";
  return [
    "未配置 YApi 认证凭据：",
    "请设置环境变量 YAPI_TOKEN（YApi 项目设置 → token 配置），",
    "或同时设置 YAPI_EMAIL 与 YAPI_PASSWORD（YApi 登录账号，用于登录后调用 web API）。",
    where ? `也可以在配置文件 ${where} 中填写 token 或 email/password。` : "",
    "示例：YAPI_BASE_URL=http://yapi.mock.test:3000 YAPI_TOKEN=your-project-token YAPI_PROJECT_ID=1",
  ]
    .filter(Boolean)
    .join("");
}
