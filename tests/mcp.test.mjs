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
const EXAMPLE_FULL = JSON.parse(fs.readFileSync(EXAMPLE, "utf8"));
const EXAMPLE_MIN_DOC = JSON.parse(fs.readFileSync(EXAMPLE_MIN, "utf8"));

const EXPECTED_TOOLS = [
  "yapi_health_check",
  "yapi_status",
  "yapi_validate_docs",
  "yapi_preview_sync",
  "yapi_apply_sync",
  "yapi_list_pending",
  "yapi_get_pending",
  "yapi_reject_pending",
  "yapi_search_interfaces",
  "yapi_get_interface",
  "yapi_list_categories",
  "yapi_project_info",
];

let mock;
let baseTmp;
let client;

before(async () => {
  mock = await createMockYapiServer();
  baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), "xhai-yapi-mcp-test-"));
  client = new McpClient(mockEnv()).start();
});

after(async () => {
  if (client) await client.close();
  await mock.close();
});

beforeEach(() => {
  mock.reset();
});

function tmpDir(prefix = "mcp-") {
  return fs.mkdtempSync(path.join(baseTmp, prefix));
}

function baseEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase().startsWith("YAPI_")) continue;
    env[key] = value;
  }
  return {
    ...env,
    YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"),
    ...extra,
  };
}

function mockEnv(extra = {}) {
  return baseEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_PROJECT_ID: "1",
    YAPI_TOKEN: MOCK_TOKEN,
    YAPI_PENDING_DIR: tmpDir("mcp-pending-"),
    YAPI_TIMEOUT_MS: "5000",
    ...extra,
  });
}

function assertNoSecrets(text, label = "MCP 输出") {
  const value = typeof text === "string" ? text : JSON.stringify(text);
  for (const marker of SENSITIVE_MARKERS) {
    assert.equal(value.includes(marker), false, `${label} 不应包含敏感值 ${marker}`);
  }
  assert.equal(value.includes(MOCK_PASSWORD), false, `${label} 不应包含密码`);
  assert.equal(value.includes(MOCK_EMAIL), false, `${label} 不应包含完整登录邮箱`);
}

class McpClient {
  constructor(env, args = ["mcp"]) {
    this.env = env;
    this.args = args;
    this.messages = [];
    this.unmatched = [];
    this.pending = new Map();
    this.nextId = 0;
    this.stderr = "";
    this.exit = undefined;
    this.buffer = "";
  }

  start() {
    this.child = spawn(process.execPath, [BIN, ...this.args], {
      cwd: ROOT,
      env: this.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.#onData(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.child.on("close", (code) => {
      this.exit = code;
    });
    return this;
  }

  #onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.unmatched.push({ raw: line });
        continue;
      }
      this.messages.push(message);
      if (message.id !== undefined && message.id !== null && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      } else {
        this.unmatched.push(message);
      }
    }
  }

  request(method, params, id = ++this.nextId) {
    const message = { jsonrpc: "2.0", id, method };
    if (params !== undefined) message.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`等待 MCP 响应超时：method=${method} id=${id}`));
      }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method, params) {
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  rawLine(line) {
    this.child.stdin.write(`${line}\n`);
  }

  async close() {
    if (!this.child) return;
    if (this.exit !== undefined) return;
    this.child.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          // ignore
        }
        resolve();
      }, 5000);
      this.child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

async function callTool(client, name, args) {
  const response = await client.request("tools/call", { name, arguments: args });
  assert.equal(response.error, undefined, `tools/call 不应返回协议错误：${JSON.stringify(response.error)}`);
  assert.ok(response.result, "tools/call 应返回 result");
  assert.equal(response.result.content[0].type, "text");
  const text = response.result.content[0].text;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    assert.fail(`工具 ${name} 返回内容不是合法 JSON：${text.slice(0, 300)}`);
  }
  return { isError: response.result.isError === true, data: parsed, text };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("MCP：initialize / notifications / ping / 协议层错误处理", async () => {
  const init = await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(init.jsonrpc, "2.0");
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.equal(init.result.serverInfo.name, "xhai-yapi-mcp");
  assert.equal(init.result.serverInfo.version, "0.2.0");
  assert.match(init.result.instructions, /yapi_preview_sync/);
  assert.match(init.result.instructions, /yapi_apply_sync/);
  assert.match(init.result.instructions, /先审后同步/);
  assert.match(init.result.instructions, /confirm: true/);
  assertNoSecrets(JSON.stringify(init), "initialize 响应");

  // 未带 protocolVersion → 默认 2024-11-05
  const initDefault = await client.request("initialize", {});
  assert.equal(initDefault.result.protocolVersion, "2024-11-05");

  client.notify("notifications/initialized");
  await sleep(80);
  // 通知不产生响应：目前 unmatched 中只应有协议错误消息（此时没有）
  assert.deepEqual(client.unmatched, []);

  const ping = await client.request("ping");
  assert.deepEqual(ping.result, {});

  // 非法 JSON 行 → -32700
  client.rawLine("{not valid json");
  await sleep(150);
  assert.ok(client.unmatched.some((m) => m.error && m.error.code === -32700), "非法 JSON 应返回 -32700");

  // batch 数组 → -32600
  client.rawLine(JSON.stringify([{ jsonrpc: "2.0", id: 999, method: "ping" }]));
  await sleep(150);
  assert.ok(client.unmatched.some((m) => m.error && m.error.code === -32600), "batch 数组应返回 -32600");

  // 未知 method → -32601
  const unknown = await client.request("unknown/method");
  assert.equal(unknown.error.code, -32601);
  assert.match(unknown.error.message, /Method not found/);

  // tools/call 缺工具名 / 未知工具 / arguments 非对象
  const noName = await client.request("tools/call", { arguments: {} });
  assert.equal(noName.result.isError, true);
  assert.equal(JSON.parse(noName.result.content[0].text).code, "BAD_REQUEST");

  const badTool = await callTool(client, "nope_tool", {});
  assert.equal(badTool.isError, true);
  assert.equal(badTool.data.ok, false);
  assert.equal(badTool.data.code, "UNKNOWN_TOOL");

  const badArgs = await callTool(client, "yapi_status", []);
  assert.equal(badArgs.isError, true);
  assert.equal(badArgs.data.code, "BAD_REQUEST");

  // stderr 没有异常堆栈/敏感信息
  assertNoSecrets(client.stderr, "MCP stderr");
});

test("MCP：tools/list 工具清单、JSON Schema 与 annotations", async () => {
  const response = await client.request("tools/list");
  const tools = response.result.tools;
  assert.equal(tools.length, 12);
  assert.deepEqual(tools.map((t) => t.name).sort(), [...EXPECTED_TOOLS].sort());
  for (const tool of tools) {
    assert.equal(tool.name.startsWith("yapi_"), true);
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.length > 10, `${tool.name} 应有中文说明`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(typeof tool.inputSchema.properties, "object");
    assert.ok(tool.annotations && typeof tool.annotations === "object");
  }
  const applyTool = tools.find((t) => t.name === "yapi_apply_sync");
  assert.deepEqual(
    Object.keys(applyTool.inputSchema.properties).sort(),
    ["confirm", "docs", "dryRun", "filePath", "note", "pendingId", "requestedBy"].sort(),
  );
  assert.equal(applyTool.annotations.destructiveHint, true);
  const searchTool = tools.find((t) => t.name === "yapi_search_interfaces");
  assert.equal(searchTool.annotations.readOnlyHint, true);
  const previewTool = tools.find((t) => t.name === "yapi_preview_sync");
  assert.equal(previewTool.annotations.readOnlyHint, false);
  assert.equal(searchTool.inputSchema.properties.limit.minimum, 1);
  assert.equal(searchTool.inputSchema.properties.limit.maximum, 100);
  assertNoSecrets(JSON.stringify(tools), "tools/list 响应");
});

test("MCP：yapi_status / yapi_health_check / yapi_validate_docs", async () => {
  const status = await callTool(client, "yapi_status", {});
  assert.equal(status.isError, false);
  assert.equal(status.data.ok, true);
  assert.equal(status.data.tool, "xhai-yapi-mcp");
  assert.equal(status.data.formatVersion, "1.0");
  assert.equal(status.data.baseUrl, mock.origin);
  assert.equal(status.data.projectId, 1);
  assert.equal(status.data.tokenConfigured, true);
  assert.equal(status.data.autoSync, false);
  assert.equal(status.data.requireReview, true);
  assertNoSecrets(status.text, "status 工具返回");

  const health = await callTool(client, "yapi_health_check", {});
  assert.equal(health.isError, false);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.reachable, true);
  assert.equal(health.data.yapiDetected, true);
  assert.equal(health.data.auth.tokenConfigured, true);
  assert.equal(health.data.auth.checked, false);
  assertNoSecrets(health.text, "health 工具返回");

  const healthAuth = await callTool(client, "yapi_health_check", { checkAuth: true });
  assert.equal(healthAuth.isError, false);
  assert.equal(healthAuth.data.auth.verified, true);
  assert.equal(healthAuth.data.auth.mode, "token");

  // validate：对象 / JSON 字符串 / 文件路径
  const v1 = await callTool(client, "yapi_validate_docs", { docs: EXAMPLE_MIN_DOC });
  assert.equal(v1.isError, false);
  assert.equal(v1.data.ok, true);
  assert.equal(v1.data.valid, true);
  assert.equal(v1.data.stats.interfaces, 1);
  assert.equal(v1.data.normalized.interfaces[0].method, "POST");

  const v2 = await callTool(client, "yapi_validate_docs", { docs: JSON.stringify(EXAMPLE_MIN_DOC) });
  assert.equal(v2.data.ok, true);

  const v3 = await callTool(client, "yapi_validate_docs", { filePath: EXAMPLE });
  assert.equal(v3.isError, false);
  assert.equal(v3.data.ok, true);
  assert.equal(v3.data.stats.interfaces, 6);
  assert.equal(v3.data.sourceFile.endsWith("ps-api-doc.example.json"), true);
  assert.equal(v3.data.normalized.interfaces[0].frontend.repo, "mock-web");
  assert.ok(v3.data.normalized.interfaces[0].frontend.typesCode.includes("ApiResult"));

  const vNoNorm = await callTool(client, "yapi_validate_docs", {
    filePath: EXAMPLE_MIN,
    includeNormalized: false,
  });
  assert.equal(vNoNorm.data.ok, true);
  assert.equal("normalized" in vNoNorm.data, false);

  // 非法文档：返回错误路径与中文信息（isError=true，但仍是结构化 JSON）
  const requestsBeforeValidate = mock.requests.length;
  const bad = await callTool(client, "yapi_validate_docs", {
    docs: { interfaces: [{ title: "", method: "FETCH", path: "no-slash", unknownKey: 1 }] },
  });
  assert.equal(bad.isError, true);
  assert.equal(bad.data.ok, false);
  assert.equal(bad.data.valid, false);
  assert.ok(bad.data.errors.length >= 3);
  assert.ok(bad.data.errors.some((e) => e.path === "interfaces[0].title"));
  assert.ok(bad.data.errors.some((e) => e.path === "interfaces[0].unknownKey"));
  assert.ok(bad.data.errors.some((e) => e.message.includes("仅支持")));
  assert.equal(bad.data.normalized, null);
  assert.equal(mock.requests.length, requestsBeforeValidate, "校验不应访问 YApi");

  // 参数错误
  const badType = await callTool(client, "yapi_validate_docs", { docs: 123 });
  assert.equal(badType.isError, true);
  assert.equal(badType.data.code, "BAD_REQUEST");
  const both = await callTool(client, "yapi_validate_docs", { docs: EXAMPLE_MIN_DOC, filePath: EXAMPLE_MIN });
  assert.equal(both.isError, true);
  assert.equal(both.data.ok, false);
  assert.ok(both.data.errors[0].message.includes("只能提供一个"));
  const neither = await callTool(client, "yapi_validate_docs", {});
  assert.equal(neither.isError, true);
  assert.equal(neither.data.ok, false);
  assert.match(neither.data.errors[0].message, /缺少文档内容/);
});

test("MCP：完整 pending 流程（preview → get/list → confirm apply → 幂等 → reject）及只读查询", async () => {
  assert.equal(mock.interfacesOf(1).length, 0);

  // 校验失败 → 不生成草稿
  const badPreview = await callTool(client, "yapi_preview_sync", { docs: { title: "x" } });
  assert.equal(badPreview.isError, true);
  assert.equal(badPreview.data.ok, false);
  assert.equal(badPreview.data.code, "VALIDATION_FAILED");
  assert.ok(badPreview.data.errors.length > 0);

  // preview（文件路径）
  const preview = await callTool(client, "yapi_preview_sync", {
    filePath: EXAMPLE,
    requestedBy: "demo-user",
    note: "MCP 测试预览",
  });
  assert.equal(preview.isError, false, preview.text);
  assert.equal(preview.data.ok, true);
  assert.match(preview.data.pendingId, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  assert.equal(preview.data.wroteToYApi, false);
  assert.equal(preview.data.dryRun, true);
  assert.equal(preview.data.summary.newCount, 6);
  assert.equal(preview.data.interfaces.length, 6);
  assert.equal(preview.data.interfaces[0].action, "create");
  assert.ok(preview.data.nextSteps.length > 0);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  const pendingId = preview.data.pendingId;

  // list pending
  const list = await callTool(client, "yapi_list_pending", {});
  assert.equal(list.isError, false);
  assert.equal(list.data.ok, true);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.items[0].id, pendingId);
  assert.equal(list.data.items[0].status, "pending");
  assert.equal(list.data.items[0].requestedBy, "demo-user");
  assert.equal("docs" in list.data.items[0], false);

  // get pending（完整）
  const got = await callTool(client, "yapi_get_pending", { pendingId });
  assert.equal(got.isError, false);
  assert.equal(got.data.ok, true);
  assert.equal(got.data.pending.id, pendingId);
  assert.equal(got.data.pending.status, "pending");
  assert.equal(got.data.pending.docs.interfaces.length, 6);
  assert.equal(got.data.pending.note, "MCP 测试预览");

  // apply 缺 confirm → 拒绝，不发写请求
  mock.resetRequests();
  const noConfirm = await callTool(client, "yapi_apply_sync", { pendingId });
  assert.equal(noConfirm.isError, true);
  assert.equal(noConfirm.data.ok, false);
  assert.equal(noConfirm.data.code, "CONFIRM_REQUIRED");
  assert.equal(noConfirm.data.wroteToYApi, false);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(mock.interfacesOf(1).length, 0);

  // owner 直接传 docs（即使 confirm）→ 必须走 pending 流程
  const ownerDirect = await callTool(client, "yapi_apply_sync", {
    docs: EXAMPLE_MIN_DOC,
    confirm: true,
    requestedBy: "程少",
  });
  assert.equal(ownerDirect.isError, true);
  assert.equal(ownerDirect.data.code, "REVIEW_REQUIRED");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  // apply confirm:true → 写入成功
  const applied = await callTool(client, "yapi_apply_sync", { pendingId, confirm: true });
  assert.equal(applied.isError, false, applied.text);
  assert.equal(applied.data.ok, true);
  assert.equal(applied.data.status, "applied");
  assert.equal(applied.data.wroteToYApi, true);
  assert.equal(applied.data.applyResult.created, 6);
  assert.equal(applied.data.applyResult.updated, 0);
  assert.equal(applied.data.applyResult.skipped, 0);
  assert.equal(mock.interfacesOf(1).length, 6);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 6);

  // 重复 apply 幂等
  mock.resetRequests();
  const again = await callTool(client, "yapi_apply_sync", { pendingId, confirm: true });
  assert.equal(again.isError, false);
  assert.equal(again.data.alreadyApplied, true);
  assert.equal(again.data.wroteToYApi, false);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  // 再次 preview 同文档（JSON 对象传给 docs）→ 全部 unchanged；保留为 pending 后 reject
  const preview2 = await callTool(client, "yapi_preview_sync", {
    docs: EXAMPLE_FULL,
    requestedBy: "demo-user",
  });
  assert.equal(preview2.isError, false, preview2.text);
  assert.equal(preview2.data.summary.unchangedCount, 6);
  assert.ok(preview2.data.interfaces.every((i) => i.action === "unchanged"));
  const rejected = await callTool(client, "yapi_reject_pending", {
    pendingId: preview2.data.pendingId,
    reason: "无变更无需同步",
    rejectedBy: "程少",
  });
  assert.equal(rejected.isError, false);
  assert.equal(rejected.data.ok, true);
  assert.equal(rejected.data.status, "rejected");
  assert.equal(rejected.data.rejectReason, "无变更无需同步");
  // 已被拒绝的草稿不能 apply
  const applyRejected = await callTool(client, "yapi_apply_sync", {
    pendingId: preview2.data.pendingId,
    confirm: true,
  });
  assert.equal(applyRejected.isError, true);
  assert.equal(applyRejected.data.code, "PENDING_REJECTED");
  // 重复 reject 幂等
  const rejectAgain = await callTool(client, "yapi_reject_pending", { pendingId: preview2.data.pendingId });
  assert.equal(rejectAgain.isError, false);
  assert.equal(rejectAgain.data.alreadyRejected, true);
  // 已应用的草稿不能拒绝
  const rejectApplied = await callTool(client, "yapi_reject_pending", { pendingId });
  assert.equal(rejectApplied.isError, true);
  assert.equal(rejectApplied.data.code, "PENDING_ALREADY_APPLIED");

  // dryRun（docs + dryRun，不写 YApi、不生成 pending）
  const countBefore = (await callTool(client, "yapi_list_pending", { status: "all" })).data.total;
  mock.resetRequests();
  const dry = await callTool(client, "yapi_apply_sync", {
    docs: EXAMPLE_FULL,
    dryRun: true,
    requestedBy: "demo-user",
  });
  assert.equal(dry.isError, false, dry.text);
  assert.equal(dry.data.ok, true);
  assert.equal(dry.data.dryRun, true);
  assert.equal(dry.data.wroteToYApi, false);
  assert.equal(dry.data.plan.interfaces.length, 6);
  assert.ok(
    dry.data.plan.interfaces.every((i) => i.willWrite === false),
    "与已同步文档完全一致的接口应显示为 unchanged",
  );
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  const countAfter = (await callTool(client, "yapi_list_pending", { status: "all" })).data.total;
  assert.equal(countAfter, countBefore);

  // list-pending 状态过滤
  assert.equal((await callTool(client, "yapi_list_pending", { status: "applied" })).data.total, 1);
  assert.equal((await callTool(client, "yapi_list_pending", { status: "rejected" })).data.total, 1);
  assert.equal((await callTool(client, "yapi_list_pending", { status: "pending" })).data.total, 0);
  const allList = await callTool(client, "yapi_list_pending", { status: "all", includeDocs: true });
  assert.equal(allList.data.total, 2);
  assert.ok(allList.data.items.every((i) => i.docs && i.docs.interfaces.length > 0));

  // 只读查询：search / get / list_categories / project_info
  const search = await callTool(client, "yapi_search_interfaces", { keyword: "示例", limit: 5 });
  assert.equal(search.isError, false, search.text);
  assert.equal(search.data.ok, true);
  assert.ok(search.data.total >= 2);
  assert.ok(search.data.items.some((i) => i.path === "/open/demoController/getDemoArea"));
  const searchFiltered = await callTool(client, "yapi_search_interfaces", {
    keyword: "getProfessionalDemoArea",
    method: "GET",
    category: "示例区域",
  });
  assert.equal(searchFiltered.data.ok, true);
  assert.equal(searchFiltered.data.items.length, 1);
  assert.equal(searchFiltered.data.items[0].title, "示例数据查询（分页）");

  const gotIface = await callTool(client, "yapi_get_interface", {
    path: "/open/demoController/addFeedback",
    method: "POST",
  });
  assert.equal(gotIface.isError, false, gotIface.text);
  assert.equal(gotIface.data.ok, true);
  assert.equal(gotIface.data.interface.path, "/open/demoController/addFeedback");
  assert.equal(gotIface.data.interface.req_body_type, "json");
  assert.ok(gotIface.data.interface.markdown.includes("基本信息"));

  const missingIface = await callTool(client, "yapi_get_interface", { path: "/open/not-exists" });
  assert.equal(missingIface.isError, true);
  assert.equal(missingIface.data.code, "NOT_FOUND");

  const cats = await callTool(client, "yapi_list_categories", {});
  assert.equal(cats.isError, false);
  assert.equal(cats.data.ok, true);
  assert.deepEqual(
    cats.data.categories.map((c) => c.name).sort(),
    ["示例信息", "示例区域"].sort(),
  );
  assert.ok(cats.data.categories.every((c) => c.interfaceCount > 0));

  const info = await callTool(client, "yapi_project_info", {});
  assert.equal(info.isError, false);
  assert.equal(info.data.ok, true);
  assert.equal(info.data.project.id, 1);
  assert.equal(info.data.project.name, "示例项目（Mock）");
  assert.equal("env" in info.data.project, false);

  // 参数错误
  const badArgsCases = [
    ["yapi_apply_sync", {}],
    ["yapi_get_pending", {}],
    ["yapi_reject_pending", {}],
    ["yapi_get_interface", {}],
    ["yapi_search_interfaces", { limit: 0 }],
    ["yapi_search_interfaces", { limit: "5" }],
    ["yapi_preview_sync", {}],
    ["yapi_get_pending", { pendingId: "../evil" }],
    ["yapi_apply_sync", { pendingId: "19990101-000000-abcdef", confirm: true }],
  ];
  for (const [name, args] of badArgsCases) {
    const res = await callTool(client, name, args);
    assert.equal(res.isError, true, `${name} ${JSON.stringify(args)} 应失败`);
    assert.equal(res.data.ok, false);
    assert.equal(typeof res.data.code, "string");
  }
  const badPreviewMissing = await callTool(client, "yapi_preview_sync", { docs: 42 });
  assert.equal(badPreviewMissing.data.code, "BAD_REQUEST");
});

test("MCP：无凭据场景（校验可用、preview 降级、apply/search 返回 CONFIG、不泄露凭据）", async () => {
  const env = baseEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_PENDING_DIR: tmpDir("mcp-nocreds-"),
    YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"),
  });
  const c = new McpClient(env).start();
  try {
    const init = await c.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init.result.serverInfo.name, "xhai-yapi-mcp");

    const status = await callTool(c, "yapi_status", {});
    assert.equal(status.data.ok, true);
    assert.equal(status.data.tokenConfigured, false);
    assert.equal(status.data.loginConfigured, false);

    const preview = await callTool(c, "yapi_preview_sync", {
      docs: EXAMPLE_MIN_DOC,
      requestedBy: "demo-user",
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.data.ok, true);
    assert.equal(preview.data.diffAvailable, false);
    assert.match(preview.data.diffWarning, /未配置 YAPI_TOKEN/);
    assert.equal(preview.data.wroteToYApi, false);
    assert.equal(mock.requests.length, 0, "无凭据时 preview 不应访问 YApi");
    assertNoSecrets(preview.text);

    const applied = await callTool(c, "yapi_apply_sync", {
      pendingId: preview.data.pendingId,
      confirm: true,
    });
    assert.equal(applied.isError, true);
    assert.equal(applied.data.ok, false);
    assert.equal(applied.data.code, "CONFIG");
    assert.match(applied.data.error, /YAPI_TOKEN/);
    assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

    for (const [name, args] of [
      ["yapi_search_interfaces", { keyword: "示例" }],
      ["yapi_get_interface", { id: 1 }],
      ["yapi_list_categories", {}],
      ["yapi_project_info", {}],
    ]) {
      const res = await callTool(c, name, args);
      assert.equal(res.isError, true, `${name} 应失败`);
      assert.equal(res.data.code, "CONFIG", `${name} 应返回 CONFIG`);
    }
    assertNoSecrets(c.messages, "无凭据场景全部输出");
  } finally {
    await c.close();
  }
  assert.equal(c.exit, 0, "stdin 关闭后 MCP 服务应以 0 退出");
});

test("MCP：网络不可达场景（health/search 报 NETWORK，preview 降级仍生成草稿，服务不崩溃）", async () => {
  const env = baseEnv({
    YAPI_BASE_URL: "http://127.0.0.1:9",
    YAPI_PROJECT_ID: "1",
    YAPI_TOKEN: MOCK_TOKEN,
    YAPI_PENDING_DIR: tmpDir("mcp-offline-"),
    YAPI_TIMEOUT_MS: "2000",
    YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"),
  });
  const c = new McpClient(env, []).start(); // 同时验证无参数默认启动 MCP 服务
  try {
    const init = await c.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init.result.serverInfo.name, "xhai-yapi-mcp");

    const health = await callTool(c, "yapi_health_check", {});
    assert.equal(health.isError, true);
    assert.equal(health.data.ok, false);
    assert.equal(health.data.reachable, false);
    assert.match(health.data.error, /无法访问 YApi 服务/);
    assertNoSecrets(health.text, "网络失败 health 输出");

    const search = await callTool(c, "yapi_search_interfaces", { keyword: "示例" });
    assert.equal(search.isError, true);
    assert.equal(search.data.code, "NETWORK");

    const preview = await callTool(c, "yapi_preview_sync", {
      docs: EXAMPLE_MIN_DOC,
      requestedBy: "demo-user",
      note: "离线预生成",
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.data.ok, true);
    assert.equal(preview.data.diffAvailable, false);
    assert.match(preview.data.diffWarning, /无法对比 YApi 现有接口/);
    assert.equal(preview.data.interfaces[0].action, "create");

    const applied = await callTool(c, "yapi_apply_sync", {
      pendingId: preview.data.pendingId,
      confirm: true,
    });
    assert.equal(applied.isError, true);
    assert.equal(applied.data.code, "NETWORK");

    // 服务未崩溃，仍可响应 ping 与后续工具
    const ping = await c.request("ping");
    assert.deepEqual(ping.result, {});
    const status = await callTool(c, "yapi_status", {});
    assert.equal(status.data.ok, true);
    assertNoSecrets(c.messages, "网络失败场景全部输出");
  } finally {
    await c.close();
  }
});

test("MCP：配置错误（非法 YAPI_TIMEOUT_MS）时 initialize 提示、校验仍可用、其余工具返回 CONFIG", async () => {
  const env = baseEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_TOKEN: MOCK_TOKEN,
    YAPI_TIMEOUT_MS: "not-a-number",
    YAPI_PENDING_DIR: tmpDir("mcp-badcfg-"),
    YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"),
  });
  const c = new McpClient(env).start();
  try {
    const init = await c.request("initialize", { protocolVersion: "2024-11-05" });
    assert.match(init.result.instructions, /当前配置存在问题/);
    assert.match(init.result.instructions, /YAPI_TIMEOUT_MS/);

    const status = await callTool(c, "yapi_status", {});
    assert.equal(status.isError, true);
    assert.equal(status.data.code, "CONFIG");
    assert.match(status.data.error, /YAPI_TIMEOUT_MS/);

    const health = await callTool(c, "yapi_health_check", {});
    assert.equal(health.isError, true);
    assert.equal(health.data.code, "CONFIG");

    // 纯本地校验不依赖配置
    const validate = await callTool(c, "yapi_validate_docs", { docs: EXAMPLE_MIN_DOC });
    assert.equal(validate.isError, false);
    assert.equal(validate.data.ok, true);
    assert.equal(validate.data.stats.interfaces, 1);
    assertNoSecrets(c.messages, "配置错误场景全部输出");
  } finally {
    await c.close();
  }
  assert.equal(c.exit, 0);
});

test("MCP：verbose 环境下登录态凭据（email/password）不泄露，可完成查询", async () => {
  mock.seedCategory(1, "登录态分类");
  const env = baseEnv({
    YAPI_BASE_URL: mock.origin,
    YAPI_PROJECT_ID: "1",
    YAPI_EMAIL: MOCK_EMAIL,
    YAPI_PASSWORD: MOCK_PASSWORD,
    YAPI_PENDING_DIR: tmpDir("mcp-login-"),
    YAPI_TIMEOUT_MS: "5000",
    YAPI_CONFIG_DIR: path.join(baseTmp, "empty-config-dir"),
  });
  const c = new McpClient(env).start();
  try {
    await c.request("initialize", { protocolVersion: "2024-11-05" });
    const status = await callTool(c, "yapi_status", {});
    assert.equal(status.data.ok, true);
    assert.equal(status.data.loginConfigured, true);
    assert.equal(status.data.emailMasked, "y***@example.test");
    assert.equal(status.data.tokenConfigured, false);
    assertNoSecrets(status.text, "登录态 status 输出");

    const health = await callTool(c, "yapi_health_check", { checkAuth: true });
    assert.equal(health.isError, false, health.text);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.auth.verified, true);
    assert.equal(health.data.auth.mode, "cookie");
    assertNoSecrets(health.text, "登录态 health 输出");

    const cats = await callTool(c, "yapi_list_categories", {});
    assert.equal(cats.isError, false);
    assert.equal(cats.data.categories[0].name, "登录态分类");
    assertNoSecrets(cats.text, "登录态分类输出");

    // 登录态也可完成 preview → apply
    const preview = await callTool(c, "yapi_preview_sync", {
      docs: EXAMPLE_MIN_DOC,
      requestedBy: "demo-user",
    });
    assert.equal(preview.isError, false, preview.text);
    assert.equal(preview.data.diffAvailable, true);
    const applied = await callTool(c, "yapi_apply_sync", {
      pendingId: preview.data.pendingId,
      confirm: true,
    });
    assert.equal(applied.isError, false, applied.text);
    assert.equal(applied.data.applyResult.created, 1);
    assertNoSecrets(c.messages, "登录态场景全部输出");
    assert.equal(c.stderr.includes(MOCK_PASSWORD), false);
  } finally {
    await c.close();
  }
});
