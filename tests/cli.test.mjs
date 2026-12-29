import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  createMockYapiServer,
  MOCK_EMAIL,
  MOCK_PASSWORD,
  MOCK_TOKEN,
  SENSITIVE_MARKERS,
} from "./mock-yapi-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "cli.mjs");
const EXAMPLE = path.join(ROOT, "examples", "ps-api-doc.example.json");
const EXAMPLE_MIN = path.join(ROOT, "examples", "ps-api-doc.minimal.json");

let mock;
let baseTmp;

before(async () => {
  mock = await createMockYapiServer();
  baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "xhai-yapi-cli-"));
});

after(async () => {
  await mock.close();
});

beforeEach(() => {
  mock.reset();
});

function tmpDir(prefix = "cli-") {
  return fs.mkdtempSync(path.join(baseTmp, `${prefix}`));
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase().startsWith("YAPI_")) continue;
    env[key] = value;
  }
  // 隔离用户主目录配置：默认配置目录指向空临时目录
  return { ...env, YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"), ...extra };
}

function mockEnv(extra = {}) {
  return cleanEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_PROJECT_ID: "1",
    YAPI_TOKEN: MOCK_TOKEN,
    YAPI_PENDING_DIR: tmpDir("pending-"),
    YAPI_TIMEOUT_MS: "5000",
    ...extra,
  });
}

// 必须异步 spawn：mock YApi 服务运行在本测试进程内，spawnSync 会阻塞事件循环导致 HTTP 请求无法被响应
function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: ROOT,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI 执行超时（30s）：${args.join(" ")}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, 30000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

async function runJson(args, env) {
  const r = await runCli([...args, "--json"], env);
  let json;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    assert.fail(`stdout 不是合法 JSON（args=${args.join(" ")}，exit=${r.status}）：\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`);
  }
  assertNoSecrets(r.stdout + r.stderr, `CLI 输出（${args[0]}）`);
  return { ...r, json };
}

function assertNoSecrets(text, label = "输出") {
  for (const marker of SENSITIVE_MARKERS) {
    assert.equal(text.includes(marker), false, `${label} 不应包含敏感值 ${marker}`);
  }
  assert.equal(text.includes(MOCK_PASSWORD), false, `${label} 不应包含密码`);
  assert.equal(text.includes(MOCK_EMAIL), false, `${label} 不应包含完整登录邮箱`);
}

function pendingFilesText(dir) {
  if (!dir || !fs.existsSync(dir)) return "";
  return fs
    .readdirSync(dir)
    .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
    .join("\n");
}

test("CLI：--version / --help / --list-tools", async () => {
  const version = await runCli(["--version"], cleanEnv());
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), "xhai-yapi-mcp 0.2.1");

  const help = await runCli(["--help"], cleanEnv());
  assert.equal(help.status, 0);
  for (const word of [
    "mcp",
    "status",
    "health-check",
    "validate",
    "preview",
    "apply --pending",
    "apply-pending",
    "list-pending",
    "get-pending",
    "reject-pending",
    "search",
    "get <path>",
    "YAPI_BASE_URL",
    "YAPI_TOKEN",
    "YAPI_PENDING_DIR",
    "yapi_preview_sync",
    "yapi_apply_sync",
  ]) {
    assert.equal(help.stdout.includes(word), true, `help 应包含 ${word}`);
  }

  const tools = await runCli(["--list-tools"], cleanEnv());
  assert.equal(tools.status, 0);
  const list = JSON.parse(tools.stdout);
  assert.equal(Array.isArray(list), true);
  assert.equal(list.length, 12);
  assert.ok(list.every((t) => t.name.startsWith("yapi_")));
  assert.ok(list.some((t) => t.name === "yapi_apply_sync"));
});

test("CLI：status 本地状态（无配置 / --json / 人类可读 / 配置文件坏 JSON 提示）", async () => {
  const env = cleanEnv({ YAPI_PENDING_DIR: tmpDir("status-pending-") });
  const r = await runJson(["status"], env);
  assert.equal(r.status, 0);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.tool, "xhai-yapi-mcp");
  assert.equal(r.json.version, "0.2.1");
  assert.equal(r.json.formatVersion, "1.0");
  assert.equal(r.json.baseUrlConfigured, false);
  assert.equal(r.json.tokenConfigured, false);
  assert.equal(r.json.pendingCount, 0);
  assert.equal(r.json.requireReview, true);
  assert.equal(r.json.autoSync, false);
  assert.equal(r.json.mergeMode, "good");

  const human = await runCli(["status"], env);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /xhai-yapi-mcp v0\.2\.1/);
  assert.match(human.stdout, /YApi 地址：.*未配置/);

  // 默认配置目录下的坏 JSON 只提示不阻断
  const badCfgDir = tmpDir("bad-cfg-");
  fs.writeFileSync(path.join(badCfgDir, "config.json"), "{not json");
  const withBad = await runJson(["status"], cleanEnv({ YAPI_CONFIG_DIR: badCfgDir, YAPI_PENDING_DIR: tmpDir("p-") }));
  assert.equal(withBad.status, 0);
  assert.equal(withBad.json.ok, true);
  assert.match(withBad.json.configFileError, /不是合法 JSON/);
});

test("CLI：--config 指定配置文件（环境变量优先；不存在的显式文件报 CONFIG 错误）", async () => {
  const dir = tmpDir("cfg-");
  const pendingDir = tmpDir("cfg-pending-");
  const cfgFile = path.join(dir, "my-config.json");
  fs.writeFileSync(
    cfgFile,
    JSON.stringify({
      base_url: mock.origin,
      project_id: 1,
      token: MOCK_TOKEN,
      pending_dir: pendingDir,
      timeout_ms: 5000,
      auto_sync: false,
      require_review: true,
    }),
  );
  const env = cleanEnv();
  const r = await runJson(["status", "--config", cfgFile], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.baseUrl, mock.origin);
  assert.equal(r.json.projectId, 1);
  assert.equal(r.json.tokenConfigured, true);
  assert.equal(r.json.pendingDir, pendingDir);
  assert.equal(r.json.configFileExists, true);

  // 环境变量优先于配置文件
  const r2 = await runJson(["status", "--config", cfgFile], {
    ...env,
    YAPI_BASE_URL: "http://192.0.2.10:3000",
    YAPI_PROJECT_ID: "2",
  });
  assert.equal(r2.json.baseUrl, "http://192.0.2.10:3000");
  assert.equal(r2.json.projectId, 2);

  // 显式指定不存在/非法 JSON 配置文件 → CONFIG 错误（exit 1）
  const missing = await runJson(["status", "--config", path.join(dir, "nope.json")], env);
  assert.equal(missing.status, 1);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.code, "CONFIG");
  assert.match(missing.json.error, /配置文件不存在/);

  const badFile = path.join(dir, "bad.json");
  fs.writeFileSync(badFile, "{bad");
  const bad = await runJson(["status", "--config", badFile], env);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.code, "CONFIG");
  assert.match(bad.json.error, /不是合法 JSON/);

  // --config 生效于 preview/apply 流程
  const preview = await runJson(["preview", EXAMPLE_MIN, "--config", cfgFile, "--requested-by", "demo-user"], env);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(preview.json.ok, true);
  assert.equal(path.dirname(preview.json.pendingFile), pendingDir);
});

test("CLI：validate（合法/非法/--no-normalized/非 JSON 输出/缺文件）", async () => {
  const env = cleanEnv({ YAPI_PENDING_DIR: tmpDir("val-pending-") });
  const ok = await runJson(["validate", EXAMPLE], env);
  assert.equal(ok.status, 0);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.valid, true);
  assert.equal(ok.json.stats.interfaces, 6);
  assert.equal(ok.json.normalized.interfaces.length, 6);
  assert.ok(ok.json.normalized.interfaces[0].frontend.serviceCode.includes("getDemoArea"));
  assert.equal(ok.json.normalized.interfaces[1].frontend, null);

  const noNorm = await runJson(["validate", EXAMPLE, "--no-normalized"], env);
  assert.equal(noNorm.status, 0);
  assert.equal(noNorm.json.ok, true);
  assert.equal("normalized" in noNorm.json, false);

  const badFile = path.join(tmpDir("bad-doc-"), "bad.json");
  fs.writeFileSync(badFile, JSON.stringify({ interfaces: [{ title: "", method: "FETCH", path: "no-slash" }] }));
  const bad = await runJson(["validate", badFile], env);
  assert.equal(bad.status, 1);
  assert.equal(bad.json.ok, false);
  assert.ok(bad.json.errors.length >= 3);
  assert.ok(bad.json.errors.some((e) => e.path.includes("interfaces[0].title")));
  assert.ok(bad.json.errors.some((e) => e.message.includes("method")));
  assert.equal(bad.json.normalized, null);

  // 非 JSON 模式：错误写 stderr，exit 1
  const humanBad = await runCli(["validate", badFile], env);
  assert.equal(humanBad.status, 1);
  assert.match(humanBad.stderr, /校验失败/);
  assert.match(humanBad.stderr, /interfaces\[0\]\.title/);
  assert.equal(humanBad.stdout.includes("校验通过"), false);

  // 缺文件
  const missing = await runJson(["validate", path.join(baseTmp, "missing.json")], env);
  assert.equal(missing.status, 1);
  assert.equal(missing.json.ok, false);
  assert.match(missing.json.errors[0].message, /文件不存在/);

  // 用法错误（缺 <file>）→ exit 2
  const usage = await runJson(["validate"], env);
  assert.equal(usage.status, 2);
  assert.equal(usage.json.code, "BAD_REQUEST");
});

test("CLI：preview → apply-pending（缺 confirm 拒绝 / --confirm 成功 / 重复 apply 幂等）与人类可读输出", async () => {
  const env = mockEnv();
  const pendingDir = env.YAPI_PENDING_DIR;

  const preview = await runJson(["preview", EXAMPLE, "--requested-by", "demo-user", "--note", "CLI 预审"], env);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(preview.json.ok, true);
  assert.equal(preview.json.wroteToYApi, false);
  assert.equal(preview.json.dryRun, true);
  assert.equal(preview.json.summary.newCount, 6);
  assert.equal(preview.json.requestedBy, "demo-user");
  assert.equal(preview.json.note, "CLI 预审");
  const pendingId = preview.json.pendingId;
  assert.match(pendingId, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  assert.equal(fs.existsSync(preview.json.pendingFile), true);
  const record = JSON.parse(fs.readFileSync(preview.json.pendingFile, "utf8"));
  assert.equal(record.requestedBy, "demo-user");
  assert.equal(record.note, "CLI 预审");
  assert.equal(record.status, "pending");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assertNoSecrets(pendingFilesText(pendingDir), "pending 文件");

  // 人类可读 preview 输出
  const envHuman = mockEnv({ YAPI_PENDING_DIR: tmpDir("p-human-") });
  const humanPreview = await runCli(["preview", EXAMPLE_MIN, "--requested-by", "demo-user"], envHuman);
  assert.equal(humanPreview.status, 0, humanPreview.stderr);
  assert.match(humanPreview.stdout, /已生成待审核草稿/);
  assert.match(humanPreview.stdout, /未写入 YApi/);
  assert.match(humanPreview.stdout, /下一步/);

  // 缺 --confirm 拒绝
  const noConfirm = await runJson(["apply-pending", pendingId], env);
  assert.equal(noConfirm.status, 1);
  assert.equal(noConfirm.json.ok, false);
  assert.equal(noConfirm.json.code, "CONFIRM_REQUIRED");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  // --confirm 成功
  const applied = await runJson(["apply-pending", pendingId, "--confirm"], env);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.equal(applied.json.ok, true);
  assert.equal(applied.json.status, "applied");
  assert.equal(applied.json.applyResult.created, 6);
  assert.equal(mock.interfacesOf(1).length, 6);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 6);

  // 重复 apply --pending 幂等
  const again = await runJson(["apply", "--pending", pendingId, "--confirm"], env);
  assert.equal(again.status, 0);
  assert.equal(again.json.alreadyApplied, true);
  assert.equal(again.json.wroteToYApi, false);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 6);

  // --dry-run：再次 preview 相同完整文档（应全部 unchanged），先 dry-run（不写）再正式 apply（全部跳过）
  const preview2 = await runJson(["preview", EXAMPLE, "--requested-by", "demo-user"], env);
  assert.equal(preview2.status, 0, preview2.stdout + preview2.stderr);
  assert.equal(preview2.json.summary.unchangedCount, 6, JSON.stringify(preview2.json.summary));
  const dry = await runJson(["apply-pending", preview2.json.pendingId, "--dry-run"], env);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.dryRun, true);
  assert.equal(dry.json.wroteToYApi, false);
  assert.equal(dry.json.plan.interfaces.every((i) => i.willWrite === false), true);
  assert.equal(mock.interfacesOf(1).length, 6);
  const recordAfterDry = JSON.parse(fs.readFileSync(preview2.json.pendingFile, "utf8"));
  assert.equal(recordAfterDry.status, "pending");

  const apply2 = await runJson(["apply", "--pending", preview2.json.pendingId, "--confirm"], env);
  assert.equal(apply2.status, 0, apply2.stdout + apply2.stderr);
  assert.equal(apply2.json.ok, true);
  assert.equal(apply2.json.applyResult.skipped, 6);
  assert.equal(apply2.json.applyResult.created, 0);
  assert.equal(apply2.json.applyResult.updated, 0);
  // unchanged 的接口不写
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 6);

  // 人类可读 apply 输出（owner 两次流程）
  const ownerPreview = await runJson(["preview", EXAMPLE_MIN, "--requested-by", "程少"], mockEnv());
  assert.equal(ownerPreview.json.policy.isOwner, true);
});

test("CLI：list-pending / get-pending / reject-pending 与拒绝后不能 apply", async () => {
  const env = mockEnv();
  const p1 = await runJson(["preview", EXAMPLE_MIN, "--requested-by", "demo-user", "--note", "待拒绝"], env);
  const p2 = await runJson(["preview", EXAMPLE, "--requested-by", "demo-user", "--note", "待应用"], env);
  assert.equal(p1.status, 0);
  assert.equal(p2.status, 0);

  const listPending = await runJson(["list-pending"], env);
  assert.equal(listPending.status, 0);
  assert.equal(listPending.json.ok, true);
  assert.equal(listPending.json.status, "pending");
  assert.equal(listPending.json.total, 2);
  assert.ok(listPending.json.items.every((i) => !("docs" in i)));

  const listWithDocs = await runJson(["list-pending", "--include-docs"], env);
  assert.equal(listWithDocs.json.items[0].docs.interfaces.length >= 1, true);

  const listHuman = await runCli(["list-pending"], env);
  assert.equal(listHuman.status, 0);
  assert.match(listHuman.stdout, /待审核草稿/);

  const got = await runJson(["get-pending", p1.json.pendingId], env);
  assert.equal(got.status, 0);
  assert.equal(got.json.ok, true);
  assert.equal(got.json.pending.id, p1.json.pendingId);
  assert.equal(got.json.pending.docs.interfaces.length, 1);

  const humanGot = await runCli(["get-pending", p1.json.pendingId], env);
  assert.equal(humanGot.status, 0);
  assert.match(humanGot.stdout, /待审核草稿/);
  assert.match(humanGot.stdout, /获取示例区域基础信息/);

  // 拒绝
  const rejectNoId = await runJson(["reject-pending"], env);
  assert.equal(rejectNoId.status, 2);
  assert.equal(rejectNoId.json.code, "BAD_REQUEST");

  const rejected = await runJson(
    ["reject-pending", p1.json.pendingId, "--reason", "缺少错误码说明", "--by", "程少"],
    env,
  );
  assert.equal(rejected.status, 0, rejected.stdout + rejected.stderr);
  assert.equal(rejected.json.ok, true);
  assert.equal(rejected.json.status, "rejected");
  assert.equal(rejected.json.rejectReason, "缺少错误码说明");
  assert.equal(rejected.json.rejectedBy, "程少");
  const record = JSON.parse(fs.readFileSync(p1.json.pendingFile, "utf8"));
  assert.equal(record.status, "rejected");
  assert.equal(record.rejectReason, "缺少错误码说明");

  // 已拒绝不能 apply
  const applyRejected = await runJson(["apply-pending", p1.json.pendingId, "--confirm"], env);
  assert.equal(applyRejected.status, 1);
  assert.equal(applyRejected.json.code, "PENDING_REJECTED");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  // list 过滤
  assert.equal((await runJson(["list-pending", "--status", "rejected"], env)).json.total, 1);
  assert.equal((await runJson(["list-pending", "--status", "pending"], env)).json.total, 1);
  assert.equal((await runJson(["list-pending", "--status", "all"], env)).json.total, 2);

  // 应用 p2 后，--status applied 出现
  const applied = await runJson(["apply", "--pending", p2.json.pendingId, "--confirm"], env);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.equal((await runJson(["list-pending", "--status", "applied"], env)).json.items[0].id, p2.json.pendingId);

  // 不存在的 backed id
  const missing = await runJson(["apply-pending", "19990101-000000-abcdef", "--confirm"], env);
  assert.equal(missing.status, 1);
  assert.equal(missing.json.code, "PENDING_NOT_FOUND");
});

test("CLI：search / get / list-categories / project-info / status --check / health-check", async () => {
  const env = mockEnv();
  // 先应用示例文档，创建接口与分类
  const preview = await runJson(["preview", EXAMPLE, "--requested-by", "demo-user"], env);
  const applied = await runJson(["apply-pending", preview.json.pendingId, "--confirm"], env);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);

  const search = await runJson(["search", "示例"], env);
  assert.equal(search.status, 0, search.stdout + search.stderr);
  assert.equal(search.json.ok, true);
  assert.ok(search.json.total >= 1);
  assert.ok(search.json.items.some((i) => i.path === "/open/demoController/getDemoArea"));

  const searchFiltered = await runJson(["search", "getDemoArea", "--method", "POST", "--limit", "5"], env);
  assert.equal(searchFiltered.status, 0);
  assert.equal(searchFiltered.json.items.length, 1);
  assert.equal(searchFiltered.json.items[0].method, "POST");

  const searchHuman = await runCli(["search", "示例"], env);
  assert.equal(searchHuman.status, 0);
  assert.match(searchHuman.stdout, /匹配到/);

  const searchBadLimit = await runJson(["search", "示例", "--limit", "abc"], env);
  assert.equal(searchBadLimit.status, 2);
  assert.equal(searchBadLimit.json.code, "BAD_REQUEST");

  const got = await runJson(["get", "/open/demoController/getDemoArea", "--method", "POST"], env);
  assert.equal(got.status, 0, got.stdout + got.stderr);
  assert.equal(got.json.ok, true);
  assert.equal(got.json.interface.path, "/open/demoController/getDemoArea");
  assert.equal(got.json.interface.title, "获取示例区域基础信息");
  assert.equal(got.json.interface.category, "示例信息");
  assert.ok(got.json.interface.markdown.includes("基本信息"));

  const gotHuman = await runCli(["get", "/open/demoController/getDemoArea", "--method", "POST"], env);
  assert.equal(gotHuman.status, 0);
  assert.match(gotHuman.stdout, /获取示例区域基础信息/);

  const gotMissing = await runJson(["get", "/open/not-exists"], env);
  assert.equal(gotMissing.status, 1);
  assert.equal(gotMissing.json.code, "NOT_FOUND");

  // path 多方法命中
  mock.seedInterface(1, mock.categoriesOf(1)[0]._id, {
    title: "同路径 GET",
    path: "/open/demoController/getDemoArea",
    method: "GET",
  });
  const ambiguous = await runJson(["get", "/open/demoController/getDemoArea"], env);
  assert.equal(ambiguous.status, 1);
  assert.equal(ambiguous.json.code, "AMBIGUOUS");

  const cats = await runJson(["list-categories"], env);
  assert.equal(cats.status, 0);
  assert.equal(cats.json.ok, true);
  assert.deepEqual(cats.json.categories.map((c) => c.name).sort(), ["示例信息", "示例区域"].sort());
  const catsHuman = await runCli(["list-categories"], env);
  assert.equal(catsHuman.status, 0);
  assert.match(catsHuman.stdout, /示例信息/);

  const info = await runJson(["project-info"], env);
  assert.equal(info.status, 0);
  assert.equal(info.json.ok, true);
  assert.equal(info.json.project.id, 1);
  assert.equal(info.json.project.name, "示例项目（Mock）");
  const infoHuman = await runCli(["project-info"], env);
  assert.equal(infoHuman.status, 0);
  assert.match(infoHuman.stdout, /示例项目（Mock）/);

  // status --check 与 health-check --check-auth
  const statusCheck = await runJson(["status", "--check"], env);
  assert.equal(statusCheck.status, 0);
  assert.equal(statusCheck.json.ok, true);
  assert.equal(statusCheck.json.reachable, true);
  assert.equal(statusCheck.json.yapiDetected, true);

  const health = await runJson(["health-check", "--check-auth"], env);
  assert.equal(health.status, 0, health.stdout + health.stderr);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.auth.verified, true);
  assert.equal(health.json.auth.mode, "token");

  const healthHuman = await runCli(["health-check"], env);
  assert.equal(healthHuman.status, 0);
  assert.match(healthHuman.stdout, /健康检查：通过/);
});

test("CLI：登录态（仅 email/password）查询与网络失败/无凭据的错误分支", async () => {
  // 仅登录账号：先 seed 数据
  mock.seedCategory(1, "登录态分类");
  const loginEnv = cleanEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_PROJECT_ID: "1",
    YAPI_EMAIL: MOCK_EMAIL,
    YAPI_PASSWORD: MOCK_PASSWORD,
    YAPI_PENDING_DIR: tmpDir("login-pending-"),
  });
  const cats = await runJson(["list-categories"], loginEnv);
  assert.equal(cats.status, 0, cats.stdout + cats.stderr);
  assert.equal(cats.json.ok, true);
  assert.equal(cats.json.categories[0].name, "登录态分类");

  // 只有 baseUrl 无凭据：search → CONFIG 错误
  const noCreds = cleanEnv({ YAPI_BASE_URL: mock.origin, YAPI_PENDING_DIR: tmpDir("nc-") });
  const search = await runJson(["search", "示例"], noCreds);
  assert.equal(search.status, 1);
  assert.equal(search.json.ok, false);
  assert.equal(search.json.code, "CONFIG");
  assert.match(search.json.error, /YAPI_TOKEN/);

  // 网络不可达
  const offline = mockEnv({ YAPI_BASE_URL: "http://127.0.0.1:9" });
  const health = await runJson(["health-check"], offline);
  assert.equal(health.status, 1);
  assert.equal(health.json.ok, false);
  assert.equal(health.json.reachable, false);
  const offlineSearch = await runJson(["search", "示例"], offline);
  assert.equal(offlineSearch.status, 1);
  assert.equal(offlineSearch.json.code, "NETWORK");
});

test("CLI：参数用法错误统一 exit 2 且 --json 下可解析；--call 调试入口", async () => {
  const env = mockEnv();
  for (const args of [
    ["unknown-command"],
    ["status", "--bogus-option"],
    ["preview"],
    ["apply", "--confirm"],
    ["apply", EXAMPLE],
    ["apply-pending"],
    ["get"],
    ["get", "/a", "--id", "1"],
  ]) {
    const r = await runJson(args, env);
    assert.equal(r.status, 2, `args=${args.join(" ")} 应返回 exit 2，stdout=${r.stdout}`);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.code, "BAD_REQUEST");
  }
  // 非 JSON 模式写 stderr
  const human = await runCli(["unknown-command"], env);
  assert.equal(human.status, 2);
  assert.match(human.stderr, /用法错误|未知命令/);
  assert.equal(human.stdout, "");

  // --call
  const callStatus = await runJson(["--call", "yapi_status"], env);
  assert.equal(callStatus.status, 0);
  assert.equal(callStatus.json.ok, true);

  const callValidate = await runJson(["--call", "yapi_validate_docs", JSON.stringify({ docs: { title: "x" } })], env);
  assert.equal(callValidate.status, 1);
  assert.equal(callValidate.json.ok, false);
  assert.ok(callValidate.json.errors.length > 0);

  const callBadJson = await runJson(["--call", "yapi_status", "{bad"], env);
  assert.equal(callBadJson.status, 2);
  assert.equal(callBadJson.json.code, "BAD_REQUEST");

  const callMissing = await runJson(["--call"], env);
  assert.equal(callMissing.status, 2);
});
