import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BODY_CONTENT_TYPES,
  DOC_STATUSES,
  FIELD_TYPES,
  FRONTEND_KEYS,
  HTTP_METHODS,
  MAX_FRONTEND_CODE_CHARS,
  MAX_FRONTEND_FILE_CHARS,
  MAX_FRONTEND_NOTES_CHARS,
  MAX_FRONTEND_REPO_CHARS,
  RESPONSE_WRAPPERS,
} from "../src/validate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "schema", "ps-api-doc.schema.json"), "utf8"));
const EXAMPLE_FULL = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.example.json"), "utf8"));
const EXAMPLE_MIN = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "ps-api-doc.minimal.json"), "utf8"));

function collectRefs(node, refs = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
  } else if (node && typeof node === "object") {
    if (typeof node.$ref === "string") refs.push(node.$ref);
    for (const value of Object.values(node)) collectRefs(value, refs);
  }
  return refs;
}

function exampleFrontendPresent() {
  const iface = EXAMPLE_FULL.interfaces[0];
  if (!iface.frontend) return false;
  const props = new Set(Object.keys(SCHEMA.$defs.Frontend.properties));
  for (const key of Object.keys(iface.frontend)) {
    if (!props.has(key) && !key.startsWith("x-")) return false;
  }
  return Boolean(iface.frontend.serviceCode && iface.frontend.typesCode);
}

test("schema：ps-api-doc.schema.json 是合法的 draft 2020-12 JSON Schema，$ref 均可解析且与校验器常量一致", () => {
  assert.equal(SCHEMA.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(typeof SCHEMA.title, "string");
  assert.ok(Array.isArray(SCHEMA.oneOf) && SCHEMA.oneOf.length === 4);
  // 所有 $ref 指向的 $defs 都必须存在
  const refs = collectRefs(SCHEMA);
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.match(ref, /^#\/\$defs\//, `不支持的 $ref：${ref}`);
    const name = ref.slice("#/$defs/".length);
    assert.ok(SCHEMA.$defs[name], `$ref 指向不存在的定义：${ref}`);
  }
  // 与手写校验器常量保持一致
  assert.deepEqual([...SCHEMA.$defs.Status.enum], DOC_STATUSES);
  assert.deepEqual([...SCHEMA.$defs.ResponseWrapper.enum], RESPONSE_WRAPPERS);
  assert.deepEqual([...SCHEMA.$defs.Interface.properties.method.enum], HTTP_METHODS);
  assert.deepEqual([...SCHEMA.$defs.Body.properties.contentType.enum], BODY_CONTENT_TYPES);
  assert.match(SCHEMA.$defs.Field.description, new RegExp(FIELD_TYPES.join("/")));
  // 文档/接口的关键字段均在 schema 中声明
  for (const key of ["docVersion", "project", "defaults", "categories", "dictionaries", "interfaces"]) {
    assert.ok(key in SCHEMA.$defs.Document.properties, `Document 缺少 ${key}`);
  }
  for (const key of ["title", "method", "path", "category", "status", "tags", "author", "request", "response", "frontend"]) {
    assert.ok(key in SCHEMA.$defs.Interface.properties, `Interface 缺少 ${key}`);
  }
  // frontend 定义与校验器常量一致
  const frontendDef = SCHEMA.$defs.Frontend;
  assert.ok(frontendDef, "schema 缺少 Frontend 定义");
  assert.deepEqual(Object.keys(frontendDef.properties).sort(), [...FRONTEND_KEYS].sort());
  assert.deepEqual(SCHEMA.$defs.Interface.properties.frontend, { $ref: "#/$defs/Frontend" });
  assert.equal(frontendDef.properties.repo.maxLength, MAX_FRONTEND_REPO_CHARS);
  assert.equal(frontendDef.properties.serviceFile.maxLength, MAX_FRONTEND_FILE_CHARS);
  assert.equal(frontendDef.properties.serviceCode.maxLength, MAX_FRONTEND_CODE_CHARS);
  assert.equal(frontendDef.properties.typesFile.maxLength, MAX_FRONTEND_FILE_CHARS);
  assert.equal(frontendDef.properties.typesCode.maxLength, MAX_FRONTEND_CODE_CHARS);
  assert.equal(frontendDef.properties.notes.maxLength, MAX_FRONTEND_NOTES_CHARS);
  assert.equal(frontendDef.additionalProperties, false);
  assert.deepEqual(frontendDef.anyOf, [{ required: ["serviceCode"] }, { required: ["typesCode"] }]);
  assert.ok(exampleFrontendPresent());
  // additionalProperties=false 的节点都声明了 x- 扩展模式
  for (const def of [
    SCHEMA.$defs.Document,
    SCHEMA.$defs.Interface,
    SCHEMA.$defs.Request,
    SCHEMA.$defs.Body,
    SCHEMA.$defs.Response,
    SCHEMA.$defs.Field,
    SCHEMA.$defs.SchemaNode,
  ]) {
    assert.equal(def.additionalProperties, false);
    assert.ok(def.patternProperties && def.patternProperties["^x-"], "应允许 x- 扩展字段");
  }
});

test("schema：示例文档的顶层与接口字段均被 schema 允许（结构一致性检查）", () => {
  const interfaceProps = new Set(Object.keys(SCHEMA.$defs.Interface.properties));
  const allowedExtension = (key) => key.startsWith("x-");
  for (const doc of [EXAMPLE_FULL, EXAMPLE_MIN]) {
    assert.ok(Array.isArray(doc.interfaces));
    for (const iface of doc.interfaces) {
      for (const key of Object.keys(iface)) {
        assert.ok(interfaceProps.has(key) || allowedExtension(key), `示例接口含 schema 未声明的字段：${key}`);
      }
      assert.match(iface.path, new RegExp(SCHEMA.$defs.Interface.properties.path.pattern));
      assert.ok(SCHEMA.$defs.Interface.properties.method.enum.includes(iface.method));
    }
  }
  // 示例中第一个接口带 frontend（同时含 TS 服务函数与类型定义），其余示例接口无 frontend
  const fe = EXAMPLE_FULL.interfaces[0].frontend;
  assert.equal(typeof fe.serviceCode, "string");
  assert.equal(typeof fe.typesCode, "string");
  assert.equal(typeof fe.repo, "string");
  assert.equal(EXAMPLE_FULL.interfaces[1].frontend, undefined);
  assert.equal(EXAMPLE_MIN.interfaces[0].frontend, undefined);
});
