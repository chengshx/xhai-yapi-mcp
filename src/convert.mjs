// 示例平台文档（规范化后）→ YApi /api/interface/save 原生字段（已按 YApi 1.12 源码核实，见 README「YApi 契约核实」）
// 同时提供 JSON Schema 生成、Markdown 文档生成与 Swagger 2.0 导出（用于 /api/open/import_data type=swagger）。
import { renderMarkdownToHtml } from "./markdown-html.mjs";

export const STATUS_LABELS = {
  designing: "设计中",
  developing: "开发中",
  testing: "测试中",
  released: "已发布",
  deprecated: "已废弃",
};

export const MERGE_MODE_DESC = {
  good: "智能合并（YApi mergeJsonSchema：同名响应字段/数组递归合并，旧顶层属性保留；新 Schema 中不存在的旧属性不保留）",
  merge: "完全覆盖（已有接口字段按新文档覆盖；未出现在文档中的接口不受影响）",
};

export function mapStatus(status) {
  // YApi 仅支持 done / undone；deprecated 以 undone + markdown 废弃标记呈现
  return status === "released" ? "done" : "undone";
}

export function yapiKey(method, path) {
  return `${String(method || "").toUpperCase()} ${String(path || "")}`;
}

function stringifyScalar(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function exampleOfField(field) {
  if (field.example !== null && field.example !== undefined) return field.example;
  if (field.default !== null && field.default !== undefined) return field.default;
  return undefined;
}

export function paramDesc(field, { includeType = true } = {}) {
  const parts = [];
  if (field.description && field.description.trim()) parts.push(field.description.trim());
  if (includeType) {
    const format = field.format ? `(${field.format})` : "";
    parts.push(`类型：${field.type}${format}`);
  }
  if (field.default !== null && field.default !== undefined) {
    parts.push(`默认值：${stringifyScalar(field.default)}`);
  }
  if (Array.isArray(field.enum) && field.enum.length > 0) {
    const items = field.enum.map((value, i) => {
      const desc = field.enumDescriptions && field.enumDescriptions[i];
      return desc ? `${stringifyScalar(value)}=${desc}` : stringifyScalar(value);
    });
    parts.push(`枚举：${items.join("；")}`);
  }
  return parts.join("；");
}

export function nodeToJsonSchema(node) {
  if (!node) return {};
  const schema = {};
  if (node.type && node.type !== "any" && node.type !== "file") {
    schema.type = node.type;
  }
  if (node.format) schema.format = node.format;
  if (node.description) schema.description = node.description;
  if (node.default !== null && node.default !== undefined) schema.default = node.default;
  if (node.example !== null && node.example !== undefined) schema.example = node.example;
  if (Array.isArray(node.enum) && node.enum.length > 0) schema.enum = node.enum;
  if (node.type === "object") {
    const properties = {};
    const required = [];
    for (const child of node.children || []) {
      if (!child || !child.name) continue;
      properties[child.name] = nodeToJsonSchema(child);
      if (child.required) required.push(child.name);
    }
    schema.properties = properties;
    if (required.length > 0) schema.required = required;
  } else if (node.type === "array") {
    schema.items = node.items ? nodeToJsonSchema(node.items) : {};
  }
  return schema;
}

export function fieldsToObjectSchema(fields) {
  return nodeToJsonSchema({
    type: "object",
    children: Array.isArray(fields) ? fields : [],
  });
}

function buildRequestParts(iface) {
  const req = iface.request || { headers: [], query: [], pathParams: [], body: null };
  const headers = (req.headers || []).map((h) => {
    const value = stringifyScalar(exampleOfField(h));
    return {
      name: h.name,
      value,
      example: value,
      desc: paramDesc(h),
      required: h.required ? "1" : "0",
    };
  });
  const query = (req.query || []).map((q) => {
    const value = stringifyScalar(exampleOfField(q));
    return {
      name: q.name,
      value,
      example: value,
      desc: paramDesc(q),
      required: q.required ? "1" : "0",
    };
  });
  const params = (req.pathParams || []).map((p) => ({
    name: p.name,
    example: stringifyScalar(exampleOfField(p)),
    desc: paramDesc(p, { includeType: p.type !== "string" }),
  }));

  const part = {
    req_headers: headers,
    req_query: query,
    req_params: params,
  };

  const body = req.body;
  if (!body || !body.contentType) return part;

  if (body.contentType === "application/json") {
    const schema = body.jsonSchema
      ? body.jsonSchema
      : fieldsToObjectSchema(body.fields);
    part.req_body_type = "json";
    part.req_body_is_json_schema = true;
    part.req_body_other = JSON.stringify(schema, null, 2);
  } else if (
    body.contentType === "application/x-www-form-urlencoded" ||
    body.contentType === "multipart/form-data"
  ) {
    part.req_body_type = "form";
    part.req_body_is_json_schema = false;
    part.req_body_form = (body.fields || []).map((f) => {
      const value = stringifyScalar(exampleOfField(f));
      return {
        name: f.name,
        type: f.type === "file" ? "file" : "text",
        example: value,
        desc: paramDesc(f),
        required: f.required ? "1" : "0",
      };
    });
  } else if (body.contentType === "text/plain" || body.contentType === "application/xml") {
    part.req_body_type = body.contentType === "text/plain" ? "text" : "raw";
    part.req_body_is_json_schema = false;
    const raw =
      typeof body.example === "string"
        ? body.example
        : body.example !== null && body.example !== undefined
          ? JSON.stringify(body.example, null, 2)
          : body.description || "";
    part.req_body_other = raw;
  }
  return part;
}

export function buildResponseSchema(iface) {
  const resp = iface.response || {};
  const wrapper = resp.wrapper || "ps";
  const example = resp.example;
  const hasExample = example !== null && example !== undefined;

  if (wrapper === "ps") {
    const dataSchema = resp.data ? nodeToJsonSchema(resp.data) : {};
    const properties = {
      code: { type: "integer", description: `返回码，成功为 ${resp.successCode || 200}` },
      msg: { type: "string", description: "返回消息" },
      data: dataSchema,
    };
    const required = ["code", "msg", "data"];
    if (resp.isPage) {
      properties.count = { type: "integer", description: "总条数（分页查询时返回）" };
      required.push("count");
    }
    return {
      schema: { type: "object", properties, required },
      isJsonSchema: true,
      resBodyType: "json",
    };
  }

  if (wrapper === "custom") {
    return {
      schema: fieldsToObjectSchema(resp.fields || []),
      isJsonSchema: true,
      resBodyType: "json",
    };
  }

  // wrapper === "none"
  if (resp.data) {
    return {
      schema: nodeToJsonSchema(resp.data),
      isJsonSchema: true,
      resBodyType: "json",
    };
  }
  if (hasExample && typeof example === "string") {
    return { schema: null, isJsonSchema: false, resBodyType: "text", exampleText: example };
  }
  return { schema: null, isJsonSchema: false, resBodyType: "json", exampleText: null };
}

function buildResponseParts(iface) {
  const resp = iface.response || {};
  const built = buildResponseSchema(iface);
  const part = { res_body_type: built.resBodyType };

  if (built.isJsonSchema && built.schema) {
    part.res_body = JSON.stringify(built.schema, null, 2);
    part.res_body_is_json_schema = true;
    return part;
  }
  part.res_body_is_json_schema = false;
  if (typeof built.exampleText === "string") {
    part.res_body = built.exampleText;
    return part;
  }
  if (resp.example !== null && resp.example !== undefined) {
    if (typeof resp.example === "string") {
      part.res_body_type = "text";
      part.res_body = resp.example;
    } else {
      part.res_body_type = "json";
      part.res_body = JSON.stringify(resp.example, null, 2);
    }
    return part;
  }
  part.res_body = "";
  return part;
}

// 生成 YApi /api/interface/save 的请求体（不含 token）
export function buildYApiPayload(iface, { projectId, catId, categoryName, doc, mergeMode = "good", note = "" } = {}) {
  const requestParts = buildRequestParts(iface);
  const responseParts = buildResponseParts(iface);
  const markdown = buildMarkdown(iface, doc, { categoryName: categoryName || iface.category });
  // YApi 1.12：预览页「备注」用 dangerouslySetInnerHTML 渲染 desc（HTML），编辑页「备注」绑定 markdown。
  // desc 必须是最终 markdown 的 HTML 渲染（等价编辑器 editor.getHtml()），保证预览与编辑一致。
  const desc = renderMarkdownToHtml(markdown);
  const payload = {
    project_id: Number(projectId),
    catid: Number(catId),
    title: iface.title,
    path: iface.path,
    method: iface.method,
    status: mapStatus(iface.status),
    desc,
    markdown,
    tag: Array.isArray(iface.tags) ? iface.tags : [],
    ...requestParts,
    ...responseParts,
    dataSync: mergeMode,
    message: `xhai-yapi-mcp 同步${note ? `：${note}` : ""}`.slice(0, 500),
  };
  return payload;
}

// ---------- Markdown 生成 ----------
function mdEscapeCell(value) {
  return String(value === undefined || value === null ? "" : value)
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, "<br>");
}

function mdCode(value) {
  const text = String(value ?? "");
  if (!text) return "";
  if (text.includes("`")) return `\`\` ${text} \`\``;
  return `\`${text}\``;
}

function flattenFields(fields, prefix = "", rows = []) {
  for (const field of fields || []) {
    const isArray = field.type === "array";
    const displayName = prefix ? `${prefix}.${field.name}${isArray ? "[]" : ""}` : `${field.name}${isArray ? "[]" : ""}`;
    rows.push({
      name: displayName,
      type: isArray && field.items ? `${field.type}<${field.items.type}>` : field.type,
      required: field.required ? "是" : "否",
      default: field.default !== null && field.default !== undefined ? stringifyScalar(field.default) : "",
      example: field.example !== null && field.example !== undefined ? stringifyScalar(field.example) : "",
      description: paramDesc({ ...field, type: "any", format: "", default: null }, { includeType: false }),
    });
    if (field.type === "object" && field.children && field.children.length > 0) {
      flattenFields(field.children, displayName, rows);
    }
    if (field.type === "array" && field.items) {
      if (field.items.children && field.items.children.length > 0) {
        flattenFields(field.items.children, `${displayName}[]`, rows);
      }
    }
  }
  return rows;
}

function fieldTable(fields, { includeRequired = true, includeDefault = true } = {}) {
  if (!fields || fields.length === 0) return "";
  const rows = flattenFields(fields);
  const header = includeRequired
    ? "| 字段 | 类型 | 必填 | 默认值 | 示例 | 说明 |"
    : "| 字段 | 类型 | 默认值 | 示例 | 说明 |";
  const sep = includeRequired
    ? "| --- | --- | --- | --- | --- | --- |"
    : "| --- | --- | --- | --- | --- |";
  const lines = [header, sep];
  for (const row of rows) {
    if (includeRequired) {
      lines.push(
        `| ${mdCode(row.name)} | ${mdEscapeCell(row.type)} | ${row.required} | ${mdEscapeCell(row.default)} | ${mdEscapeCell(row.example)} | ${mdEscapeCell(row.description)} |`,
      );
    } else {
      lines.push(
        `| ${mdCode(row.name)} | ${mdEscapeCell(row.type)} | ${mdEscapeCell(row.default)} | ${mdEscapeCell(row.example)} | ${mdEscapeCell(row.description)} |`,
      );
    }
  }
  return lines.join("\n");
}

function schemaNodeTable(node, { isPage = false } = {}) {
  if (!node) return "";
  const rows = [];
  const pushNodeChildren = (children, prefix) => {
    for (const child of children || []) {
      const row = flattenFields([child], prefix)[0];
      rows.push(row);
      if (child.type === "object" && child.children) {
        pushNodeChildren(child.children, `${prefix}.${child.name}`);
      }
      if (child.type === "array" && child.items && child.items.children) {
        pushNodeChildren(child.items.children, `${prefix}.${child.name}[]`);
      }
    }
  };
  if (node.type === "object") {
    if (node.description) {
      rows.push({
        name: "data",
        type: "object",
        required: "-",
        default: "",
        example: "",
        description: node.description,
      });
    }
    pushNodeChildren(node.children || [], "data");
  } else if (node.type === "array") {
    rows.push({
      name: "data[]",
      type: node.items ? `array<${node.items.type}>` : "array",
      required: "-",
      default: "",
      example: "",
      description: node.description || "",
    });
    if (node.items && node.items.children) {
      pushNodeChildren(node.items.children, "data[]");
    }
  } else {
    rows.push({
      name: "data",
      type: node.type,
      required: isPage ? "-" : "-",
      default: node.default !== null && node.default !== undefined ? stringifyScalar(node.default) : "",
      example: node.example !== null && node.example !== undefined ? stringifyScalar(node.example) : "",
      description: node.description || "",
    });
  }
  if (rows.length === 0) return "";
  const lines = ["| 字段 | 类型 | 默认值 | 示例 | 说明 |", "| --- | --- | --- | --- | --- |"];
  for (const row of rows) {
    lines.push(
      `| ${mdCode(row.name)} | ${mdEscapeCell(row.type)} | ${mdEscapeCell(row.default)} | ${mdEscapeCell(row.example)} | ${mdEscapeCell(row.description)} |`,
    );
  }
  return lines.join("\n");
}

function jsonBlock(value, lang = "json") {
  let text;
  if (typeof value === "string") {
    text = value;
    lang = "text";
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
      lang = "text";
    }
  }
  const fence = text.includes("```") ? "````" : "```";
  return `${fence}${lang}\n${text}\n${fence}`;
}

// 代码块围栏：取代码内最长连续反引号数量 + 1（至少 3），避免代码中的 ``` 破坏 markdown 结构
function codeBlock(text, lang = "ts") {
  const runs = String(text).match(/`+/g) || [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

export const FRONTEND_HEADING = "### 前端调用片段（TypeScript）";
const FRONTEND_HEADING_RE = /^#{2,4}\s*前端调用片段（TypeScript）\s*$/;

// 渲染 frontend 片段为 markdown 小节（供 buildMarkdown 与 diff 分段比较使用）；无有效片段返回空字符串
export function buildFrontendMarkdown(frontend) {
  if (!frontend || typeof frontend !== "object") return "";
  const normCode = (v) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/\s+$/g, "") : "");
  const serviceCode = normCode(frontend.serviceCode);
  const typesCode = normCode(frontend.typesCode);
  if (!serviceCode.trim() && !typesCode.trim()) return "";
  const lines = [FRONTEND_HEADING, ""];
  const meta = [];
  if (frontend.repo) meta.push(`- 前端仓库：${mdCode(frontend.repo)}`);
  if (frontend.serviceFile) meta.push(`- 接口服务文件：${mdCode(frontend.serviceFile)}`);
  if (frontend.typesFile) meta.push(`- 类型定义文件：${mdCode(frontend.typesFile)}`);
  if (meta.length > 0) lines.push(...meta, "");
  if (serviceCode) {
    lines.push("接口服务函数（TypeScript）：", "", codeBlock(serviceCode, "ts"), "");
  }
  if (typesCode) {
    lines.push("请求/响应类型定义（TypeScript）：", "", codeBlock(typesCode, "ts"), "");
  }
  if (frontend.notes) {
    lines.push(`说明：${String(frontend.notes).trim()}`, "");
  }
  return lines.join("\n").trim();
}

// 将整段 markdown 拆成「前端调用片段小节」与「其余内容」，用于 diff 精确识别前端片段变更（跳过代码围栏内的行）
export function splitFrontendSection(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  let start = -1;
  let end = lines.length;
  let inFence = false;
  let fenceToken = "";
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!inFence) {
      const fenceMatch = line.match(/^(`{3,})/);
      if (fenceMatch) {
        inFence = true;
        fenceToken = fenceMatch[1];
        continue;
      }
      if (start === -1 && FRONTEND_HEADING_RE.test(line)) {
        start = i;
        continue;
      }
      if (start !== -1 && /^#{1,6}\s+\S/.test(line)) {
        end = i;
        break;
      }
    } else if (line.trim() === fenceToken || (line.trim().startsWith(fenceToken) && /^`+$/.test(line.trim()))) {
      inFence = false;
      fenceToken = "";
    }
  }
  if (start === -1) return { frontend: "", rest: lines.join("\n") };
  const frontend = lines.slice(start, end).join("\n").trim();
  const rest = [...lines.slice(0, start), ...lines.slice(end)].join("\n");
  return { frontend, rest };
}

export function buildMarkdown(iface, doc, { categoryName } = {}) {
  const lines = [];
  const resp = iface.response || {};
  const req = iface.request || {};

  if (iface.deprecated || iface.status === "deprecated") {
    lines.push("> **注意：该接口已废弃（deprecated），请勿在新功能中使用。**", "");
  }

  // summary 纳入 markdown 开头（YApi 无独立 summary 字段）；若 description 已包含同一摘要则不重复
  const summaryText =
    typeof iface.summary === "string" ? iface.summary.trim().replace(/\s*\r?\n\s*/g, " ") : "";
  const descriptionText = typeof iface.description === "string" ? iface.description.trim() : "";
  if (summaryText && !descriptionText.includes(summaryText)) {
    lines.push(`**摘要：** ${summaryText}`, "");
  }
  if (descriptionText) {
    lines.push(descriptionText, "");
  }

  const infoRows = [
    ["接口名称", iface.title],
    ["请求方法", `\`${iface.method}\``],
    ["接口路径", `\`${iface.path}\``],
    ["所属模块", doc?.project?.module || "-"],
    ["所属项目", doc?.project?.name || "-"],
    ["所属分类", categoryName || iface.category || "-"],
    ["状态", `${STATUS_LABELS[iface.status] || iface.status}（${iface.status}）`],
    ["作者", iface.author || "-"],
    ["标签", iface.tags && iface.tags.length ? iface.tags.join("、") : "-"],
  ];
  lines.push("### 基本信息", "", "| 项目 | 说明 |", "| --- | --- |");
  for (const [key, value] of infoRows) {
    lines.push(`| ${key} | ${mdEscapeCell(value)} |`);
  }
  lines.push("");

  // 请求参数
  const headers = req.headers || [];
  const pathParams = req.pathParams || [];
  const query = req.query || [];
  const body = req.body;

  if (headers.length > 0) {
    lines.push("### 请求头", "", "| 名称 | 必填 | 示例 | 说明 |", "| --- | --- | --- | --- |");
    for (const h of headers) {
      lines.push(
        `| ${mdCode(h.name)} | ${h.required ? "是" : "否"} | ${mdEscapeCell(stringifyScalar(exampleOfField(h)))} | ${mdEscapeCell(paramDesc(h))} |`,
      );
    }
    lines.push("");
  }
  if (pathParams.length > 0) {
    lines.push("### 路径参数", "", "| 名称 | 类型 | 示例 | 说明 |", "| --- | --- | --- | --- |");
    for (const p of pathParams) {
      lines.push(
        `| ${mdCode(p.name)} | ${p.type}${p.format ? `(${p.format})` : ""} | ${mdEscapeCell(stringifyScalar(exampleOfField(p)))} | ${mdEscapeCell(paramDesc({ ...p, type: "any", format: "", default: null, enum: null }, { includeType: false }))} |`,
      );
    }
    lines.push("");
  }
  if (query.length > 0) {
    lines.push("### Query 参数", "", "| 名称 | 类型 | 必填 | 示例 | 说明 |", "| --- | --- | --- | --- | --- |");
    for (const q of query) {
      const typeText = q.type === "array" ? `array<${q.items ? q.items.type : "string"}>` : q.type;
      lines.push(
        `| ${mdCode(q.name)} | ${mdEscapeCell(typeText)} | ${q.required ? "是" : "否"} | ${mdEscapeCell(stringifyScalar(exampleOfField(q)))} | ${mdEscapeCell(paramDesc(q, { includeType: false }))} |`,
      );
    }
    lines.push("");
  }
  if (body && body.contentType === "application/json") {
    lines.push(
      `### 请求体（\`application/json\`${body.required ? "，必填" : "，选填"}）`,
      "",
    );
    if (body.description) lines.push(body.description, "");
    if (body.fields && body.fields.length > 0) {
      lines.push(fieldTable(body.fields, { includeRequired: true, includeDefault: true }), "");
    } else if (body.jsonSchema) {
      lines.push("请求体使用原始 JSON Schema 定义：", "", "```json", JSON.stringify(body.jsonSchema, null, 2), "```", "");
    }
    if (body.example !== null && body.example !== undefined) {
      lines.push("请求体示例：", "", jsonBlock(body.example), "");
    }
  } else if (body && body.contentType === "application/x-www-form-urlencoded") {
    lines.push(`### 请求体（\`application/x-www-form-urlencoded\`${body.required ? "，必填" : "，选填"}）`, "");
    if (body.description) lines.push(body.description, "");
    if (body.fields && body.fields.length > 0) {
      lines.push(fieldTable(body.fields, { includeRequired: true, includeDefault: true }), "");
    }
    if (body.example !== null && body.example !== undefined) {
      lines.push("请求体示例：", "", jsonBlock(body.example), "");
    }
  } else if (body && body.contentType === "multipart/form-data") {
    lines.push(`### 请求体（\`multipart/form-data\` 文件上传${body.required ? "，必填" : "，选填"}）`, "");
    if (body.description) lines.push(body.description, "");
    if (body.fields && body.fields.length > 0) {
      lines.push(fieldTable(body.fields, { includeRequired: true, includeDefault: true }), "");
    }
    if (body.example !== null && body.example !== undefined) {
      lines.push("请求体示例：", "", jsonBlock(body.example), "");
    }
  } else if (body && body.contentType) {
    lines.push(`### 请求体（\`${body.contentType}\`${body.required ? "，必填" : "，选填"}）`, "");
    if (body.description) lines.push(body.description, "");
    if (body.example !== null && body.example !== undefined) {
      lines.push("请求体示例：", "", jsonBlock(body.example), "");
    }
  }

  // 响应
  lines.push("### 响应说明", "");
  if (resp.description) lines.push(resp.description, "");
  if (resp.wrapper === "ps") {
    const countText = resp.isPage ? "，分页查询时额外返回 `count`（总条数）" : "";
    lines.push(
      `示例平台统一响应包装：\`{ code, msg, data }\`，成功时 \`code = ${resp.successCode || 200}\`、\`msg = "请求成功"\`，失败时 \`code = 500\`、\`msg\` 为错误信息${countText}。`,
      "",
    );
    const dataTable = resp.data ? schemaNodeTable(resp.data, { isPage: resp.isPage }) : "";
    if (dataTable) {
      lines.push("**响应 data 字段**", "", dataTable, "");
    } else {
      lines.push("`data` 字段未提供结构化定义，请参考下方响应示例。", "");
    }
  } else if (resp.wrapper === "custom") {
    lines.push("自定义响应包装，根字段如下：", "", fieldTable(resp.fields || []) || "（无字段）", "");
  } else {
    lines.push("响应无统一包装，响应体即 `data` 内容。", "");
    const dataTable = resp.data ? schemaNodeTable(resp.data, { isPage: false }) : "";
    if (dataTable) lines.push(dataTable, "");
  }

  if (resp.headers && resp.headers.length > 0) {
    lines.push("### 响应头", "", "| 名称 | 类型 | 说明 |", "| --- | --- | --- |");
    for (const h of resp.headers) {
      lines.push(`| ${mdCode(h.name)} | ${h.type} | ${mdEscapeCell(paramDesc(h, { includeType: false }))} |`);
    }
    lines.push("");
  }

  if (resp.example !== null && resp.example !== undefined) {
    lines.push("### 响应示例", "", jsonBlock(resp.example), "");
  }

  if (Array.isArray(resp.errors) && resp.errors.length > 0) {
    lines.push("### 错误码", "", "| 错误码 | 说明 | 备注 |", "| --- | --- | --- |");
    for (const err of resp.errors) {
      lines.push(`| ${mdEscapeCell(err.code)} | ${mdEscapeCell(err.message)} | ${mdEscapeCell(err.description || "")} |`);
    }
    lines.push("");
  }

  if (req.example !== null && req.example !== undefined) {
    lines.push("### 请求示例", "", jsonBlock(req.example), "");
  }

  const frontendMarkdown = buildFrontendMarkdown(iface.frontend);
  if (frontendMarkdown) {
    lines.push(frontendMarkdown, "");
  }

  if (iface.notes && iface.notes.trim()) {
    lines.push("### 备注", "", iface.notes.trim(), "");
  }

  return lines.join("\n").trim() + "\n";
}

// Swagger 2.0 导出：可用于 YApi `/api/open/import_data`（type=swagger）手动/备用导入
export function toSwagger2(normalizedDocs) {
  const doc = normalizedDocs || {};
  const paths = {};
  for (const iface of doc.interfaces || []) {
    const operation = {
      tags: [iface.category || "默认分类"],
      summary: iface.title,
      description: iface.description || "",
      produces: ["application/json"],
      parameters: [],
      responses: {
        "200": {
          description: "成功",
        },
      },
    };
    if (iface.operationId) operation.operationId = iface.operationId;
    if (iface.deprecated || iface.status === "deprecated") operation.deprecated = true;

    for (const p of iface.request.pathParams || []) {
      operation.parameters.push({
        name: p.name,
        in: "path",
        required: true,
        type: ["integer", "number", "boolean"].includes(p.type) ? p.type : "string",
        description: paramDesc(p, { includeType: false }),
      });
    }
    for (const q of iface.request.query || []) {
      const param = {
        name: q.name,
        in: "query",
        required: Boolean(q.required),
        type: q.type === "array" ? "array" : ["integer", "number", "boolean"].includes(q.type) ? q.type : "string",
        description: paramDesc(q, { includeType: false }),
      };
      if (q.type === "array") param.items = { type: q.items ? q.items.type : "string" };
      if (q.default !== null && q.default !== undefined) param.default = q.default;
      if (Array.isArray(q.enum)) param.enum = q.enum;
      operation.parameters.push(param);
    }
    for (const h of iface.request.headers || []) {
      operation.parameters.push({
        name: h.name,
        in: "header",
        required: Boolean(h.required),
        type: ["integer", "number", "boolean"].includes(h.type) ? h.type : "string",
        description: paramDesc(h, { includeType: false }),
      });
    }
    const body = iface.request.body;
    if (body && body.contentType) {
      operation.consumes = [body.contentType];
      if (body.contentType === "application/json") {
        operation.parameters.push({
          name: "body",
          in: "body",
          required: Boolean(body.required),
          schema: body.jsonSchema ? body.jsonSchema : fieldsToObjectSchema(body.fields),
        });
      } else if (
        body.contentType === "application/x-www-form-urlencoded" ||
        body.contentType === "multipart/form-data"
      ) {
        for (const f of body.fields || []) {
          operation.parameters.push({
            name: f.name,
            in: "formData",
            required: Boolean(f.required),
            type: f.type === "file" ? "file" : ["integer", "number", "boolean"].includes(f.type) ? f.type : "string",
            description: paramDesc(f, { includeType: false }),
          });
        }
      } else {
        const textSchema = { type: "string" };
        if (body.example !== undefined && body.example !== null) textSchema.example = body.example;
        operation.parameters.push({
          name: "body",
          in: "body",
          required: Boolean(body.required),
          schema: textSchema,
        });
      }
    }

    const built = buildResponseSchema(iface);
    if (built.isJsonSchema && built.schema) {
      operation.responses["200"].schema = built.schema;
    } else if (iface.response && iface.response.example !== undefined) {
      operation.responses["200"].description =
        typeof iface.response.example === "string"
          ? iface.response.example
          : JSON.stringify(iface.response.example);
    }

    if (!paths[iface.path]) paths[iface.path] = {};
    paths[iface.path][iface.method.toLowerCase()] = operation;
  }

  return {
    swagger: "2.0",
    info: {
      title: doc.project?.name || "示例平台接口文档",
      description: doc.description || doc.project?.description || "",
      version: doc.docVersion || "1.0",
    },
    tags: (doc.categories || []).map((c) => ({
      name: c.name,
      description: c.description || c.name,
    })),
    paths,
  };
}
