import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_CATEGORY,
  DEFAULT_MERGE_MODE,
  DEFAULT_OWNER,
  FORMAT_VERSION,
  PKG_NAME,
  PKG_VERSION,
  buildSecrets,
  defaultPendingDir,
  loadConfig,
  maskEmail,
  normalizeHttpUrl,
  parseBool,
  publicConfigSummary,
  redactText,
  safeUrlText,
} from "../src/config.mjs";

function tmpDir(prefix = "xhai-yapi-cfg-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("config：默认值与平台差异（pendingDir / mergeMode / requireReview / owner）", () => {
  assert.equal(PKG_NAME, "xhai-yapi-mcp");
  assert.equal(PKG_VERSION, "0.2.0");
  assert.equal(FORMAT_VERSION, "1.0");
  assert.equal(DEFAULT_CATEGORY, "默认分类");
  assert.equal(DEFAULT_MERGE_MODE, "good");
  assert.equal(DEFAULT_OWNER, "程少");

  const env = { LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" };
  assert.equal(
    defaultPendingDir(env, "win32"),
    path.join("C:\\Users\\demo\\AppData\\Local", "xhai-yapi-mcp", "yapi-pending"),
  );
  assert.equal(
    defaultPendingDir({}, "linux"),
    path.join(os.homedir(), ".config", "xhai-yapi-mcp", "pending"),
  );
  const cfg = loadConfig({ env: { YAPI_CONFIG_DIR: tmpDir() } });
  assert.equal(cfg.autoSync, false);
  assert.equal(cfg.requireReview, true);
  assert.equal(cfg.owner, "程少");
  assert.deepEqual(cfg.ownerList, ["程少"]);
  assert.equal(cfg.mergeMode, "good");
  assert.equal(cfg.timeoutMs, 15000);
  assert.equal(cfg.skipSsl, false);
  assert.equal(cfg.baseUrl, "");
  assert.equal(cfg.projectId, 0);
  assert.equal(cfg.token, "");
  assert.equal(cfg.hasToken, false);
  assert.equal(cfg.hasLogin, false);
  assert.equal(cfg.configFileError, "");
  assert.equal(cfg.configFileExists, false);
  assert.ok(cfg.pendingDir.endsWith("yapi-pending") || cfg.pendingDir.endsWith("pending"));
});

test("config：环境变量优先于配置文件；支持 snake_case 与 camelCase", () => {
  const dir = tmpDir();
  const file = path.join(dir, "config.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      base_url: "http://file.example.test:3000/",
      project_id: 7,
      token: "file-token",
      email: "file@example.test",
      password: "file-password",
      auto_sync: true,
      require_review: false,
      owner: "程少,chengshao",
      merge_mode: "merge",
      pending_dir: path.join(dir, "file-pending"),
      timeout_ms: 20000,
      skip_ssl: true,
      max_response_bytes: 100000,
    }),
  );
  const fromFile = loadConfig({ env: { YAPI_CONFIG_DIR: dir } });
  assert.equal(fromFile.baseUrl, "http://file.example.test:3000");
  assert.equal(fromFile.projectId, 7);
  assert.equal(fromFile.token, "file-token");
  assert.equal(fromFile.email, "file@example.test");
  assert.equal(fromFile.password, "file-password");
  assert.equal(fromFile.autoSync, true);
  assert.equal(fromFile.requireReview, false);
  assert.deepEqual(fromFile.ownerList, ["程少", "chengshao"]);
  assert.equal(fromFile.mergeMode, "merge");
  assert.equal(fromFile.pendingDir, path.join(dir, "file-pending"));
  assert.equal(fromFile.timeoutMs, 20000);
  assert.equal(fromFile.skipSsl, true);
  assert.equal(fromFile.maxResponseBytes, 100000);
  assert.equal(fromFile.configFileExists, true);

  // 环境变量覆盖文件
  const envOverride = loadConfig({
    env: {
      YAPI_CONFIG_DIR: dir,
      YAPI_BASE_URL: "https://env.example.test:8443",
      YAPI_PROJECT_ID: "9",
      YAPI_TOKEN: "env-token",
      YAPI_EMAIL: "env@example.test",
      YAPI_PASSWORD: "env-password",
      YAPI_AUTO_SYNC: "0",
      YAPI_REQUIRE_REVIEW: "yes",
      YAPI_OWNER: "程少",
      YAPI_MERGE_MODE: "good",
      YAPI_PENDING_DIR: path.join(dir, "env-pending"),
      YAPI_TIMEOUT_MS: "3000",
      YAPI_SKIP_SSL: "off",
    },
  });
  assert.equal(envOverride.baseUrl, "https://env.example.test:8443");
  assert.equal(envOverride.projectId, 9);
  assert.equal(envOverride.token, "env-token");
  assert.equal(envOverride.email, "env@example.test");
  assert.equal(envOverride.password, "env-password");
  assert.equal(envOverride.autoSync, false);
  assert.equal(envOverride.requireReview, true);
  assert.equal(envOverride.mergeMode, "good");
  assert.equal(envOverride.pendingDir, path.join(dir, "env-pending"));
  assert.equal(envOverride.timeoutMs, 3000);
  assert.equal(envOverride.skipSsl, false);

  // camelCase 文件字段也支持
  const dir2 = tmpDir();
  fs.writeFileSync(
    path.join(dir2, "config.json"),
    JSON.stringify({ baseUrl: "http://camel.example.test", projectId: "3", autoSync: true, timeoutMs: 4000 }),
  );
  const camel = loadConfig({ env: { YAPI_CONFIG_DIR: dir2 } });
  assert.equal(camel.baseUrl, "http://camel.example.test");
  assert.equal(camel.projectId, 3);
  assert.equal(camel.autoSync, true);
  assert.equal(camel.timeoutMs, 4000);
});

test("config：--config 显式文件不存在/非法 JSON 抛 CONFIG 错误；默认文件非法 JSON 只记录提示", () => {
  const dir = tmpDir();
  assert.throws(
    () => loadConfig({ env: {}, configFile: path.join(dir, "missing.json") }),
    (error) => error.code === "CONFIG" && /配置文件不存在/.test(error.message),
  );
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, "{oops");
  assert.throws(
    () => loadConfig({ env: {}, configFile: bad }),
    (error) => error.code === "CONFIG" && /不是合法 JSON/.test(error.message),
  );
  const arr = path.join(dir, "arr.json");
  fs.writeFileSync(arr, "[]");
  assert.throws(
    () => loadConfig({ env: {}, configFile: arr }),
    (error) => error.code === "CONFIG" && /顶层必须是 JSON 对象/.test(error.message),
  );

  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, "config.json"), "{oops");
  const cfg = loadConfig({ env: { YAPI_CONFIG_DIR: dir2 } });
  assert.equal(cfg.configFileExists, true);
  assert.match(cfg.configFileError, /不是合法 JSON/);
  assert.equal(cfg.baseUrl, "");
});

test("config：非法配置值抛出中文 CONFIG 错误（脱敏）", () => {
  const dir = tmpDir();
  const base = { YAPI_CONFIG_DIR: dir };
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_TIMEOUT_MS: "abc" } }),
    (error) => error.code === "CONFIG" && /YAPI_TIMEOUT_MS/.test(error.message),
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_TIMEOUT_MS: "50" } }),
    (error) => error.code === "CONFIG" && /1000~120000/.test(error.message),
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_PROJECT_ID: "0" } }),
    (error) => error.code === "CONFIG" && /正整数/.test(error.message),
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_PROJECT_ID: "abc" } }),
    (error) => error.code === "CONFIG",
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_AUTO_SYNC: "maybe" } }),
    (error) => error.code === "CONFIG" && /YAPI_AUTO_SYNC/.test(error.message),
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_MERGE_MODE: "normal" } }),
    (error) => error.code === "CONFIG" && /YAPI_MERGE_MODE/.test(error.message),
  );
  assert.throws(
    () => loadConfig({ env: { ...base, YAPI_BASE_URL: "ftp://host" } }),
    (error) => error.code === "CONFIG" && /http/.test(error.message),
  );
  // URL 内的凭据被丢弃
  const cleaned = loadConfig({ env: { ...base, YAPI_BASE_URL: "http://user:secret@host:3000/path/?token=abc#frag" } });
  assert.equal(cleaned.baseUrl, "http://host:3000/path");
  assert.equal(cleaned.baseUrl.includes("secret"), false);
});

test("config：parseBool / normalizeHttpUrl / redactText / maskEmail / publicConfigSummary", () => {
  assert.equal(parseBool(undefined, "x", true), true);
  assert.equal(parseBool("", "x", false), false);
  assert.equal(parseBool("TRUE", "x"), true);
  assert.equal(parseBool("1", "x"), true);
  assert.equal(parseBool("off", "x"), false);
  assert.equal(parseBool(false, "x"), false);
  assert.throws(() => parseBool("maybe", "X_FLAG"), /X_FLAG/);

  assert.equal(normalizeHttpUrl("yapi.mock.test:3000/", "URL"), "http://yapi.mock.test:3000");
  assert.equal(normalizeHttpUrl("https://a.test///", "URL"), "https://a.test");
  assert.throws(() => normalizeHttpUrl("file:///etc/passwd", "URL"), (e) => e.code === "CONFIG");
  assert.equal(safeUrlText("http://user:pass@host/x?token=abc").includes("pass"), false);
  assert.equal(safeUrlText("http://user:pass@host/x?token=abc").includes("abc"), false);

  const cfg = { token: "tok-12345", password: "pw-67890", email: "yapi-admin@example.test" };
  const secrets = buildSecrets(cfg);
  assert.deepEqual(secrets.sort(), ["pw-67890", "tok-12345"]);
  assert.equal(redactText("a tok-12345 b pw-67890 c", cfg), "a *** b *** c");
  assert.equal(redactText("token=abc123&password=xyz", {}), "token=***&password=***");
  assert.equal(maskEmail("yapi-admin@example.test"), "y***@example.test");
  assert.equal(maskEmail(""), "");
  assert.equal(maskEmail("no-at"), "***");

  const summary = publicConfigSummary({
    baseUrl: "http://h:3000",
    projectId: 1,
    token: "tok-12345",
    email: "yapi-admin@example.test",
    password: "pw-67890",
    autoSync: false,
    requireReview: true,
    owner: "程少",
    mergeMode: "good",
    pendingDir: "C:\\p",
    timeoutMs: 5000,
    skipSsl: false,
    configFile: "C:\\c.json",
    configFileExists: true,
    configFileError: "",
  });
  assert.equal(summary.tokenConfigured, true);
  assert.equal(summary.loginConfigured, true);
  assert.equal(summary.emailMasked, "y***@example.test");
  assert.equal(JSON.stringify(summary).includes("tok-12345"), false);
  assert.equal(JSON.stringify(summary).includes("pw-67890"), false);
  assert.equal(JSON.stringify(summary).includes("yapi-admin@example.test"), false);
});
