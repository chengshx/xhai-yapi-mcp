// MCP 工具定义与运行时：工具名统一 yapi_*，所有业务失败返回 { ok:false, code, error }，不包含凭据。
import {
  CREATOR,
  FORMAT_VERSION,
  PKG_NAME,
  PKG_VERSION,
  loadConfig,
  redactText,
} from "./config.mjs";
import {
  applySync,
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
} from "./sync.mjs";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
const LOCAL_READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const LOCAL_WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const REMOTE_WRITE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

const DOCS_SCHEMA = {
  description:
    "示例平台接口文档数据：支持单个接口对象、接口数组、完整文档对象（含 interfaces），或直接传 JSON 字符串。格式见 docs/PS_API_DOC_FORMAT.md",
};
const FILE_PATH_SCHEMA = {
  type: "string",
  description: "本地示例平台接口文档 JSON 文件路径（与 docs 二选一；读取上限 2MB）",
};

export const TOOL_DEFS = [
  {
    name: "yapi_health_check",
    description:
      "检查 YApi 连通性与本地配置（不泄露 token/密码）：探测 baseUrl 的 /api/user/status，返回 reachable/yapiDetected/auth 配置摘要与待审核数量；可选 checkAuth=true 验证 token 或登录账号是否可用。",
    inputSchema: {
      type: "object",
      properties: {
        checkAuth: {
          type: "boolean",
          description: "是否额外验证 YApi 认证（token 或 email/password 登录）；默认 false",
        },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: "yapi_status",
    description:
      "返回本地配置摘要与待审核统计（不访问 YApi、不返回 token/密码）：baseUrl、projectId、autoSync、requireReview、owner、mergeMode、pendingDir、格式版本、pendingCount。",
    inputSchema: { type: "object", properties: {} },
    annotations: LOCAL_READ_ONLY,
  },
  {
    name: "yapi_validate_docs",
    description:
      "校验并规范化示例平台接口文档 JSON（支持单接口/接口数组/文档对象/包裹对象）；返回中文错误路径 errors、warnings、统计与规范化结果。校验失败不会访问 YApi 或写入任何文件。",
    inputSchema: {
      type: "object",
      properties: {
        docs: DOCS_SCHEMA,
        filePath: FILE_PATH_SCHEMA,
        includeNormalized: {
          type: "boolean",
          description: "是否在结果中返回规范化后的文档，默认 true",
        },
      },
    },
    annotations: LOCAL_READ_ONLY,
  },
  {
    name: "yapi_preview_sync",
    description:
      "生成待审核同步草稿（不写入 YApi）：校验文档，按 YAPI_TOKEN 或登录态读取 YApi 现有接口并做 diff（create/update/unchanged + 变更摘要），把草稿写入 pending 目录并返回 pendingId、summary、interfaces、policy 与下一步指引。owner（默认程少）及开启审核时必须经此步骤后再 apply。",
    inputSchema: {
      type: "object",
      properties: {
        docs: DOCS_SCHEMA,
        filePath: FILE_PATH_SCHEMA,
        note: { type: "string", description: "变更备注/说明（会写入待审核草稿和 YApi 更新日志 message）" },
        requestedBy: {
          type: "string",
          description: "请求人（用于审核策略：owner 必须'先审后同步'，其他人在关闭审核且开启 autoSync 时可直接同步）；为空时按 owner 保守处理",
        },
      },
    },
    annotations: LOCAL_WRITE,
  },
  {
    name: "yapi_apply_sync",
    description:
      "应用待审核草稿写入 YApi（merge 模式，绝不删除未出现在本次文档中的已有接口；重复同步幂等）。必须显式 confirm:true（或用 dryRun:true 只读预演）。默认要求先 yapi_preview_sync 生成 pendingId；仅当请求人非 owner、YAPI_REQUIRE_REVIEW=false 且 YAPI_AUTO_SYNC=true 时支持 docs/filePath + confirm:true 直接同步。已应用的草稿重复 apply 会幂等返回已有结果。",
    inputSchema: {
      type: "object",
      properties: {
        pendingId: { type: "string", description: "待审核草稿 ID（由 yapi_preview_sync 生成）" },
        docs: DOCS_SCHEMA,
        filePath: FILE_PATH_SCHEMA,
        confirm: {
          type: "boolean",
          description: "写入确认，必须为 true 才会向 YApi 发送写请求（dryRun=true 时可省略）",
        },
        dryRun: {
          type: "boolean",
          description: "true 时只做配置/校验/策略/只读 diff 并返回写入计划，不写 YApi、不修改草稿",
        },
        requestedBy: { type: "string", description: "直接同步（无 pendingId）时的请求人" },
        note: { type: "string", description: "直接同步（无 pendingId）时的备注" },
      },
    },
    annotations: REMOTE_WRITE,
  },
  {
    name: "yapi_list_pending",
    description:
      "列出待审核草稿（默认只列 status=pending；可传 status=applied/rejected/all）。返回摘要（id、status、summary、interfaces、applyResult 等），不返回完整 docs 除非 includeDocs=true。",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["pending", "applied", "rejected", "all"],
          description: "按状态过滤，默认 pending",
        },
        includeDocs: { type: "boolean", description: "是否返回规范化后的完整 docs，默认 false" },
      },
    },
    annotations: LOCAL_READ_ONLY,
  },
  {
    name: "yapi_get_pending",
    description: "读取单个待审核草稿的完整内容（含规范化 docs、diff interfaces、applyResult），供工作台审核 UI 展示。",
    inputSchema: {
      type: "object",
      properties: {
        pendingId: { type: "string", description: "待审核草稿 ID" },
      },
      required: ["pendingId"],
    },
    annotations: LOCAL_READ_ONLY,
  },
  {
    name: "yapi_reject_pending",
    description: "拒绝待审核草稿（pending → rejected）；已应用的草稿不能拒绝；重复拒绝幂等。",
    inputSchema: {
      type: "object",
      properties: {
        pendingId: { type: "string", description: "待审核草稿 ID" },
        reason: { type: "string", description: "拒绝原因（可选，最多 500 字符）" },
        rejectedBy: { type: "string", description: "拒绝人（可选）" },
      },
      required: ["pendingId"],
    },
    annotations: LOCAL_WRITE,
  },
  {
    name: "yapi_search_interfaces",
    description:
      "只读查询 YApi 项目接口（需要可用的 YAPI_TOKEN 或 YAPI_EMAIL/YAPI_PASSWORD 登录态）：按关键词（匹配标题/路径/方法/分类/标签，空格分词 AND）搜索，可按分类、method 过滤，返回接口摘要列表。",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "关键词（可为空表示列出全部，受 limit 限制）" },
        category: { type: "string", description: "按分类名精确过滤（可选）" },
        method: { type: "string", description: "按 HTTP 方法过滤，如 GET/POST（可选）" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "最多返回条数，默认 20" },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: "yapi_get_interface",
    description:
      "只读获取 YApi 接口详情（需要可用的 YAPI_TOKEN 或登录态）：按接口 id，或按 path（可配 method；未指定 method 且命中多个会要求指定 method）查询，返回参数/响应/markdown 等详情。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: ["integer", "string"], description: "YApi 接口 ID（与 path 二选一）" },
        path: { type: "string", description: "接口路径，如 /open/demoController/getDemoArea" },
        method: { type: "string", description: "HTTP 方法（配合 path 使用，可选）" },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: "yapi_list_categories",
    description: "只读列出 YApi 项目的接口分类及各分类下的接口数量。",
    inputSchema: { type: "object", properties: {} },
    annotations: READ_ONLY,
  },
  {
    name: "yapi_project_info",
    description: "只读获取 YApi 项目基本信息（项目名、basepath、类型、标签、分类列表），不返回项目环境变量与脚本。",
    inputSchema: { type: "object", properties: {} },
    annotations: READ_ONLY,
  },
];

export function listTools() {
  return TOOL_DEFS.map((tool) => ({ ...tool }));
}

function badRequest(message) {
  return { ok: false, code: "BAD_REQUEST", error: message };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optionalString(args, key, { maxLength = 4000 } = {}) {
  const value = args[key];
  if (value === undefined || value === null) return { value: "" };
  if (typeof value !== "string") return { error: `参数 ${key} 必须是字符串` };
  if (value.length > maxLength) return { error: `参数 ${key} 长度不能超过 ${maxLength} 个字符` };
  return { value };
}

function optionalBool(args, key, defaultValue) {
  const value = args[key];
  if (value === undefined || value === null) return { value: defaultValue };
  if (typeof value !== "boolean") return { error: `参数 ${key} 必须是布尔值 true / false` };
  return { value };
}

function checkDocsType(docs) {
  if (docs === undefined || docs === null) return null;
  if (typeof docs === "string" || typeof docs === "object") return null;
  return "参数 docs 必须是 JSON 对象、数组或 JSON 字符串";
}

export function createToolsRuntime(config, { configError = null, env = process.env } = {}) {
  let cfg = config;
  let cfgError = configError;
  if (!cfg && !cfgError) {
    try {
      cfg = loadConfig({ env });
    } catch (error) {
      cfgError = error;
    }
  }
  const redact = (text) => redactText(text, cfg || {});

  async function callTool(name, rawArgs) {
    if (typeof name !== "string" || !name.trim()) {
      return badRequest("缺少工具名 name");
    }
    let args = rawArgs;
    if (args === undefined || args === null) args = {};
    if (!isPlainObject(args)) {
      return badRequest("工具参数必须是 JSON 对象");
    }
    const known = TOOL_DEFS.some((tool) => tool.name === name);
    if (!known) {
      return {
        ok: false,
        code: "UNKNOWN_TOOL",
        error: `未知工具：${name}（可用工具：${TOOL_DEFS.map((t) => t.name).join("、")}）`,
      };
    }
    if (cfgError && name !== "yapi_validate_docs") {
      return {
        ok: false,
        code: "CONFIG",
        error: `配置加载失败：${redact(cfgError.message || String(cfgError))}`,
      };
    }
    try {
      switch (name) {
        case "yapi_health_check": {
          const checkAuth = optionalBool(args, "checkAuth", false);
          if (checkAuth.error) return badRequest(checkAuth.error);
          return await healthCheck(cfg, { checkAuth: checkAuth.value });
        }
        case "yapi_status":
          return getStatus(cfg);
        case "yapi_validate_docs": {
          const docsTypeError = checkDocsType(args.docs);
          if (docsTypeError) return badRequest(docsTypeError);
          const filePath = optionalString(args, "filePath", { maxLength: 1000 });
          if (filePath.error) return badRequest(filePath.error);
          const includeNormalized = optionalBool(args, "includeNormalized", true);
          if (includeNormalized.error) return badRequest(includeNormalized.error);
          const result = loadAndValidateDocs({
            docs: args.docs,
            filePath: filePath.value || undefined,
          });
          const out = {
            ok: result.ok,
            valid: result.ok,
            formatVersion: FORMAT_VERSION,
            errors: result.errors,
            warnings: result.warnings,
            errorsTruncated: Boolean(result.errorsTruncated),
            warningsTruncated: Boolean(result.warningsTruncated),
            stats: result.stats,
          };
          if (result.sourceFile) out.sourceFile = result.sourceFile;
          if (includeNormalized.value) out.normalized = result.normalized;
          if (!result.ok) out.error = `文档校验失败：共 ${result.errors.length}${result.errorsTruncated ? "+" : ""} 个错误`;
          return out;
        }
        case "yapi_preview_sync": {
          const docsTypeError = checkDocsType(args.docs);
          if (docsTypeError) return badRequest(docsTypeError);
          const filePath = optionalString(args, "filePath", { maxLength: 1000 });
          if (filePath.error) return badRequest(filePath.error);
          const note = optionalString(args, "note", { maxLength: 2000 });
          if (note.error) return badRequest(note.error);
          const requestedBy = optionalString(args, "requestedBy", { maxLength: 100 });
          if (requestedBy.error) return badRequest(requestedBy.error);
          if ((args.docs === undefined || args.docs === null) && !filePath.value) {
            return badRequest("缺少参数：请提供 docs（文档对象/数组/JSON 字符串）或 filePath（本地文件路径）");
          }
          return await previewSync(cfg, {
            docs: args.docs,
            filePath: filePath.value || undefined,
            note: note.value,
            requestedBy: requestedBy.value,
          });
        }
        case "yapi_apply_sync": {
          const docsTypeError = checkDocsType(args.docs);
          if (docsTypeError) return badRequest(docsTypeError);
          const pendingId = optionalString(args, "pendingId", { maxLength: 100 });
          if (pendingId.error) return badRequest(pendingId.error);
          const filePath = optionalString(args, "filePath", { maxLength: 1000 });
          if (filePath.error) return badRequest(filePath.error);
          const confirm = optionalBool(args, "confirm", undefined);
          if (confirm.error) return badRequest(confirm.error);
          const dryRun = optionalBool(args, "dryRun", false);
          if (dryRun.error) return badRequest(dryRun.error);
          const requestedBy = optionalString(args, "requestedBy", { maxLength: 100 });
          if (requestedBy.error) return badRequest(requestedBy.error);
          const note = optionalString(args, "note", { maxLength: 2000 });
          if (note.error) return badRequest(note.error);
          return await applySync(cfg, {
            pendingId: pendingId.value || undefined,
            docs: args.docs,
            filePath: filePath.value || undefined,
            confirm: confirm.value,
            dryRun: dryRun.value,
            requestedBy: requestedBy.value || undefined,
            note: note.value || undefined,
          });
        }
        case "yapi_list_pending": {
          const status = optionalString(args, "status", { maxLength: 20 });
          if (status.error) return badRequest(status.error);
          const includeDocs = optionalBool(args, "includeDocs", false);
          if (includeDocs.error) return badRequest(includeDocs.error);
          return listPending(cfg, {
            status: status.value || "pending",
            includeDocs: includeDocs.value,
          });
        }
        case "yapi_get_pending": {
          const pendingId = optionalString(args, "pendingId", { maxLength: 100 });
          if (pendingId.error) return badRequest(pendingId.error);
          if (!pendingId.value.trim()) return badRequest("缺少参数 pendingId");
          return getPending(cfg, { pendingId: pendingId.value.trim() });
        }
        case "yapi_reject_pending": {
          const pendingId = optionalString(args, "pendingId", { maxLength: 100 });
          if (pendingId.error) return badRequest(pendingId.error);
          if (!pendingId.value.trim()) return badRequest("缺少参数 pendingId");
          const reason = optionalString(args, "reason", { maxLength: 500 });
          if (reason.error) return badRequest(reason.error);
          const rejectedBy = optionalString(args, "rejectedBy", { maxLength: 100 });
          if (rejectedBy.error) return badRequest(rejectedBy.error);
          return rejectPending(cfg, {
            pendingId: pendingId.value.trim(),
            reason: reason.value,
            rejectedBy: rejectedBy.value,
          });
        }
        case "yapi_search_interfaces": {
          const keyword = optionalString(args, "keyword", { maxLength: 200 });
          if (keyword.error) return badRequest(keyword.error);
          const category = optionalString(args, "category", { maxLength: 100 });
          if (category.error) return badRequest(category.error);
          const method = optionalString(args, "method", { maxLength: 20 });
          if (method.error) return badRequest(method.error);
          let limit = 20;
          if (args.limit !== undefined && args.limit !== null) {
            if (!Number.isInteger(args.limit)) return badRequest("参数 limit 必须是 1~100 的整数");
            limit = args.limit;
          }
          return await searchInterfaces(cfg, {
            keyword: keyword.value,
            category: category.value,
            method: method.value,
            limit,
          });
        }
        case "yapi_get_interface": {
          if (args.id !== undefined && args.id !== null) {
            if (typeof args.id !== "number" && typeof args.id !== "string") {
              return badRequest("参数 id 必须是正整数或数字字符串");
            }
          }
          const path = optionalString(args, "path", { maxLength: 1000 });
          if (path.error) return badRequest(path.error);
          const method = optionalString(args, "method", { maxLength: 20 });
          if (method.error) return badRequest(method.error);
          if ((args.id === undefined || args.id === null) && !path.value.trim()) {
            return badRequest("缺少参数：请提供 id，或 path（可配 method）");
          }
          return await getInterfaceDetail(cfg, {
            id: args.id,
            path: path.value || undefined,
            method: method.value || undefined,
          });
        }
        case "yapi_list_categories":
          return await listCategories(cfg);
        case "yapi_project_info":
          return await projectInfo(cfg);
        default:
          return badRequest(`未知工具：${name}`);
      }
    } catch (error) {
      const code = error && typeof error.code === "string" ? error.code : "INTERNAL_ERROR";
      return {
        ok: false,
        code,
        error: redact(error && error.message ? error.message : String(error)),
      };
    }
  }

  return {
    toolCount: TOOL_DEFS.length,
    config: cfg || null,
    configError: cfgError,
    listTools,
    callTool,
  };
}

export { PKG_NAME, PKG_VERSION, CREATOR, FORMAT_VERSION };
