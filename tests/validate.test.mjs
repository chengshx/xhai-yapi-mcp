import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateAndNormalizeDocs,
  normalizePath,
  normalizeMethod,
  HTTP_METHODS,
  MAX_FRONTEND_CODE_CHARS,
  MAX_FRONTEND_FILE_CHARS,
  MAX_FRONTEND_NOTES_CHARS,
  MAX_FRONTEND_REPO_CHARS,
} from "../src/validate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLE_FULL = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.example.json"), "utf8"));
const EXAMPLE_MIN = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.minimal.json"), "utf8"));

function baseIface(overrides = {}) {
  return {
    title: "示例接口",
    method: "POST",
    path: "/open/demo/get",
    response: { example: { code: 200, msg: "请求成功", data: null } },
    ...overrides,
  };
}

function baseDoc(interfaces, extra = {}) {
  return { docVersion: "1.0", interfaces, ...extra };
}

function errorText(result) {
  return result.errors.map((e) => `${e.path}: ${e.message}`).join("\n");
}

function hasError(result, pathFragment, messageFragment) {
  return result.errors.some(
    (e) =>
      (!pathFragment || e.path.includes(pathFragment)) &&
      (!messageFragment || e.message.includes(messageFragment)),
  );
}

// ---------- 合法文档 ----------
test("校验：示例文档（基于 mock 接口）通过且无错误无警告", () => {
  const result = validateAndNormalizeDocs(EXAMPLE_FULL);
  assert.equal(result.ok, true, errorText(result));
  assert.equal(result.errors.length, 0);
  assert.equal(result.warnings.length, 0, JSON.stringify(result.warnings));
  assert.equal(result.stats.interfaces, 6);
  assert.equal(result.stats.categories, 2);
  assert.equal(result.stats.dictionaries, 1);
  const doc = result.normalized;
  assert.equal(doc.docVersion, "1.0");
  assert.equal(doc.project.module, "mock-api-service");
  assert.equal(doc.interfaces[0].method, "POST");
  assert.equal(doc.interfaces[0].path, "/open/demoController/getDemoArea");
  assert.equal(doc.interfaces[0].response.wrapper, "ps");
  assert.equal(doc.interfaces[0].response.successCode, 200);
  assert.equal(doc.interfaces[0].response.data.type, "object");
  assert.equal(doc.interfaces[0].request.query[0].name, "demoCode");
  assert.equal(doc.interfaces[3].request.body.contentType, "application/json");
  assert.equal(doc.interfaces[3].request.body.fields[1].name, "feedbackType");
  // 字典展开为 enum + enumDescriptions
  assert.deepEqual(doc.interfaces[3].request.body.fields[1].enum, ["1", "2", "3"]);
  assert.deepEqual(doc.interfaces[3].request.body.fields[1].enumDescriptions, [
    "功能建议：功能使用建议",
    "数据纠错：示例数据有误",
    "其他：其他问题",
  ]);
  assert.equal(doc.interfaces[4].request.body.contentType, "multipart/form-data");
  assert.equal(doc.interfaces[4].request.body.fields[0].type, "file");
  assert.equal(doc.interfaces[5].response.isPage, true);
  assert.equal(doc.interfaces[5].request.query.find((q) => q.name === "offset").default, 0);
  // 状态、标签、默认头合并
  assert.equal(doc.interfaces[0].status, "released");
  assert.deepEqual(doc.interfaces[0].tags, ["示例-对外接口", "示例信息", "示例区域"]);
  assert.equal(doc.interfaces[0].author, "demo-user");
});

test("校验：最小示例与单接口对象/JSON 字符串输入", () => {
  const full = validateAndNormalizeDocs(EXAMPLE_MIN);
  assert.equal(full.ok, true, errorText(full));
  assert.equal(full.stats.interfaces, 1);
  assert.equal(full.normalized.defaults.category, "默认分类");
  assert.equal(full.normalized.interfaces[0].category, "默认分类");
  assert.equal(full.normalized.categories[0].name, "默认分类");
  // response 只有 example：data 为 null，wrapper 默认 ps
  assert.equal(full.normalized.interfaces[0].response.wrapper, "ps");
  assert.equal(full.normalized.interfaces[0].response.data, null);

  const single = validateAndNormalizeDocs(baseIface());
  assert.equal(single.ok, true, errorText(single));
  assert.equal(single.normalized.interfaces.length, 1);

  const fromString = validateAndNormalizeDocs(JSON.stringify(baseIface({ title: "字符串输入" })));
  assert.equal(fromString.ok, true, errorText(fromString));
  assert.equal(fromString.normalized.interfaces[0].title, "字符串输入");

  const withBom = validateAndNormalizeDocs(`\uFEFF${JSON.stringify(baseIface())}`);
  assert.equal(withBom.ok, true, "带 BOM 的 JSON 字符串也应通过");
});

test("校验：接口数组与 { docs: [...] } 包裹对象（含文档对象混排）", () => {
  const arrayInput = [
    baseIface({ title: "接口一", path: "/open/a" }),
    baseIface({ title: "接口二", method: "get", path: "/open/b" }),
  ];
  const arr = validateAndNormalizeDocs(arrayInput);
  assert.equal(arr.ok, true, errorText(arr));
  assert.equal(arr.normalized.interfaces.length, 2);
  assert.equal(arr.normalized.interfaces[1].method, "GET");

  const wrapped = validateAndNormalizeDocs({
    docVersion: "1.0",
    project: { name: "包裹文档" },
    docs: [
      baseIface({ title: "接口一", path: "/open/wrapped/a", category: "分类A" }),
      {
        categories: [{ name: "分类B", description: "包裹内的分类" }],
        interfaces: [baseIface({ title: "接口二", path: "/open/wrapped/b", category: "分类B" })],
      },
    ],
  });
  assert.equal(wrapped.ok, true, errorText(wrapped));
  assert.equal(wrapped.normalized.interfaces.length, 2);
  assert.equal(wrapped.normalized.project.name, "包裹文档");
  assert.deepEqual(
    wrapped.normalized.categories.map((c) => c.name).sort(),
    ["分类A", "分类B", "默认分类"].sort(),
  );
  assert.ok(wrapped.warnings.some((w) => w.message.includes('分类 "分类A" 未在顶层 categories 中声明')));

  const documentWrapper = validateAndNormalizeDocs({ document: baseDoc([baseIface()]) });
  assert.equal(documentWrapper.ok, true, errorText(documentWrapper));
});

test("校验：frontend 前端 TS 片段（合法双片段/仅一类/CRLF 规范化/长度边界/非法结构）", () => {
  // 示例文档第一个接口带 frontend（service + types），其余接口不带
  const example = validateAndNormalizeDocs(EXAMPLE_FULL);
  assert.equal(example.ok, true, errorText(example));
  const exampleFe = example.normalized.interfaces[0].frontend;
  assert.equal(exampleFe.repo, "mock-web");
  assert.ok(exampleFe.serviceCode.includes("getDemoArea"));
  assert.ok(exampleFe.typesCode.includes("interface ApiResult"));
  assert.equal(exampleFe.serviceFile.endsWith(".service.ts"), true);
  assert.equal(example.normalized.interfaces[1].frontend, null);
  assert.equal(example.normalized.interfaces[2].frontend, null);

  // 双片段 + 去首尾空白与 CRLF 规范化（代码保留行首缩进）
  const both = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        path: "/open/frontend/both",
        frontend: {
          repo: " mock-web ",
          serviceFile: " src/api/demo.ts ",
          serviceCode: "  export function getDemoArea(code: string) {\r\n    return http.post('/open/demo', { code });\r\n  }\r\n\r\n",
          typesFile: "src/api/demo.d.ts",
          typesCode: "export interface DemoInfo {\r\n  demoCode: string;\r\n}\r\n",
          notes: " 调用于示例信息页 ",
          "x-frontend-ext": "allowed",
        },
      }),
    ]),
  );
  assert.equal(both.ok, true, errorText(both));
  const fe = both.normalized.interfaces[0].frontend;
  assert.equal(fe.repo, "mock-web");
  assert.equal(fe.serviceFile, "src/api/demo.ts");
  assert.equal(fe.serviceCode, "  export function getDemoArea(code: string) {\n    return http.post('/open/demo', { code });\n  }");
  assert.equal(fe.serviceCode.includes("\r"), false);
  assert.equal(fe.typesFile, "src/api/demo.d.ts");
  assert.equal(fe.typesCode, "export interface DemoInfo {\n  demoCode: string;\n}");
  assert.equal(fe.notes, "调用于示例信息页");

  // 仅 serviceCode / 仅 typesCode 均合法
  const onlyService = validateAndNormalizeDocs(
    baseDoc([baseIface({ frontend: { serviceFile: "src/api/a.ts", serviceCode: "export const a = () => http.post('/open/a');" } })]),
  );
  assert.equal(onlyService.ok, true, errorText(onlyService));
  assert.equal(onlyService.warnings.length, 0, "只填 service 且无 typesFile 时不应告警");
  assert.equal(onlyService.normalized.interfaces[0].frontend.typesCode, "");
  assert.equal(onlyService.normalized.interfaces[0].frontend.serviceCode.includes("http.post"), true);

  const onlyTypes = validateAndNormalizeDocs(
    baseDoc([baseIface({ frontend: { typesFile: "src/api/b.d.ts", typesCode: "export interface B { ok: boolean }" } })]),
  );
  assert.equal(onlyTypes.ok, true, errorText(onlyTypes));
  assert.equal(onlyTypes.warnings.length, 0);
  assert.equal(onlyTypes.normalized.interfaces[0].frontend.serviceCode, "");
  assert.equal(onlyTypes.normalized.interfaces[0].frontend.typesCode, "export interface B { ok: boolean }");

  // frontend 缺省 / null → null
  assert.equal(validateAndNormalizeDocs(baseDoc([baseIface()])).normalized.interfaces[0].frontend, null);
  const nullFe = validateAndNormalizeDocs(baseDoc([baseIface({ frontend: null })]));
  assert.equal(nullFe.ok, true);
  assert.equal(nullFe.normalized.interfaces[0].frontend, null);

  // 文件字段与代码不匹配时的告警
  const fileWarnings = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          serviceFile: "src/api/a.ts",
          typesCode: "export interface OnlyTypes { ok: boolean }",
        },
      }),
    ]),
  );
  assert.equal(fileWarnings.ok, true, errorText(fileWarnings));
  assert.ok(
    fileWarnings.warnings.some((w) => w.path.includes("frontend.serviceFile") && w.message.includes("未提供 frontend.serviceCode")),
  );
  const typeFileWarning = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          typesFile: "src/api/types.d.ts",
          serviceCode: "export const call = () => http.get('/open/demo');",
        },
      }),
    ]),
  );
  assert.equal(typeFileWarning.ok, true);
  assert.ok(
    typeFileWarning.warnings.some((w) => w.path.includes("frontend.typesFile") && w.message.includes("未提供 frontend.typesCode")),
  );

  // 长度边界：恰好等于上限合法，超过 1 个字符报错
  const maxOk = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          repo: "r".repeat(MAX_FRONTEND_REPO_CHARS),
          serviceFile: "p".repeat(MAX_FRONTEND_FILE_CHARS),
          serviceCode: "c".repeat(MAX_FRONTEND_CODE_CHARS),
          typesFile: "t".repeat(MAX_FRONTEND_FILE_CHARS),
          typesCode: "d".repeat(MAX_FRONTEND_CODE_CHARS),
          notes: "n".repeat(MAX_FRONTEND_NOTES_CHARS),
        },
      }),
    ]),
  );
  assert.equal(maxOk.ok, true, errorText(maxOk));
  assert.equal(maxOk.warnings.length, 0);

  const tooLong = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          repo: "r".repeat(MAX_FRONTEND_REPO_CHARS + 1),
          serviceFile: "p".repeat(MAX_FRONTEND_FILE_CHARS + 1),
          serviceCode: "c".repeat(MAX_FRONTEND_CODE_CHARS + 1),
          typesFile: "t".repeat(MAX_FRONTEND_FILE_CHARS + 1),
          typesCode: "d".repeat(MAX_FRONTEND_CODE_CHARS + 1),
          notes: "n".repeat(MAX_FRONTEND_NOTES_CHARS + 1),
        },
      }),
    ]),
  );
  assert.equal(tooLong.ok, false);
  assert.ok(hasError(tooLong, "frontend.repo", "不能超过 100"));
  assert.ok(hasError(tooLong, "frontend.serviceFile", "不能超过 500"));
  assert.ok(hasError(tooLong, "frontend.serviceCode", "不能超过 20000"));
  assert.ok(hasError(tooLong, "frontend.typesFile", "不能超过 500"));
  assert.ok(hasError(tooLong, "frontend.typesCode", "不能超过 20000"));
  assert.ok(hasError(tooLong, "frontend.notes", "不能超过 5000"));

  // 非法结构、未知字段、类型错误、空内容
  for (const bad of ["string", 123, [], true]) {
    const r = validateAndNormalizeDocs(baseDoc([baseIface({ frontend: bad })]));
    assert.equal(r.ok, false);
    assert.ok(hasError(r, "interfaces[0].frontend", "frontend 必须是对象"));
  }
  const emptyObj = validateAndNormalizeDocs(baseDoc([baseIface({ frontend: {} })]));
  assert.equal(emptyObj.ok, false);
  assert.ok(hasError(emptyObj, "interfaces[0].frontend", "至少需要提供 serviceCode"));
  const onlyRepo = validateAndNormalizeDocs(baseDoc([baseIface({ frontend: { repo: "mock-app", notes: "只有说明" } })]));
  assert.ok(hasError(onlyRepo, "interfaces[0].frontend", "至少需要提供 serviceCode"));
  const nulls = validateAndNormalizeDocs(baseDoc([baseIface({ frontend: { serviceCode: null, typesCode: null } })]));
  assert.ok(hasError(nulls, "interfaces[0].frontend", "至少需要提供 serviceCode"));

  const badTypes = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          repo: 12,
          serviceFile: ["a.ts"],
          serviceCode: 123,
          typesFile: {},
          typesCode: true,
          notes: 5,
        },
      }),
    ]),
  );
  assert.equal(badTypes.ok, false);
  for (const key of ["repo", "serviceFile", "serviceCode", "typesFile", "typesCode", "notes"]) {
    assert.ok(hasError(badTypes, `frontend.${key}`, "必须是字符串"), `frontend.${key} 应报类型错误`);
  }
  const emptyStrings = validateAndNormalizeDocs(
    baseDoc([baseIface({ frontend: { serviceCode: "   \n ", typesCode: "\r\n", notes: "  " } })]),
  );
  assert.equal(emptyStrings.ok, false);
  assert.ok(hasError(emptyStrings, "frontend.serviceCode", "内容为空"));
  assert.ok(hasError(emptyStrings, "frontend.typesCode", "内容为空"));
  assert.ok(hasError(emptyStrings, "frontend.notes", "内容为空"));

  const unknown = validateAndNormalizeDocs(
    baseDoc([baseIface({ frontend: { serviceCode: "export const ok = 1;", foo: "bar" } })]),
  );
  assert.equal(unknown.ok, false);
  assert.ok(hasError(unknown, "frontend.foo", '未知字段 "foo"'));

  // 代码片段可包含反引号与中文注释
  const tricky = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        frontend: {
          serviceCode: "const tpl = ```` ```ts\\nconst a = 1; ``` ````; // 中文注释",
          typesCode: "export type Id = `id-${string}`; // 中文类型",
        },
      }),
    ]),
  );
  assert.equal(tricky.ok, true, errorText(tricky));
});

test("校验：Java 类型别名、枚举描述、字典引用、嵌套 children/items 与数组简写", () => {
  const doc = baseDoc(
    [
      baseIface({
        title: "类型映射",
        path: "/open/types",
        request: {
          body: {
            contentType: "application/json",
            fields: [
              { name: "id", type: "Long", required: true, description: "主键" },
              { name: "amount", type: "BigDecimal", description: "金额" },
              { name: "enabled", type: "Boolean", default: true },
              { name: "createTime", type: "LocalDateTime", example: "2026-01-01T10:00:00" },
              { name: "birthday", type: "Date", format: "date" },
              { name: "tags", type: "List<String>", items: "string" },
              { name: "ext", type: "Map<String,Object>" },
              {
                name: "houses",
                type: "array",
                items: {
                  type: "object",
                  children: [
                    { name: "houseCode", type: "String", required: true },
                    { name: "status", type: "string", enum: ["1", "2"], enumDescriptions: { "1": "正常", "2": "停用" } },
                  ],
                },
              },
              { name: "dictField", type: "string", dictionary: "houseType" },
            ],
          },
        },
        response: {
          wrapper: "none",
          data: [
            { name: "foo", type: "string" },
            { name: "bar", type: "integer", required: true },
          ],
        },
      }),
    ],
    {
      dictionaries: [
        {
          name: "houseType",
          description: "房屋类型",
          items: [
            { value: "1", label: "住宅" },
            { value: "2", label: "商铺" },
          ],
        },
      ],
    },
  );
  const result = validateAndNormalizeDocs(doc);
  assert.equal(result.ok, true, errorText(result));
  const iface = result.normalized.interfaces[0];
  const fields = iface.request.body.fields;
  const byName = new Map(fields.map((f) => [f.name, f]));
  assert.equal(byName.get("id").type, "integer");
  assert.equal(byName.get("amount").type, "number");
  assert.equal(byName.get("enabled").type, "boolean");
  assert.equal(byName.get("enabled").default, true);
  assert.equal(byName.get("createTime").type, "string");
  assert.equal(byName.get("createTime").format, "date-time");
  assert.equal(byName.get("birthday").type, "string");
  assert.equal(byName.get("birthday").format, "date");
  assert.equal(byName.get("tags").type, "array");
  assert.equal(byName.get("tags").items.type, "string");
  assert.equal(byName.get("ext").type, "object");
  const houses = byName.get("houses");
  assert.equal(houses.type, "array");
  assert.equal(houses.items.type, "object");
  assert.equal(houses.items.children[0].name, "houseCode");
  assert.equal(houses.items.children[0].required, true);
  const status = houses.items.children[1];
  assert.deepEqual(status.enum, ["1", "2"]);
  assert.deepEqual(status.enumDescriptions, ["正常", "停用"]);
  const dict = byName.get("dictField");
  assert.deepEqual(dict.enum, ["1", "2"]);
  assert.deepEqual(dict.enumDescriptions, ["住宅", "商铺"]);
  // response.data 数组简写 → object 节点
  assert.equal(iface.response.wrapper, "none");
  assert.equal(iface.response.data.type, "object");
  assert.deepEqual(iface.response.data.children.map((c) => c.name), ["foo", "bar"]);
});

test("校验：合法表单/多部件上传、路径参数自动补齐、状态与 deprecated 规范化", () => {
  const doc = baseDoc([
    baseIface({
      title: "路径参数自动补",
      method: "get",
      path: "/open/items/:itemId/detail",
      request: { query: [{ name: "withDetail", type: "boolean", default: true }] },
      response: { wrapper: "ps", data: { type: "object", children: [{ name: "id", type: "string" }] } },
    }),
    baseIface({
      title: "表单上传",
      path: "/open/upload",
      request: {
        headers: [{ name: "API_ACCESS_TOKEN", type: "string", required: true, example: "demo-token" }],
        body: {
          contentType: "multipart",
          required: true,
          fields: [
            { name: "file", type: "MultipartFile", required: true },
            { name: "bizType", type: "string", required: true, enum: ["a", "b"] },
          ],
        },
      },
    }),
    baseIface({
      title: "表单提交",
      path: "/open/form",
      deprecated: true,
      status: "released",
      request: {
        body: {
          contentType: "form",
          fields: [{ name: "name", type: "string", required: true }],
        },
      },
    }),
  ]);
  const result = validateAndNormalizeDocs(doc);
  assert.equal(result.ok, true, errorText(result));
  const first = result.normalized.interfaces[0];
  assert.equal(first.path, "/open/items/{itemId}/detail");
  assert.equal(first.request.pathParams.length, 1);
  assert.equal(first.request.pathParams[0].name, "itemId");
  assert.equal(first.request.pathParams[0].type, "string");
  assert.equal(first.request.pathParams[0].required, true);
  assert.ok(result.warnings.some((w) => w.message.includes('路径参数 "itemId" 未在 request.pathParams 中定义')));

  const upload = result.normalized.interfaces[1];
  assert.equal(upload.request.body.contentType, "multipart/form-data");
  assert.equal(upload.request.body.fields[0].type, "file");
  assert.equal(upload.request.headers[0].name, "API_ACCESS_TOKEN");
  assert.equal(upload.request.headers[0].required, true);

  const form = result.normalized.interfaces[2];
  assert.equal(form.request.body.contentType, "application/x-www-form-urlencoded");
  assert.equal(form.status, "deprecated");
  assert.equal(form.deprecated, true);
  assert.ok(result.warnings.some((w) => w.message.includes("deprecated=true 与 status 冲突")));
});

test("校验：defaults.headers 合并与同名覆盖、空 request.body / 缺失 response 的警告", () => {
  const doc = baseDoc(
    [
      {
        title: "默认头",
        method: "POST",
        path: "/access/demo",
        request: {
          headers: [{ name: "api_system_code", type: "string", required: true, example: "PS" }],
        },
      },
    ],
    {
      defaults: {
        responseWrapper: "ps",
        headers: [
          { name: "API_ACCESS_TOKEN", type: "string", required: true, example: "demo-token" },
          { name: "API_SYSTEM_CODE", type: "string", required: false, example: "default" },
        ],
      },
    },
  );
  // 该用例故意不写 response 看警告；同时 defaults.headers 的 required 被规范化 false
  const result = validateAndNormalizeDocs(doc);
  assert.equal(result.ok, true, errorText(result));
  const iface = result.normalized.interfaces[0];
  const names = iface.request.headers.map((h) => h.name);
  assert.deepEqual(names, ["API_ACCESS_TOKEN", "api_system_code"]);
  assert.equal(iface.request.headers[0].required, false, "defaults.headers 的 required 统一按 false");
  assert.equal(iface.request.headers[1].required, true);
  assert.ok(result.warnings.some((w) => w.message.includes("未提供 response 描述")));

  const emptyBody = validateAndNormalizeDocs(
    baseIface({ request: { body: {} }, response: { example: { code: 200 } } }),
  );
  assert.equal(emptyBody.ok, true, errorText(emptyBody));
  assert.equal(emptyBody.normalized.interfaces[0].request.body.contentType, "");
  assert.ok(emptyBody.warnings.some((w) => w.message.includes("request.body 未描述任何内容")));
});

// ---------- 非法文档 ----------
test("校验失败：输入形态与 JSON 非法", () => {
  assert.equal(validateAndNormalizeDocs("").ok, false);
  assert.equal(validateAndNormalizeDocs("{bad json").ok, false);
  assert.ok(validateAndNormalizeDocs("{bad json").errors[0].message.includes("不是合法 JSON"));
  assert.equal(validateAndNormalizeDocs(null).ok, false);
  assert.equal(validateAndNormalizeDocs(123).ok, false);
  assert.equal(validateAndNormalizeDocs({}).ok, false);
  assert.ok(validateAndNormalizeDocs({ foo: 1 }).errors[0].message.includes("无法识别文档结构"));
  const emptyArr = validateAndNormalizeDocs([]);
  assert.equal(emptyArr.ok, false);
  assert.ok(hasError(emptyArr, "", "接口数组不能为空"));
  const emptyDoc = validateAndNormalizeDocs({ docVersion: "1.0", interfaces: [] });
  assert.equal(emptyDoc.ok, false);
  assert.ok(hasError(emptyDoc, "interfaces", "至少需要一个接口"));
  const badVersion = validateAndNormalizeDocs({ docVersion: "9.9", interfaces: [baseIface()] });
  assert.equal(badVersion.ok, false);
  assert.ok(hasError(badVersion, "docVersion", "不支持的文档格式版本"));
  const tooLarge = validateAndNormalizeDocs("x".repeat(2 * 1024 * 1024 + 10));
  assert.equal(tooLarge.ok, false);
  assert.ok(tooLarge.errors[0].message.includes("文档内容过大"));
});

test("校验失败：必填字段、method/path 规则与未知字段", () => {
  const missingTitle = validateAndNormalizeDocs(baseDoc([baseIface({ title: "" })]));
  assert.equal(missingTitle.ok, false);
  assert.ok(hasError(missingTitle, "interfaces[0].title", "title 必填"));

  const missingMethod = validateAndNormalizeDocs(baseDoc([baseIface({ method: "" })]));
  assert.equal(missingMethod.ok, false);
  assert.ok(hasError(missingMethod, "interfaces[0].method", "method 必填"));

  const badMethod = validateAndNormalizeDocs(baseDoc([baseIface({ method: "FETCH" })]));
  assert.equal(badMethod.ok, false);
  assert.ok(hasError(badMethod, "interfaces[0].method", "仅支持"));

  const badPath = validateAndNormalizeDocs(baseDoc([baseIface({ path: "open/no-slash" })]));
  assert.ok(hasError(badPath, "interfaces[0].path", "必须以 / 开头"));

  const queryInPath = validateAndNormalizeDocs(baseDoc([baseIface({ path: "/open/a?x=1" })]));
  assert.ok(hasError(queryInPath, "interfaces[0].path", "不能包含查询串"));

  const chinesePath = validateAndNormalizeDocs(baseDoc([baseIface({ path: "/open/中文" })]));
  assert.ok(hasError(chinesePath, "interfaces[0].path", "仅允许"));

  const brokenBrace = validateAndNormalizeDocs(baseDoc([baseIface({ path: "/open/{id" })]));
  assert.ok(hasError(brokenBrace, "interfaces[0].path", "花括号"));

  const badParamName = validateAndNormalizeDocs(baseDoc([baseIface({ path: "/open/{1id}" })]));
  assert.ok(hasError(badParamName, "interfaces[0].path", "名称不合法"));

  const dupParam = validateAndNormalizeDocs(baseDoc([baseIface({ path: "/open/{id}/x/{id}" })]));
  assert.ok(hasError(dupParam, "interfaces[0].path", "重复出现"));

  const unknownIfaceKey = validateAndNormalizeDocs(baseDoc([baseIface({ mehtod: "GET" })]));
  assert.equal(unknownIfaceKey.ok, false);
  assert.ok(hasError(unknownIfaceKey, "interfaces[0].mehtod", '未知字段 "mehtod"'));

  const unknownTopKey = validateAndNormalizeDocs(baseDoc([baseIface()], { extra: true }));
  assert.ok(hasError(unknownTopKey, "extra", "未知字段"));

  const unknownResponseKey = validateAndNormalizeDocs(
    baseDoc([baseIface({ response: { wrapper: "ps", unknownKey: 1 } })]),
  );
  assert.ok(hasError(unknownResponseKey, "response.unknownKey", "未知字段"));

  const longTitle = validateAndNormalizeDocs(baseDoc([baseIface({ title: "长".repeat(201) })]));
  assert.ok(hasError(longTitle, "interfaces[0].title", "不能超过 200"));

  const longPath = validateAndNormalizeDocs(baseDoc([baseIface({ path: `/${"a".repeat(300)}` })]));
  assert.ok(hasError(longPath, "interfaces[0].path", "不能超过 300"));
});

test("校验失败：重复接口、重复 operationId、分类/字典定义错误", () => {
  const dup = validateAndNormalizeDocs(
    baseDoc([
      baseIface({ title: "A", path: "/open/items/:id" }),
      baseIface({ title: "B", path: "/open/items/{id}" }),
    ]),
  );
  assert.equal(dup.ok, false);
  assert.ok(hasError(dup, "interfaces[1]", "接口重复"));

  const dupOp = validateAndNormalizeDocs(
    baseDoc([
      baseIface({ title: "A", path: "/open/a", operationId: "sameOp" }),
      baseIface({ title: "B", path: "/open/b", operationId: "sameOp" }),
    ]),
  );
  assert.ok(hasError(dupOp, "interfaces[1].operationId", "重复"));

  const dupCat = validateAndNormalizeDocs(
    baseDoc([baseIface()], {
      categories: [
        { name: "分类A" },
        { name: "分类A" },
      ],
    }),
  );
  assert.ok(hasError(dupCat, "categories[1].name", "重复"));

  const badDict = validateAndNormalizeDocs(
    baseDoc([baseIface()], {
      dictionaries: [
        { name: "d1", items: [{ value: "1", label: "一" }, { value: "1", label: "重复" }] },
        { name: "d2", items: [] },
      ],
    }),
  );
  assert.equal(badDict.ok, false);
  assert.ok(hasError(badDict, "dictionaries[0].items[1].value", "重复"));
  assert.ok(hasError(badDict, "dictionaries[1].items", "非空数组"));

  const missingDict = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: { query: [{ name: "t", type: "string", dictionary: "nope" }] },
      }),
    ]),
  );
  assert.equal(missingDict.ok, false);
  assert.ok(hasError(missingDict, "dictionary", '字典 "nope" 未在文档顶层'));

  const dictAndEnum = validateAndNormalizeDocs(
    baseDoc(
      [
        baseIface({
          request: { query: [{ name: "t", type: "string", enum: ["1"], dictionary: "d1" }] },
        }),
      ],
      { dictionaries: [{ name: "d1", items: [{ value: "1" }] }] },
    ),
  );
  assert.ok(hasError(dictAndEnum, "dictionary", "不能同时提供 enum 与 dictionary"));
});

test("校验失败：参数位置约束、pathParams 不一致、响应包装规则", () => {
  const pathParamRequiredFalse = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        path: "/open/items/{id}",
        request: { pathParams: [{ name: "id", type: "string", required: false }] },
      }),
    ]),
  );
  assert.equal(pathParamRequiredFalse.ok, false);
  assert.ok(hasError(pathParamRequiredFalse, "request.pathParams[0].required", "路径参数必须是必填"));

  const extraPathParam = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        path: "/open/items",
        request: { pathParams: [{ name: "id", type: "string" }] },
      }),
    ]),
  );
  assert.ok(hasError(extraPathParam, "request.pathParams", '不存在 {id}'));

  const queryNested = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          query: [
            {
              name: "filter",
              type: "object",
              children: [{ name: "a", type: "string" }],
            },
          ],
        },
      }),
    ]),
  );
  assert.equal(queryNested.ok, false);
  assert.ok(hasError(queryNested, "request.query[0].type", "此处不支持类型 object"));

  const badQueryName = validateAndNormalizeDocs(
    baseDoc([baseIface({ request: { query: [{ name: "bad name", type: "string" }] } })]),
  );
  assert.ok(hasError(badQueryName, "request.query[0].name", "不合法"));

  const arrayNoItems = validateAndNormalizeDocs(
    baseDoc([baseIface({ request: { query: [{ name: "ids", type: "array" }] } })]),
  );
  assert.ok(hasError(arrayNoItems, "request.query[0].items", "必须提供 items"));

  const urlencodedFile = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: {
            contentType: "application/x-www-form-urlencoded",
            fields: [{ name: "file", type: "file" }],
          },
        },
      }),
    ]),
  );
  assert.equal(urlencodedFile.ok, false);
  assert.ok(hasError(urlencodedFile, "request.body.fields[0].type", "不支持类型 file"));

  const jsonFile = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: { contentType: "application/json", fields: [{ name: "file", type: "file" }] },
        },
      }),
    ]),
  );
  assert.ok(hasError(jsonFile, "request.body.fields[0].type", "不支持类型 file"));

  const formNested = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: {
            contentType: "form",
            fields: [
              {
                name: "obj",
                type: "object",
                children: [{ name: "a", type: "string" }],
              },
            ],
          },
        },
      }),
    ]),
  );
  assert.equal(formNested.ok, false);
  assert.ok(hasError(formNested, "request.body.fields[0].type", "此处不支持类型 object"));

  const bothBody = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: {
            contentType: "application/json",
            fields: [{ name: "a", type: "string" }],
            jsonSchema: { type: "object" },
          },
        },
      }),
    ]),
  );
  assert.ok(hasError(bothBody, "request.body.jsonSchema", "不能同时提供 fields 与 jsonSchema"));

  const textFields = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: { contentType: "text/plain", fields: [{ name: "a", type: "string" }] },
        },
      }),
    ]),
  );
  assert.ok(hasError(textFields, "request.body.fields", "不支持 fields"));

  const badWrapper = validateAndNormalizeDocs(
    baseDoc([baseIface({ response: { wrapper: "envelope" } })]),
  );
  assert.ok(hasError(badWrapper, "response.wrapper", "仅支持"));

  const psWithFields = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        response: { wrapper: "ps", fields: [{ name: "a", type: "string" }] },
      }),
    ]),
  );
  assert.ok(hasError(psWithFields, "response.fields", "请使用 response.data"));

  const noneWithIsPage = validateAndNormalizeDocs(
    baseDoc([baseIface({ response: { wrapper: "none", isPage: true } })]),
  );
  assert.ok(hasError(noneWithIsPage, "response.isPage", "wrapper 为 none"));

  const customNoFields = validateAndNormalizeDocs(
    baseDoc([baseIface({ response: { wrapper: "custom" } })]),
  );
  assert.ok(hasError(customNoFields, "response.fields", "必须提供 response.fields"));

  const badStatus = validateAndNormalizeDocs(baseDoc([baseIface({ status: "online" })]));
  assert.ok(hasError(badStatus, "interfaces[0].status", "仅支持"));

  const badSuccessCode = validateAndNormalizeDocs(
    baseDoc([baseIface({ response: { wrapper: "ps", successCode: 999 } })]),
  );
  assert.ok(hasError(badSuccessCode, "response.successCode", "100~599"));

  const badErrorItem = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        response: { wrapper: "ps", errors: [{ code: "", message: "" }] },
      }),
    ]),
  );
  assert.ok(hasError(badErrorItem, "response.errors[0].code", "必填"));
  assert.ok(hasError(badErrorItem, "response.errors[0].message", "必填"));
});

test("校验失败：类型不匹配、枚举、嵌套深度与接口数量上限", () => {
  const badDefault = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          query: [{ name: "page", type: "integer", default: "abc" }],
        },
      }),
    ]),
  );
  assert.ok(hasError(badDefault, "default", "不匹配"));

  const badExample = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          body: {
            contentType: "application/json",
            fields: [{ name: "count", type: "integer", example: 1.5 }],
          },
        },
      }),
    ]),
  );
  assert.ok(hasError(badExample, "example", "不匹配"));

  const badEnum = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          query: [{ name: "type", type: "integer", enum: [1, "x"] }],
        },
      }),
    ]),
  );
  assert.ok(hasError(badEnum, "enum[1]", "不匹配"));

  const badEnumDescLen = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: {
          query: [{ name: "type", type: "string", enum: ["a", "b"], enumDescriptions: ["仅一个"] }],
        },
      }),
    ]),
  );
  assert.ok(hasError(badEnumDescLen, "enumDescriptions", "长度"));

  // 12 层嵌套超过上限 10
  let node = { name: "leaf", type: "string" };
  for (let i = 0; i < 12; i += 1) {
    node = { name: `level${i}`, type: "object", children: [node] };
  }
  const tooDeep = validateAndNormalizeDocs(
    baseDoc([
      baseIface({
        request: { body: { contentType: "application/json", fields: [node] } },
      }),
    ]),
  );
  assert.equal(tooDeep.ok, false);
  assert.ok(hasError(tooDeep, "", "嵌套层级超过上限"));

  const many = Array.from({ length: 501 }, (_, i) =>
    baseIface({ title: `接口${i}`, path: `/open/many/${i}` }),
  );
  const tooMany = validateAndNormalizeDocs(many);
  assert.equal(tooMany.ok, false);
  assert.ok(hasError(tooMany, "interfaces", "超过上限 500"));
});

test("工具函数：normalizePath / normalizeMethod 边界", () => {
  assert.equal(normalizePath("/a/:id/b").path, "/a/{id}/b");
  assert.equal(normalizePath("/a/{id}").path, "/a/{id}");
  assert.ok(normalizePath("/a/:id/:x").path === "/a/{id}/{x}");
  assert.ok(normalizePath("/").path === "/");
  assert.equal(normalizePath("/a b").error.includes("空白"), true);
  assert.equal(normalizePath("/a#b").error.includes("hash"), true);
  assert.equal(normalizePath("/a/b.json").path, "/a/b.json");
  assert.equal(normalizeMethod("post"), "POST");
  assert.equal(normalizeMethod("DELETE"), "DELETE");
  assert.equal(normalizeMethod("TRACE"), null);
  assert.deepEqual(HTTP_METHODS, ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]);
});
