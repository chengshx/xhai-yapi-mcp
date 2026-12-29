import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAndNormalizeDocs } from "../src/validate.mjs";
import {
  FRONTEND_HEADING,
  buildFrontendMarkdown,
  buildMarkdown,
  buildResponseSchema,
  buildYApiPayload,
  fieldsToObjectSchema,
  mapStatus,
  nodeToJsonSchema,
  paramDesc,
  splitFrontendSection,
  toSwagger2,
} from "../src/convert.mjs";
import { renderMarkdownToHtml } from "../src/markdown-html.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE_FULL = JSON.parse(
  fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.example.json"), "utf8"),
);
const normalized = validateAndNormalizeDocs(EXAMPLE_FULL).normalized;

function ifaceByPath(p) {
  return normalized.interfaces.find((i) => i.path === p);
}

function payloadFor(iface, overrides = {}) {
  return buildYApiPayload(iface, {
    projectId: 1,
    catId: 101,
    categoryName: iface.category,
    doc: normalized,
    mergeMode: "good",
    ...overrides,
  });
}

test("转换：无请求体接口（getDemoArea）→ YApi payload 字段正确、示例平台响应包装 Schema 正确", () => {
  const iface = ifaceByPath("/open/demoController/getDemoArea");
  const payload = payloadFor(iface);
  assert.equal(payload.project_id, 1);
  assert.equal(payload.catid, 101);
  assert.equal(payload.title, "获取示例区域基础信息");
  assert.equal(payload.method, "POST");
  assert.equal(payload.path, "/open/demoController/getDemoArea");
  assert.equal(payload.status, "done");
  // desc 是最终 markdown 的 HTML 渲染（YApi 预览页「备注」用 dangerouslySetInnerHTML 渲染 desc）
  assert.equal(payload.desc, renderMarkdownToHtml(payload.markdown), "desc 必须严格等于 markdown 的 HTML 渲染结果");
  assert.ok(payload.desc.startsWith("<p><strong>摘要：</strong> 根据示例区域编码获取示例区域基础信息（缓存）</p>"));
  assert.ok(payload.markdown.startsWith("**摘要：** 根据示例区域编码获取示例区域基础信息（缓存）\n\n"));
  assert.ok(payload.desc.includes("<h3>基本信息</h3>"));
  assert.ok(payload.desc.includes("<table><thead><tr><th>项目</th><th>说明</th></tr></thead>"));
  assert.ok(payload.desc.includes('<pre><code class="language-ts">'));
  assert.ok(payload.desc.includes("<h3>前端调用片段（TypeScript）</h3>"));
  assert.ok(payload.desc.includes("获取示例区域基础信息"));
  assert.equal(payload.desc.includes("<script"), false);
  assert.equal(payload.dataSync, "good");
  assert.equal(payload.token, undefined, "payload 不包含 token（由 client 注入）");
  assert.equal(payload.req_body_type, undefined, "无请求体时不传 req_body_type");
  assert.equal(payload.req_body_other, undefined);
  assert.deepEqual(payload.req_params, []);
  assert.deepEqual(payload.req_headers, []);
  assert.equal(payload.req_query.length, 1);
  const q = payload.req_query[0];
  assert.equal(q.name, "demoCode");
  assert.equal(q.required, "1");
  assert.equal(q.example, "demo-001");
  assert.equal(q.value, "demo-001");
  assert.ok(q.desc.includes("示例区域编码"));
  assert.ok(q.desc.includes("类型：string"));

  assert.equal(payload.res_body_type, "json");
  assert.equal(payload.res_body_is_json_schema, true);
  const schema = JSON.parse(payload.res_body);
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["code", "msg", "data"]);
  assert.equal(schema.properties.code.type, "integer");
  assert.match(schema.properties.code.description, /200/);
  assert.equal(schema.properties.msg.type, "string");
  assert.equal(schema.properties.data.type, "object");
  assert.equal(schema.properties.data.properties.demoCode.type, "string");
  assert.equal(schema.properties.data.properties.demoCode.example, "demo-001");
  assert.deepEqual(schema.properties.data.required, ["demoCode", "demoName"]);
  assert.deepEqual(payload.tag, ["示例-对外接口", "示例信息", "示例区域"]);

  // markdown 展示
  assert.match(payload.markdown, /### 基本信息/);
  assert.match(payload.markdown, /`POST`/);
  assert.match(payload.markdown, /`\/open\/demoController\/getDemoArea`/);
  assert.match(payload.markdown, /示例平台统一响应包装/);
  assert.match(payload.markdown, /code = 200/);
  assert.match(payload.markdown, /### 错误码/);
  assert.match(payload.markdown, /demoCode参数不能为空!/);
  assert.match(payload.markdown, /### 响应示例/);
  assert.match(payload.markdown, /"demoName": "示例园区"/);
  // frontend（示例第一个接口带 TS 服务函数 + 类型定义）
  assert.match(payload.markdown, /### 前端调用片段（TypeScript）/);
  assert.match(payload.markdown, /- 前端仓库：`mock-web`/);
  assert.match(payload.markdown, /- 接口服务文件：`src\/app\/services\/website-open\/demo-controller-svr\.service\.ts`/);
  assert.match(payload.markdown, /- 类型定义文件：`src\/app\/domains\/website-open\/demo\.domain\.ts`/);
  assert.ok(payload.markdown.includes("接口服务函数（TypeScript）："));
  assert.ok(payload.markdown.includes("请求/响应类型定义（TypeScript）："));
  assert.ok(payload.markdown.includes("getDemoArea(demoCode: string): Promise<ApiResult<DemoInfo>>"));
  assert.ok(payload.markdown.includes("export interface DemoInfo"));
  assert.ok(payload.markdown.includes("```ts\n"));
  assert.ok(payload.markdown.includes("前端通过 /apiservice 代理访问"));
  assert.ok(
    payload.markdown.indexOf("### 响应示例") < payload.markdown.indexOf(FRONTEND_HEADING),
    "frontend 小节应位于响应示例之后",
  );
  assert.equal(payload.markdown.includes("\r"), false, "markdown 应为 LF 换行");
});

test("转换：JSON 请求体接口（addFeedback）→ req_body JSON Schema、必填、字典枚举与请求头", () => {
  const iface = ifaceByPath("/open/demoController/addFeedback");
  const payload = payloadFor(iface);
  assert.equal(payload.req_body_type, "json");
  assert.equal(payload.req_body_is_json_schema, true);
  assert.equal(payload.req_body_form, undefined);
  const bodySchema = JSON.parse(payload.req_body_other);
  assert.equal(bodySchema.type, "object");
  assert.deepEqual(Object.keys(bodySchema.properties).sort(), [
    "feedbackContent",
    "feedbackType",
    "fileId",
    "moduleName",
  ]);
  assert.deepEqual(bodySchema.required.sort(), [
    "feedbackContent",
    "feedbackType",
    "fileId",
    "moduleName",
  ]);
  assert.deepEqual(bodySchema.properties.feedbackType.enum, ["1", "2", "3"]);
  assert.ok(bodySchema.properties.feedbackType.description.includes("问题类型"));
  // 请求头 X_SERVICE_TOKEN
  assert.equal(payload.req_headers.length, 1);
  assert.equal(payload.req_headers[0].name, "X_SERVICE_TOKEN");
  assert.equal(payload.req_headers[0].required, "1");
  assert.equal(payload.req_headers[0].value, "demo-service-token");
  assert.ok(payload.req_headers[0].desc.includes("类型：string"));
  // 响应：data 未定义但 example 存在 → 仍生成 示例平台包装 Schema
  const resSchema = JSON.parse(payload.res_body);
  assert.deepEqual(resSchema.properties.data, {});
  assert.deepEqual(payload.tag, ["示例-对外接口", "示例信息", "反馈信息"]);
  assert.match(payload.markdown, /### 请求体（`application\/json`，必填）/);
  assert.match(payload.markdown, /枚举：1=功能建议：功能使用建议；2=数据纠错：示例数据有误；3=其他：其他问题/);
  assert.match(payload.markdown, /### 请求体（`application\/json`，必填）/);
  assert.match(payload.markdown, /请求体示例/);
  assert.equal(payload.markdown.includes("前端调用片段"), false, "未提供 frontend 的接口不应出现前端小节");
});

test("转换：multipart 文件上传（uploadFiles）→ req_body_type=form、file 字段与 req_headers 数组", () => {
  const iface = ifaceByPath("/open/demoController/uploadFiles");
  const payload = payloadFor(iface);
  assert.equal(payload.req_body_type, "form");
  assert.equal(payload.req_body_is_json_schema, false);
  assert.equal(payload.req_body_other, undefined);
  assert.equal(payload.req_body_form.length, 1);
  assert.deepEqual(
    {
      name: payload.req_body_form[0].name,
      type: payload.req_body_form[0].type,
      required: payload.req_body_form[0].required,
      example: payload.req_body_form[0].example,
    },
    { name: "multipartFile", type: "file", required: "1", example: "feedback.png" },
  );
  assert.ok(Array.isArray(payload.req_headers));
  assert.equal(payload.req_headers[0].name, "X_SERVICE_TOKEN");
  // Content-Type 由 YApi handleHeaders 自动补，不手写避免重复
  assert.equal(payload.req_headers.some((h) => h.name === "Content-Type"), false);
  assert.match(payload.markdown, /multipart\/form-data/);
  assert.match(payload.markdown, /文件上传/);
});

test("转换：分页接口（getProfessionalDemoArea）→ count 字段进入响应 Schema", () => {
  const iface = ifaceByPath("/open/DemoArea/getProfessionalDemoArea");
  const payload = payloadFor(iface);
  assert.equal(payload.method, "GET");
  assert.equal(payload.status, "done");
  const schema = JSON.parse(payload.res_body);
  assert.deepEqual(schema.required, ["code", "msg", "data", "count"]);
  assert.equal(schema.properties.count.type, "integer");
  assert.match(schema.properties.count.description, /总条数/);
  assert.equal(schema.properties.data.type, "array");
  assert.equal(schema.properties.data.items.type, "object");
  assert.equal(schema.properties.data.items.properties.demoName.type, "string");
  assert.equal(payload.req_query.find((q) => q.name === "offset").example, "1");
  assert.equal(payload.req_query.find((q) => q.name === "limit").required, "0");
  const offsetDesc = payload.req_query.find((q) => q.name === "offset").desc;
  assert.ok(offsetDesc.includes("默认值：0"));
  assert.ok(payload.markdown.includes("`count`"));
  assert.ok(payload.markdown.includes("data[]"));
});

test("转换：mergeMode=merge / note / 未发布状态映射", () => {
  const iface = ifaceByPath("/open/demoController/getDemoArea");
  const payload = payloadFor(iface, { mergeMode: "merge", note: "补充错误码说明" });
  assert.equal(payload.dataSync, "merge");
  assert.equal(payload.message, "xhai-yapi-mcp 同步：补充错误码说明");
  assert.equal(mapStatus("released"), "done");
  assert.equal(mapStatus("developing"), "undone");
  assert.equal(mapStatus("testing"), "undone");
  assert.equal(mapStatus("designing"), "undone");
  assert.equal(mapStatus("deprecated"), "undone");
});

test("转换：响应包装 none / custom / 无 data 时的 JSON Schema 与示例回退", () => {
  const normalize = (doc) => {
    const r = validateAndNormalizeDocs(doc);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    return r.normalized.interfaces[0];
  };

  // wrapper=none + data schema
  const noneIface = normalize({
    title: "无包装",
    method: "GET",
    path: "/open/none",
    response: {
      wrapper: "none",
      data: {
        type: "object",
        children: [
          { name: "total", type: "integer", required: true },
          { name: "rows", type: "array", items: { type: "object", children: [{ name: "id", type: "integer" }] } },
        ],
      },
    },
  });
  const noneBuilt = buildResponseSchema(noneIface);
  assert.equal(noneBuilt.isJsonSchema, true);
  assert.equal(noneBuilt.resBodyType, "json");
  const nonePayload = buildYApiPayload(noneIface, { projectId: 1, catId: 1, doc: { project: {} } });
  assert.equal(nonePayload.res_body_is_json_schema, true);
  const noneSchema = JSON.parse(nonePayload.res_body);
  assert.equal(noneSchema.type, "object");
  assert.equal(noneSchema.properties.total.type, "integer");
  assert.equal(noneSchema.properties.rows.items.properties.id.type, "integer");
  assert.equal(nonePayload.res_body.includes('"code"'), false);

  // wrapper=custom + fields
  const customIface = normalize({
    title: "自定义包装",
    method: "GET",
    path: "/open/custom",
    response: {
      wrapper: "custom",
      fields: [
        { name: "success", type: "boolean", required: true },
        { name: "payload", type: "object", children: [{ name: "id", type: "string" }] },
      ],
    },
  });
  const customPayload = buildYApiPayload(customIface, { projectId: 1, catId: 1, doc: {} });
  assert.equal(customPayload.res_body_is_json_schema, true);
  const customSchema = JSON.parse(customPayload.res_body);
  assert.deepEqual(customSchema.required, ["success"]);
  assert.equal(customSchema.properties.payload.properties.id.type, "string");

  // wrapper=none 且只有字符串示例 → res_body 为文本示例，is_json_schema 为 false（真实 YApi 1.12 对布尔 false 落库为 false；空字符串会触发 CastError 40011 服务器出错）
  const textIface = normalize({
    title: "纯文本响应",
    method: "GET",
    path: "/open/text",
    response: { wrapper: "none", example: "OK" },
  });
  const textPayload = buildYApiPayload(textIface, { projectId: 1, catId: 1, doc: {} });
  assert.equal(textPayload.res_body_type, "text");
  assert.equal(textPayload.res_body, "OK");
  assert.equal(textPayload.res_body_is_json_schema, false);

  // wrapper=none 且对象示例（无 data schema）→ res_body 为 JSON 示例文本
  const objIface = normalize({
    title: "对象示例响应",
    method: "GET",
    path: "/open/obj",
    response: { wrapper: "none", example: { hello: "world" } },
  });
  const objPayload = buildYApiPayload(objIface, { projectId: 1, catId: 1, doc: {} });
  assert.equal(objPayload.res_body_type, "json");
  assert.equal(objPayload.res_body_is_json_schema, false);
  assert.deepEqual(JSON.parse(objPayload.res_body), { hello: "world" });

  // 无 data 无 example 的 ps 接口仍生成包装 Schema
  const bareIface = normalize({
    title: "裸包装",
    method: "POST",
    path: "/open/bare",
    response: { wrapper: "ps", isPage: false },
  });
  const barePayload = buildYApiPayload(bareIface, { projectId: 1, catId: 1, doc: {} });
  assert.equal(barePayload.res_body_is_json_schema, true);
  assert.deepEqual(Object.keys(JSON.parse(barePayload.res_body).properties), ["code", "msg", "data"]);
});

test("转换：路径参数、对象/数组 Schema、markdown 表格转义与文本请求体", () => {
  const result = validateAndNormalizeDocs({
    title: "路径参数接口",
    method: "PUT",
    path: "/open/orders/:orderId/items/{itemId}",
    request: {
      pathParams: [
        { name: "orderId", type: "integer", required: true, description: "订单 ID", example: 1001 },
        { name: "itemId", type: "string", required: true, description: "明细 ID" },
      ],
      headers: [{ name: "X-Trace-Id", type: "string", required: false }],
      body: {
        contentType: "application/xml",
        required: false,
        example: "<order><id>1</id></order>",
      },
    },
    response: {
      wrapper: "ps",
      data: {
        type: "array",
        items: { type: "object", children: [{ name: "name", type: "string", description: "含竖线|的说明" }] },
      },
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const iface = result.normalized.interfaces[0];
  assert.equal(iface.path, "/open/orders/{orderId}/items/{itemId}");
  const payload = buildYApiPayload(iface, { projectId: 2, catId: 9, doc: result.normalized });
  assert.equal(payload.req_params.length, 2);
  assert.equal(payload.req_params[0].name, "orderId");
  assert.equal(payload.req_params[0].example, "1001");
  assert.ok(payload.req_params[0].desc.includes("类型：integer"));
  assert.equal(payload.req_params[1].example, "");
  assert.equal(payload.req_body_type, "raw");
  assert.equal(payload.req_body_other, "<order><id>1</id></order>");
  assert.equal(payload.req_body_is_json_schema, false);
  assert.equal(payload.req_headers[0].name, "X-Trace-Id");
  assert.equal(payload.req_headers[0].required, "0");
  assert.equal(payload.markdown.includes("含竖线\\|的说明"), true, "markdown 表格中的竖线应转义");
  assert.match(payload.markdown, /路径参数/);
  assert.match(payload.markdown, /application\/xml/);

  // nodeToJsonSchema 对 any 类型不输出 type
  assert.deepEqual(nodeToJsonSchema({ type: "any", description: "任意" }), {
    description: "任意",
  });
  assert.equal(nodeToJsonSchema(null).type, undefined);
  assert.equal(fieldsToObjectSchema([]).type, "object");
  assert.equal(paramDesc({ description: "说明", type: "string", format: "", default: null, enum: ["a", "b"], enumDescriptions: ["甲", ""] }), "说明；类型：string；枚举：a=甲；b");
});

test("转换：frontend 渲染位置/仅 service/仅 types/围栏转义/与备注顺序/无 frontend 兼容", () => {
  const normalizeIface = (frontend, extra = {}) => {
    const result = validateAndNormalizeDocs({
      title: "前端片段渲染测试",
      method: "POST",
      path: "/open/frontend-demo",
      description: "接口说明正文",
      notes: "接口级备注内容",
      request: { example: { query: { id: "1001" } } },
      response: {
        wrapper: "ps",
        data: { type: "object", children: [{ name: "ok", type: "boolean" }] },
        example: { code: 200, msg: "请求成功", data: { ok: true } },
        errors: [{ code: 500, message: "请求失败" }],
      },
      frontend,
      ...extra,
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return result.normalized.interfaces[0];
  };

  // 同时含 service + types，代码内含三反引号（围栏需自动变为 4 个反引号），且含中文
  const both = normalizeIface({
    repo: "mock-web",
    serviceFile: "src/app/services/demo.service.ts",
    serviceCode:
      "// 中文注释：接口服务函数\nexport const fence = '```';\nexport function callDemo(id: string) {\n  return http.post('/open/frontend-demo', { id });\n}",
    typesFile: "src/app/domains/demo.d.ts",
    typesCode: "export interface DemoResult {\n  ok: boolean; // 是否成功\n}",
    notes: "调用前请先登录；参数 id 为字符串。",
  });
  const docForMd = { project: { name: "示例项目（Mock）", module: "mock-api-service" } };
  const mdBoth = buildMarkdown(both, docForMd, { categoryName: both.category });
  assert.ok(mdBoth.includes(FRONTEND_HEADING));
  assert.ok(mdBoth.includes("- 前端仓库：`mock-web`"));
  assert.ok(mdBoth.includes("- 接口服务文件：`src/app/services/demo.service.ts`"));
  assert.ok(mdBoth.includes("- 类型定义文件：`src/app/domains/demo.d.ts`"));
  assert.ok(mdBoth.includes("接口服务函数（TypeScript）："));
  assert.ok(mdBoth.includes("请求/响应类型定义（TypeScript）："));
  assert.ok(mdBoth.includes("````ts\n"), "代码含三反引号时应使用四反引号围栏");
  assert.ok(mdBoth.includes("\n````\n"), "四反引号围栏应正确闭合");
  assert.ok(mdBoth.includes("// 中文注释：接口服务函数"));
  assert.ok(mdBoth.includes("export interface DemoResult"));
  assert.ok(mdBoth.includes("说明：调用前请先登录；参数 id 为字符串。"));
  assert.equal(mdBoth.includes("\r"), false);
  // 拼接顺序：响应示例 → 请求示例 → 前端调用片段 → 备注
  const iResp = mdBoth.indexOf("### 响应示例");
  const iReq = mdBoth.indexOf("### 请求示例");
  const iFe = mdBoth.indexOf(FRONTEND_HEADING);
  const iNotes = mdBoth.indexOf("### 备注");
  assert.ok(iResp > 0 && iReq > iResp && iFe > iReq && iNotes > iFe, `顺序异常：${[iResp, iReq, iFe, iNotes].join(",")}`);
  // payload 携带相同 markdown，且请求/响应 Schema 不受 frontend 影响
  const payload = buildYApiPayload(both, { projectId: 1, catId: 2, doc: docForMd });
  assert.equal(payload.markdown, mdBoth);
  assert.ok(JSON.parse(payload.res_body).properties.data.properties.ok);
  assert.equal(payload.req_body_type, undefined);

  // splitFrontendSection：拆出 frontend 小节与其余内容；代码围栏内的同名单行标题不误判
  const parts = splitFrontendSection(mdBoth);
  assert.ok(parts.frontend.startsWith(FRONTEND_HEADING));
  assert.ok(parts.frontend.includes("export interface DemoResult"));
  assert.ok(parts.frontend.includes("说明：调用前请先登录"));
  assert.equal(parts.frontend.includes("### 备注"), false);
  assert.equal(parts.rest.includes(FRONTEND_HEADING), false);
  assert.ok(parts.rest.includes("### 响应示例"));
  assert.ok(parts.rest.includes("### 备注"));
  assert.ok(parts.rest.includes("接口级备注内容"));
  const fakeInCode = [
    "### 响应示例",
    "",
    "```markdown",
    FRONTEND_HEADING,
    "假的代码块内标题",
    "```",
    "",
    "### 备注",
    "",
    "无前端片段",
  ].join("\n");
  const fakeSplit = splitFrontendSection(fakeInCode);
  assert.equal(fakeSplit.frontend, "", "代码围栏内的同名标题不应被识别为 frontend 小节");
  assert.equal(fakeSplit.rest, fakeInCode);
  const noFeSplit = splitFrontendSection(mdBoth.replace(FRONTEND_HEADING, "### 其他小节"));
  assert.equal(noFeSplit.frontend, "");
  assert.equal(noFeSplit.rest.includes("### 其他小节"), true);

  // 仅 serviceCode
  const onlyService = normalizeIface({
    serviceFile: "src/app/services/only-service.ts",
    serviceCode: "export const getOne = (id: string) => http.get('/open/frontend-demo', { id });",
  });
  const mdService = buildMarkdown(onlyService, null);
  assert.ok(mdService.includes(FRONTEND_HEADING));
  assert.ok(mdService.includes("接口服务函数（TypeScript）："));
  assert.ok(mdService.includes("getOne"));
  assert.equal(mdService.includes("请求/响应类型定义（TypeScript）："), false);
  assert.equal(mdService.includes("类型定义文件："), false);
  assert.equal(mdService.includes("前端仓库："), false);
  assert.equal(mdService.includes("说明："), false);

  // 仅 typesCode
  const onlyTypes = normalizeIface({
    typesFile: "src/app/domains/only-types.d.ts",
    typesCode: "export interface OnlyTypesResult { id: string; ok: boolean }",
  });
  const mdTypes = buildMarkdown(onlyTypes, null);
  assert.ok(mdTypes.includes(FRONTEND_HEADING));
  assert.ok(mdTypes.includes("请求/响应类型定义（TypeScript）："));
  assert.ok(mdTypes.includes("- 类型定义文件：`src/app/domains/only-types.d.ts`"));
  assert.ok(mdTypes.includes("OnlyTypesResult"));
  assert.equal(mdTypes.includes("接口服务函数（TypeScript）："), false);
  assert.equal(mdTypes.includes("接口服务文件："), false);

  // 无 frontend：行为不变，不出现小节
  const noFe = normalizeIface(undefined);
  assert.equal(noFe.frontend, null);
  const mdNoFe = buildMarkdown(noFe, null);
  assert.equal(mdNoFe.includes("前端调用片段"), false);
  assert.equal(buildFrontendMarkdown(null), "");
  assert.equal(buildFrontendMarkdown(undefined), "");
  assert.equal(buildFrontendMarkdown({ repo: "x" }), "");
  assert.equal(buildFrontendMarkdown({ serviceCode: "  " }), "");
});

test("转换：summary 纳入 markdown 开头（避免重复/处理换行），desc 严格等于 markdown 的 HTML 渲染", () => {
  const build = (overrides = {}) => {
    const result = validateAndNormalizeDocs({
      title: "摘要与备注测试",
      method: "POST",
      path: "/open/summary-demo",
      response: { example: { code: 200, msg: "请求成功", data: null } },
      ...overrides,
    });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return result.normalized.interfaces[0];
  };
  const payloadOf = (iface) => buildYApiPayload(iface, { projectId: 1, catId: 2, doc: null });

  // 1) summary 存在且 description 未包含：markdown 以加粗摘要开头，随后是 description
  const withSummary = build({
    summary: "根据示例编码获取示例基础信息",
    description: "详细说明段落，包含方法说明。",
  });
  const p1 = payloadOf(withSummary);
  assert.ok(p1.markdown.startsWith("**摘要：** 根据示例编码获取示例基础信息\n\n详细说明段落，包含方法说明。"));
  assert.ok(p1.desc.startsWith("<p><strong>摘要：</strong> 根据示例编码获取示例基础信息</p>\n<p>详细说明段落，包含方法说明。</p>"));
  assert.equal(p1.desc, renderMarkdownToHtml(p1.markdown));
  assert.equal(p1.markdown.split("**摘要：**").length - 1, 1);
  assert.equal(p1.desc.includes("接口简述"), false);

  // 2) description 已包含 summary：不重复添加摘要行
  const contained = build({
    summary: "根据示例编码获取示例基础信息",
    description: "根据示例编码获取示例基础信息\n\n补充：该接口为公开接口。",
  });
  const p2 = payloadOf(contained);
  assert.equal(p2.markdown.includes("**摘要：**"), false);
  assert.ok(p2.markdown.startsWith("根据示例编码获取示例基础信息\n\n补充：该接口为公开接口。"));
  assert.equal(p2.markdown.split("根据示例编码获取示例基础信息").length - 1, 1);
  assert.equal(p2.desc, renderMarkdownToHtml(p2.markdown));
  assert.equal(p2.desc.includes("<strong>摘要：</strong>"), false);

  // 3) 仅有 summary、无 description
  const summaryOnly = build({ summary: "只有摘要的接口" });
  const p3 = payloadOf(summaryOnly);
  assert.ok(p3.markdown.startsWith("**摘要：** 只有摘要的接口\n\n"));
  assert.ok(p3.desc.startsWith("<p><strong>摘要：</strong> 只有摘要的接口</p>"));
  assert.equal(p3.desc, renderMarkdownToHtml(p3.markdown));

  // 4) summary 多行折叠为单行；description 为空也不丢 summary
  const multiline = build({ summary: "第一行摘要\n第二行摘要" });
  const p4 = payloadOf(multiline);
  assert.ok(p4.markdown.startsWith("**摘要：** 第一行摘要 第二行摘要\n\n"));
  assert.equal(p4.desc, renderMarkdownToHtml(p4.markdown));

  // 5) 无 summary：不生成摘要行
  const noSummary = build({ description: "仅详细描述" });
  const p5 = payloadOf(noSummary);
  assert.equal(p5.markdown.includes("**摘要：**"), false);
  assert.ok(p5.markdown.startsWith("仅详细描述"));
  assert.equal(p5.desc, renderMarkdownToHtml(p5.markdown));

  // 6) 示例文档每个接口均带 summary，markdown/desc 均以摘要开头；desc 与 markdown 严格对应
  for (const iface of normalized.interfaces) {
    const p = payloadOf(iface);
    assert.ok(p.markdown.startsWith(`**摘要：** ${iface.summary}\n\n`));
    assert.equal(p.desc, renderMarkdownToHtml(p.markdown));
    assert.ok(p.desc.startsWith(`<p><strong>摘要：</strong> ${iface.summary}</p>`));
  }
});

test("转换：大 frontend 片段（接近上限）desc HTML 与整个 YApi payload 体积评估", () => {
  const bigCode = (label) => {
    const lines = [`export function ${label}(code: string): string {`];
    let i = 0;
    while (lines.join("\n").length < 19800) {
      lines.push(`  // ${label} 填充行 ${i++}：a < b && c > d 中文说明 <tag> & "quote"`);
    }
    lines.push("  return code;", "}");
    return lines.join("\n").slice(0, 20000).trimEnd();
  };
  const result = validateAndNormalizeDocs({
    title: "大前端片段体积测试",
    method: "POST",
    path: "/open/big-frontend",
    summary: "验证接近 20000 字符的 service/types 片段渲染后的 HTML 体积",
    description: "用于评估 desc HTML 体积与 YApi 2MB JSON 请求体上限。",
    frontend: {
      repo: "mock-web",
      serviceFile: "src/app/services/big.service.ts",
      serviceCode: bigCode("bigService"),
      typesFile: "src/app/domains/big.d.ts",
      typesCode: bigCode("bigTypes"),
      notes: "备注".repeat(2500),
    },
    response: { example: { code: 200, msg: "请求成功", data: null } },
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  const iface = result.normalized.interfaces[0];
  const payload = buildYApiPayload(iface, { projectId: 1, catId: 2, doc: result.normalized });
  assert.equal(payload.desc, renderMarkdownToHtml(payload.markdown));
  assert.ok(payload.markdown.length > 40000);
  assert.ok(payload.desc.includes('<pre><code class="language-ts">'));
  assert.ok(payload.desc.includes("&lt;tag&gt; &amp; &quot;quote&quot;"));
  assert.equal(payload.desc.includes("<tag>"), false);
  const descBytes = Buffer.byteLength(payload.desc, "utf8");
  const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
  assert.ok(descBytes < 200 * 1024, `desc HTML 体积应可控：${descBytes}`);
  assert.ok(payloadBytes < 2 * 1024 * 1024, `payload 应低于 YApi 2MB JSON 请求体上限：${payloadBytes}`);
});

test("转换：toSwagger2 生成 YApi import_data(type=swagger) 可用的 Swagger 2.0 文档", () => {
  const swagger = toSwagger2(normalized);
  assert.equal(swagger.swagger, "2.0");
  assert.equal(swagger.basePath, undefined, "不能设置 basePath，避免 YApi 导入时改写项目 basepath");
  assert.equal(swagger.info.title, "示例项目（Mock）");
  assert.deepEqual(swagger.tags.map((t) => t.name).sort(), ["示例信息", "示例区域"].sort());
  const paths = Object.keys(swagger.paths);
  assert.equal(paths.length, 6);
  const getDemoArea = swagger.paths["/open/demoController/getDemoArea"].post;
  assert.deepEqual(getDemoArea.tags, ["示例信息"]);
  assert.equal(getDemoArea.summary, "获取示例区域基础信息");
  assert.equal(getDemoArea.parameters[0].name, "demoCode");
  assert.equal(getDemoArea.parameters[0].in, "query");
  assert.equal(getDemoArea.parameters[0].required, true);
  assert.equal(getDemoArea.responses["200"].schema.properties.data.properties.demoName.type, "string");

  const addFeedback = swagger.paths["/open/demoController/addFeedback"].post;
  const bodyParam = addFeedback.parameters.find((p) => p.in === "body");
  assert.ok(bodyParam);
  assert.equal(bodyParam.schema.properties.feedbackType.type, "string");
  const headerParam = addFeedback.parameters.find((p) => p.in === "header");
  assert.equal(headerParam.name, "X_SERVICE_TOKEN");

  const upload = swagger.paths["/open/demoController/uploadFiles"].post;
  const formParam = upload.parameters.find((p) => p.in === "formData");
  assert.equal(formParam.name, "multipartFile");
  assert.equal(formParam.type, "file");
  assert.deepEqual(upload.consumes, ["multipart/form-data"]);

  const page = swagger.paths["/open/DemoArea/getProfessionalDemoArea"].get;
  assert.equal(page.responses["200"].schema.properties.count.type, "integer");
  assert.equal(JSON.parse(JSON.stringify(swagger)).paths["/open/DemoArea/getProfessionalDemoArea"].get.summary, "示例数据查询（分页）");
});

test("转换：markdown 生成对 deprecated/notes/自定义响应/响应头", () => {
  const result = validateAndNormalizeDocs({
    title: "废弃接口",
    method: "GET",
    path: "/open/deprecated",
    deprecated: true,
    description: "旧接口说明",
    notes: "计划在下个版本移除",
    response: {
      wrapper: "none",
      data: { type: "string", description: "结果" },
      headers: [{ name: "X-Result-Code", type: "string", description: "结果码" }],
    },
  });
  assert.equal(result.ok, true);
  const iface = result.normalized.interfaces[0];
  assert.equal(iface.status, "deprecated");
  const md = buildMarkdown(iface, result.normalized);
  assert.match(md, /已废弃（deprecated）/);
  assert.match(md, /旧接口说明/);
  assert.match(md, /计划在下个版本移除/);
  assert.match(md, /响应无统一包装/);
  assert.match(md, /X-Result-Code/);
});
