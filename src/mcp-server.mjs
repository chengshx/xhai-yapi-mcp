// 零依赖 MCP stdio 服务（newline-delimited JSON-RPC 2.0）
import readline from "node:readline";
import {
  CREATOR,
  FORMAT_VERSION,
  PKG_NAME,
  PKG_VERSION,
  loadConfig,
  maskEmail,
  redactText,
} from "./config.mjs";
import { createToolsRuntime, listTools } from "./tools.mjs";

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function toolResult(value, isError = false) {
  let text;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value ?? null, null, 2);
    } catch {
      text = String(value);
    }
  }
  const result = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  return result;
}

export function instructionsText(runtime) {
  const cfg = runtime?.config;
  const describe = cfg
    ? `当前配置：baseUrl=${cfg.baseUrl || "(未配置)"}，projectId=${cfg.projectId || "(未配置/由 token 识别)"}，token=${cfg.token ? "已配置" : "未配置"}，登录账号=${cfg.email ? maskEmail(cfg.email) : "未配置"}，autoSync=${cfg.autoSync}，requireReview=${cfg.requireReview}，owner=${cfg.owner}，mergeMode=${cfg.mergeMode}，pendingDir=${cfg.pendingDir}。`
    : "";
  return [
    `${PKG_NAME} v${PKG_VERSION} — 示例平台（Mock）接口文档同步 YApi 的 MCP 服务，由 ${CREATOR} 创建，零第三方依赖。`,
    `示例平台接口文档格式版本 ${FORMAT_VERSION}（详见 docs/PS_API_DOC_FORMAT.md）：支持单接口 / 接口数组 / 文档对象 / { docs: [...] } 包裹对象，响应包装约定 code/msg/data（分页带 count）。`,
    `工具（${listTools().length} 个，统一 yapi_* 前缀）：yapi_health_check、yapi_status、yapi_validate_docs、yapi_preview_sync、yapi_apply_sync、yapi_list_pending、yapi_get_pending、yapi_reject_pending、yapi_search_interfaces、yapi_get_interface、yapi_list_categories、yapi_project_info。`,
    "同步流程（安全门禁）：yapi_validate_docs 校验 → yapi_preview_sync 生成待审核草稿（不写 YApi）→ 人工/程少确认 → yapi_apply_sync({ pendingId, confirm: true }) 应用（merge 模式，仅新增/更新文档中出现的接口，绝不删除其他已有接口，重复同步幂等）。",
    `审核策略：owner（${cfg?.owner || "程少"}）必须"先审后同步"；其他成员仅在 YAPI_REQUIRE_REVIEW=false 且 YAPI_AUTO_SYNC=true 时可用 docs+confirm:true 直接同步；requestedBy 为空按 owner 保守处理。apply 未传 confirm:true 一律拒绝且不发写请求。`,
    describe,
    "所有工具输出均经过脱敏，不返回 token、密码；校验失败不会访问 YApi；只读查询（search/get/分类/项目）需要 YAPI_TOKEN 或 YAPI_EMAIL+YAPI_PASSWORD。",
    runtime?.configError ? `当前配置存在问题：${runtime.configError.message}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

async function handleMessage(raw, runtime) {
  const isNotification = raw?.id === undefined || raw?.id === null;
  const { id, method, params } = raw || {};
  if (!method || typeof method !== "string") {
    if (!isNotification) sendError(id, -32600, "Invalid Request");
    return;
  }
  if (method.startsWith("notifications/")) return;
  if (method === "initialize") {
    const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
    sendResult(id, {
      protocolVersion: requested || "2024-11-05",
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: PKG_NAME,
        version: PKG_VERSION,
        title: `${PKG_NAME} (created by ${CREATOR})`,
      },
      instructions: instructionsText(runtime),
    });
    return;
  }
  if (method === "ping") {
    sendResult(id, {});
    return;
  }
  if (method === "tools/list") {
    sendResult(id, { tools: runtime.listTools() });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (typeof name !== "string" || !name.trim()) {
      sendResult(id, toolResult({ ok: false, code: "BAD_REQUEST", error: "tools/call 缺少工具名 name" }, true));
      return;
    }
    try {
      const result = await runtime.callTool(name, args);
      const failed = result && typeof result === "object" && result.ok === false;
      const text = result && typeof result === "object" ? result : { ok: false, error: "工具未返回结果" };
      sendResult(id, toolResult(text, Boolean(failed)));
    } catch (error) {
      const message = redactText(error && error.message ? error.message : String(error), runtime?.config || {});
      sendResult(id, toolResult({ ok: false, code: "INTERNAL_ERROR", error: message }, true));
    }
    return;
  }
  if (method === "shutdown") {
    sendResult(id, {});
    return;
  }
  if (!isNotification) sendError(id, -32601, `Method not found: ${method}`);
}

export function startServer() {
  let runtime;
  try {
    runtime = createToolsRuntime(loadConfig());
  } catch (error) {
    runtime = createToolsRuntime(undefined, { configError: error });
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set();

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, "Parse error");
      return;
    }
    if (Array.isArray(message)) {
      sendError(null, -32600, "Invalid Request: batch not supported");
      return;
    }
    const task = handleMessage(message, runtime)
      .catch((error) => {
        if (message?.id !== undefined && message?.id !== null) {
          sendError(message.id, -32603, redactText(error?.message || String(error), runtime?.config || {}));
        }
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  });

  rl.on("close", async () => {
    await Promise.allSettled([...pending]);
    process.exit(0);
  });
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  process.stdout.on("error", (error) => {
    if (error && error.code === "EPIPE") process.exit(0);
  });
}
