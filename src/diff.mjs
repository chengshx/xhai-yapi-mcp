// 对比示例平台文档与 YApi 已有接口：生成 create / update / unchanged 及变更摘要
import { buildYApiPayload, splitFrontendSection, yapiKey } from "./convert.mjs";
import { renderMarkdownToHtml } from "./markdown-html.mjs";

export function normalizeStoredPath(p) {
  return String(p || "").replace(/\/(?::([A-Za-z_][A-Za-z0-9_]*))(?=\/|$)/g, "/{$1}");
}

export function diffKey(method, path) {
  return yapiKey(method, normalizeStoredPath(path));
}

function normalizeText(value) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim();
}

function str(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function requiredFlag(value) {
  if (value === undefined || value === null || value === "") return "1";
  if (value === true || value === "1" || value === 1 || value === "true") return "1";
  return "0";
}

function normalizeHeadersForCompare(list, { ignoreContentType = false } = {}) {
  const result = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== "object") continue;
    const name = str(item.name);
    if (ignoreContentType && name.toLowerCase() === "content-type") continue;
    result.push({
      name,
      value: str(item.value),
      example: str(item.example),
      desc: normalizeText(item.desc),
      required: requiredFlag(item.required),
    });
  }
  return result;
}

function normalizeQueryForCompare(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      name: str(item.name),
      value: str(item.value),
      example: str(item.example),
      desc: normalizeText(item.desc),
      required: requiredFlag(item.required),
    }));
}

function normalizeParamsForCompare(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      name: str(item.name),
      example: str(item.example),
      desc: normalizeText(item.desc),
    }));
}

function normalizeFormForCompare(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      name: str(item.name),
      type: str(item.type || "text"),
      example: str(item.example),
      desc: normalizeText(item.desc),
      required: requiredFlag(item.required),
    }));
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function compareJsonText(a, b) {
  const textA = normalizeText(a);
  const textB = normalizeText(b);
  if (textA === textB) return true;
  try {
    const aObj = JSON.parse(textA);
    const bObj = JSON.parse(textB);
    return JSON.stringify(canonicalize(aObj)) === JSON.stringify(canonicalize(bObj));
  } catch {
    return false;
  }
}

function yapiTruthy(value) {
  if (value === true || value === 1) return true;
  if (typeof value === "string") return value === "true" || value === "1";
  return false;
}

function sameList(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// 移植自 YApi 1.12 common/mergeJsonSchema.js（dataSync=good 时 YApi 服务端对 res_body 的合并逻辑）
function isPlainObjectStrict(obj) {
  return obj ? typeof obj === "object" && Object.getPrototypeOf(obj) === Object.prototype : false;
}

function mergeProperties(sourceProperties, mergeProperties) {
  if (!isPlainObjectStrict(mergeProperties)) return mergeProperties;
  if (!isPlainObjectStrict(sourceProperties)) return mergeProperties;
  for (const key of Object.keys(mergeProperties)) {
    mergeProperties[key] = mergeSchemaNode(sourceProperties[key], mergeProperties[key]);
  }
  return mergeProperties;
}

function mergeSchemaNode(source, merge) {
  if (!isPlainObjectStrict(source)) return merge;
  if (!isPlainObjectStrict(merge)) return merge;
  const result = {};
  Object.assign(result, source, merge);
  if (merge.type === "object") {
    result.properties = mergeProperties(source.properties, merge.properties);
  } else if (merge.type === "array") {
    result.items = mergeSchemaNode(source.items, merge.items);
  }
  return result;
}

export function mergeJsonSchema(sourceJsonSchema, newJsonSchema) {
  return mergeSchemaNode(sourceJsonSchema, newJsonSchema);
}

// dataSync=good 时，YApi 应用后 res_body 会变为 mergeJsonSchema(旧, 新)；
// 若合并结果与旧值一致，则本次同步不会产生实际变化（保证重复同步幂等）。
function mergedSchemaEqualsOld(oldText, newText) {
  try {
    const oldObj = JSON.parse(oldText);
    const newObj = JSON.parse(newText);
    const merged = mergeJsonSchema(oldObj, newObj);
    return JSON.stringify(canonicalize(merged)) === JSON.stringify(canonicalize(oldObj));
  } catch {
    return compareJsonText(oldText, newText);
  }
}

function summarizeTitleChange(before, after) {
  const left = String(before ?? "").slice(0, 40);
  const right = String(after ?? "").slice(0, 40);
  return `标题变更：「${left}」→「${right}」`;
}

// 汇总一份接口的实际差异；返回 changes（中文摘要数组）
export function compareInterface({
  iface,
  existing,
  payload,
  existingCategoryName,
  categoryName,
  mergeMode = "good",
}) {
  const changes = [];
  const detail = existing || {};

  if (normalizeText(detail.title) !== normalizeText(payload.title)) {
    changes.push(summarizeTitleChange(detail.title, payload.title));
  }
  if (normalizeText(detail.markdown) !== normalizeText(payload.markdown)) {
    // 区分「前端 TS 调用片段」与其余 markdown 内容的变更，便于审核时确认改动来源
    const oldParts = splitFrontendSection(detail.markdown);
    const newParts = splitFrontendSection(payload.markdown);
    const frontendChanged = normalizeText(oldParts.frontend) !== normalizeText(newParts.frontend);
    const restChanged = normalizeText(oldParts.rest) !== normalizeText(newParts.rest);
    if (frontendChanged) {
      if (!oldParts.frontend && newParts.frontend) {
        changes.push("前端 TS 片段变更（新增）");
      } else if (oldParts.frontend && !newParts.frontend) {
        changes.push("前端 TS 片段变更（移除）");
      } else {
        changes.push("前端 TS 片段变更");
      }
    }
    if (restChanged || !frontendChanged) {
      changes.push("详细描述 / 响应与示例文档（markdown）变更");
    }
  }
  // desc 是 markdown 的派生 HTML（YApi 预览页「备注」）：以 markdown 为准，旧 desc 已正确派生时不额外报变更；
  // 仅当旧接口 desc 与其旧 markdown 的 HTML 渲染不一致（如历史版本 desc=summary 纯文本、手工改动）时提示修正。
  const expectedOldDesc = normalizeText(renderMarkdownToHtml(detail.markdown ?? ""));
  if (normalizeText(detail.desc ?? "") !== expectedOldDesc) {
    changes.push("备注 HTML（desc）修正（与 markdown 不一致）");
  }
  if (normalizeText(detail.status || "undone") !== normalizeText(payload.status)) {
    changes.push(`接口状态变更：${detail.status || "undone"} → ${payload.status}`);
  }
  if (existingCategoryName && existingCategoryName !== categoryName) {
    changes.push(`所属分类变更：「${existingCategoryName}」→「${categoryName}」`);
  }
  const oldTags = Array.isArray(detail.tag) ? [...detail.tag].map(str).sort() : [];
  const newTags = Array.isArray(payload.tag) ? [...payload.tag].map(str).sort() : [];
  if (!sameList(oldTags, newTags)) {
    changes.push(`标签变更：[${oldTags.join(", ")}] → [${newTags.join(", ")}]`);
  }

  // 请求头：YApi 对 form/json 会自动补充 Content-Type，比较时忽略自动补充项
  const targetHasContentType = (payload.req_headers || []).some(
    (h) => String(h.name).toLowerCase() === "content-type",
  );
  const autoContentTypeIgnored = !targetHasContentType && ["form", "json"].includes(payload.req_body_type);
  const oldHeaders = normalizeHeadersForCompare(detail.req_headers, {
    ignoreContentType: autoContentTypeIgnored,
  });
  const newHeaders = normalizeHeadersForCompare(payload.req_headers);
  if (!sameList(oldHeaders, newHeaders)) changes.push("请求头变更");

  if (
    !sameList(
      normalizeQueryForCompare(detail.req_query),
      normalizeQueryForCompare(payload.req_query),
    )
  ) {
    changes.push("Query 参数变更");
  }
  if (
    !sameList(
      normalizeParamsForCompare(detail.req_params),
      normalizeParamsForCompare(payload.req_params),
    )
  ) {
    changes.push("路径参数变更");
  }

  // 请求体：仅比较本次 payload 实际会发送的字段（未定义请求体时不覆盖 YApi 已有请求体）
  const targetBodyType = payload.req_body_type || "";
  if (targetBodyType) {
    const oldBodyType = str(detail.req_body_type);
    if (oldBodyType !== targetBodyType) {
      changes.push(`请求体类型变更：${oldBodyType || "（无）"} → ${targetBodyType}`);
    } else if (targetBodyType === "json") {
      if (
        yapiTruthy(detail.req_body_is_json_schema) !==
        yapiTruthy(payload.req_body_is_json_schema)
      ) {
        changes.push("请求体 Schema 标记变更");
      }
      if (!compareJsonText(detail.req_body_other, payload.req_body_other)) {
        changes.push("请求体 JSON Schema 变更");
      }
    } else if (targetBodyType === "form") {
      if (
        !sameList(
          normalizeFormForCompare(detail.req_body_form),
          normalizeFormForCompare(payload.req_body_form),
        )
      ) {
        changes.push("表单 / 文件上传字段变更");
      }
    } else if (!compareJsonText(detail.req_body_other, payload.req_body_other)) {
      changes.push("请求体内容变更");
    }
  }

  // 响应
  const targetResSchema = yapiTruthy(payload.res_body_is_json_schema);
  const oldResSchema = yapiTruthy(detail.res_body_is_json_schema);
  if (str(detail.res_body_type || "") !== str(payload.res_body_type || "")) {
    changes.push(`响应体类型变更：${detail.res_body_type || "（无）"} → ${payload.res_body_type}`);
  }
  if (oldResSchema !== targetResSchema) {
    changes.push("响应体 Schema 标记变更");
  }
  if (targetResSchema && oldResSchema) {
    const sameSchema =
      mergeMode === "good"
        ? mergedSchemaEqualsOld(detail.res_body, payload.res_body)
        : compareJsonText(detail.res_body, payload.res_body);
    if (!sameSchema) changes.push("响应 Schema 变更");
  } else if (normalizeText(detail.res_body) !== normalizeText(payload.res_body)) {
    changes.push("响应示例内容变更");
  }

  return { action: changes.length > 0 ? "update" : "unchanged", changes };
}

export function createDetailCache(getDetail) {
  const cache = new Map();
  return async function fetchDetail(id) {
    const key = String(id);
    if (cache.has(key)) return cache.get(key);
    try {
      const value = await getDetail(id);
      cache.set(key, { ok: true, value });
      return { ok: true, value };
    } catch (error) {
      const result = { ok: false, error };
      cache.set(key, result);
      return result;
    }
  };
}

export async function computeDiff({
  doc,
  categories,
  existingInterfaces,
  getDetail,
  mergeMode = "good",
}) {
  const categoryNameById = new Map();
  for (const cat of categories || []) {
    categoryNameById.set(Number(cat.id ?? cat._id), String(cat.name || ""));
  }
  const existingByKey = new Map();
  for (const item of existingInterfaces || []) {
    if (!item) continue;
    const key = diffKey(item.method, item.path);
    if (!existingByKey.has(key)) existingByKey.set(key, item);
  }
  const fetchDetail = createDetailCache(getDetail);
  const results = [];
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  for (let i = 0; i < doc.interfaces.length; i += 1) {
    const iface = doc.interfaces[i];
    const key = diffKey(iface.method, iface.path);
    const existing = existingByKey.get(key) || null;
    const base = {
      index: i,
      title: iface.title,
      method: iface.method,
      path: iface.path,
      category: iface.category,
      action: "create",
      changes: [],
      existingId: existing ? Number(existing.id ?? existing._id) : null,
      // 已有接口在 YApi 中的原始 path（可能与文档的 {id} 写法不同，如 :id）；更新时保留原写法
      existingPath: existing ? String(existing.path || "") : "",
    };
    if (!existing) {
      newCount += 1;
      results.push(base);
      continue;
    }
    const existingCategoryName =
      categoryNameById.get(Number(existing.catid)) ||
      existing.categoryName ||
      existing.category ||
      "";
    const detailResult = await fetchDetail(existing.id ?? existing._id);
    if (!detailResult.ok) {
      updatedCount += 1;
      results.push({
        ...base,
        action: "update",
        changes: ["无法读取现有接口详情，按更新处理"],
        detailUnavailable: true,
      });
      continue;
    }
    const payload = buildYApiPayload(iface, {
      projectId: 0,
      catId: existing.catid || 0,
      categoryName: iface.category,
      doc,
      mergeMode,
    });
    const comparison = compareInterface({
      iface,
      existing: detailResult.value,
      payload,
      existingCategoryName,
      categoryName: iface.category,
      mergeMode,
    });
    if (comparison.action === "unchanged") {
      unchangedCount += 1;
      results.push({ ...base, action: "unchanged", changes: [] });
    } else {
      updatedCount += 1;
      const changes = comparison.changes.slice(0, 8);
      if (comparison.changes.length > 8) {
        changes.push(`…等共 ${comparison.changes.length} 项变更`);
      }
      results.push({
        ...base,
        action: "update",
        changes,
        changeCount: comparison.changes.length,
      });
    }
  }

  return {
    interfaces: results,
    summary: {
      newCount,
      updatedCount,
      unchangedCount,
      total: doc.interfaces.length,
      diffAvailable: true,
    },
  };
}
