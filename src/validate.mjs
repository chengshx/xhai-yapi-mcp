// 示例平台接口文档 JSON 校验与规范化（零依赖手写校验器，规则与 schema/ps-api-doc.schema.json 对应）
import { DEFAULT_CATEGORY, FORMAT_VERSION } from "./config.mjs";

export const DOC_VERSION = FORMAT_VERSION;
export const HTTP_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];
export const DOC_STATUSES = ["designing", "developing", "testing", "released", "deprecated"];
export const RESPONSE_WRAPPERS = ["ps", "none", "custom"];
export const BODY_CONTENT_TYPES = [
  "application/json",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
  "application/xml",
];
export const FIELD_TYPES = ["string", "integer", "number", "boolean", "array", "object", "file", "any"];
export const MAX_DOC_BYTES = 2 * 1024 * 1024;
export const MAX_INTERFACES = 500;
export const MAX_FIELDS_PER_INTERFACE = 2000;
export const MAX_FIELD_DEPTH = 10;
export const MAX_ERRORS = 100;
export const MAX_WARNINGS = 100;

// 前端调用片段（frontend）长度上限：保证生成的 YApi markdown 体积受控（YApi JSON 请求体上限约 2MB）
export const MAX_FRONTEND_REPO_CHARS = 100;
export const MAX_FRONTEND_FILE_CHARS = 500;
export const MAX_FRONTEND_CODE_CHARS = 20000;
export const MAX_FRONTEND_NOTES_CHARS = 5000;
export const FRONTEND_FIELD_LIMITS = {
  repo: { max: MAX_FRONTEND_REPO_CHARS, label: "前端仓库名" },
  serviceFile: { max: MAX_FRONTEND_FILE_CHARS, label: "接口服务文件路径" },
  serviceCode: { max: MAX_FRONTEND_CODE_CHARS, label: "接口服务函数代码" },
  typesFile: { max: MAX_FRONTEND_FILE_CHARS, label: "类型定义文件路径" },
  typesCode: { max: MAX_FRONTEND_CODE_CHARS, label: "请求/响应类型定义代码" },
  notes: { max: MAX_FRONTEND_NOTES_CHARS, label: "前端调用说明" },
};
export const FRONTEND_KEYS = Object.keys(FRONTEND_FIELD_LIMITS);

const CONTENT_TYPE_ALIASES = {
  json: "application/json",
  "application/json;charset=utf-8": "application/json",
  "application/json; charset=utf-8": "application/json",
  form: "application/x-www-form-urlencoded",
  urlencoded: "application/x-www-form-urlencoded",
  "application/x-www-form-urlencoded;charset=utf-8": "application/x-www-form-urlencoded",
  multipart: "multipart/form-data",
  "multipart/form-data; boundary": "multipart/form-data",
  text: "text/plain",
  xml: "application/xml",
  "application/xml;charset=utf-8": "application/xml",
};

const TYPE_ALIASES = {
  string: "string",
  str: "string",
  varchar: "string",
  char: "string",
  text: "string",
  date: "string",
  datetime: "string",
  "date-time": "string",
  timestamp: "string",
  localdatetime: "string",
  localdate: "string",
  integer: "integer",
  int: "integer",
  long: "integer",
  short: "integer",
  byte: "integer",
  biginteger: "integer",
  number: "number",
  double: "number",
  float: "number",
  decimal: "number",
  bigdecimal: "number",
  boolean: "boolean",
  bool: "boolean",
  object: "object",
  map: "object",
  jsonobject: "object",
  json: "object",
  dto: "object",
  entity: "object",
  vo: "object",
  array: "array",
  list: "array",
  set: "array",
  collection: "array",
  file: "file",
  multipartfile: "file",
  upload: "file",
  binary: "file",
  any: "any",
  "*": "any",
};

const OBJECT_TYPE_DEFAULT_FORMAT = {
  date: "date",
  localdate: "date",
  datetime: "date-time",
  localdatetime: "date-time",
  timestamp: "date-time",
};

const STRING_TYPES = new Set(["string", "integer", "number", "boolean", "any"]);
const ALL_FIELD_TYPES = new Set(FIELD_TYPES);

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneJson(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value));
}

function pushError(ctx, path, message) {
  ctx.errorTotal += 1;
  if (ctx.errors.length < MAX_ERRORS) ctx.errors.push({ path, message });
}

function pushWarning(ctx, path, message) {
  ctx.warningTotal += 1;
  if (ctx.warnings.length < MAX_WARNINGS) ctx.warnings.push({ path, message });
}

function checkUnknownKeys(obj, allowed, path, ctx) {
  for (const key of Object.keys(obj)) {
    if (key.startsWith("x-")) continue;
    if (!allowed.has(key)) {
      pushError(ctx, path ? `${path}.${key}` : key, `存在未知字段 "${key}"`);
    }
  }
}

export function normalizePath(raw) {
  if (typeof raw !== "string") return { error: "path 必须是字符串" };
  let p = raw.trim();
  if (!p) return { error: "path 不能为空" };
  if (p.length > 300) return { error: "path 长度不能超过 300 个字符" };
  if (!p.startsWith("/")) return { error: "path 必须以 / 开头" };
  if (/[?#\s]/.test(p)) {
    return { error: "path 不能包含查询串（?）、hash（#）或空白字符；查询参数请写到 request.query" };
  }
  p = p.replace(/\/(?::([A-Za-z_][A-Za-z0-9_]*))(?=\/|$)/g, "/{$1}");
  if (!/^\/[A-Za-z0-9\-/_:.!{}]*$/.test(p)) {
    return {
      error: "path 仅允许字母、数字以及 - _ / : . ! { } = 等字符（需与 YApi verifyPath 规则一致）",
    };
  }
  const paramNames = [];
  const re = /\{([^}]*)\}/g;
  let match;
  while ((match = re.exec(p))) {
    const name = match[1];
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return {
        error: `路径参数 "{${name}}" 名称不合法（需以字母或下划线开头，仅含字母/数字/下划线）`,
      };
    }
    if (paramNames.includes(name)) {
      return { error: `路径参数 "${name}" 在 path 中重复出现` };
    }
    paramNames.push(name);
  }
  const rest = p.replace(/\{[^}]*\}/g, "");
  if (/[{}]/.test(rest)) return { error: "path 中的花括号未正确配对" };
  return { path: p, paramNames };
}

export function normalizeMethod(raw) {
  if (typeof raw !== "string") return null;
  const method = raw.trim().toUpperCase();
  return HTTP_METHODS.includes(method) ? method : null;
}

function normalizeType(raw) {
  if (raw === undefined || raw === null || raw === "") return { type: "string" };
  if (typeof raw !== "string") return { error: "type 必须是字符串类型名" };
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("list<") || lower.startsWith("array<") || lower.endsWith("[]")) {
    return { type: "array" };
  }
  if (lower.startsWith("map<")) return { type: "object" };
  const mapped = TYPE_ALIASES[lower];
  if (!mapped) {
    return {
      error: `不支持的字段类型 "${raw}"（支持：${FIELD_TYPES.join(" / ")}，也兼容常见 Java 类型名）`,
    };
  }
  return { type: mapped, format: OBJECT_TYPE_DEFAULT_FORMAT[lower] || "" };
}

function valueMatchesType(value, type) {
  if (value === null) return true;
  switch (type) {
    case "string":
      return typeof value === "string";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    case "file":
    case "any":
      return true;
    default:
      return true;
  }
}

function describeValue(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "数组";
  if (typeof value === "object") return "对象";
  if (typeof value === "string") return "字符串";
  if (typeof value === "number") return Number.isInteger(value) ? "整数" : "数字";
  if (typeof value === "boolean") return "布尔值";
  return typeof value;
}

function typeLabel(type) {
  const map = {
    string: "字符串",
    integer: "整数",
    number: "数字",
    boolean: "布尔值",
    array: "数组",
    object: "对象",
    file: "文件",
    any: "任意类型",
  };
  return map[type] || type;
}

function normalizeEnumValues(rawEnum, type, path, ctx) {
  if (!Array.isArray(rawEnum)) {
    pushError(ctx, path, "enum 必须是数组");
    return null;
  }
  if (rawEnum.length === 0) {
    pushError(ctx, path, "enum 不能为空数组");
    return null;
  }
  if (rawEnum.length > 200) {
    pushError(ctx, path, "enum 最多允许 200 项");
    return null;
  }
  const values = [];
  const seen = new Set();
  for (let i = 0; i < rawEnum.length; i += 1) {
    const item = rawEnum[i];
    const itemPath = `${path}[${i}]`;
    if (item === null || item === undefined || typeof item === "object") {
      pushError(ctx, itemPath, "enum 元素必须是字符串、数字或布尔值");
      continue;
    }
    if (!valueMatchesType(item, type === "integer" || type === "number" ? type : type)) {
      pushError(
        ctx,
        itemPath,
        `enum 元素 ${JSON.stringify(item)} 与字段类型 ${type}（${typeLabel(type)}）不匹配`,
      );
      continue;
    }
    const key = `${typeof item}:${String(item)}`;
    if (seen.has(key)) {
      pushWarning(ctx, itemPath, `enum 存在重复值 ${JSON.stringify(item)}`);
      continue;
    }
    seen.add(key);
    values.push(item);
  }
  return values;
}

function normalizeEnumDescriptions(raw, enumValues, path, ctx) {
  if (raw === undefined || raw === null) return null;
  if (!enumValues || enumValues.length === 0) {
    pushError(ctx, path, "提供了 enumDescriptions 但未提供 enum（或 dictionary）");
    return null;
  }
  if (Array.isArray(raw)) {
    if (raw.length !== enumValues.length) {
      pushError(
        ctx,
        path,
        `enumDescriptions 长度（${raw.length}）必须与 enum 长度（${enumValues.length}）一致`,
      );
      return null;
    }
    return raw.map((item, i) => {
      if (item !== null && item !== undefined && typeof item === "object") {
        pushError(ctx, `${path}[${i}]`, "enumDescriptions 元素必须是字符串");
        return "";
      }
      return item === null || item === undefined ? "" : String(item);
    });
  }
  if (isPlainObject(raw)) {
    return enumValues.map((value) => {
      const text = raw[String(value)];
      if (text === undefined || text === null) return "";
      return typeof text === "object" ? JSON.stringify(text) : String(text);
    });
  }
  pushError(ctx, path, "enumDescriptions 必须是字符串数组，或与 enum 值对应的对象");
  return null;
}

function findDictionary(ctx, name) {
  if (!ctx.dictionaries) return null;
  return ctx.dictionaries.find((item) => item.name === name) || null;
}

function applyDictionary(raw, path, ctx, state) {
  const name = raw;
  if (typeof name !== "string" || !name.trim()) {
    pushError(ctx, path, "dictionary 必须是非空字符串（引用顶层 dictionaries 中的字典名）");
    return;
  }
  if (!ctx.dictionaries) {
    pushError(ctx, path, `字典 "${name}" 不存在（文档未定义 dictionaries，或引用顺序有误）`);
    return;
  }
  const dict = findDictionary(ctx, name.trim());
  if (!dict) {
    pushError(ctx, path, `字典 "${name}" 未在文档顶层 dictionaries 中定义`);
    return;
  }
  if (state.enumProvided) {
    pushError(ctx, path, `不能同时提供 enum 与 dictionary（dictionary="${name}"）`);
    return;
  }
  state.enum = dict.items.map((item) => item.value);
  state.enumDescriptions = dict.items.map((item) => {
    const label = item.label || "";
    const desc = item.description || "";
    if (label && desc && label !== desc) return `${label}：${desc}`;
    return label || desc || String(item.value);
  });
}

// 校验并规范化 schema 节点（用于 items、response.data）或字段项
function normalizeNode(raw, path, ctx, options) {
  const {
    isField = false,
    depth = 0,
    allowedTypes = ALL_FIELD_TYPES,
    allowChildren = true,
    allowItems = true,
    allowFile = true,
    allowFieldArray = false,
    location = "",
    fieldCounter = ctx.fieldCounter,
  } = options;

  if (depth > MAX_FIELD_DEPTH) {
    pushError(ctx, path, `字段嵌套层级超过上限（最多 ${MAX_FIELD_DEPTH} 层）`);
    return null;
  }

  if (Array.isArray(raw)) {
    if (!allowFieldArray) {
      pushError(ctx, path, "此处应为对象节点，不能是数组");
      return null;
    }
    // 允许 response.data 直接写成字段数组（视为 object 的 children）
    const node = makeEmptyNode("object");
    node.children = normalizeFieldList(raw, path, ctx, {
      depth: depth + 1,
      location,
      allowChildren: true,
      allowItems: true,
      allowFile,
      fieldCounter,
    });
    return node;
  }

  if (!isPlainObject(raw)) {
    pushError(ctx, path, isField ? "字段定义必须是对象" : "结构定义必须是对象或字段数组");
    return null;
  }

  const allowedKeys = isField
    ? new Set([
        "name",
        "type",
        "format",
        "required",
        "description",
        "default",
        "example",
        "enum",
        "enumDescriptions",
        "dictionary",
        "children",
        "items",
      ])
    : new Set([
        "type",
        "format",
        "description",
        "default",
        "example",
        "enum",
        "enumDescriptions",
        "dictionary",
        "children",
        "items",
      ]);
  checkUnknownKeys(raw, allowedKeys, path, ctx);

  const node = makeEmptyNode("string");

  // name / required（仅字段项）
  if (isField) {
    if (typeof raw.name !== "string" || !raw.name.trim()) {
      pushError(ctx, path ? `${path}.name` : "name", "字段 name 必填且必须是非空字符串");
      node.name = "";
    } else {
      node.name = raw.name.trim();
      if (node.name.length > 100) pushError(ctx, `${path}.name`, "字段 name 长度不能超过 100");
    }
    if (raw.required !== undefined && typeof raw.required !== "boolean") {
      pushError(ctx, `${path}.required`, "required 必须是布尔值 true / false");
    }
    node.required = raw.required === true;
    if (fieldCounter) {
      fieldCounter.count += 1;
      if (fieldCounter.count > MAX_FIELDS_PER_INTERFACE) {
        if (!fieldCounter.overflowReported) {
          pushError(
            ctx,
            path,
            `单个接口的字段总数超过上限（最多 ${MAX_FIELDS_PER_INTERFACE} 个字段）`,
          );
          fieldCounter.overflowReported = true;
        }
      }
    }
  }

  // type
  let typeResult;
  if (raw.type === undefined || raw.type === null || raw.type === "") {
    const meaningfulKeys = Object.keys(raw).filter((k) => !k.startsWith("x-"));
    if (raw.children !== undefined) typeResult = { type: "object" };
    else if (raw.items !== undefined) typeResult = { type: "array" };
    else if (meaningfulKeys.length === 0) typeResult = { type: "any" };
    else typeResult = { type: "string" };
  } else {
    typeResult = normalizeType(raw.type);
  }
  if (typeResult.error) {
    pushError(ctx, `${path}.type`, typeResult.error);
    return null;
  }
  const type = typeResult.type;
  const defaultFormat = typeResult.format || "";

  if (!allowedTypes.has(type)) {
    const allowedText = Array.from(allowedTypes).join(" / ");
    pushError(
      ctx,
      `${path}.type`,
      `此处不支持类型 ${type}（可用类型：${allowedText}）`,
    );
    return null;
  }
  if (type === "file" && !allowFile) {
    pushError(ctx, `${path}.type`, "此处不支持 file 类型");
    return null;
  }
  node.type = type;

  // format
  if (raw.format !== undefined && raw.format !== null && raw.format !== "") {
    if (typeof raw.format !== "string") {
      pushError(ctx, `${path}.format`, "format 必须是字符串（例如 date、date-time、int64）");
    } else {
      node.format = raw.format.trim();
    }
  } else if (defaultFormat) {
    node.format = defaultFormat;
  }

  // description
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") {
      pushError(ctx, `${path}.description`, "description 必须是字符串");
    } else {
      if (raw.description.length > 5000) {
        pushError(ctx, `${path}.description`, "description 长度不能超过 5000 个字符");
      }
      node.description = raw.description;
    }
  }

  // example / default 类型检查
  for (const key of ["default", "example"]) {
    if (raw[key] === undefined) continue;
    if (raw[key] === null) {
      node[key] = null;
      continue;
    }
    if (key === "example" && type === "file") {
      if (typeof raw[key] !== "string") {
        pushError(ctx, `${path}.example`, "file 字段的 example 必须是文件名字符串");
      }
      node.example = typeof raw[key] === "string" ? raw[key] : null;
      continue;
    }
    if (!valueMatchesType(raw[key], type)) {
      pushError(
        ctx,
        `${path}.${key}`,
        `${key} 的值（${describeValue(raw[key])}）与字段类型 ${type}（${typeLabel(type)}）不匹配`,
      );
      continue;
    }
    node[key] = cloneJson(raw[key]);
  }

  // enum / enumDescriptions / dictionary
  const enumState = { enum: null, enumDescriptions: null, enumProvided: raw.enum !== undefined };
  if (raw.enum !== undefined) {
    const enumValues = normalizeEnumValues(raw.enum, type, `${path}.enum`, ctx);
    if (enumValues) enumState.enum = enumValues;
  }
  if (raw.dictionary !== undefined) {
    applyDictionary(raw.dictionary, `${path}.dictionary`, ctx, enumState);
  }
  if (enumState.enum && enumState.enum.length > 0) {
    node.enum = enumState.enum;
    if (raw.enumDescriptions !== undefined) {
      node.enumDescriptions = normalizeEnumDescriptions(
        raw.enumDescriptions,
        enumState.enum,
        `${path}.enumDescriptions`,
        ctx,
      );
    } else if (raw.dictionary !== undefined) {
      node.enumDescriptions = enumState.enumDescriptions || null;
    } else {
      node.enumDescriptions = null;
    }
  } else if (raw.enumDescriptions !== undefined && raw.dictionary === undefined) {
    normalizeEnumDescriptions(raw.enumDescriptions, null, `${path}.enumDescriptions`, ctx);
  }

  // children
  if (raw.children !== undefined && raw.children !== null) {
    if (type !== "object") {
      pushError(ctx, `${path}.children`, "只有 type 为 object 的字段/节点才能提供 children");
    } else if (!allowChildren) {
      pushError(ctx, `${path}.children`, "此处不支持嵌套 children（仅 JSON Body、响应 data 支持嵌套对象）");
    } else if (!Array.isArray(raw.children)) {
      pushError(ctx, `${path}.children`, "children 必须是字段数组");
    } else {
      node.children = normalizeFieldList(raw.children, `${path}.children`, ctx, {
        depth: depth + 1,
        location,
        allowChildren: true,
        allowItems: allowItems,
        allowFile: allowFile,
        fieldCounter,
      });
    }
  }

  // items
  if (type === "array") {
    if (!allowItems) {
      pushError(ctx, `${path}.items`, "此处不支持数组类型");
    } else if (raw.items === undefined || raw.items === null) {
      pushError(ctx, `${path}.items`, "type 为 array 时必须提供 items（描述数组元素类型）");
    } else if (typeof raw.items === "string") {
      const itemType = normalizeType(raw.items);
      if (itemType.error) {
        pushError(ctx, `${path}.items`, itemType.error);
      } else if (itemType.type === "file" && !allowFile) {
        pushError(ctx, `${path}.items`, "此处不支持 file 类型");
      } else if (itemType.type === "array" || itemType.type === "object") {
        pushError(
          ctx,
          `${path}.items`,
          `items 为 ${itemType.type} 时请使用对象形式以便描述子字段/元素类型`,
        );
      } else {
        const itemNode = makeEmptyNode(itemType.type);
        itemNode.format = itemType.format || "";
        node.items = itemNode;
      }
    } else {
      node.items = normalizeNode(raw.items, `${path}.items`, ctx, {
        isField: false,
        depth: depth + 1,
        allowedTypes,
        allowChildren: allowChildren,
        allowItems: allowItems,
        allowFile: allowFile,
        location,
        fieldCounter,
      });
    }
  } else if (raw.items !== undefined && raw.items !== null) {
    pushError(ctx, `${path}.items`, "只有 type 为 array 的字段/节点才能提供 items");
  }

  return node;
}

function makeEmptyNode(type) {
  return {
    type,
    format: "",
    description: "",
    default: null,
    example: null,
    enum: null,
    enumDescriptions: null,
    children: null,
    items: null,
  };
}

function normalizeFieldList(rawList, path, ctx, options) {
  if (!Array.isArray(rawList)) {
    pushError(ctx, path, "字段列表必须是数组");
    return [];
  }
  if (rawList.length > 500) {
    pushError(ctx, path, "单层字段数量不能超过 500");
  }
  const result = [];
  const names = new Map();
  for (let i = 0; i < rawList.length; i += 1) {
    const itemPath = `${path}[${i}]`;
    const node = normalizeNode(rawList[i], itemPath, ctx, {
      ...options,
      isField: true,
      depth: options.depth,
    });
    if (!node) continue;
    const key = options.location === "header" ? node.name.toLowerCase() : node.name;
    if (node.name && names.has(key)) {
      pushError(
        ctx,
        itemPath,
        `字段名 "${node.name}" 重复（已在 ${names.get(key)} 定义过）`,
      );
    } else if (node.name) {
      names.set(key, itemPath);
    }
    result.push(node);
  }
  return result;
}

function normalizeParamList(rawList, path, ctx, { location }) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    pushError(ctx, path, `${location} 参数列表必须是数组`);
    return [];
  }
  if (rawList.length > 300) pushError(ctx, path, `${location} 参数数量不能超过 300`);
  const allowedTypes =
    location === "query"
      ? new Set(["string", "integer", "number", "boolean", "array", "any"])
      : new Set(["string", "integer", "number", "boolean", "any"]);
  const result = normalizeFieldList(rawList, path, ctx, {
    depth: 0,
    location,
    allowedTypes,
    allowChildren: false,
    allowItems: location === "query",
    allowFile: false,
    fieldCounter: null,
  });
  for (let i = 0; i < result.length; i += 1) {
    const param = result[i];
    const itemPath = `${path}[${i}]`;
    if (location === "path") {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(param.name)) {
        pushError(
          ctx,
          `${itemPath}.name`,
          `路径参数名 "${param.name}" 不合法（需以字母或下划线开头，仅含字母/数字/下划线）`,
        );
      }
      param.required = true;
    } else if (location === "query") {
      if (!/^[A-Za-z_][A-Za-z0-9_.\-[\]]*$/.test(param.name)) {
        pushError(
          ctx,
          `${itemPath}.name`,
          `query 参数名 "${param.name}" 不合法（建议仅使用字母、数字、下划线、点、短横线）`,
        );
      }
      if (param.type === "array") {
        if (!param.items) {
          // items 缺失错误已在 normalizeNode 中报出
        } else if (!["string", "integer", "number", "boolean"].includes(param.items.type)) {
          pushError(
            ctx,
            `${itemPath}.items`,
            "query 数组参数的元素类型仅支持 string / integer / number / boolean",
          );
        }
      }
    } else if (location === "header") {
      if (!/^[A-Za-z0-9_-]+$/.test(param.name)) {
        pushError(
          ctx,
          `${itemPath}.name`,
          `请求头名 "${param.name}" 不合法（仅允许字母、数字、下划线、短横线）`,
        );
      }
    }
    if (location === "path" && rawList[i] && rawList[i].required === false) {
      pushError(ctx, `${itemPath}.required`, "路径参数必须是必填（required: true 或省略）");
    }
    if (location === "header" && param.name.toLowerCase() === "content-type") {
      // Content-Type 允许出现，但提醒无需手写
      pushWarning(
        ctx,
        itemPath,
        "Content-Type 通常无需手写：YApi 会根据请求体类型自动补充或在发送时设置",
      );
    }
  }
  return result;
}

function normalizeBody(rawBody, path, ctx, { fieldCounter }) {
  if (rawBody === undefined || rawBody === null) return null;
  if (!isPlainObject(rawBody)) {
    pushError(ctx, path, "request.body 必须是对象");
    return null;
  }
  checkUnknownKeys(
    rawBody,
    new Set(["contentType", "required", "fields", "jsonSchema", "example", "description"]),
    path,
    ctx,
  );

  const hasFields = rawBody.fields !== undefined && rawBody.fields !== null;
  const hasJsonSchema = rawBody.jsonSchema !== undefined && rawBody.jsonSchema !== null;
  const hasExample = rawBody.example !== undefined;
  if (hasFields && hasJsonSchema) {
    pushError(ctx, `${path}.jsonSchema`, "request.body 不能同时提供 fields 与 jsonSchema");
  }
  if (hasFields && !Array.isArray(rawBody.fields)) {
    pushError(ctx, `${path}.fields`, "request.body.fields 必须是字段数组");
  }

  let contentTypeRaw = rawBody.contentType;
  if (contentTypeRaw !== undefined && contentTypeRaw !== null && contentTypeRaw !== "") {
    if (typeof contentTypeRaw !== "string") {
      pushError(ctx, `${path}.contentType`, "contentType 必须是字符串");
      contentTypeRaw = "";
    } else {
      const lowered = contentTypeRaw.trim().toLowerCase();
      contentTypeRaw = CONTENT_TYPE_ALIASES[lowered] || lowered;
      if (!BODY_CONTENT_TYPES.includes(contentTypeRaw)) {
        pushError(
          ctx,
          `${path}.contentType`,
          `contentType 仅支持 ${BODY_CONTENT_TYPES.join(" / ")}（也可写简写 json / form / multipart / text / xml），当前为 "${contentTypeRaw}"`,
        );
        contentTypeRaw = "";
      }
    }
  } else {
    contentTypeRaw = "";
  }

  if (rawBody.required !== undefined && typeof rawBody.required !== "boolean") {
    pushError(ctx, `${path}.required`, "request.body.required 必须是布尔值");
  }

  let description = "";
  if (rawBody.description !== undefined && rawBody.description !== null) {
    if (typeof rawBody.description !== "string") {
      pushError(ctx, `${path}.description`, "request.body.description 必须是字符串");
    } else {
      description = rawBody.description;
    }
  }

  // 推断 contentType
  let contentType = contentTypeRaw;
  let fields = [];
  let jsonSchema = null;
  if (hasFields && Array.isArray(rawBody.fields)) {
    const hasFile = rawBody.fields.some(
      (f) => isPlainObject(f) && typeof f.type === "string" && normalizeType(f.type).type === "file",
    );
    if (!contentType) contentType = hasFile ? "multipart/form-data" : "application/json";
  } else if (!contentType) {
    if (hasJsonSchema) contentType = "application/json";
    else if (hasExample && typeof rawBody.example === "string") contentType = "text/plain";
    else if (hasExample) contentType = "application/json";
  }

  if (!contentType) {
    if (!hasFields && !hasJsonSchema && !hasExample) {
      pushWarning(ctx, path, "request.body 未描述任何内容（没有 contentType/fields/jsonSchema/example）");
    }
    contentType = "";
  }

  if (contentType === "application/json") {
    if (hasFields) {
      fields = normalizeFieldList(rawBody.fields, `${path}.fields`, ctx, {
        depth: 0,
        location: "json-body",
        allowedTypes: new Set(["string", "integer", "number", "boolean", "array", "object", "any"]),
        allowChildren: true,
        allowItems: true,
        allowFile: false,
        fieldCounter,
      });
    } else if (!hasJsonSchema && !hasExample) {
      pushError(ctx, `${path}.fields`, "application/json 请求体需要提供 fields（推荐）或 jsonSchema / example");
    }
    if (hasJsonSchema) {
      if (!isPlainObject(rawBody.jsonSchema)) {
        pushError(ctx, `${path}.jsonSchema`, "jsonSchema 必须是 JSON Schema 对象");
      } else {
        const text = JSON.stringify(rawBody.jsonSchema);
        if (text.length > 200000) {
          pushError(ctx, `${path}.jsonSchema`, "jsonSchema 过大（序列化后不能超过 200000 字符）");
        } else {
          jsonSchema = cloneJson(rawBody.jsonSchema);
        }
      }
    }
  } else if (contentType === "application/x-www-form-urlencoded" || contentType === "multipart/form-data") {
    if (hasJsonSchema) {
      pushError(ctx, `${path}.jsonSchema`, "表单类型请求体不支持 jsonSchema，请使用 fields");
    }
    if (contentType === "multipart/form-data") {
      // 允许同时把表单字段放 query？这里只校验 fields
      if (hasFields) {
        fields = normalizeFieldList(rawBody.fields, `${path}.fields`, ctx, {
          depth: 0,
          location: "form",
          allowedTypes: new Set(["string", "integer", "number", "boolean", "file", "any"]),
          allowChildren: false,
          allowItems: false,
          allowFile: true,
          fieldCounter,
        });
      } else if (!hasExample) {
        pushWarning(ctx, `${path}.fields`, "multipart/form-data 请求体未提供 fields 字段列表");
      }
    } else {
      if (hasFields) {
        fields = normalizeFieldList(rawBody.fields, `${path}.fields`, ctx, {
          depth: 0,
          location: "form",
          allowedTypes: new Set(["string", "integer", "number", "boolean", "any"]),
          allowChildren: false,
          allowItems: false,
          allowFile: false,
          fieldCounter,
        });
      }
    }
  } else {
    // text/plain、application/xml
    if (hasFields) pushError(ctx, `${path}.fields`, `${contentType} 请求体不支持 fields，请使用 example 提供原文示例`);
    if (hasJsonSchema) pushError(ctx, `${path}.jsonSchema`, `${contentType} 请求体不支持 jsonSchema`);
    if (hasExample && typeof rawBody.example !== "string") {
      pushError(ctx, `${path}.example`, `${contentType} 请求体的 example 必须是字符串`);
    }
  }

  let example = null;
  if (hasExample) {
    example = cloneJson(rawBody.example);
  }

  return {
    contentType,
    required: rawBody.required === true,
    description,
    fields,
    jsonSchema,
    example,
  };
}

function normalizeResponse(rawResp, path, ctx, { defaultWrapper, fieldCounter }) {
  const wrapperDefault = defaultWrapper || "ps";
  if (rawResp === undefined || rawResp === null) {
    pushWarning(ctx, path, "未提供 response 描述，YApi 中响应体将为空");
    return {
      wrapper: wrapperDefault,
      isPage: false,
      successCode: 200,
      description: "",
      data: null,
      fields: null,
      example: null,
      errors: [],
      headers: [],
    };
  }
  if (!isPlainObject(rawResp)) {
    pushError(ctx, path, "response 必须是对象");
    return {
      wrapper: wrapperDefault,
      isPage: false,
      successCode: 200,
      description: "",
      data: null,
      fields: null,
      example: null,
      errors: [],
      headers: [],
    };
  }
  checkUnknownKeys(
    rawResp,
    new Set([
      "wrapper",
      "isPage",
      "successCode",
      "data",
      "fields",
      "example",
      "errors",
      "headers",
      "description",
    ]),
    path,
    ctx,
  );

  let wrapper = wrapperDefault;
  if (rawResp.wrapper !== undefined && rawResp.wrapper !== null) {
    if (typeof rawResp.wrapper !== "string" || !RESPONSE_WRAPPERS.includes(rawResp.wrapper.trim())) {
      pushError(
        ctx,
        `${path}.wrapper`,
        `response.wrapper 仅支持 ${RESPONSE_WRAPPERS.join(" / ")}（ps=示例平台统一包装 {code,msg,data}，none=无包装，custom=自定义包装）`,
      );
    } else {
      wrapper = rawResp.wrapper.trim();
    }
  }

  let description = "";
  if (rawResp.description !== undefined && rawResp.description !== null) {
    if (typeof rawResp.description !== "string") {
      pushError(ctx, `${path}.description`, "response.description 必须是字符串");
    } else {
      description = rawResp.description;
    }
  }

  let isPage = false;
  let successCode = 200;
  let data = null;
  let fields = null;
  let example = null;
  let errors = [];
  let headers = [];

  if (wrapper === "ps") {
    if (rawResp.isPage !== undefined && typeof rawResp.isPage !== "boolean") {
      pushError(ctx, `${path}.isPage`, "response.isPage 必须是布尔值");
    }
    isPage = rawResp.isPage === true;
    if (rawResp.successCode !== undefined && rawResp.successCode !== null) {
      if (!Number.isInteger(rawResp.successCode) || rawResp.successCode < 100 || rawResp.successCode > 599) {
        pushError(ctx, `${path}.successCode`, "response.successCode 必须是 100~599 的整数");
      } else {
        successCode = rawResp.successCode;
      }
    }
    if (rawResp.fields !== undefined && rawResp.fields !== null) {
      pushError(
        ctx,
        `${path}.fields`,
        "response.wrapper 为 ps 时请使用 response.data 描述 data 字段（不要使用 fields）",
      );
    }
    if (rawResp.data !== undefined && rawResp.data !== null) {
      if (Array.isArray(rawResp.data)) {
        data = normalizeNode(rawResp.data, `${path}.data`, ctx, {
          allowFieldArray: true,
          depth: 0,
          fieldCounter,
        });
      } else {
        data = normalizeNode(rawResp.data, `${path}.data`, ctx, {
          isField: false,
          depth: 0,
          allowedTypes: ALL_FIELD_TYPES,
          allowChildren: true,
          allowItems: true,
          allowFile: false,
          fieldCounter,
        });
      }
    }
  } else if (wrapper === "none") {
    if (rawResp.isPage !== undefined && rawResp.isPage !== null) {
      pushError(ctx, `${path}.isPage`, "wrapper 为 none 时请直接在 response.data 中描述分页结构，不要使用 isPage");
    }
    if (rawResp.successCode !== undefined && rawResp.successCode !== null) {
      pushError(ctx, `${path}.successCode`, "wrapper 为 none 时不要提供 successCode");
    }
    if (rawResp.fields !== undefined && rawResp.fields !== null) {
      pushError(ctx, `${path}.fields`, "wrapper 为 none 时请使用 response.data 描述整个响应体，不要使用 fields");
    }
    if (rawResp.data !== undefined && rawResp.data !== null) {
      data = normalizeNode(rawResp.data, `${path}.data`, ctx, {
        isField: false,
        depth: 0,
        allowedTypes: new Set(["string", "integer", "number", "boolean", "array", "object", "any"]),
        allowChildren: true,
        allowItems: true,
        allowFile: false,
        allowFieldArray: true,
        fieldCounter,
      });
    }
  } else if (wrapper === "custom") {
    if (rawResp.data !== undefined && rawResp.data !== null) {
      pushError(ctx, `${path}.data`, "wrapper 为 custom 时请使用 response.fields 描述完整的响应根字段");
    }
    if (rawResp.isPage !== undefined && rawResp.isPage !== null) {
      pushError(ctx, `${path}.isPage`, "wrapper 为 custom 时请在 response.fields 中自行描述分页字段");
    }
    if (rawResp.successCode !== undefined && rawResp.successCode !== null) {
      pushError(ctx, `${path}.successCode`, "wrapper 为 custom 时请在 response.fields 中自行描述状态码字段");
    }
    if (rawResp.fields === undefined || rawResp.fields === null) {
      pushError(ctx, `${path}.fields`, "wrapper 为 custom 时必须提供 response.fields（响应根字段列表）");
    } else {
      fields = normalizeFieldList(rawResp.fields, `${path}.fields`, ctx, {
        depth: 0,
        location: "response",
        allowedTypes: new Set(["string", "integer", "number", "boolean", "array", "object", "any"]),
        allowChildren: true,
        allowItems: true,
        allowFile: false,
        fieldCounter,
      });
    }
  }

  if (rawResp.example !== undefined) {
    example = cloneJson(rawResp.example);
    if (example !== null && typeof example !== "object" && typeof example !== "string") {
      pushWarning(ctx, `${path}.example`, "response.example 通常是对象、数组或字符串");
    }
  }

  if (rawResp.errors !== undefined && rawResp.errors !== null) {
    if (!Array.isArray(rawResp.errors)) {
      pushError(ctx, `${path}.errors`, "response.errors 必须是数组");
    } else {
      if (rawResp.errors.length > 100) pushError(ctx, `${path}.errors`, "response.errors 最多允许 100 项");
      const seenCodes = new Set();
      rawResp.errors.forEach((item, i) => {
        const itemPath = `${path}.errors[${i}]`;
        if (!isPlainObject(item)) {
          pushError(ctx, itemPath, "错误码项必须是对象 { code, message, description? }");
          return;
        }
        checkUnknownKeys(item, new Set(["code", "message", "description"]), itemPath, ctx);
        let code = item.code;
        if (code === undefined || code === null || code === "") {
          pushError(ctx, `${itemPath}.code`, "错误码 code 必填（数字或字符串）");
          code = "";
        } else if (typeof code !== "number" && typeof code !== "string") {
          pushError(ctx, `${itemPath}.code`, "错误码 code 必须是数字或字符串");
          code = String(code);
        } else if (typeof code === "string") {
          code = code.trim();
          if (!code) pushError(ctx, `${itemPath}.code`, "错误码 code 不能为空");
        }
        if (typeof item.message !== "string" || !item.message.trim()) {
          pushError(ctx, `${itemPath}.message`, "错误码 message 必填且必须是非空字符串");
        } else if (item.message.length > 300) {
          pushError(ctx, `${itemPath}.message`, "错误码 message 长度不能超过 300");
        }
        let errDesc = "";
        if (item.description !== undefined && item.description !== null) {
          if (typeof item.description !== "string") {
            pushError(ctx, `${itemPath}.description`, "错误码 description 必须是字符串");
          } else {
            errDesc = item.description;
          }
        }
        const key = `${String(code)}|${typeof item.message === "string" ? item.message.trim() : ""}`;
        if (key && seenCodes.has(key)) {
          pushWarning(ctx, `${itemPath}.code`, `错误码 ${String(code)} 与相同 message 重复定义`);
        }
        seenCodes.add(key);
        errors.push({
          code,
          message: typeof item.message === "string" ? item.message.trim() : "",
          description: errDesc,
        });
      });
    }
  }

  if (rawResp.headers !== undefined && rawResp.headers !== null) {
    headers = normalizeParamList(rawResp.headers, `${path}.headers`, ctx, { location: "header" });
    // 响应头 required 默认 false
    for (const h of headers) h.required = false;
  }

  return {
    wrapper,
    isPage,
    successCode,
    description,
    data,
    fields,
    example,
    errors,
    headers,
  };
}

function mergeDefaultHeaders(defaultHeaders, ownHeaders) {
  if (!defaultHeaders || defaultHeaders.length === 0) return ownHeaders;
  const ownNames = new Set(ownHeaders.map((h) => h.name.toLowerCase()));
  const merged = [];
  for (const h of defaultHeaders) {
    if (!ownNames.has(h.name.toLowerCase())) merged.push({ ...h });
  }
  merged.push(...ownHeaders);
  return merged;
}

function mergeTags(...lists) {
  const seen = new Set();
  const result = [];
  for (const list of lists) {
    for (const tag of list || []) {
      if (!seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
      }
    }
  }
  return result;
}

function normalizeStringArray(raw, path, ctx, { maxItems = 20, maxLength = 50 } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    pushError(ctx, path, "必须是字符串数组");
    return [];
  }
  const result = [];
  const seen = new Set();
  raw.forEach((item, i) => {
    if (typeof item !== "string" || !item.trim()) {
      pushError(ctx, `${path}[${i}]`, "数组元素必须是非空字符串");
      return;
    }
    const value = item.trim();
    if (value.length > maxLength) {
      pushError(ctx, `${path}[${i}]`, `单个标签长度不能超过 ${maxLength} 个字符`);
      return;
    }
    if (seen.has(value)) return;
    seen.add(value);
    result.push(value);
  });
  if (result.length > maxItems) {
    pushError(ctx, path, `标签数量不能超过 ${maxItems} 个`);
  }
  return result;
}

function normalizeProject(raw, ctx) {
  const project = { name: "", module: "", description: "", baseUrl: "", owner: "" };
  if (raw === undefined || raw === null) return project;
  if (!isPlainObject(raw)) {
    pushError(ctx, "project", "project 必须是对象");
    return project;
  }
  checkUnknownKeys(raw, new Set(["name", "module", "description", "baseUrl", "owner"]), "project", ctx);
  for (const key of ["name", "module", "description", "baseUrl", "owner"]) {
    if (raw[key] === undefined || raw[key] === null) continue;
    if (typeof raw[key] !== "string") {
      pushError(ctx, `project.${key}`, `project.${key} 必须是字符串`);
    } else {
      project[key] = raw[key];
    }
  }
  return project;
}

function normalizeDefaults(raw, ctx) {
  const defaults = {
    category: DEFAULT_CATEGORY,
    status: "developing",
    responseWrapper: "ps",
    headers: [],
    tags: [],
    author: "",
  };
  if (raw === undefined || raw === null) return defaults;
  if (!isPlainObject(raw)) {
    pushError(ctx, "defaults", "defaults 必须是对象");
    return defaults;
  }
  checkUnknownKeys(
    raw,
    new Set(["category", "status", "responseWrapper", "headers", "tags", "author"]),
    "defaults",
    ctx,
  );
  if (raw.category !== undefined && raw.category !== null) {
    if (typeof raw.category !== "string" || !raw.category.trim()) {
      pushError(ctx, "defaults.category", "defaults.category 必须是非空字符串");
    } else {
      defaults.category = raw.category.trim();
    }
  }
  if (raw.status !== undefined && raw.status !== null) {
    if (typeof raw.status !== "string" || !DOC_STATUSES.includes(raw.status.trim().toLowerCase())) {
      pushError(ctx, "defaults.status", `defaults.status 仅支持 ${DOC_STATUSES.join(" / ")}`);
    } else {
      defaults.status = raw.status.trim().toLowerCase();
    }
  }
  if (raw.responseWrapper !== undefined && raw.responseWrapper !== null) {
    if (typeof raw.responseWrapper !== "string" || !RESPONSE_WRAPPERS.includes(raw.responseWrapper.trim())) {
      pushError(
        ctx,
        "defaults.responseWrapper",
        `defaults.responseWrapper 仅支持 ${RESPONSE_WRAPPERS.join(" / ")}`,
      );
    } else {
      defaults.responseWrapper = raw.responseWrapper.trim();
    }
  }
  if (raw.headers !== undefined && raw.headers !== null) {
    defaults.headers = normalizeParamList(raw.headers, "defaults.headers", ctx, { location: "header" });
    for (const h of defaults.headers) h.required = false;
  }
  if (raw.tags !== undefined && raw.tags !== null) {
    defaults.tags = normalizeStringArray(raw.tags, "defaults.tags", ctx);
  }
  if (raw.author !== undefined && raw.author !== null) {
    if (typeof raw.author !== "string") pushError(ctx, "defaults.author", "defaults.author 必须是字符串");
    else defaults.author = raw.author.slice(0, 100);
  }
  return defaults;
}

function normalizeDictionaries(raw, ctx) {
  const result = [];
  if (raw === undefined || raw === null) return result;
  if (!Array.isArray(raw)) {
    pushError(ctx, "dictionaries", "dictionaries 必须是数组");
    return result;
  }
  if (raw.length > 100) pushError(ctx, "dictionaries", "dictionaries 最多允许 100 个字典");
  const seenNames = new Set();
  raw.forEach((item, i) => {
    const path = `dictionaries[${i}]`;
    if (!isPlainObject(item)) {
      pushError(ctx, path, "字典定义必须是对象 { name, description?, items }");
      return;
    }
    checkUnknownKeys(item, new Set(["name", "description", "items"]), path, ctx);
    if (typeof item.name !== "string" || !item.name.trim()) {
      pushError(ctx, `${path}.name`, "字典 name 必填且必须是非空字符串");
      return;
    }
    const name = item.name.trim();
    if (name.length > 100) pushError(ctx, `${path}.name`, "字典 name 长度不能超过 100");
    if (seenNames.has(name)) {
      pushError(ctx, `${path}.name`, `字典名 "${name}" 重复`);
      return;
    }
    seenNames.add(name);
    let description = "";
    if (item.description !== undefined && item.description !== null) {
      if (typeof item.description !== "string") pushError(ctx, `${path}.description`, "字典 description 必须是字符串");
      else description = item.description;
    }
    const items = [];
    if (!Array.isArray(item.items) || item.items.length === 0) {
      pushError(ctx, `${path}.items`, "字典 items 必须是非空数组（每项 { value, label?, description? }）");
    } else {
      if (item.items.length > 200) pushError(ctx, `${path}.items`, "字典 items 最多允许 200 项");
      const seenValues = new Set();
      item.items.forEach((entry, j) => {
        const itemPath = `${path}.items[${j}]`;
        if (!isPlainObject(entry)) {
          pushError(ctx, itemPath, "字典项必须是对象 { value, label?, description? }");
          return;
        }
        checkUnknownKeys(entry, new Set(["value", "label", "description"]), itemPath, ctx);
        const value = entry.value;
        if (value === undefined || value === null || typeof value === "object") {
          pushError(ctx, `${itemPath}.value`, "字典项 value 必填，且只能是字符串、数字或布尔值");
          return;
        }
        const key = `${typeof value}:${String(value)}`;
        if (seenValues.has(key)) {
          pushError(ctx, `${itemPath}.value`, `字典值 ${JSON.stringify(value)} 重复`);
          return;
        }
        seenValues.add(key);
        let label = "";
        let itemDesc = "";
        if (entry.label !== undefined && entry.label !== null) {
          if (typeof entry.label !== "string") pushError(ctx, `${itemPath}.label`, "字典项 label 必须是字符串");
          else label = entry.label;
        }
        if (entry.description !== undefined && entry.description !== null) {
          if (typeof entry.description !== "string") pushError(ctx, `${itemPath}.description`, "字典项 description 必须是字符串");
          else itemDesc = entry.description;
        }
        items.push({ value, label, description: itemDesc });
      });
    }
    result.push({ name, description, items });
  });
  return result;
}

function normalizeCategories(raw, ctx) {
  const result = [];
  if (raw === undefined || raw === null) return result;
  if (!Array.isArray(raw)) {
    pushError(ctx, "categories", "categories 必须是数组（每项 { name, description?, order? }）");
    return result;
  }
  const names = new Map();
  raw.forEach((item, i) => {
    const path = `categories[${i}]`;
    if (typeof item === "string") {
      // 允许简写为字符串数组
      const name = item.trim();
      if (!name) {
        pushError(ctx, path, "分类名不能为空");
        return;
      }
      if (names.has(name)) {
        pushError(ctx, path, `分类名 "${name}" 重复`);
        return;
      }
      names.set(name, true);
      result.push({ name, description: "", order: result.length });
      return;
    }
    if (!isPlainObject(item)) {
      pushError(ctx, path, "分类定义必须是对象 { name, description?, order? } 或字符串");
      return;
    }
    checkUnknownKeys(item, new Set(["name", "description", "desc", "order"]), path, ctx);
    if (typeof item.name !== "string" || !item.name.trim()) {
      pushError(ctx, `${path}.name`, "分类 name 必填且必须是非空字符串");
      return;
    }
    const name = item.name.trim();
    if (name.length > 100) pushError(ctx, `${path}.name`, "分类 name 长度不能超过 100");
    if (names.has(name)) {
      pushError(ctx, `${path}.name`, `分类名 "${name}" 重复`);
      return;
    }
    names.set(name, true);
    let description = "";
    const rawDesc = item.description !== undefined ? item.description : item.desc;
    if (rawDesc !== undefined && rawDesc !== null) {
      if (typeof rawDesc !== "string") pushError(ctx, `${path}.description`, "分类 description 必须是字符串");
      else description = rawDesc;
    }
    let order = result.length;
    if (item.order !== undefined && item.order !== null) {
      if (!Number.isInteger(item.order)) pushError(ctx, `${path}.order`, "分类 order 必须是整数");
      else order = item.order;
    }
    result.push({ name, description, order });
  });
  return result;
}

// 前端调用片段（frontend，可选）：TS 接口服务函数 + 请求/响应类型定义
function normalizeFrontend(raw, path, ctx) {
  if (raw === undefined || raw === null) return null;
  if (!isPlainObject(raw)) {
    pushError(
      ctx,
      path,
      "frontend 必须是对象（支持字段：repo、serviceFile、serviceCode、typesFile、typesCode、notes）",
    );
    return null;
  }
  checkUnknownKeys(raw, new Set(FRONTEND_KEYS), path, ctx);
  const result = { repo: "", serviceFile: "", serviceCode: "", typesFile: "", typesCode: "", notes: "" };
  const hasServiceField = raw.serviceCode !== undefined && raw.serviceCode !== null;
  const hasTypesField = raw.typesCode !== undefined && raw.typesCode !== null;
  for (const key of FRONTEND_KEYS) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    const cfg = FRONTEND_FIELD_LIMITS[key];
    if (typeof value !== "string") {
      pushError(ctx, `${path}.${key}`, `frontend.${key}（${cfg.label}）必须是字符串`);
      continue;
    }
    const isCode = key === "serviceCode" || key === "typesCode";
    let text = isCode ? value.replace(/\r\n?/g, "\n").replace(/\s+$/g, "") : value.trim();
    if (!text.trim()) {
      pushError(
        ctx,
        `${path}.${key}`,
        `frontend.${key}（${cfg.label}）提供了字符串但内容为空；不需要时请省略该字段`,
      );
      continue;
    }
    if (text.length > cfg.max) {
      pushError(
        ctx,
        `${path}.${key}`,
        `frontend.${key}（${cfg.label}）长度不能超过 ${cfg.max} 个字符（当前 ${text.length}）`,
      );
      continue;
    }
    result[key] = text;
  }
  if (!hasServiceField && !hasTypesField) {
    pushError(ctx, path, "frontend 至少需要提供 serviceCode（接口服务函数）或 typesCode（请求/响应类型定义）之一");
    return result;
  }
  if (result.serviceFile && !result.serviceCode && result.typesCode) {
    pushWarning(ctx, `${path}.serviceFile`, "提供了 frontend.serviceFile 但未提供 frontend.serviceCode（仅类型片段）");
  }
  if (result.typesFile && !result.typesCode && result.serviceCode) {
    pushWarning(ctx, `${path}.typesFile`, "提供了 frontend.typesFile 但未提供 frontend.typesCode（仅服务函数片段）");
  }
  return result;
}

function normalizeInterface(raw, idx, ctx, docDefaults, fieldCounter) {
  const basePath = `interfaces[${idx}]`;
  if (!isPlainObject(raw)) {
    pushError(ctx, basePath, "接口定义必须是对象");
    return null;
  }
  checkUnknownKeys(
    raw,
    new Set([
      "title",
      "method",
      "path",
      "operationId",
      "category",
      "summary",
      "description",
      "notes",
      "status",
      "deprecated",
      "tags",
      "author",
      "request",
      "response",
      "frontend",
    ]),
    basePath,
    ctx,
  );

  // title
  let title = "";
  if (typeof raw.title !== "string" || !raw.title.trim()) {
    pushError(ctx, `${basePath}.title`, "接口标题 title 必填且必须是非空字符串");
  } else {
    title = raw.title.trim();
    if (title.length > 200) {
      pushError(ctx, `${basePath}.title`, "接口标题 title 长度不能超过 200 个字符");
      title = title.slice(0, 200);
    }
  }

  // method
  let method = "";
  if (typeof raw.method !== "string" || !raw.method.trim()) {
    pushError(ctx, `${basePath}.method`, `请求方法 method 必填（${HTTP_METHODS.join(" / ")}）`);
  } else {
    const m = normalizeMethod(raw.method);
    if (!m) {
      pushError(
        ctx,
        `${basePath}.method`,
        `method 仅支持 ${HTTP_METHODS.join(" / ")}，当前为 "${raw.method}"`,
      );
    } else {
      method = m;
    }
  }

  // path
  let pathValue = "";
  let pathParamNames = [];
  if (typeof raw.path !== "string" || !raw.path.trim()) {
    pushError(ctx, `${basePath}.path`, "接口路径 path 必填且必须是非空字符串");
  } else {
    const p = normalizePath(raw.path);
    if (p.error) {
      pushError(ctx, `${basePath}.path`, p.error);
    } else {
      pathValue = p.path;
      pathParamNames = p.paramNames;
    }
  }

  // category
  let category = docDefaults.category;
  if (raw.category !== undefined && raw.category !== null) {
    if (typeof raw.category !== "string" || !raw.category.trim()) {
      pushError(ctx, `${basePath}.category`, "category 必须是非空字符串");
    } else if (raw.category.trim().length > 100) {
      pushError(ctx, `${basePath}.category`, "category 长度不能超过 100 个字符");
    } else {
      category = raw.category.trim();
    }
  }

  // status / deprecated
  let status = docDefaults.status;
  let statusExplicit = false;
  if (raw.status !== undefined && raw.status !== null) {
    if (typeof raw.status !== "string" || !DOC_STATUSES.includes(raw.status.trim().toLowerCase())) {
      pushError(ctx, `${basePath}.status`, `status 仅支持 ${DOC_STATUSES.join(" / ")}，当前为 ${JSON.stringify(raw.status)}`);
    } else {
      status = raw.status.trim().toLowerCase();
      statusExplicit = true;
    }
  }
  let deprecated = false;
  if (raw.deprecated !== undefined && typeof raw.deprecated !== "boolean") {
    pushError(ctx, `${basePath}.deprecated`, "deprecated 必须是布尔值");
  } else if (raw.deprecated === true) {
    deprecated = true;
    if (statusExplicit && status !== "deprecated") {
      pushWarning(ctx, `${basePath}.deprecated`, "deprecated=true 与 status 冲突，已按 deprecated 处理（status=deprecated）");
    }
    status = "deprecated";
  } else if (status === "deprecated") {
    deprecated = true;
  }

  // 字符串字段
  const readOptString = (key, maxLen, def = "") => {
    if (raw[key] === undefined || raw[key] === null) return def;
    if (typeof raw[key] !== "string") {
      pushError(ctx, `${basePath}.${key}`, `${key} 必须是字符串`);
      return def;
    }
    if (raw[key].length > maxLen) {
      pushError(ctx, `${basePath}.${key}`, `${key} 长度不能超过 ${maxLen} 个字符`);
      return raw[key].slice(0, maxLen);
    }
    return raw[key];
  };
  const summary = readOptString("summary", 200, "");
  const description = readOptString("description", 100000, "");
  const notes = readOptString("notes", 20000, "");
  const author = readOptString("author", 100, docDefaults.author);

  let operationId = "";
  if (raw.operationId !== undefined && raw.operationId !== null) {
    if (typeof raw.operationId !== "string" || !raw.operationId.trim()) {
      pushError(ctx, `${basePath}.operationId`, "operationId 必须是非空字符串");
    } else if (raw.operationId.trim().length > 100) {
      pushError(ctx, `${basePath}.operationId`, "operationId 长度不能超过 100");
    } else {
      operationId = raw.operationId.trim();
    }
  }

  // tags
  let rawTags = [];
  if (raw.tags !== undefined && raw.tags !== null) {
    if (!Array.isArray(raw.tags)) {
      pushError(ctx, `${basePath}.tags`, "tags 必须是字符串数组");
    } else {
      rawTags = normalizeStringArray(raw.tags, `${basePath}.tags`, ctx);
    }
  }
  const tags = mergeTags(docDefaults.tags, rawTags);

  // request
  const request = {
    headers: [],
    query: [],
    pathParams: [],
    body: null,
    example: null,
  };
  if (raw.request !== undefined && raw.request !== null) {
    if (!isPlainObject(raw.request)) {
      pushError(ctx, `${basePath}.request`, "request 必须是对象");
    } else {
      const r = raw.request;
      checkUnknownKeys(r, new Set(["headers", "query", "pathParams", "body", "example"]), `${basePath}.request`, ctx);
      const ownHeaders = normalizeParamList(r.headers, `${basePath}.request.headers`, ctx, {
        location: "header",
      });
      for (const h of ownHeaders) {
        // headers 默认必填？YApi required 默认 '1' 但文档中 header 的 required 语义按作者给出的布尔值为准（默认 false）
        h.required = h.required === true;
      }
      request.headers = mergeDefaultHeaders(docDefaults.headers, ownHeaders);
      request.query = normalizeParamList(r.query, `${basePath}.request.query`, ctx, {
        location: "query",
      });
      const pathParamsRaw = normalizeParamList(
        r.pathParams,
        `${basePath}.request.pathParams`,
        ctx,
        { location: "path" },
      );
      // 与 path 中的参数对齐
      const defined = new Map(pathParamsRaw.map((p) => [p.name, p]));
      for (const name of pathParamNames) {
        if (!defined.has(name)) {
          pushWarning(
            ctx,
            `${basePath}.request.pathParams`,
            `路径参数 "${name}" 未在 request.pathParams 中定义，已自动补充为必填字符串参数`,
          );
          defined.set(name, {
            name,
            type: "string",
            format: "",
            description: "",
            default: null,
            example: null,
            enum: null,
            enumDescriptions: null,
            required: true,
            children: null,
            items: null,
          });
        }
      }
      for (const p of pathParamsRaw) {
        if (!pathParamNames.includes(p.name)) {
          pushError(
            ctx,
            `${basePath}.request.pathParams`,
            `request.pathParams 定义了路径参数 "${p.name}"，但 path "${pathValue || raw.path}" 中不存在 {${p.name}}`,
          );
        }
      }
      request.pathParams = pathParamNames
        .map((name) => defined.get(name))
        .filter(Boolean)
        .map((p) => ({ ...p, required: true }));
      request.body = normalizeBody(r.body, `${basePath}.request.body`, ctx, { fieldCounter });
      if (r.example !== undefined) request.example = cloneJson(r.example);
    }
  } else {
    request.headers = mergeDefaultHeaders(docDefaults.headers, []);
    // path 上声明了参数但完全没有 request 时也补齐
    if (pathParamNames.length > 0) {
      request.pathParams = pathParamNames.map((name) => ({
        name,
        type: "string",
        format: "",
        description: "",
        default: null,
        example: null,
        enum: null,
        enumDescriptions: null,
        required: true,
        children: null,
        items: null,
      }));
      pushWarning(
        ctx,
        `${basePath}.request.pathParams`,
        `路径参数 ${pathParamNames.map((n) => `{${n}}`).join("、")} 未在 request.pathParams 中定义，已自动补充为必填字符串参数`,
      );
    }
  }
  // 如果没有 path 参数但 request.pathParams 给了（上面 error 已报）

  const response = normalizeResponse(raw.response, `${basePath}.response`, ctx, {
    defaultWrapper: docDefaults.responseWrapper,
    fieldCounter,
  });
  const frontend = normalizeFrontend(raw.frontend, `${basePath}.frontend`, ctx);

  return {
    title,
    method,
    path: pathValue,
    operationId,
    category,
    summary,
    description,
    notes,
    status,
    deprecated,
    tags,
    author,
    request,
    response,
    frontend,
  };
}

// 解包/识别输入形态，返回原始文档与接口列表
function detectInputShape(input, ctx) {
  if (Array.isArray(input)) {
    if (input.length === 0) {
      pushError(ctx, "", "接口数组不能为空");
    }
    return { doc: {}, interfaces: input };
  }
  if (!isPlainObject(input)) {
    pushError(ctx, "", "文档顶层必须是对象或数组");
    return null;
  }
  if (Array.isArray(input.docs)) {
    // 包裹对象：{ docs: [接口或文档, ...] }
    const wrappedCtxKeys = new Set(["docs", "docVersion", "project", "defaults", "categories", "dictionaries"]);
    checkUnknownKeys(input, wrappedCtxKeys, "", ctx);
    if (input.docs.length === 0) pushError(ctx, "docs", "docs 数组不能为空");
    const merged = {
      docVersion: input.docVersion,
      project: input.project,
      defaults: input.defaults,
      categories: [],
      dictionaries: [],
      interfaces: [],
    };
    const dictNames = new Set();
    input.docs.forEach((item, i) => {
      const p = `docs[${i}]`;
      if (!isPlainObject(item)) {
        pushError(ctx, p, "docs 数组元素必须是接口对象或文档对象");
        return;
      }
      if (Array.isArray(item.interfaces)) {
        const allowedDocKeys = new Set([
          "docVersion",
          "project",
          "defaults",
          "categories",
          "dictionaries",
          "interfaces",
        ]);
        checkUnknownKeys(item, allowedDocKeys, p, ctx);
        if (Array.isArray(item.categories)) {
          for (const c of item.categories) merged.categories.push(c);
        }
        if (Array.isArray(item.dictionaries)) {
          for (const d of item.dictionaries) {
            const key = isPlainObject(d) ? d.name : d;
            if (key && dictNames.has(key)) {
              pushError(ctx, p, `字典名 "${key}" 在包裹文档中重复`);
            } else if (key) {
              dictNames.add(key);
              merged.dictionaries.push(d);
            }
          }
        }
        if (!merged.project || Object.keys(merged.project || {}).length === 0) {
          if (item.project) merged.project = item.project;
        }
        item.interfaces.forEach((iface, j) => merged.interfaces.push(iface));
      } else {
        merged.interfaces.push(item);
      }
    });
    return { doc: merged, interfaces: merged.interfaces };
  }
  if (isPlainObject(input.document) && !Array.isArray(input.interfaces) && !Array.isArray(input.docs)) {
    const keys = Object.keys(input).filter((k) => k !== "document" && !k.startsWith("x-"));
    if (keys.length === 0) return detectInputShape(input.document, ctx);
  }
  if (Array.isArray(input.interfaces)) {
    return { doc: input, interfaces: input.interfaces };
  }
  if (
    typeof input.method === "string" &&
    (typeof input.path === "string" || typeof input.title === "string")
  ) {
    return { doc: {}, interfaces: [input] };
  }
  if (isPlainObject(input.api)) return detectInputShape(input.api, ctx);
  if (isPlainObject(input.interface)) return detectInputShape(input.interface, ctx);
  pushError(
    ctx,
    "",
    "无法识别文档结构：应为接口对象（含 title/method/path）、接口数组、包含 interfaces 的文档对象，或 { docs: [...] } 包裹对象",
  );
  return null;
}

export function parseJsonInput(input) {
  if (typeof input === "string") {
    const trimmed = input.replace(/^\uFEFF/, "").trim();
    if (!trimmed) return { error: "文档内容为空" };
    const bytes = Buffer.byteLength(trimmed, "utf8");
    if (bytes > MAX_DOC_BYTES) {
      return { error: `文档内容过大（${bytes} 字节，上限 ${MAX_DOC_BYTES} 字节）` };
    }
    try {
      return { value: JSON.parse(trimmed) };
    } catch (error) {
      return { error: `文档不是合法 JSON：${error && error.message ? error.message : "解析失败"}` };
    }
  }
  if (input === undefined || input === null) return { error: "缺少文档内容（docs 或 filePath）" };
  if (typeof input !== "object") return { error: "文档必须是 JSON 对象、数组或 JSON 字符串" };
  try {
    const bytes = Buffer.byteLength(JSON.stringify(input), "utf8");
    if (bytes > MAX_DOC_BYTES) {
      return { error: `文档内容过大（${bytes} 字节，上限 ${MAX_DOC_BYTES} 字节）` };
    }
  } catch {
    return { error: "文档包含不可序列化的内容" };
  }
  return { value: input };
}

export function validateAndNormalizeDocs(input) {
  const ctx = { errors: [], warnings: [], errorTotal: 0, warningTotal: 0 };
  const parsed = parseJsonInput(input);
  if (parsed.error) {
    pushError(ctx, "", parsed.error);
    return {
      ok: false,
      errors: ctx.errors,
      warnings: ctx.warnings,
      errorsTruncated: ctx.errorTotal > ctx.errors.length,
      warningsTruncated: ctx.warningTotal > ctx.warnings.length,
      normalized: null,
      stats: null,
    };
  }
  const value = parsed.value;
  const shape = detectInputShape(value, ctx);
  if (!shape) {
    return {
      ok: false,
      errors: ctx.errors,
      warnings: ctx.warnings,
      errorsTruncated: ctx.errorTotal > ctx.errors.length,
      warningsTruncated: ctx.warningTotal > ctx.warnings.length,
      normalized: null,
      stats: null,
    };
  }
  const doc = shape.doc || {};

  let docVersion = DOC_VERSION;
  if (doc.docVersion !== undefined && doc.docVersion !== null) {
    if (typeof doc.docVersion !== "string" || !doc.docVersion.trim()) {
      pushError(ctx, "docVersion", "docVersion 必须是字符串");
    } else if (doc.docVersion.trim() !== DOC_VERSION) {
      pushError(
        ctx,
        "docVersion",
        `不支持的文档格式版本 "${doc.docVersion}"（当前工具支持 "${DOC_VERSION}"）`,
      );
    } else {
      docVersion = DOC_VERSION;
    }
  }

  const docAllowedKeys = new Set([
    "docVersion",
    "project",
    "defaults",
    "categories",
    "dictionaries",
    "interfaces",
    "description",
  ]);
  if (shape.doc === value || Array.isArray(doc.interfaces)) {
    checkUnknownKeys(doc, docAllowedKeys, "", ctx);
  }
  let docDescription = "";
  if (doc.description !== undefined && doc.description !== null) {
    if (typeof doc.description !== "string") {
      pushError(ctx, "description", "文档 description 必须是字符串");
    } else {
      docDescription = doc.description;
    }
  }

  const project = normalizeProject(doc.project, ctx);
  const defaults = normalizeDefaults(doc.defaults, ctx);
  const dictionaries = normalizeDictionaries(doc.dictionaries, ctx);
  const categories = normalizeCategories(doc.categories, ctx);
  ctx.dictionaries = dictionaries;

  const interfacesRaw = shape.interfaces;
  if (!Array.isArray(interfacesRaw)) {
    pushError(ctx, "interfaces", "interfaces 必须是数组");
    interfacesRaw = [];
  }
  if (interfacesRaw.length === 0) {
    pushError(ctx, "interfaces", "interfaces 不能为空，至少需要一个接口");
  }
  if (interfacesRaw.length > MAX_INTERFACES) {
    pushError(ctx, "interfaces", `接口数量（${interfacesRaw.length}）超过上限 ${MAX_INTERFACES}`);
  }

  const interfaces = [];
  const seenKeys = new Map();
  const seenOperationIds = new Map();
  for (let i = 0; i < interfacesRaw.length && i < MAX_INTERFACES; i += 1) {
    const fieldCounter = { count: 0, overflowReported: false };
    const iface = normalizeInterface(interfacesRaw[i], i, ctx, defaults, fieldCounter);
    if (!iface) continue;
    if (iface.method && iface.path) {
      const key = `${iface.method} ${iface.path}`;
      if (seenKeys.has(key)) {
        pushError(
          ctx,
          `interfaces[${i}]`,
          `接口重复：${key} 已在 interfaces[${seenKeys.get(key)}] 定义过（同一文档中 method + path 必须唯一）`,
        );
      } else {
        seenKeys.set(key, i);
      }
    }
    if (iface.operationId) {
      if (seenOperationIds.has(iface.operationId)) {
        pushError(
          ctx,
          `interfaces[${i}].operationId`,
          `operationId "${iface.operationId}" 重复（已在 interfaces[${seenOperationIds.get(iface.operationId)}] 使用）`,
        );
      } else {
        seenOperationIds.set(iface.operationId, i);
      }
    }
    interfaces.push(iface);
  }

  // 分类自动补全：接口引用但未在 categories 声明的分类自动追加（并记录 warning）
  const knownCategories = new Map(categories.map((c) => [c.name, c]));
  const ensureCategory = (name, pathLabel) => {
    if (knownCategories.has(name)) return;
    const entry = { name, description: "", order: categories.length };
    categories.push(entry);
    knownCategories.set(name, entry);
    if (name !== DEFAULT_CATEGORY) {
      pushWarning(ctx, pathLabel, `分类 "${name}" 未在顶层 categories 中声明，已自动补全`);
    }
  };
  ensureCategory(defaults.category, "defaults.category");
  for (let i = 0; i < interfaces.length; i += 1) {
    ensureCategory(interfaces[i].category, `interfaces[${i}].category`);
  }

  const totalFields = interfaces.reduce((acc, item) => acc + countFields(item), 0);
  const normalized = {
    docVersion,
    description: docDescription,
    project,
    defaults,
    categories,
    dictionaries,
    interfaces,
  };

  const ok = ctx.errorTotal === 0;
  return {
    ok,
    errors: ctx.errors,
    warnings: ctx.warnings,
    errorsTruncated: ctx.errorTotal > ctx.errors.length,
    warningsTruncated: ctx.warningTotal > ctx.warnings.length,
    normalized: ok ? normalized : null,
    stats: {
      interfaces: interfaces.length,
      categories: categories.length,
      dictionaries: dictionaries.length,
      fields: totalFields,
      errors: ctx.errorTotal,
      warnings: ctx.warningTotal,
    },
  };
}

function countNodeFields(node) {
  if (!node) return 0;
  let count = 0;
  if (node.children) {
    for (const child of node.children) {
      count += 1 + countNodeFields(child);
    }
  }
  if (node.items) count += countNodeFields(node.items);
  return count;
}

function countFields(iface) {
  let count = 0;
  const req = iface.request;
  count += req.headers.length + req.query.length + req.pathParams.length;
  if (req.body) {
    for (const f of req.body.fields) count += 1 + countNodeFields(f);
  }
  const res = iface.response;
  if (res.data) count += countNodeFields(res.data);
  if (res.fields) {
    for (const f of res.fields) count += 1 + countNodeFields(f);
  }
  count += res.headers.length;
  return count;
}
