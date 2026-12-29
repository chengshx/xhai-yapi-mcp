import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createMockYapiServer,
  MOCK_EMAIL,
  MOCK_PASSWORD,
  MOCK_TOKEN,
  SENSITIVE_MARKERS,
} from "./mock-yapi-server.mjs";
import {
  applySync,
  evaluatePolicy,
  getInterfaceDetail,
  getPending,
  getStatus,
  healthCheck,
  listCategories,
  listPending,
  loadAndValidateDocs,
  previewSync,
  projectInfo,
  rejectPending,
  searchInterfaces,
} from "../src/sync.mjs";
import { readPendingRecord, listPendingRecords } from "../src/pending.mjs";
import { toSwagger2 } from "../src/convert.mjs";
import { renderMarkdownToHtml } from "../src/markdown-html.mjs";
import { YapiClient } from "../src/yapi-client.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE_FULL = JSON.parse(
  fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.example.json"), "utf8"),
);
const EXAMPLE_MIN = JSON.parse(
  fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.minimal.json"), "utf8"),
);

let mock;

before(async () => {
  mock = await createMockYapiServer();
});

after(async () => {
  await mock.close();
});

beforeEach(() => {
  mock.reset();
});

function tmpDir(prefix = "xhai-yapi-sync-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeConfig(pendingDir = tmpDir(), overrides = {}) {
  return {
    baseUrl: mock.origin,
    projectId: 1,
    token: MOCK_TOKEN,
    email: "",
    password: "",
    autoSync: false,
    requireReview: true,
    owner: "程少",
    ownerList: ["程少"],
    mergeMode: "good",
    pendingDir,
    timeoutMs: 5000,
    maxResponseBytes: 2 * 1024 * 1024,
    skipSsl: false,
    hasToken: true,
    hasLogin: false,
    configFile: "",
    configFileError: "",
    configExists: true,
    ...overrides,
  };
}

function assertNoSecrets(value, label = "结果") {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const marker of SENSITIVE_MARKERS) {
    assert.equal(text.includes(marker), false, `${label} 不应包含敏感值 ${marker}`);
  }
  assert.equal(text.includes(MOCK_PASSWORD), false, `${label} 不应包含密码`);
}

function allPendingFilesText(pendingDir) {
  if (!fs.existsSync(pendingDir)) return "";
  return fs
    .readdirSync(pendingDir)
    .map((name) => fs.readFileSync(path.join(pendingDir, name), "utf8"))
    .join("\n");
}

// 简化文档：只含 getDemoArea 一个接口，便于快速测试
function docDemoArea(overrides = {}) {
  return {
    docVersion: "1.0",
    project: { name: "示例项目（Mock）", module: "mock-api-service" },
    categories: [{ name: "示例信息", description: "示例信息接口" }],
    interfaces: [
      {
        title: "获取示例区域基础信息",
        method: "POST",
        path: "/open/demoController/getDemoArea",
        category: "示例信息",
        summary: "根据示例区域编码获取示例区域基础信息",
        description: "对应 DemoController#getDemoArea。",
        status: "released",
        tags: ["示例信息"],
        author: "demo-user",
        request: {
          query: [
            {
              name: "demoCode",
              type: "string",
              required: true,
              description: "示例区域编码",
              example: "demo-001",
            },
          ],
        },
        response: {
          wrapper: "ps",
          data: {
            type: "object",
            children: [
              { name: "demoCode", type: "string", required: true, description: "示例区域编码", example: "demo-001" },
              { name: "demoName", type: "string", description: "示例区域名称", example: "示例园区" },
            ],
          },
          example: {
            code: 200,
            msg: "请求成功",
            data: { demoCode: "demo-001", demoName: "示例园区" },
          },
          errors: [{ code: 500, message: "demoCode参数不能为空!" }],
        },
        ...overrides,
      },
    ],
  };
}

// 两个接口的文档：getDemoArea + addFeedback（JSON body）
function docTwo() {
  const doc = docDemoArea();
  doc.categories.push({ name: "反馈信息", description: "反馈信息接口" });
  doc.interfaces.push({
    title: "新增反馈信息信息",
    method: "POST",
    path: "/open/demoController/addFeedback",
    category: "反馈信息",
    summary: "提交一条反馈信息",
    description: "对应 DemoController#addFeedback。",
    status: "released",
    tags: ["反馈信息"],
    author: "demo-user",
    request: {
      headers: [
        {
          name: "X_SERVICE_TOKEN",
          type: "string",
          required: true,
          description: "开放平台标识 openId",
          example: "demo-open-id",
        },
      ],
      body: {
        contentType: "application/json",
        required: true,
        fields: [
          { name: "moduleName", type: "string", required: true, description: "功能模块", example: "demo" },
          { name: "feedbackType", type: "string", required: true, description: "问题类型", example: "2" },
          { name: "feedbackContent", type: "string", required: true, description: "问题内容", example: "内容不一致" },
          { name: "fileId", type: "string", required: true, description: "附件 ID", example: "att-1" },
        ],
      },
    },
    response: {
      wrapper: "ps",
      example: { code: 200, msg: "请求成功", data: null },
      errors: [{ code: 500, message: "请选择功能模块" }],
    },
  });
  return doc;
}

// ---------- 校验 ----------
test("校验与 preview 校验失败：不访问 YApi、不写 pending", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);

  const bad = loadAndValidateDocs({ docs: { interfaces: [{ title: "缺 method 和 path" }] } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
  assert.ok(bad.errors.every((e) => typeof e.path === "string" && typeof e.message === "string"));
  assert.ok(bad.errors.some((e) => e.path.includes("interfaces[0].method")));
  assert.ok(bad.errors.some((e) => e.path.includes("interfaces[0].path")));

  const missingFile = loadAndValidateDocs({ filePath: path.join(dir, "not-exists.json") });
  assert.equal(missingFile.ok, false);
  assert.ok(missingFile.errors[0].message.includes("文件不存在"));

  const both = loadAndValidateDocs({ docs: EXAMPLE_MIN, filePath: path.join(ROOT, "examples", "ps-api-doc.minimal.json") });
  assert.equal(both.ok, false);
  assert.ok(both.errors[0].message.includes("只能提供一个"));

  const fromFile = loadAndValidateDocs({ filePath: path.join(ROOT, "examples", "ps-api-doc.example.json") });
  assert.equal(fromFile.ok, true);
  assert.equal(fromFile.stats.interfaces, 6);
  assert.ok(fromFile.sourceFile.endsWith("ps-api-doc.example.json"));

  const preview = await previewSync(cfg, { docs: { interfaces: [{ title: "坏文档" }] }, requestedBy: "demo-user" });
  assert.equal(preview.ok, false);
  assert.equal(preview.code, "VALIDATION_FAILED");
  assert.ok(preview.errors.length > 0);
  assert.equal(preview.wroteToYApi, false);
  assert.equal(mock.requests.length, 0, "校验失败不得访问 YApi");
  assert.deepEqual(fs.readdirSync(dir), [], "校验失败不得写待审核草稿");
});

// ---------- preview ----------
test("preview：生成待审核草稿（diff=create），不写 YApi，草稿字段符合契约且不含凭据", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const result = await previewSync(cfg, {
    docs: EXAMPLE_FULL,
    requestedBy: "demo-user",
    note: "首次同步 PS 对外接口",
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.pendingId, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  assert.equal(result.status, "pending");
  assert.equal(result.dryRun, true);
  assert.equal(result.wroteToYApi, false);
  assert.deepEqual(result.summary, {
    newCount: 6,
    updatedCount: 0,
    unchangedCount: 0,
    total: 6,
    diffAvailable: true,
  });
  assert.equal(result.interfaces.length, 6);
  for (const item of result.interfaces) {
    assert.equal(item.action, "create");
    assert.deepEqual(item.changes, []);
    assert.equal(item.existingId, null);
    assert.equal(typeof item.title, "string");
    assert.equal(typeof item.method, "string");
    assert.equal(typeof item.path, "string");
    assert.equal(typeof item.category, "string");
  }
  assert.equal(result.diffAvailable, true);
  assert.equal(result.diffWarning, "");
  assert.equal(result.policy.isOwner, false);
  assert.equal(result.policy.requireReview, true);
  assert.equal(result.policy.directApplyAllowed, false);
  assert.ok(Array.isArray(result.nextSteps) && result.nextSteps.length > 0);
  assert.ok(result.nextSteps.some((s) => s.includes("yapi_apply_sync")));

  // 只读请求：无任何 POST（save/add_cat）
  assert.ok(mock.requests.length > 0);
  assert.ok(mock.requests.every((r) => r.method === "GET"), "preview 阶段只应发只读 GET 请求");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(mock.requestsBy("POST", "/api/interface/add_cat").length, 0);
  assert.equal(mock.interfacesOf(1).length, 0, "YApi 不应被修改");

  // 草稿文件契约
  assert.equal(fs.existsSync(result.pendingFile), true);
  assert.equal(path.basename(result.pendingFile), `${result.pendingId}.json`);
  const raw = JSON.parse(fs.readFileSync(result.pendingFile, "utf8"));
  assert.equal(raw.id, result.pendingId);
  assert.equal(raw.formatVersion, "1.0");
  assert.ok(raw.createdAt && raw.updatedAt);
  assert.equal(raw.status, "pending");
  assert.equal(raw.requestedBy, "demo-user");
  assert.equal(raw.note, "首次同步 PS 对外接口");
  assert.equal(raw.summary.newCount, 6);
  assert.equal(raw.summary.updatedCount, 0);
  assert.equal(raw.summary.unchangedCount, 0);
  assert.equal(raw.summary.total, 6);
  assert.equal(raw.interfaces.length, 6);
  assert.equal(raw.interfaces[0].action, "create");
  assert.ok(Array.isArray(raw.interfaces[0].changes));
  assert.equal(raw.docs.docVersion, "1.0");
  assert.equal(raw.docs.interfaces.length, 6);
  assert.equal(raw.applyResult, null);
  assert.equal(raw.diffAvailable, true);
  assert.deepEqual(raw.target, { baseUrl: mock.origin, projectId: 1 });
  assert.equal(/\d{8}-\d{6}-[0-9a-f]{6}/.test(raw.id), true);

  // 脱敏：结果与草稿文件不含 token/password
  assertNoSecrets(result, "preview 返回值");
  assertNoSecrets(allPendingFilesText(dir), "pending 文件");
  assert.equal(allPendingFilesText(dir).includes(MOCK_EMAIL), false);
});

test("preview：待审核草稿 ID 每次不同，互不覆盖", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const r1 = await previewSync(cfg, { docs: EXAMPLE_MIN, requestedBy: "demo-user" });
  const r2 = await previewSync(cfg, { docs: EXAMPLE_MIN, requestedBy: "demo-user", note: "第二次" });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.notEqual(r1.pendingId, r2.pendingId);
  assert.equal(listPendingRecords(dir, { status: "all" }).items.length, 2);
});

// ---------- apply 确认门禁 ----------
test("apply：未传 confirm:true 一律拒绝且不发写请求、不改草稿", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const preview = await previewSync(cfg, { docs: docDemoArea(), requestedBy: "demo-user" });
  const before = readPendingRecord(dir, preview.pendingId).record;
  mock.resetRequests();

  for (const args of [
    { pendingId: preview.pendingId },
    { pendingId: preview.pendingId, confirm: false },
    { pendingId: preview.pendingId, confirm: "true" },
    { pendingId: preview.pendingId, confirm: 1 },
  ]) {
    const result = await applySync(cfg, args);
    assert.equal(result.ok, false);
    assert.equal(result.code, "CONFIRM_REQUIRED");
    assert.equal(result.wroteToYApi, false);
  }
  assert.equal(mock.requests.length, 0, "未确认时不得发送任何请求");
  assert.equal(mock.interfacesOf(1).length, 0);
  const after = readPendingRecord(dir, preview.pendingId).record;
  assert.equal(after.status, "pending");
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.applyResult, null);
});

// ---------- 完整流程 ----------
test("完整流程：preview → apply（创建分类、逐接口 merge 写入、不删除人工维护接口）→ 幂等 → 重复同步全部 unchanged", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  // 已有：分类“示例信息” + 2 个人工维护接口
  const existingCat = mock.seedCategory(1, "示例信息", "已有分类");
  const manualCat = mock.seedCategory(1, "人工维护分类", "团队成员手工维护");
  const manual1 = mock.seedInterface(1, manualCat._id, {
    title: "人工维护接口 A",
    path: "/manual/keep-a",
    method: "GET",
  });
  const manual2 = mock.seedInterface(1, manualCat._id, {
    title: "人工维护接口 B",
    path: "/manual/keep-b",
    method: "POST",
  });

  const preview = await previewSync(cfg, {
    docs: EXAMPLE_FULL,
    requestedBy: "demo-user",
    note: "演示同步",
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.summary, {
    newCount: 6,
    updatedCount: 0,
    unchangedCount: 0,
    total: 6,
    diffAvailable: true,
  });
  // preview 不写
  assert.equal(mock.interfacesOf(1).length, 2);
  assert.equal(mock.categoriesOf(1).length, 2);

  const applied = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.status, "applied");
  assert.equal(applied.wroteToYApi, true);
  assert.equal(applied.dryRun, false);
  assert.equal(applied.applyResult.ok, true);
  assert.equal(applied.applyResult.created, 6);
  assert.equal(applied.applyResult.updated, 0);
  assert.equal(applied.applyResult.skipped, 0);
  assert.deepEqual(applied.applyResult.failed, []);
  assert.deepEqual(
    applied.applyResult.createdCategories.map((c) => c.name),
    ["示例区域"],
    "只应创建缺失的分类；已存在的“示例信息”必须复用",
  );
  assert.equal(applied.applyResult.mergeMode, "good");
  // 真实 YApi 1.12 的 save 新增分支返回 data: []，新增接口的 ID 应由 list_menu 回填
  assert.equal(applied.applyResult.saved.length, 6);
  assert.ok(
    applied.applyResult.saved.every((item) => Number.isInteger(item.id) && item.id > 0),
    "新增接口 ID 应通过 list_menu 回填为整数",
  );

  // 分类：已有 2 个 + 新建 1 个；“示例信息”未重复创建
  const cats = mock.categoriesOf(1);
  assert.equal(cats.length, 3);
  assert.equal(cats.filter((c) => c.name === "示例信息").length, 1);
  const gyCat = cats.find((c) => c.name === "示例区域");
  assert.ok(gyCat);
  assert.equal(mock.requestsBy("POST", "/api/interface/add_cat").length, 1);

  // 接口：2 个人工 + 6 个新接口 = 8；不删除未出现在文档中的接口
  const all = mock.interfacesOf(1);
  assert.equal(all.length, 8);
  assert.ok(all.find((i) => i._id === manual1._id && i.title === "人工维护接口 A"));
  assert.ok(all.find((i) => i._id === manual2._id && i.title === "人工维护接口 B"));
  assert.equal(
    mock.requests.some((r) => /del|remove|delete/i.test(r.path)),
    false,
    "不得出现任何删除类请求",
  );

  // 逐个验证写入的 YApi 字段
  const getDemoArea = mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST");
  assert.ok(getDemoArea);
  assert.equal(getDemoArea.catid, existingCat._id);
  assert.equal(getDemoArea.status, "done");
  assert.equal(getDemoArea.title, "获取示例区域基础信息");
  // 真实 YApi 接口：desc 为 markdown 的 HTML 渲染（预览页「备注」），markdown 为 Markdown 全文（编辑页「备注」）
  assert.ok(getDemoArea.markdown.startsWith("**摘要：** 根据示例区域编码获取示例区域基础信息（缓存）"));
  assert.ok(getDemoArea.desc.startsWith("<p><strong>摘要：</strong> 根据示例区域编码获取示例区域基础信息（缓存）</p>"));
  assert.ok(getDemoArea.desc.includes("<h3>基本信息</h3>"));
  assert.ok(getDemoArea.desc.includes("<table>"));
  assert.ok(getDemoArea.desc.includes('<pre><code class="language-ts">'));
  assert.ok(getDemoArea.desc.includes("<h3>前端调用片段（TypeScript）</h3>"));
  assert.equal(getDemoArea.req_query[0].name, "demoCode");
  assert.equal(getDemoArea.req_query[0].required, "1");
  assert.equal(getDemoArea.req_query[0].example, "demo-001");
  assert.ok(getDemoArea.req_query[0].desc.includes("类型：string"));
  assert.equal(getDemoArea.req_body_type, undefined);
  assert.equal(getDemoArea.res_body_type, "json");
  assert.equal(getDemoArea.res_body_is_json_schema, true);
  const getDemoAreaRes = JSON.parse(getDemoArea.res_body);
  assert.equal(getDemoAreaRes.properties.data.properties.demoCode.type, "string");
  assert.deepEqual(getDemoArea.tag, ["示例-对外接口", "示例信息", "示例区域"]);
  assert.match(getDemoArea.markdown, /示例平台统一响应包装/);
  assert.match(getDemoArea.markdown, /### 前端调用片段（TypeScript）/);
  assert.match(getDemoArea.markdown, /export interface DemoInfo/);

  const addFeedback = mock.findInterfaceByPath(1, "/open/demoController/addFeedback", "POST");
  assert.ok(addFeedback);
  assert.equal(addFeedback.catid, existingCat._id);
  assert.equal(addFeedback.req_body_type, "json");
  assert.equal(addFeedback.req_body_is_json_schema, true);
  const addBody = JSON.parse(addFeedback.req_body_other);
  assert.deepEqual(Object.keys(addBody.properties).sort(), [
    "feedbackContent",
    "feedbackType",
    "fileId",
    "moduleName",
  ]);
  assert.equal(addBody.properties.feedbackType.enum.includes("2"), true);
  const voteHeader = addFeedback.req_headers.find((h) => h.name === "X_SERVICE_TOKEN");
  assert.ok(voteHeader);
  assert.equal(voteHeader.required, "1");
  // mock 复刻 YApi handleHeaders：自动补 Content-Type: application/json
  assert.equal(addFeedback.req_headers[0].name, "Content-Type");
  assert.equal(addFeedback.req_headers[0].value, "application/json");

  const uploadFiles = mock.findInterfaceByPath(1, "/open/demoController/uploadFiles", "POST");
  assert.ok(uploadFiles);
  assert.equal(uploadFiles.req_body_type, "form");
  assert.equal(uploadFiles.req_body_is_json_schema, false);
  assert.equal(uploadFiles.req_body_form[0].name, "multipartFile");
  assert.equal(uploadFiles.req_body_form[0].type, "file");
  assert.equal(uploadFiles.req_body_form[0].required, "1");
  assert.equal(uploadFiles.req_headers[0].name, "Content-Type");
  assert.equal(uploadFiles.req_headers[0].value, "multipart/form-data");

  const page = mock.findInterfaceByPath(1, "/open/DemoArea/getProfessionalDemoArea", "GET");
  assert.ok(page);
  assert.equal(page.catid, gyCat._id);
  assert.equal(page.res_body_is_json_schema, true);
  const pageRes = JSON.parse(page.res_body);
  assert.ok(pageRes.required.includes("count"));
  assert.equal(pageRes.properties.data.type, "array");

  // save 请求 payload 断言
  const saveReqs = mock.requestsBy("POST", "/api/interface/save");
  assert.equal(saveReqs.length, 6);
  for (const req of saveReqs) {
    assert.equal(req.body.token, MOCK_TOKEN, "token 放在 POST body");
    assert.equal(req.query.token, undefined);
    assert.equal(req.body.project_id, 1);
    assert.equal(req.body.dataSync, "good");
    assert.equal(req.body.message, "xhai-yapi-mcp 同步：演示同步");
    assert.ok(req.body.catid > 0);
    assert.ok(req.body.markdown.length > 0);
    assert.ok(Array.isArray(req.body.req_headers));
    assert.ok(Array.isArray(req.body.req_query));
    assert.ok(Array.isArray(req.body.req_params));
    assert.ok(Array.isArray(req.body.tag));
    assert.equal(req.body.res_body_is_json_schema, true);
    assert.equal(typeof req.body.res_body_is_json_schema, "boolean");
    assert.notEqual(req.body.res_body_is_json_schema, "");
    if (req.body.req_body_is_json_schema !== undefined) {
      assert.equal(typeof req.body.req_body_is_json_schema, "boolean");
      assert.notEqual(req.body.req_body_is_json_schema, "");
    }
    // 不含未知字段（YApi validateParams 会 removeAdditional 丢弃，但应避免依赖）
    const allowed = new Set([
      "project_id", "catid", "title", "path", "method", "status", "desc", "markdown",
      "req_headers", "req_query", "req_params", "req_body_type", "req_body_form",
      "req_body_other", "req_body_is_json_schema", "res_body_type", "res_body",
      "res_body_is_json_schema", "tag", "dataSync", "message", "token",
    ]);
    for (const key of Object.keys(req.body)) {
      assert.equal(allowed.has(key), true, `payload 含未知字段 ${key}`);
    }
  }

  // pending 状态更新 + 脱敏
  assert.equal(fs.existsSync(applied.pendingFile), true);
  const saved = readPendingRecord(dir, preview.pendingId).record;
  assert.equal(saved.status, "applied");
  assert.equal(saved.applyResult.ok, true);
  assert.equal(saved.applyResult.created, 6);
  assert.ok(saved.appliedAt);
  assert.ok(saved.updatedAt);
  assertNoSecrets(applied, "apply 返回值");
  assertNoSecrets(allPendingFilesText(dir), "pending 文件（apply 后）");

  // 幂等：重复 apply 同一 pendingId 不重复发请求
  const saveCountBefore = mock.requestsBy("POST", "/api/interface/save").length;
  const again = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyApplied, true);
  assert.equal(again.wroteToYApi, false);
  assert.equal(again.status, "applied");
  assert.equal(again.applyResult.created, 6);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, saveCountBefore);
  assert.equal(mock.interfacesOf(1).length, 8);

  // 再次 preview 相同文档：全部 unchanged（幂等）
  mock.resetRequests();
  const preview2 = await previewSync(cfg, { docs: EXAMPLE_FULL, requestedBy: "demo-user" });
  assert.equal(preview2.ok, true);
  assert.deepEqual(preview2.summary, {
    newCount: 0,
    updatedCount: 0,
    unchangedCount: 6,
    total: 6,
    diffAvailable: true,
  });
  assert.ok(preview2.interfaces.every((i) => i.action === "unchanged" && i.changes.length === 0));
  assert.equal(preview2.interfaces[0].existingId !== null, true);

  // 对 unchanged 草稿 apply：跳过所有接口，不发 save，标记 applied
  mock.resetRequests();
  const apply2 = await applySync(cfg, { pendingId: preview2.pendingId, confirm: true });
  assert.equal(apply2.ok, true, JSON.stringify(apply2));
  assert.equal(apply2.applyResult.created, 0);
  assert.equal(apply2.applyResult.updated, 0);
  assert.equal(apply2.applyResult.skipped, 6);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(mock.requestsBy("POST", "/api/interface/add_cat").length, 0);
  assert.equal(mock.interfacesOf(1).length, 8);
});

// ---------- 更新与 merge 语义 ----------
test("更新已有接口：diff 识别 update 与变更摘要；good 模式按 YApi mergeJsonSchema 合并响应；merge 模式完全覆盖；保留人工接口", async () => {
  const dir = tmpDir();
  const cat = mock.seedCategory(1, "示例信息", "已有分类");
  const manualCat = mock.seedCategory(1, "人工分类");
  const oldResSchema = {
    type: "object",
    description: "旧包装说明",
    properties: {
      code: { type: "integer" },
      msg: { type: "string" },
      data: {
        type: "object",
        properties: {
          demoCode: { type: "string", description: "旧字段说明" },
          manualField: { type: "string", description: "仅人工维护的字段" },
        },
      },
    },
  };
  const existing = mock.seedInterface(1, cat._id, {
    title: "旧标题：获取园区信息",
    path: "/open/demoController/getDemoArea",
    method: "POST",
    status: "undone",
    desc: "旧简述",
    markdown: "旧文档",
    res_body_type: "json",
    res_body_is_json_schema: true,
    res_body: JSON.stringify(oldResSchema, null, 2),
    tag: ["旧标签"],
  });
  const manual = mock.seedInterface(1, manualCat._id, {
    title: "人工维护接口",
    path: "/manual/keep",
    method: "GET",
  });
  const doc = docDemoArea({
    title: "获取示例区域基础信息（新）",
    description: "新的描述内容",
    tags: ["示例信息", "新标签"],
  });

  const preview = await previewSync(makeConfig(dir), { docs: doc, requestedBy: "demo-user" });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual(preview.summary, {
    newCount: 0,
    updatedCount: 1,
    unchangedCount: 0,
    total: 1,
    diffAvailable: true,
  });
  const item = preview.interfaces[0];
  assert.equal(item.action, "update");
  assert.equal(item.existingId, existing._id);
  assert.ok(item.changes.includes("标题变更：「旧标题：获取园区信息」→「获取示例区域基础信息（新）」"));
  assert.ok(item.changes.some((c) => c.includes("markdown") || c.includes("详细描述")));
  assert.ok(item.changes.includes("标签变更：[旧标签] → [新标签, 示例信息]"));
  assert.ok(item.changes.some((c) => c.includes("Query 参数变更")));
  assert.ok(item.changes.some((c) => c.includes("响应 Schema 变更")));
  // 旧接口 desc（纯文本“旧简述”）与其旧 markdown 不一致 → 提示修正 desc 为 HTML
  assert.ok(
    item.changes.some((c) => c.includes("备注 HTML（desc）修正")),
    `应提示备注 HTML 修正：${JSON.stringify(item.changes)}`,
  );
  // preview 不应产生任何写请求
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  mock.resetRequests();
  const goodApply = await applySync(makeConfig(dir), {
    pendingId: preview.pendingId,
    confirm: true,
  });
  assert.equal(goodApply.ok, true, JSON.stringify(goodApply));
  assert.equal(goodApply.applyResult.updated, 1);
  assert.equal(goodApply.applyResult.created, 0);
  assert.equal(goodApply.applyResult.saved[0].id, existing._id, "更新接口的 ID 取自 save 返回数组中的 _id");
  const saveReq = mock.requestsBy("POST", "/api/interface/save")[0];
  assert.equal(saveReq.body.dataSync, "good");
  assert.equal(saveReq.body.catid, cat._id);

  // 更新后：标题/状态/标签/描述更新；人工维护的接口与分类仍在
  const updated = mock.state.interfaces.get(existing._id);
  assert.equal(updated.title, "获取示例区域基础信息（新）");
  assert.equal(updated.status, "done");
  assert.deepEqual(updated.tag, ["示例信息", "新标签"]);
  assert.ok(updated.markdown.startsWith("**摘要：** 根据示例区域编码获取示例区域基础信息"));
  assert.ok(updated.desc.startsWith("<p><strong>摘要：</strong> 根据示例区域编码获取示例区域基础信息</p>"));
  assert.ok(updated.desc.includes("<h3>基本信息</h3>"));
  const mergedRes = JSON.parse(updated.res_body);
  // good 合并保留旧 schema 中未被新 schema 覆盖的顶层属性（description 等）
  assert.equal(mergedRes.description, "旧包装说明");
  // 新 schema 的 properties 覆盖旧 properties 集（YApi 1.12 mergeJsonSchema 行为：合并同名嵌套属性，不保留新 schema 中不存在的旧字段）
  assert.equal(mergedRes.properties.data.properties.demoCode.description, "示例区域编码");
  assert.equal(mergedRes.properties.data.properties.manualField, undefined);
  // 人工接口与人工分类未被删除
  assert.ok(mock.state.interfaces.get(manual._id));
  assert.equal(mock.state.interfaces.get(manual._id).title, "人工维护接口");
  assert.equal(mock.categoriesOf(1).some((c) => c.name === "人工分类"), true);
  assert.equal(mock.categoriesOf(1).some((c) => c.name === "示例信息"), true);

  // 紧接再次 preview 同文档：应为 unchanged（good 合并比较保证幂等）
  const preview2 = await previewSync(makeConfig(dir), { docs: doc, requestedBy: "demo-user" });
  assert.equal(preview2.ok, true);
  assert.equal(preview2.summary.unchangedCount, 1, JSON.stringify(preview2.interfaces));
  assert.equal(preview2.interfaces[0].action, "unchanged");
});

test("merge 模式（完全覆盖）：已有接口字段按新文档覆盖；map 路径 :id 与 {id} 视为同一接口；分类变更", async () => {
  const dir = tmpDir();
  const catOld = mock.seedCategory(1, "旧分类");
  const catNew = mock.seedCategory(1, "新分类");
  const manualCat = mock.seedCategory(1, "人工分类");
  mock.seedInterface(1, manualCat._id, { title: "人工接口", path: "/manual/keep", method: "GET" });

  const oldSchema = {
    type: "object",
    description: "旧说明",
    properties: {
      code: { type: "integer" },
      msg: { type: "string" },
      data: {
        type: "object",
        properties: {
          demoCode: { type: "string", description: "旧字段说明" },
          manualField: { type: "string" },
        },
      },
    },
  };
  mock.seedInterface(1, catOld._id, {
    title: "旧标题",
    path: "/open/items/:id",
    method: "GET",
    status: "undone",
    res_body_type: "json",
    res_body_is_json_schema: true,
    res_body: JSON.stringify(oldSchema),
  });

  const doc = {
    docVersion: "1.0",
    interfaces: [
      {
        title: "获取明细（新）",
        method: "GET",
        path: "/open/items/{id}",
        category: "新分类",
        status: "released",
        request: { pathParams: [{ name: "id", type: "string", required: true, description: "主键", example: "1" }] },
        response: {
          wrapper: "ps",
          data: { type: "object", children: [{ name: "demoCode", type: "string", description: "新字段说明" }] },
        },
      },
    ],
  };

  const cfg = makeConfig(dir, { mergeMode: "merge" });
  const preview = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.summary.updatedCount, 1, "已有接口 path 为 :id 写法，应与文档 {id} 匹配为同一接口");
  const item = preview.interfaces[0];
  assert.equal(item.action, "update");
  assert.ok(item.changes.some((c) => c.includes("所属分类变更：「旧分类」→「新分类」")));

  const applied = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applyResult.updated, 1);
  const saveReq = mock.requestsBy("POST", "/api/interface/save")[0];
  assert.equal(saveReq.body.dataSync, "merge");
  const list = mock.interfacesOf(1);
  assert.equal(list.length, 2, "人工接口 + 更新后的接口，无新增、无删除");
  const updated = list.find((i) => i.path === "/open/items/:id");
  assert.ok(updated);
  assert.equal(updated.title, "获取明细（新）");
  assert.equal(updated.catid, catNew._id);
  const resSchema = JSON.parse(updated.res_body);
  assert.equal(resSchema.description, undefined, "merge 模式完全覆盖，旧 description 不再保留");
  assert.equal(resSchema.properties.data.properties.manualField, undefined);
  assert.equal(resSchema.properties.data.properties.demoCode.description, "新字段说明");
  assert.ok(mock.interfacesOf(1).some((i) => i.path === "/manual/keep"));
  assert.ok(mock.categoriesOf(1).some((c) => c.name === "人工分类"));
  // 原接口 path 未被重写（按 path+method 匹配到已有记录并更新）
  assert.equal(updated.path, "/open/items/:id");
});

test("前端 TS 片段：apply 后幂等；仅改/新增/移除 frontend 识别为「前端 TS 片段变更」；普通 markdown 变更不误报；无 frontend 兼容", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const frontend = (over = {}) => ({
    repo: "mock-web",
    serviceFile: "src/app/services/website-open/demo-controller-svr.service.ts",
    serviceCode:
      "export function getDemoArea(demoCode: string): Promise<ApiResult<DemoInfo>> {\n  return http.post('/open/frontend/demoA', { demoCode });\n}",
    typesFile: "src/app/domains/website-open/demo.domain.ts",
    typesCode: "export interface ApiResult<T> {\n  code: number;\n  msg: string;\n  data: T;\n}",
    notes: "前端调用说明（中文）",
    ...over,
  });
  const baseDoc = {
    docVersion: "1.0",
    categories: [{ name: "示例信息" }],
    interfaces: [
      {
        title: "带前端片段接口",
        method: "POST",
        path: "/open/frontend/demoA",
        category: "示例信息",
        frontend: frontend(),
        response: { example: { code: 200, msg: "请求成功", data: { ok: true } } },
      },
      {
        title: "不带前端片段接口",
        method: "GET",
        path: "/open/frontend/demoB",
        category: "示例信息",
        response: { example: { code: 200, msg: "请求成功", data: null } },
      },
    ],
  };
  const clone = (obj) => JSON.parse(JSON.stringify(obj));

  // 1) 首次 preview + apply：A 的 markdown 含前端片段，B 不含
  const p1 = await previewSync(cfg, { docs: baseDoc, requestedBy: "demo-user" });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  assert.equal(p1.summary.newCount, 2);
  const a1 = await applySync(cfg, { pendingId: p1.pendingId, confirm: true });
  assert.equal(a1.ok, true, JSON.stringify(a1));
  assert.equal(a1.applyResult.created, 2);
  const savedA = mock.findInterfaceByPath(1, "/open/frontend/demoA", "POST");
  const savedB = mock.findInterfaceByPath(1, "/open/frontend/demoB", "GET");
  assert.ok(savedA.markdown.includes("### 前端调用片段（TypeScript）"));
  assert.ok(savedA.markdown.includes("- 前端仓库：`mock-web`"));
  assert.ok(savedA.markdown.includes("接口服务函数（TypeScript）："));
  assert.ok(savedA.markdown.includes("请求/响应类型定义（TypeScript）："));
  assert.ok(savedA.markdown.includes("export function getDemoArea"));
  assert.ok(savedA.markdown.includes("export interface ApiResult<T>"));
  assert.ok(savedA.markdown.includes("说明：前端调用说明（中文）"));
  assert.equal(savedA.markdown.includes("\r"), false);
  assert.equal(savedB.markdown.includes("前端调用片段"), false);
  assert.equal(savedB.markdown.includes("前端调用片段"), false);

  // 2) 同文档重复 preview：全部 unchanged（幂等）
  const p2 = await previewSync(cfg, { docs: baseDoc, requestedBy: "demo-user" });
  assert.equal(p2.ok, true);
  assert.deepEqual(p2.summary, {
    newCount: 0,
    updatedCount: 0,
    unchangedCount: 2,
    total: 2,
    diffAvailable: true,
  });
  assert.equal((await applySync(cfg, { pendingId: p2.pendingId, confirm: true })).applyResult.skipped, 2);

  // 3) 仅修改 A 的 frontend.serviceCode → update，changes 仅含「前端 TS 片段变更」
  const doc2 = clone(baseDoc);
  doc2.interfaces[0].frontend.serviceCode += "\n// v2: 增加重试说明（只改前端片段）";
  const p3 = await previewSync(cfg, { docs: doc2, requestedBy: "demo-user" });
  assert.equal(p3.ok, true, JSON.stringify(p3));
  assert.equal(p3.summary.updatedCount, 1);
  assert.equal(p3.summary.unchangedCount, 1);
  const item3 = p3.interfaces[0];
  assert.equal(item3.action, "update");
  assert.deepEqual(item3.changes, ["前端 TS 片段变更"]);
  assert.equal(p3.interfaces[1].action, "unchanged");
  const a3 = await applySync(cfg, { pendingId: p3.pendingId, confirm: true });
  assert.equal(a3.ok, true, JSON.stringify(a3));
  assert.equal(a3.applyResult.updated, 1);
  assert.equal(a3.applyResult.skipped, 1);
  assert.ok(mock.state.interfaces.get(savedA._id).markdown.includes("v2: 增加重试说明"));
  assert.equal(savedB.markdown, mock.state.interfaces.get(savedB._id).markdown, "B 未被改动");
  assert.equal((await previewSync(cfg, { docs: doc2, requestedBy: "demo-user" })).summary.unchangedCount, 2);

  // 4) 仅给 B 新增 frontend（只填 typesCode）→ update，changes 为「前端 TS 片段变更（新增）」
  const doc3 = clone(doc2);
  doc3.interfaces[1].frontend = { typesCode: "export interface DemoBResult {\n  ok: boolean;\n}" };
  const p4 = await previewSync(cfg, { docs: doc3, requestedBy: "demo-user" });
  assert.equal(p4.summary.updatedCount, 1);
  assert.equal(p4.interfaces[0].action, "unchanged");
  assert.equal(p4.interfaces[1].action, "update");
  assert.deepEqual(p4.interfaces[1].changes, ["前端 TS 片段变更（新增）"]);
  const a4 = await applySync(cfg, { pendingId: p4.pendingId, confirm: true });
  assert.equal(a4.ok, true, JSON.stringify(a4));
  const savedB2 = mock.state.interfaces.get(savedB._id);
  assert.ok(savedB2.markdown.includes("### 前端调用片段（TypeScript）"));
  assert.ok(savedB2.markdown.includes("请求/响应类型定义（TypeScript）："));
  assert.ok(savedB2.markdown.includes("export interface DemoBResult"));
  assert.equal(savedB2.markdown.includes("接口服务函数（TypeScript）："), false);
  assert.equal((await previewSync(cfg, { docs: doc3, requestedBy: "demo-user" })).summary.unchangedCount, 2);

  // 5) 移除 A 的 frontend → update，changes 为「前端 TS 片段变更（移除）」
  const doc4 = clone(doc3);
  delete doc4.interfaces[0].frontend;
  const p5 = await previewSync(cfg, { docs: doc4, requestedBy: "demo-user" });
  assert.equal(p5.summary.updatedCount, 1);
  assert.equal(p5.interfaces[0].action, "update");
  assert.deepEqual(p5.interfaces[0].changes, ["前端 TS 片段变更（移除）"]);
  assert.equal(p5.interfaces[1].action, "unchanged");
  const a5 = await applySync(cfg, { pendingId: p5.pendingId, confirm: true });
  assert.equal(a5.ok, true, JSON.stringify(a5));
  assert.equal(mock.state.interfaces.get(savedA._id).markdown.includes("前端调用片段"), false);
  assert.equal((await previewSync(cfg, { docs: doc4, requestedBy: "demo-user" })).summary.unchangedCount, 2);

  // 6) 非 frontend 的 markdown 变更（响应示例变化）→ 仅通用 markdown 变更，不误报前端片段
  const doc5 = clone(doc4);
  doc5.interfaces[1].response.example = { code: 200, msg: "请求成功", data: { ok: true, changed: true } };
  const p6 = await previewSync(cfg, { docs: doc5, requestedBy: "demo-user" });
  assert.equal(p6.summary.updatedCount, 1);
  const item6 = p6.interfaces[1];
  assert.equal(item6.action, "update");
  assert.ok(item6.changes.includes("详细描述 / 响应与示例文档（markdown）变更"));
  assert.equal(item6.changes.some((c) => c.includes("前端 TS 片段变更")), false);
  assert.equal(p6.interfaces[0].action, "unchanged");
  const a6 = await applySync(cfg, { pendingId: p6.pendingId, confirm: true });
  assert.equal(a6.ok, true, JSON.stringify(a6));
  assert.equal((await previewSync(cfg, { docs: doc5, requestedBy: "demo-user" })).summary.unchangedCount, 2);

  // 7) 同时改标题与 frontend → 同时报告标题变更、frontend 片段变更与 markdown 变更
  const doc6 = clone(doc5);
  doc6.interfaces[0].title = "带前端片段接口（改标题）";
  doc6.interfaces[0].frontend = frontend({ serviceCode: "export const changed = () => http.post('/open/frontend/demoA');" });
  const p7 = await previewSync(cfg, { docs: doc6, requestedBy: "demo-user" });
  const item7 = p7.interfaces[0];
  assert.equal(item7.action, "update");
  assert.ok(item7.changes.some((c) => c.includes("标题变更")));
  assert.ok(item7.changes.some((c) => c.includes("前端 TS 片段变更")));
  assert.ok(item7.changes.some((c) => c.includes("markdown")));
  const a7 = await applySync(cfg, { pendingId: p7.pendingId, confirm: true });
  assert.equal(a7.ok, true, JSON.stringify(a7));
  assert.equal((await previewSync(cfg, { docs: doc6, requestedBy: "demo-user" })).summary.unchangedCount, 2);
});

test("备注一致性：旧版 desc（summary 纯文本）接口再次 preview→apply 识别为 update 并修正 desc 为 HTML，重复同步幂等", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const cat = mock.seedCategory(1, "示例信息");
  const legacy = mock.seedInterface(1, cat._id, {
    title: "获取示例区域基础信息",
    path: "/open/demoController/getDemoArea",
    method: "POST",
    status: "done",
    desc: "根据示例区域编码获取示例区域基础信息",
    markdown: "旧版 markdown 备注内容",
    res_body_type: "json",
    res_body_is_json_schema: true,
    res_body: JSON.stringify({ type: "object", properties: {} }),
    req_query: [
      {
        name: "demoCode",
        required: "1",
        example: "demo-001",
        value: "demo-001",
        desc: "示例区域编码；类型：string",
      },
    ],
    req_headers: [],
    req_params: [],
    tag: ["示例信息"],
  });
  const doc = docDemoArea();
  const preview = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.summary.updatedCount, 1);
  const item = preview.interfaces[0];
  assert.equal(item.action, "update");
  assert.ok(
    item.changes.includes("备注 HTML（desc）修正（与 markdown 不一致）"),
    `应提示修正 desc：${JSON.stringify(item.changes)}`,
  );
  assert.ok(item.changes.includes("详细描述 / 响应与示例文档（markdown）变更"));
  // preview 阶段不写
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);

  const applied = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.applyResult.updated, 1);
  const updated = mock.state.interfaces.get(legacy._id);
  assert.equal(updated.desc, renderMarkdownToHtml(updated.markdown), "desc 应等于 markdown 的 HTML 渲染");
  assert.ok(updated.desc.startsWith("<p><strong>摘要：</strong> 根据示例区域编码获取示例区域基础信息</p>"));
  assert.ok(updated.desc.includes("<h3>基本信息</h3>"));
  assert.ok(updated.desc.includes("<table>"));
  assert.ok(updated.desc.includes("<h3>响应说明</h3>"));
  assert.ok(updated.markdown.startsWith("**摘要：** 根据示例区域编码获取示例区域基础信息\n\n对应 DemoController#getDemoArea。"));
  // 再次 preview：全部 unchanged（幂等）
  const preview2 = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.deepEqual(preview2.summary, {
    newCount: 0,
    updatedCount: 0,
    unchangedCount: 1,
    total: 1,
    diffAvailable: true,
  });
  assert.equal(preview2.interfaces[0].action, "unchanged");
  assert.deepEqual(preview2.interfaces[0].changes, []);
});

test("备注一致性：markdown 已一致但 desc 与渲染结果不符时，仅因「备注 HTML（desc）修正」触发 update，修复后 unchanged", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const doc = docDemoArea();
  const p1 = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(p1.ok, true);
  const a1 = await applySync(cfg, { pendingId: p1.pendingId, confirm: true });
  assert.equal(a1.ok, true, JSON.stringify(a1));
  const stored = mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST");
  assert.equal(stored.desc, renderMarkdownToHtml(stored.markdown));
  // 模拟编辑/历史原因导致的 desc 与 markdown 不一致（只改 desc，其余字段保持与新文档一致）
  const originalMarkdown = stored.markdown;
  stored.desc = "根据示例区域编码获取示例区域基础信息";
  const p2 = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(p2.summary.updatedCount, 1);
  assert.equal(p2.summary.unchangedCount, 0);
  assert.equal(p2.interfaces[0].action, "update");
  assert.deepEqual(p2.interfaces[0].changes, ["备注 HTML（desc）修正（与 markdown 不一致）"]);
  const a2 = await applySync(cfg, { pendingId: p2.pendingId, confirm: true });
  assert.equal(a2.ok, true, JSON.stringify(a2));
  assert.equal(a2.applyResult.updated, 1);
  const fixed = mock.state.interfaces.get(stored._id);
  assert.equal(fixed.markdown, originalMarkdown, "markdown 不应被改动");
  assert.equal(fixed.desc, renderMarkdownToHtml(fixed.markdown));
  assert.ok(fixed.desc.startsWith("<p><strong>摘要：</strong>"));
  assert.ok(fixed.desc.includes("<h3>基本信息</h3>"));
  const p3 = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(p3.summary.unchangedCount, 1);
  assert.equal(p3.interfaces[0].action, "unchanged");
});

test("备注一致性：summary 变更经 markdown 纳入后报告 markdown 变更，不出现旧「接口简述（desc）变更」或 desc 修正误报", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const doc1 = docDemoArea();
  const p1 = await previewSync(cfg, { docs: doc1, requestedBy: "demo-user" });
  const a1 = await applySync(cfg, { pendingId: p1.pendingId, confirm: true });
  assert.equal(a1.ok, true, JSON.stringify(a1));

  const doc2 = docDemoArea({ summary: "更新后的摘要文本（示例）" });
  const p2 = await previewSync(cfg, { docs: doc2, requestedBy: "demo-user" });
  assert.equal(p2.summary.updatedCount, 1);
  const changes = p2.interfaces[0].changes;
  assert.ok(changes.includes("详细描述 / 响应与示例文档（markdown）变更"));
  assert.equal(changes.some((c) => c.includes("接口简述")), false, "旧 desc=summary 比较逻辑不应再出现");
  assert.equal(
    changes.some((c) => c.includes("备注 HTML（desc）修正")),
    false,
    "summary 变更会同步更新 markdown 与 desc，属于正常派生而非 desc 不一致",
  );
  const a2 = await applySync(cfg, { pendingId: p2.pendingId, confirm: true });
  assert.equal(a2.ok, true, JSON.stringify(a2));
  const updated = mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST");
  assert.ok(updated.markdown.startsWith("**摘要：** 更新后的摘要文本（示例）\n\n"));
  assert.ok(updated.desc.startsWith("<p><strong>摘要：</strong> 更新后的摘要文本（示例）</p>"));
  assert.equal(updated.desc, renderMarkdownToHtml(updated.markdown));
  const p3 = await previewSync(cfg, { docs: doc2, requestedBy: "demo-user" });
  assert.equal(p3.summary.unchangedCount, 1);
});

// ---------- 失败处理 ----------
test("apply 失败：部分失败保持 pending、不破坏旧数据，重试后成功；40033 中止后续；分类创建失败不写接口", async () => {
  const dir = tmpDir();
  const catOld = mock.seedCategory(1, "示例信息");
  mock.seedCategory(1, "人工分类");
  const manual = mock.seedInterface(1, mock.categoriesOf(1).find((c) => c.name === "人工分类")._id, {
    title: "人工接口",
    path: "/manual/keep",
    method: "GET",
  });
  const existing = mock.seedInterface(1, catOld._id, {
    title: "旧标题",
    path: "/open/demoController/getDemoArea",
    method: "POST",
    res_body: JSON.stringify({ type: "object", properties: {} }),
    res_body_is_json_schema: true,
  });

  const doc = docTwo(); // 更新 getDemoArea + 新增 addFeedback（新分类“反馈信息”）
  const cfg = makeConfig(dir);
  const preview = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.summary.updatedCount, 1);
  assert.equal(preview.summary.newCount, 1);

  // 场景 A：第一个 save 失败（更新 getDemoArea），第二个 save 成功（新增 addFeedback）
  mock.failNextSave(500, "模拟数据库错误");
  const partial = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(partial.ok, false);
  assert.equal(partial.code, "APPLY_PARTIAL_FAILURE");
  assert.equal(partial.status, "pending");
  assert.equal(partial.applyResult.ok, false);
  assert.equal(partial.applyResult.created, 1);
  assert.equal(partial.applyResult.updated, 0);
  assert.equal(partial.applyResult.failed.length, 1);
  assert.equal(partial.applyResult.failed[0].path, "/open/demoController/getDemoArea");
  assert.ok(partial.applyResult.failed[0].error.includes("模拟数据库错误"));
  assert.match(partial.error, /成功 1 个/);
  // 旧接口未被破坏
  assert.equal(mock.state.interfaces.get(existing._id).title, "旧标题");
  // 人工接口仍在
  assert.ok(mock.state.interfaces.get(manual._id));
  // pending 仍 pending，记录 lastApplyError
  const pendingRecord = readPendingRecord(dir, preview.pendingId).record;
  assert.equal(pendingRecord.status, "pending");
  assert.equal(pendingRecord.applyResult, null);
  assert.ok(pendingRecord.lastApplyError);
  assert.equal(pendingRecord.lastApplyError.failed.length, 1);

  // 重试（幂等）：这次两个 save 都成功
  const retry = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(retry.status, "applied");
  assert.equal(retry.applyResult.created, 1);
  assert.equal(retry.applyResult.updated, 1);
  assert.equal(retry.applyResult.failed.length, 0);
  assert.equal(mock.state.interfaces.get(existing._id).title, "获取示例区域基础信息");
  assert.ok(mock.findInterfaceByPath(1, "/open/demoController/addFeedback", "POST"));
  assert.ok(mock.state.interfaces.get(manual._id));
  assert.equal(readPendingRecord(dir, preview.pendingId).record.status, "applied");
  // 再次 preview 应为 unchanged
  const after = await previewSync(cfg, { docs: doc, requestedBy: "demo-user" });
  assert.equal(after.summary.unchangedCount, 2, JSON.stringify(after.interfaces));

  // 场景 B：40033 没有权限 → 中止后续接口
  mock.reset();
  const catB = mock.seedCategory(1, "示例信息");
  mock.seedCategory(1, "反馈信息");
  const existingB = mock.seedInterface(1, catB._id, {
    title: "旧标题B",
    path: "/open/demoController/getDemoArea",
    method: "POST",
    res_body: "{}",
    res_body_is_json_schema: true,
  });
  const dirB = tmpDir();
  const previewB = await previewSync(makeConfig(dirB), { docs: docTwo(), requestedBy: "demo-user" });
  mock.resetRequests();
  mock.failNextSave(40033, "没有权限");
  const denied = await applySync(makeConfig(dirB), { pendingId: previewB.pendingId, confirm: true });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, "pending");
  assert.equal(denied.applyResult.created, 0);
  assert.equal(denied.applyResult.updated, 0);
  assert.equal(denied.applyResult.failed.length, 2);
  assert.equal(denied.applyResult.failed[0].code, "APPLY_FAILED");
  assert.equal(denied.applyResult.failed[1].code, "ABORTED");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 1, "40033 后应中止后续接口写入");
  assert.equal(mock.findInterfaceByPath(1, "/open/demoController/addFeedback", "POST"), undefined);
  assert.equal(mock.state.interfaces.get(existingB._id).title, "旧标题B");

  // 场景 C：创建分类失败 → 不写任何接口，pending 保持 pending
  mock.reset();
  mock.seedCategory(1, "示例信息");
  const dirC = tmpDir();
  const previewC = await previewSync(makeConfig(dirC), { docs: docTwo(), requestedBy: "demo-user" });
  assert.equal(previewC.ok, true);
  mock.resetRequests();
  mock.failNextAddCat(402, "分类名称重复");
  const catFail = await applySync(makeConfig(dirC), { pendingId: previewC.pendingId, confirm: true });
  assert.equal(catFail.ok, false);
  assert.match(catFail.error, /创建分类「反馈信息」失败/);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(mock.interfacesOf(1).length, 0);
  assert.equal(readPendingRecord(dirC, previewC.pendingId).record.status, "pending");
  assert.ok(readPendingRecord(dirC, previewC.pendingId).record.lastApplyError);
});

test("apply 失败：敏感信息脱敏（YApi errmsg 中出现 token/password 时）", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const preview = await previewSync(cfg, { docs: docDemoArea(), requestedBy: "demo-user" });
  mock.failNextSave(500, `内部错误 token=${MOCK_TOKEN} password=${MOCK_PASSWORD}`);
  const result = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(result.ok, false);
  assertNoSecrets(result, "apply 失败返回值");
  assertNoSecrets(allPendingFilesText(dir), "pending 文件（含 lastApplyError）");
  assert.match(result.applyResult.failed[0].error, /\*\*\*/);
});

test("apply 失败：errcode 40011「服务器出错...」按接口错误处理（不当作认证失败、不中止后续接口）", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const preview = await previewSync(cfg, { docs: docTwo(), requestedBy: "demo-user" });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  mock.resetRequests();
  // 真实 YApi 1.12 对服务端异常统一返回 errcode 40011 + errmsg「服务器出错...」
  mock.failNextSave(40011, "服务器出错...");
  const result = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, "APPLY_PARTIAL_FAILURE");
  assert.equal(result.status, "pending");
  assert.equal(result.applyResult.created, 1, "第二个接口应继续写入，不因 40011 服务器错误中止");
  assert.equal(result.applyResult.failed.length, 1);
  assert.equal(result.applyResult.failed[0].code, "APPLY_FAILED");
  assert.equal(result.applyResult.failed[0].errcode, 40011);
  assert.equal(result.applyResult.failed.some((f) => f.code === "ABORTED"), false);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 2);
  assert.equal(
    mock.findInterfaceByPath(1, "/open/demoController/addFeedback", "POST") !== undefined,
    true,
  );
  assert.equal(mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST"), undefined);
  assert.equal(readPendingRecord(dir, preview.pendingId).record.status, "pending");
  // 重试后成功（幂等）
  const retry = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(retry.applyResult.created, 2);
  assert.equal(mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST") !== undefined, true);
});

// ---------- 审核策略 ----------
test("审核策略：evaluatePolicy 规则矩阵", () => {
  const strict = makeConfig("/tmp/none", { autoSync: false, requireReview: true });
  const owner = evaluatePolicy(strict, { requestedBy: "程少" });
  assert.equal(owner.isOwner, true);
  assert.equal(owner.requireReview, true);
  assert.equal(owner.directApplyAllowed, false);
  assert.ok(owner.reviewReason.includes("owner"));

  const blank = evaluatePolicy(strict, { requestedBy: "" });
  assert.equal(blank.isOwner, true, "未提供 requestedBy 时按 owner 保守处理");
  assert.equal(blank.directApplyAllowed, false);
  assert.ok(blank.reviewReason.includes("未提供 requestedBy"));

  const trimmed = evaluatePolicy(strict, { requestedBy: "  程少  " });
  assert.equal(trimmed.isOwner, true);

  const direct = makeConfig("/tmp/none", { autoSync: true, requireReview: false });
  const nonOwner = evaluatePolicy(direct, { requestedBy: "demo-user" });
  assert.equal(nonOwner.isOwner, false);
  assert.equal(nonOwner.requireReview, false);
  assert.equal(nonOwner.directApplyAllowed, true);

  const ownerInDirect = evaluatePolicy(direct, { requestedBy: "程少" });
  assert.equal(ownerInDirect.isOwner, true);
  assert.equal(ownerInDirect.requireReview, true);
  assert.equal(ownerInDirect.directApplyAllowed, false);
  assert.ok(ownerInDirect.reviewReason.includes("owner"));

  const manualSync = evaluatePolicy(makeConfig("/tmp/none", { autoSync: false, requireReview: false }), {
    requestedBy: "demo-user",
  });
  assert.equal(manualSync.directApplyAllowed, false);
  assert.ok(manualSync.reviewReason.includes("YAPI_AUTO_SYNC=false"));

  const reviewOn = evaluatePolicy(makeConfig("/tmp/none", { autoSync: true, requireReview: true }), {
    requestedBy: "demo-user",
  });
  assert.equal(reviewOn.directApplyAllowed, false);
  assert.ok(reviewOn.reviewReason.includes("YAPI_REQUIRE_REVIEW"));

  const multiOwner = makeConfig("/tmp/none", {
    autoSync: true,
    requireReview: false,
    owner: "程少,chengshao",
    ownerList: ["程少", "chengshao"],
  });
  assert.equal(evaluatePolicy(multiOwner, { requestedBy: "ChengShao" }).isOwner, true);
  assert.equal(evaluatePolicy(multiOwner, { requestedBy: "其他人" }).directApplyAllowed, true);
});

test("审核策略：默认（requireReview=true）owner 与其他人都必须先 preview 再 apply", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  for (const requestedBy of ["程少", "demo-user", ""]) {
    const result = await applySync(cfg, { docs: docDemoArea(), confirm: true, requestedBy });
    assert.equal(result.ok, false);
    assert.equal(result.code, "REVIEW_REQUIRED");
    assert.equal(result.policy.directApplyAllowed, false);
    assert.ok(Array.isArray(result.nextSteps) && result.nextSteps.some((s) => s.includes("yapi_preview_sync")));
  }
  assert.equal(mock.requests.length, 0, "策略拒绝时不应访问 YApi");
  assert.deepEqual(fs.readdirSync(dir), []);

  // owner 走完整两步流程：preview → apply pendingId + confirm
  const preview = await previewSync(cfg, { docs: docDemoArea(), requestedBy: "程少" });
  assert.equal(preview.ok, true);
  assert.equal(preview.policy.isOwner, true);
  assert.equal(preview.policy.directApplyAllowed, false);
  const applied = await applySync(cfg, { pendingId: preview.pendingId, confirm: true });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.policy.isOwner, true);
  assert.equal(applied.status, "applied");
});

test("审核策略：关闭审核且开启 autoSync 时仅非 owner 可直接同步；owner 仍必须先审后同步", async () => {
  const dir = tmpDir();
  const loose = makeConfig(dir, { autoSync: true, requireReview: false });

  // owner 直接同步仍被拒绝，且不生成 pending
  const ownerDirect = await applySync(loose, { docs: docDemoArea(), confirm: true, requestedBy: "程少" });
  assert.equal(ownerDirect.ok, false);
  assert.equal(ownerDirect.code, "REVIEW_REQUIRED");
  assert.ok(ownerDirect.error.includes("owner"));
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(fs.readdirSync(dir), []);

  // 未署名仍按 owner 处理
  const anonDirect = await applySync(loose, { docs: docDemoArea(), confirm: true });
  assert.equal(anonDirect.ok, false);
  assert.equal(anonDirect.code, "REVIEW_REQUIRED");

  // 非 owner 可直接同步（生成一条审计 pending 并应用）
  const nonOwner = await applySync(loose, {
    docs: docDemoArea(),
    confirm: true,
    requestedBy: "demo-user",
    note: "直接同步测试",
  });
  assert.equal(nonOwner.ok, true, JSON.stringify(nonOwner));
  assert.equal(nonOwner.directSynced, true);
  assert.equal(nonOwner.status, "applied");
  assert.equal(nonOwner.wroteToYApi, true);
  assert.equal(nonOwner.applyResult.created, 1);
  assert.ok(nonOwner.pendingId);
  const record = readPendingRecord(dir, nonOwner.pendingId).record;
  assert.equal(record.status, "applied");
  assert.equal(record.requestedBy, "demo-user");
  assert.equal(record.note, "直接同步测试");
  assert.ok(mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST"));

  // requireReview=false 但 autoSync=false（主动同步模式）：非 owner 也必须 preview → apply
  const dir2 = tmpDir();
  const manual = makeConfig(dir2, { autoSync: false, requireReview: false });
  const result = await applySync(manual, { docs: docDemoArea(), confirm: true, requestedBy: "demo-user" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "REVIEW_REQUIRED");
  assert.ok(result.error.includes("YAPI_AUTO_SYNC=false"));

  // requireReview=true 且 autoSync=true：非 owner 也不能直连
  const dir3 = tmpDir();
  const review = makeConfig(dir3, { autoSync: true, requireReview: true });
  const result3 = await applySync(review, { docs: docDemoArea(), confirm: true, requestedBy: "demo-user" });
  assert.equal(result3.ok, false);
  assert.equal(result3.code, "REVIEW_REQUIRED");
  assert.ok(result3.error.includes("YAPI_REQUIRE_REVIEW"));
});

// ---------- 降级 diff ----------
test("preview 降级：无凭据 / token 无效 / 网络不可达时仍生成 pending（diffAvailable=false），apply 按需报错", async () => {
  // 无凭据
  const dir1 = tmpDir();
  const noCreds = makeConfig(dir1, { token: "", email: "", password: "" });
  const p1 = await previewSync(noCreds, { docs: docDemoArea(), requestedBy: "demo-user" });
  assert.equal(p1.ok, true, JSON.stringify(p1));
  assert.equal(p1.diffAvailable, false);
  assert.ok(p1.diffWarning.includes("未配置 YAPI_TOKEN"));
  assert.equal(p1.summary.newCount, 1);
  assert.equal(p1.summary.diffAvailable, false);
  assert.equal(p1.interfaces[0].action, "create");
  assert.equal(mock.requests.length, 0, "无凭据时 preview 不应发请求");
  assert.equal(fs.existsSync(p1.pendingFile), true);

  // 无凭据时 apply → CONFIG 错误，pending 保持 pending
  const noCredsApply = await applySync(noCreds, { pendingId: p1.pendingId, confirm: true });
  assert.equal(noCredsApply.ok, false);
  assert.equal(noCredsApply.code, "CONFIG");
  assert.match(noCredsApply.error, /YAPI_TOKEN/);
  assert.match(noCredsApply.error, /YAPI_EMAIL/);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(readPendingRecord(dir1, p1.pendingId).record.status, "pending");

  // 无 baseUrl → apply → CONFIG
  const noBase = makeConfig(dir1, { baseUrl: "" });
  const noBaseApply = await applySync(noBase, { pendingId: p1.pendingId, confirm: true });
  assert.equal(noBaseApply.ok, false);
  assert.equal(noBaseApply.code, "CONFIG");
  assert.match(noBaseApply.error, /YAPI_BASE_URL/);

  // token 无效
  mock.resetRequests();
  const dir2 = tmpDir();
  const badToken = makeConfig(dir2, { token: "bad-token-value-999" });
  const p2 = await previewSync(badToken, { docs: docDemoArea(), requestedBy: "demo-user" });
  assert.equal(p2.ok, true, JSON.stringify(p2));
  assert.equal(p2.diffAvailable, false);
  assert.ok(p2.diffWarning.includes("无法对比 YApi 现有接口"));
  assert.equal(p2.diffWarning.includes("bad-token-value-999"), false);
  assert.equal(p2.interfaces[0].action, "create");
  assertNoSecrets(p2, "token 无效 preview 结果");
  const badApply = await applySync(badToken, { pendingId: p2.pendingId, confirm: true });
  assert.equal(badApply.ok, false);
  assert.equal(badApply.code, "AUTH");
  assert.equal(badApply.error.includes("bad-token-value-999"), false);
  assert.equal(readPendingRecord(dir2, p2.pendingId).record.status, "pending");

  // 网络不可达（使用不可达地址）
  const dir3 = tmpDir();
  const offline = makeConfig(dir3, { baseUrl: "http://127.0.0.1:9" });
  const p3 = await previewSync(offline, { docs: docDemoArea(), requestedBy: "demo-user", note: "离线预生成" });
  assert.equal(p3.ok, true, JSON.stringify(p3));
  assert.equal(p3.diffAvailable, false);
  assert.ok(p3.diffWarning.includes("无法对比 YApi 现有接口"));
  assert.equal(fs.existsSync(p3.pendingFile), true);
  const offlineApply = await applySync(offline, { pendingId: p3.pendingId, confirm: true });
  assert.equal(offlineApply.ok, false);
  assert.equal(offlineApply.code, "NETWORK");
  assert.equal(readPendingRecord(dir3, p3.pendingId).record.status, "pending");

  // 离线生成的 pending 之后用正常配置可成功 apply（全部按 create/save 幂等处理）
  const recovered = await applySync(makeConfig(dir3), { pendingId: p3.pendingId, confirm: true });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.applyResult.created, 1);
  assert.equal(mock.findInterfaceByPath(1, "/open/demoController/getDemoArea", "POST").title, "获取示例区域基础信息");
});

// ---------- 草稿状态流转 ----------
test("草稿状态流转：list / get / reject / apply 的状态与错误码", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const p1 = await previewSync(cfg, { docs: docDemoArea(), requestedBy: "demo-user", note: "草稿一" });
  const p2 = await previewSync(cfg, { docs: docTwo(), requestedBy: "demo-user", note: "草稿二" });

  // list 默认仅 pending，不含 docs
  const listed = listPending(cfg);
  assert.equal(listed.ok, true);
  assert.equal(listed.status, "pending");
  assert.equal(listed.total, 2);
  assert.equal(listed.counts.pending, 2);
  assert.equal(listed.counts.applied, 0);
  assert.equal(listed.items.every((i) => !("docs" in i)), true);
  assert.ok(listed.items.some((i) => i.id === p1.pendingId));
  const withDocs = listPending(cfg, { includeDocs: true });
  assert.equal(withDocs.items.every((i) => i.docs && i.docs.interfaces.length > 0), true);
  assert.equal(listPending(cfg, { status: "all" }).total, 2);
  assert.equal(listPending(cfg, { status: "applied" }).total, 0);
  assert.equal(listPending(cfg, { status: "bogus" }).ok, false);
  assert.equal(listPending(cfg, { status: "bogus" }).code, "BAD_REQUEST");

  // get pending
  const got = getPending(cfg, { pendingId: p1.pendingId });
  assert.equal(got.ok, true);
  assert.equal(got.pending.id, p1.pendingId);
  assert.equal(got.pending.status, "pending");
  assert.equal(got.pending.docs.interfaces.length, 1);
  assert.equal(got.pending.note, "草稿一");
  assert.equal(got.pendingFile, p1.pendingFile);
  assert.equal(getPending(cfg, { pendingId: "19990101-000000-abcdef" }).code, "PENDING_NOT_FOUND");
  assert.equal(getPending(cfg, { pendingId: "../evil" }).code, "PENDING_INVALID");
  assert.equal(getPending(cfg, {}).code, "BAD_REQUEST");

  // reject
  const rejected = rejectPending(cfg, {
    pendingId: p2.pendingId,
    reason: "缺少错误码说明",
    rejectedBy: "程少",
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectReason, "缺少错误码说明");
  assert.equal(rejected.rejectedBy, "程少");
  assert.ok(rejected.rejectedAt);
  const rec2 = readPendingRecord(dir, p2.pendingId).record;
  assert.equal(rec2.status, "rejected");
  assert.equal(rec2.rejectReason, "缺少错误码说明");
  // 重复 reject 幂等
  const rejectedAgain = rejectPending(cfg, { pendingId: p2.pendingId });
  assert.equal(rejectedAgain.ok, true);
  assert.equal(rejectedAgain.alreadyRejected, true);
  // 已拒绝的不能 apply，且不发请求
  mock.resetRequests();
  const applyRejected = await applySync(cfg, { pendingId: p2.pendingId, confirm: true });
  assert.equal(applyRejected.ok, false);
  assert.equal(applyRejected.code, "PENDING_REJECTED");
  assert.equal(applyRejected.status, "rejected");
  assert.equal(mock.requests.length, 0);
  // reject 不存在的
  assert.equal(rejectPending(cfg, { pendingId: "19990101-000000-abcdef" }).code, "PENDING_NOT_FOUND");
  assert.equal(rejectPending(cfg, { pendingId: "../evil" }).code, "PENDING_INVALID");
  assert.equal(rejectPending(cfg, {}).code, "BAD_REQUEST");
  // list 过滤
  assert.equal(listPending(cfg, { status: "rejected" }).total, 1);
  assert.equal(listPending(cfg, { status: "pending" }).total, 1);

  // apply 草稿一成功 → 已应用的不能再 reject
  const applied = await applySync(cfg, { pendingId: p1.pendingId, confirm: true });
  assert.equal(applied.ok, true);
  const rejectApplied = rejectPending(cfg, { pendingId: p1.pendingId, reason: "晚了" });
  assert.equal(rejectApplied.ok, false);
  assert.equal(rejectApplied.code, "PENDING_ALREADY_APPLIED");
  assert.equal(listPending(cfg, { status: "applied" }).total, 1);
  assert.equal(listPending(cfg, { status: "pending" }).total, 0);

  // apply 不存在 / 非法 id
  assert.equal((await applySync(cfg, { pendingId: "19990101-000000-abcdef", confirm: true })).code, "PENDING_NOT_FOUND");
  assert.equal((await applySync(cfg, { pendingId: "../evil", confirm: true })).code, "PENDING_INVALID");

  // apply 同时传 docs：不一致 → PENDING_DOCS_MISMATCH；一致 → 可应用
  mock.reset();
  const dir2 = tmpDir();
  const cfg2 = makeConfig(dir2);
  const p3 = await previewSync(cfg2, { docs: docDemoArea(), requestedBy: "demo-user" });
  const mismatch = await applySync(cfg2, {
    pendingId: p3.pendingId,
    docs: docTwo(),
    confirm: true,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "PENDING_DOCS_MISMATCH");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  const matched = await applySync(cfg2, {
    pendingId: p3.pendingId,
    docs: docDemoArea(),
    confirm: true,
  });
  assert.equal(matched.ok, true, JSON.stringify(matched));

  // 无 pendingId 且没有任何文档 → BAD_REQUEST
  assert.equal((await applySync(cfg2, { confirm: true })).code, "BAD_REQUEST");
  // 已删除/损坏的草稿文件 → PENDING_NOT_FOUND / PENDING_INVALID
  fs.writeFileSync(path.join(dir2, "20260101-000000-deadbe.json"), "{broken");
  assert.equal(getPending(cfg2, { pendingId: "20260101-000000-deadbe" }).code, "PENDING_INVALID");
});

test("apply：信任 pending 内的 docs（apply 时不再重新校验），损坏的 pending.docs 返回 PENDING_INVALID", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  // 手工构造一个 docs 不合法的 pending 文件
  const id = "20260101-000000-badbad";
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({
      id,
      formatVersion: "1.0",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      status: "pending",
      requestedBy: "demo-user",
      note: "",
      summary: { newCount: 0, updatedCount: 0, unchangedCount: 0, total: 0, diffAvailable: false },
      interfaces: [],
      docs: { docVersion: "1.0", interfaces: [] },
      applyResult: null,
    }),
  );
  const result = await applySync(cfg, { pendingId: id, confirm: true });
  assert.equal(result.ok, false);
  assert.equal(result.code, "PENDING_INVALID");
  assert.equal(mock.requests.length, 0);
  assert.equal(readPendingRecord(dir, id).record.status, "pending");
});

// ---------- dryRun ----------
test("dryRun：不写 YApi、不改草稿、不生成草稿；返回写入计划", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  mock.seedCategory(1, "示例信息");
  const preview = await previewSync(cfg, { docs: docTwo(), requestedBy: "demo-user" });
  const before = readPendingRecord(dir, preview.pendingId).record;
  mock.resetRequests();

  const dry = await applySync(cfg, { pendingId: preview.pendingId, dryRun: true });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  assert.equal(dry.dryRun, true);
  assert.equal(dry.wroteToYApi, false);
  assert.equal(dry.status, "pending");
  assert.equal(dry.projectId, 1);
  assert.deepEqual(dry.plan.categoriesToCreate, ["反馈信息"]);
  assert.deepEqual(dry.plan.categoriesExisting, ["示例信息"]);
  assert.equal(dry.plan.interfaces.length, 2);
  assert.ok(dry.plan.interfaces.every((i) => i.willWrite === true));
  assert.equal(dry.plan.interfaces[0].action, "create");
  assert.equal(dry.plan.interfaces[0].categoryId === undefined, true);
  assert.match(dry.note, /未向 YApi 发送任何写请求/);
  // dryRun 只允许只读查询（读取现有分类以计算待创建分类），不得有任何写请求
  assert.ok(mock.requests.every((r) => r.method === "GET"));
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  assert.equal(mock.requestsBy("POST", "/api/interface/add_cat").length, 0);
  assert.equal(mock.interfacesOf(1).length, 0);
  assert.equal(mock.categoriesOf(1).length, 1, "dryRun 不应创建分类");
  assert.equal(readPendingRecord(dir, preview.pendingId).record.status, "pending");
  assert.equal(readPendingRecord(dir, preview.pendingId).record.updatedAt, before.updatedAt);
  assertNoSecrets(dry, "dryRun 返回值");

  // dryRun + docs（无 pendingId）：不生成 pending 草稿
  const dir2 = tmpDir();
  const cfg2 = makeConfig(dir2, { autoSync: true, requireReview: false });
  const dry2 = await applySync(cfg2, {
    docs: docDemoArea({ category: "干跑新分类" }),
    dryRun: true,
    requestedBy: "demo-user",
  });
  assert.equal(dry2.ok, true, JSON.stringify(dry2));
  assert.equal(dry2.dryRun, true);
  assert.equal(dry2.wroteToYApi, false);
  assert.equal(dry2.plan.interfaces.length, 1);
  assert.deepEqual(dry2.plan.categoriesToCreate, ["干跑新分类"]);
  assert.deepEqual(fs.readdirSync(dir2), [], "dryRun 不应生成待审核草稿");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 0);
  // dryRun 同样不要求 confirm
  assert.equal(dry2.confirm, undefined);

  // dryRun + confirm + docs 也一样只读
  const dry3 = await applySync(cfg2, {
    docs: docDemoArea(),
    confirm: true,
    dryRun: true,
    requestedBy: "demo-user",
  });
  assert.equal(dry3.ok, true);
  assert.equal(dry3.wroteToYApi, false);
  assert.deepEqual(fs.readdirSync(dir2), []);
});

// ---------- 只读查询 ----------
test("只读查询：search / listCategories / projectInfo / getInterface 及参数校验", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const cat1 = mock.seedCategory(1, "示例信息", "示例相关");
  const cat2 = mock.seedCategory(1, "示例区域", "区域相关");
  const i1 = mock.seedInterface(1, cat1._id, {
    title: "获取示例区域基础信息",
    path: "/open/demoController/getDemoArea",
    method: "POST",
    status: "done",
    tag: ["示例"],
    res_body: JSON.stringify({ type: "object" }),
    res_body_is_json_schema: true,
  });
  const i2 = mock.seedInterface(1, cat1._id, {
    title: "分页查询接口",
    path: "/open/demoController/getPage",
    method: "POST",
    status: "undone",
  });
  const i3 = mock.seedInterface(1, cat2._id, {
    title: "园区查询",
    path: "/open/DemoArea/getProfessionalDemoArea",
    method: "GET",
    status: "done",
  });

  // search 关键词 / 过滤 / 截断
  const s1 = await searchInterfaces(cfg, { keyword: "区域", limit: 20 });
  assert.equal(s1.ok, true);
  assert.equal(s1.projectId, 1);
  assert.equal(s1.total, 2);
  assert.equal(s1.returned, 2);
  assert.equal(s1.truncated, false);
  // 命中 i1（标题含“区域”）与 i3（分类“示例区域”含“区域”），i2 不匹配
  assert.deepEqual(
    s1.items.map((i) => i.id).sort((a, b) => a - b),
    [i1._id, i3._id].sort((a, b) => a - b),
  );
  for (const item of s1.items) {
    assert.equal(typeof item.title, "string");
    assert.equal(typeof item.method, "string");
    assert.equal(typeof item.path, "string");
    assert.equal(typeof item.category, "string");
  }
  const s2 = await searchInterfaces(cfg, { keyword: "getDemoArea POST" });
  assert.deepEqual(s2.items.map((i) => i.id), [i1._id]);
  const s3 = await searchInterfaces(cfg, { method: "get" });
  assert.deepEqual(s3.items.map((i) => i.id), [i3._id]);
  const s4 = await searchInterfaces(cfg, { category: "示例区域" });
  assert.deepEqual(s4.items.map((i) => i.id), [i3._id]);
  const s5 = await searchInterfaces(cfg, { keyword: "不存在的关键词" });
  assert.equal(s5.total, 0);
  assert.deepEqual(s5.items, []);
  const s6 = await searchInterfaces(cfg, { keyword: "", limit: 1 });
  assert.equal(s6.total, 3);
  assert.equal(s6.returned, 1);
  assert.equal(s6.truncated, true);
  // 参数错误
  assert.equal((await searchInterfaces(cfg, { limit: 0 })).code, "BAD_REQUEST");
  assert.equal((await searchInterfaces(cfg, { limit: 101 })).code, "BAD_REQUEST");
  assert.equal((await searchInterfaces(cfg, { limit: 1.5 })).code, "BAD_REQUEST");
  assert.equal((await searchInterfaces(cfg, { limit: "20" })).code, "BAD_REQUEST");
  assert.equal((await searchInterfaces(cfg, { keyword: 123 })).code, "BAD_REQUEST");

  // getInterface by path / path+method / id
  const g1 = await getInterfaceDetail(cfg, { path: "/open/demoController/getDemoArea" });
  assert.equal(g1.ok, true);
  assert.equal(g1.projectId, 1);
  assert.equal(g1.interface.id, i1._id);
  assert.equal(g1.interface.title, "获取示例区域基础信息");
  assert.equal(g1.interface.method, "POST");
  assert.equal(g1.interface.path, "/open/demoController/getDemoArea");
  assert.equal(g1.interface.category, "示例信息");
  assert.equal(g1.interface.categoryId, cat1._id);
  assert.equal(g1.interface.status, "done");
  assert.deepEqual(g1.interface.tags, ["示例"]);
  assert.equal(g1.interface.res_body_is_json_schema, true);
  assert.equal(g1.truncated, false);
  const g2 = await getInterfaceDetail(cfg, {
    path: "/open/demoController/getDemoArea",
    method: "post",
  });
  assert.equal(g2.ok, true);
  assert.equal(g2.interface.id, i1._id);
  const g3 = await getInterfaceDetail(cfg, { id: i3._id });
  assert.equal(g3.ok, true);
  assert.equal(g3.interface.path, "/open/DemoArea/getProfessionalDemoArea");
  assert.equal(g3.interface.category, "示例区域");
  const g4 = await getInterfaceDetail(cfg, { id: String(i2._id) });
  assert.equal(g4.ok, true);
  assert.equal(g4.interface.id, i2._id);
  // 不存在
  const gMissing = await getInterfaceDetail(cfg, { path: "/open/not-found", method: "GET" });
  assert.equal(gMissing.ok, false);
  assert.equal(gMissing.code, "NOT_FOUND");
  // 多方法命中 → AMBIGUOUS
  mock.seedInterface(1, cat1._id, {
    title: "同路径 GET",
    path: "/open/demoController/getDemoArea",
    method: "GET",
  });
  const gAmbig = await getInterfaceDetail(cfg, { path: "/open/demoController/getDemoArea" });
  assert.equal(gAmbig.ok, false);
  assert.equal(gAmbig.code, "AMBIGUOUS");
  assert.equal(gAmbig.candidates.length, 2);
  // 参数错误
  assert.equal((await getInterfaceDetail(cfg, {})).code, "BAD_REQUEST");
  assert.equal((await getInterfaceDetail(cfg, { id: "abc" })).code, "BAD_REQUEST");
  assert.equal((await getInterfaceDetail(cfg, { id: 0 })).code, "BAD_REQUEST");

  // listCategories
  const cats = await listCategories(cfg);
  assert.equal(cats.ok, true);
  assert.equal(cats.projectId, 1);
  assert.equal(cats.total, 2);
  const catInfo = cats.categories.find((c) => c.name === "示例信息");
  assert.equal(catInfo.id, cat1._id);
  assert.equal(catInfo.description, "示例相关");
  assert.equal(catInfo.interfaceCount, 3);
  assert.equal(cats.categories.find((c) => c.name === "示例区域").interfaceCount, 1);

  // projectInfo 白名单裁剪（不返回 env/pre_script 等）
  const project = mock.state.projects.get(1);
  project.env = [{ name: "local", global: [{ name: "secretGlobal", value: "should-not-leak" }] }];
  project.pre_script = "console.log('pre')";
  const info = await projectInfo(cfg);
  assert.equal(info.ok, true);
  assert.equal(info.project.id, 1);
  assert.equal(info.project.name, "示例项目（Mock）");
  assert.equal(info.project.description, "示例项目（Mock） 示例平台接口");
  assert.equal(info.project.projectType, "public");
  assert.equal(info.project.categories.length, 2);
  assert.equal(JSON.stringify(info).includes("should-not-leak"), false);
  assert.equal("env" in info.project, false);
  assert.equal("pre_script" in info.project, false);

  // 无凭据与无效 token、网络错误
  const noCreds = makeConfig(dir, { token: "", email: "", password: "" });
  mock.resetRequests();
  const noAuthSearch = await searchInterfaces(noCreds, { keyword: "x" });
  assert.equal(noAuthSearch.ok, false);
  assert.equal(noAuthSearch.code, "CONFIG");
  assert.equal((await getInterfaceDetail(noCreds, { id: 1 })).code, "CONFIG");
  assert.equal((await listCategories(noCreds)).code, "CONFIG");
  assert.equal((await projectInfo(noCreds)).code, "CONFIG");
  assert.equal(mock.requests.length, 0, "缺少凭据时不应访问网络");

  const badToken = makeConfig(dir, { token: "wrong-token-abc" });
  const authErr = await searchInterfaces(badToken, { keyword: "示例" });
  assert.equal(authErr.ok, false);
  assert.equal(authErr.code, "AUTH");
  assert.equal(authErr.error.includes("wrong-token-abc"), false);

  const offline = makeConfig(dir, { baseUrl: "http://127.0.0.1:9" });
  const netErr = await searchInterfaces(offline, { keyword: "示例" });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.code, "NETWORK");
});

// ---------- 健康检查 / 状态 / 脱敏 ----------
test("healthCheck 与 getStatus：配置摘要、连通性、认证校验与脱敏", async () => {
  const dir = tmpDir();
  const full = makeConfig(dir, { email: MOCK_EMAIL, password: MOCK_PASSWORD, projectId: 1 });

  const health = await healthCheck(full);
  assert.equal(health.ok, true);
  assert.equal(health.reachable, true);
  assert.equal(health.httpStatus, 200);
  assert.equal(health.yapiDetected, true);
  assert.equal(health.baseUrl, mock.origin);
  assert.equal(health.auth.tokenConfigured, true);
  assert.equal(health.auth.loginConfigured, true);
  assert.equal(health.auth.checked, false);
  assert.equal(health.auth.verified, null);
  assertNoSecrets(health, "health 返回值");

  const checked = await healthCheck(full, { checkAuth: true });
  assert.equal(checked.ok, true);
  assert.equal(checked.auth.checked, true);
  assert.equal(checked.auth.verified, true);
  assert.equal(checked.auth.mode, "token");
  assert.equal(checked.auth.error, "");
  assertNoSecrets(checked, "health(checkAuth) 返回值");

  // token 无效但登录账号可用 → 回退登录验证成功
  const fallback = await healthCheck(
    makeConfig(dir, { token: "bad-token-xyz", email: MOCK_EMAIL, password: MOCK_PASSWORD }),
    { checkAuth: true },
  );
  assert.equal(fallback.ok, true, JSON.stringify(fallback));
  assert.equal(fallback.auth.verified, true);
  assert.equal(fallback.auth.mode, "cookie");
  assert.equal(fallback.auth.error.includes("bad-token-xyz"), false);

  // token 无效且无登录账号 → 认证检查失败
  const badAuth = await healthCheck(makeConfig(dir, { token: "bad-token-xyz" }), { checkAuth: true });
  assert.equal(badAuth.ok, false);
  assert.equal(badAuth.reachable, true);
  assert.equal(badAuth.auth.verified, false);
  assert.equal(badAuth.auth.error.includes("bad-token-xyz"), false);
  assert.match(badAuth.error, /认证检查未通过/);
  assertNoSecrets(badAuth, "health 认证失败返回值");

  // 仅登录账号、未配置 projectId：登录成功但提示无法识别项目
  const loginOnly = await healthCheck(makeConfig(dir, { token: "", email: MOCK_EMAIL, password: MOCK_PASSWORD, projectId: 0 }), {
    checkAuth: true,
  });
  assert.equal(loginOnly.ok, true, JSON.stringify(loginOnly));
  assert.equal(loginOnly.auth.verified, true);
  assert.equal(loginOnly.auth.mode, "cookie");
  assert.ok(loginOnly.warnings.some((w) => w.includes("YAPI_PROJECT_ID")));

  // 未配置任何凭据时 checkAuth=true
  const noCreds = await healthCheck(makeConfig(dir, { token: "", email: "", password: "" }), { checkAuth: true });
  assert.equal(noCreds.ok, false);
  assert.equal(noCreds.reachable, true);
  assert.equal(noCreds.auth.verified, false);
  assert.match(noCreds.auth.error, /未配置 YAPI_TOKEN/);

  // 未配置 baseUrl → 不可达且不访问网络
  mock.resetRequests();
  const noBase = await healthCheck(makeConfig(dir, { baseUrl: "" }));
  assert.equal(noBase.ok, false);
  assert.equal(noBase.error.includes("YAPI_BASE_URL"), true);
  assert.equal(mock.requests.length, 0);

  // 网络不可达
  const offline = await healthCheck(makeConfig(dir, { baseUrl: "http://127.0.0.1:9" }));
  assert.equal(offline.ok, false);
  assert.equal(offline.reachable, false);
  assert.match(offline.error, /无法访问 YApi 服务/);

  // 配置文件坏 JSON 的提示进入 warnings
  const withCfgWarn = await healthCheck(makeConfig(dir, { configFileError: "配置文件不是合法 JSON，已忽略其中的配置" }));
  assert.equal(withCfgWarn.ok, true);
  assert.ok(withCfgWarn.warnings.some((w) => w.includes("不是合法 JSON")));

  // getStatus
  const status = getStatus(full);
  assert.equal(status.ok, true);
  assert.equal(status.tool, "xhai-yapi-mcp");
  assert.equal(status.version, "0.2.0");
  assert.equal(status.formatVersion, "1.0");
  assert.equal(status.baseUrl, mock.origin);
  assert.equal(status.projectId, 1);
  assert.equal(status.tokenConfigured, true);
  assert.equal(status.loginConfigured, true);
  assert.equal(status.autoSync, false);
  assert.equal(status.requireReview, true);
  assert.equal(status.owner, "程少");
  assert.equal(status.mergeMode, "good");
  assert.equal(status.pendingDir, dir);
  assert.equal(status.pendingCount, 0);
  assert.deepEqual(status.pendingByStatus, { pending: 0, applied: 0, rejected: 0 });
  assert.equal(status.emailMasked, "y***@example.test");
  assert.equal(JSON.stringify(status).includes(MOCK_EMAIL), false, "status 不应返回完整 email");
  assert.equal("token" in status, false);
  assert.equal("password" in status, false);
  assert.equal("email" in status, false);
  assertNoSecrets(status, "status 返回值");

  // pending 计数随草稿变化
  const p = await previewSync(full, { docs: docDemoArea(), requestedBy: "demo-user" });
  assert.equal(p.ok, true);
  const status2 = getStatus(full);
  assert.equal(status2.pendingCount, 1);
  assert.equal(status2.pendingByStatus.pending, 1);
  await applySync(full, { pendingId: p.pendingId, confirm: true });
  const status3 = getStatus(full);
  assert.equal(status3.pendingCount, 0);
  assert.equal(status3.pendingByStatus.applied, 1);
});

// ---------- Swagger / import_data 契约 ----------
test("toSwagger2 + YapiClient.importData：生成 YApi /api/open/import_data(type=swagger, merge=good) 可用载荷", async () => {
  const dir = tmpDir();
  const cfg = makeConfig(dir);
  const validated = loadAndValidateDocs({ docs: EXAMPLE_FULL });
  assert.equal(validated.ok, true);
  const swagger = toSwagger2(validated.normalized);
  assert.equal(swagger.swagger, "2.0");
  assert.equal(Object.keys(swagger.paths).length, 6);

  const client = new YapiClient(cfg);
  const result = await client.importData({ type: "swagger", json: swagger, merge: "good" });
  assert.equal(result.errcode, 0);
  assert.match(result.errmsg, /成功导入接口 6 个/);
  const req = mock.requestsBy("POST", "/api/open/import_data")[0];
  assert.equal(req.body.type, "swagger");
  assert.equal(req.body.merge, "good");
  assert.equal(req.body.token, MOCK_TOKEN);
  assert.deepEqual(JSON.parse(req.body.json), swagger);
  assert.equal(JSON.parse(req.body.json).basePath, undefined, "不得携带 basePath，避免修改项目 basepath");
});
