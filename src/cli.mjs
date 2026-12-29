// 命令行入口：无参数 / mcp / serve 启动 stdio MCP 服务；其余为工作台插件/开发调试用的子命令。
// --json 模式下 stdout 只输出一个可解析的 JSON 文档（成功与失败均如此），退出码：0 成功，1 业务失败，2 用法错误。
import {
  CREATOR,
  FORMAT_VERSION,
  PKG_NAME,
  PKG_VERSION,
  loadConfig,
  redactText,
} from "./config.mjs";
import { startServer } from "./mcp-server.mjs";
import { createToolsRuntime, listTools } from "./tools.mjs";

const BOOLEAN_FLAGS = new Set([
  "json",
  "help",
  "version",
  "confirm",
  "dryRun",
  "check",
  "checkAuth",
  "includeDocs",
  "noNormalized",
  "listTools",
]);

const VALUE_FLAGS = new Set([
  "config",
  "note",
  "requestedBy",
  "pending",
  "pendingId",
  "id",
  "reason",
  "rejectedBy",
  "status",
  "category",
  "method",
  "limit",
  "call",
]);

const FLAG_ALIASES = {
  "dry-run": "dryRun",
  "check-auth": "checkAuth",
  auth: "checkAuth",
  "include-docs": "includeDocs",
  "no-normalized": "noNormalized",
  "list-tools": "listTools",
  "requested-by": "requestedBy",
  "rejected-by": "rejectedBy",
  by: "rejectedBy",
  "pending-id": "pendingId",
};

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
    this.code = "BAD_REQUEST";
  }
}

function helpText() {
  const tools = listTools();
  return [
    `${PKG_NAME} v${PKG_VERSION} — 示例平台接口文档同步 YApi 的零依赖 MCP 服务（作者：${CREATOR}，MIT，文档格式 v${FORMAT_VERSION}）`,
    "",
    "用法：",
    "  node bin/cli.mjs                          启动 stdio MCP 服务器（默认；等同 mcp）",
    "  node bin/cli.mjs mcp | serve              启动 stdio MCP 服务器（供 MCP 客户端/工作台调用）",
    "  node bin/cli.mjs status [--check] [--json]",
    "                                            查看本地配置摘要与待审核统计（不泄露凭据）；--check 额外探测 YApi 可达性",
    "  node bin/cli.mjs health-check [--check-auth] [--json]",
    "                                            健康检查（探测 YApi 可达性；--check-auth 额外验证凭据）",
    "  node bin/cli.mjs validate <file> [--no-normalized] [--json]",
    "                                            校验示例平台接口文档 JSON（不访问 YApi）",
    "  node bin/cli.mjs preview <file> [--note <text>] [--requested-by <name>] [--json]",
    "                                            生成待审核草稿（对比 YApi 现有接口 diff；不写 YApi）",
    "  node bin/cli.mjs apply --pending <id> --confirm [--dry-run] [--json]",
    "                                            应用待审核草稿（必须 --confirm；merge 模式不删除已有接口）",
    "  node bin/cli.mjs apply-pending <id> --confirm [--dry-run] [--json]",
    "                                            同上（位置参数写法，工作台插件推荐）",
    "  node bin/cli.mjs list-pending [--status pending|applied|rejected|all] [--include-docs] [--json]",
    "  node bin/cli.mjs get-pending <id> [--json]",
    "  node bin/cli.mjs reject-pending <id> [--reason <text>] [--by <name>] [--json]",
    "  node bin/cli.mjs search [keyword...] [--category <c>] [--method <M>] [--limit N] [--json]",
    "  node bin/cli.mjs get <path> [--method <M>] [--json] / get --id <id> [--json]",
    "  node bin/cli.mjs list-categories [--json]",
    "  node bin/cli.mjs project-info [--json]",
    "  node bin/cli.mjs --list-tools / --call <tool> ['<json>']",
    "  node bin/cli.mjs --version | --help",
    "",
    "全局选项：--config <file> 指定配置文件；--json 输出稳定可解析 JSON（失败时也会输出 { ok:false, code, error }）。",
    "",
    "配置（环境变量优先，其次配置文件；也可用 --config 或 YAPI_CONFIG_FILE 指定）：",
    "  YAPI_BASE_URL=http://yapi.mock.test:3000    YApi 基址",
    "  YAPI_PROJECT_ID=1                            项目 ID（可省略：配置了 YAPI_TOKEN 时自动识别）",
    "  YAPI_TOKEN=<project-token>                   项目 token（推荐，开放 API 导入/查询）",
    "  YAPI_EMAIL / YAPI_PASSWORD                   登录账号（可选；登录 web API 查询/写入，用于 diff 与备用认证）",
    "  YAPI_AUTO_SYNC=true|false                    自动同步开关（默认 false，仅非 owner 且关闭审核时允许直接同步）",
    "  YAPI_REQUIRE_REVIEW=true|false               强制先审后同步（默认 true）",
    "  YAPI_OWNER=程少                              owner 名单（逗号分隔；owner 必须'先审后同步'）",
    "  YAPI_MERGE_MODE=good|merge                   merge 策略，默认 good（智能合并）；merge=完全覆盖已有接口字段；均不删除未出现的接口",
    "  YAPI_PENDING_DIR=<dir>                       待审核草稿目录（默认 win32: %LOCALAPPDATA%\\xhai-yapi-mcp\\yapi-pending；其它: ~/.config/xhai-yapi-mcp/pending）",
    "  YAPI_TIMEOUT_MS=15000                        HTTP 超时（1000~120000）",
    "  YAPI_SKIP_SSL=true|false                     跳过 HTTPS 证书校验（默认 false）",
    "  YAPI_MAX_RESPONSE_BYTES=2097152              YApi 响应大小上限（默认 2MB）",
    "  YAPI_CONFIG_DIR / YAPI_CONFIG_FILE           配置目录 / 配置文件路径（默认 ~/.config/xhai-yapi-mcp/config.json）",
    "",
    "安全说明：写操作必须 --confirm（或工具 confirm:true）；owner 必须 preview 后再 apply；不提供删除接口；merge 模式不删除未出现在本次文档中的已有接口；输出与错误信息不包含 token/密码。",
    "",
    "待审核草稿契约见 docs/PENDING_FORMAT.md；示例平台文档格式见 docs/PS_API_DOC_FORMAT.md；示例见 examples/。",
    "",
    `可用工具（${tools.length} 个）：`,
    ...tools.map((tool) => `  - ${tool.name}`),
  ].join("\n");
}

function parseArgv(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg.startsWith("--")) {
      let rawName = arg.slice(2);
      let value;
      const eq = rawName.indexOf("=");
      if (eq > 0) {
        value = rawName.slice(eq + 1);
        rawName = rawName.slice(0, eq);
      }
      const name = FLAG_ALIASES[rawName] || rawName;
      if (!BOOLEAN_FLAGS.has(name) && !VALUE_FLAGS.has(name)) {
        throw new UsageError(`未知选项：--${rawName}`);
      }
      if (value !== undefined) {
        if (BOOLEAN_FLAGS.has(name)) {
          const lowered = value.toLowerCase();
          if (["true", "1", "yes"].includes(lowered)) flags[name] = true;
          else if (["false", "0", "no"].includes(lowered)) flags[name] = false;
          else throw new UsageError(`选项 --${rawName} 只接受 true / false`);
        } else {
          flags[name] = value;
        }
        continue;
      }
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || (String(next).startsWith("--") && String(next).length > 2)) {
        throw new UsageError(`选项 --${rawName} 需要一个参数值`);
      }
      flags[name] = String(next);
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1 && !/^-\d/.test(arg)) {
      throw new UsageError(`未知选项：${arg}`);
    }
    positional.push(arg);
  }
  return { positional, flags };
}

function makeRuntime(flags, env) {
  let config;
  let configError = null;
  try {
    config = loadConfig({ env, configFile: flags.config || "" });
  } catch (error) {
    configError = error;
  }
  const runtime = createToolsRuntime(config, { configError, env });
  return runtime;
}

function writeJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printList(items, formatter) {
  for (const item of items) console.log(formatter(item));
}

function humanValidate(result) {
  if (result.ok) {
    const s = result.stats || {};
    return [
      `校验通过：${s.interfaces ?? 0} 个接口，${s.categories ?? 0} 个分类，${s.fields ?? 0} 个字段${result.warnings && result.warnings.length ? `（${result.warnings.length} 条警告）` : ""}`,
    ].join("\n");
  }
  const lines = [`校验失败：共 ${result.errors.length}${result.errorsTruncated ? "+" : ""} 个错误${result.errorsTruncated ? "（仅显示前 100 条）" : ""}`];
  for (const err of result.errors) {
    lines.push(`  - ${err.path ? `${err.path}: ` : ""}${err.message}`);
  }
  return lines.join("\n");
}

function humanWarnings(warnings) {
  if (!warnings || warnings.length === 0) return "";
  return ["警告：", ...warnings.map((w) => `  - ${w.path ? `${w.path}: ` : ""}${w.message}`)].join("\n");
}

const ACTION_MARK = { create: "＋新增", update: "～更新", unchanged: "＝未变" };

function humanPreview(result) {
  const lines = [
    `已生成待审核草稿：${result.pendingId}（status=${result.status}，未写入 YApi）`,
    `摘要：新增 ${result.summary.newCount}，更新 ${result.summary.updatedCount}，未变 ${result.summary.unchangedCount}，共 ${result.summary.total}`,
  ];
  if (!result.diffAvailable && result.diffWarning) lines.push(`注意：${result.diffWarning}`);
  for (const item of result.interfaces) {
    lines.push(
      `  ${ACTION_MARK[item.action] || item.action}  ${item.method} ${item.path}  《${item.title}》 [${item.category}]${item.changes && item.changes.length ? `\n      ${item.changes.join("；")}` : ""}`,
    );
  }
  lines.push(`草稿文件：${result.pendingFile}`);
  if (result.nextSteps && result.nextSteps.length) {
    lines.push("下一步：", ...result.nextSteps.map((s) => `  - ${s}`));
  }
  return lines.join("\n");
}

function humanApply(result) {
  if (result.dryRun) {
    const lines = [`dryRun（未写入 YApi）：${result.note || ""}`];
    if (result.plan) {
      if (Array.isArray(result.plan.categoriesToCreate)) {
        lines.push(`将创建分类：${result.plan.categoriesToCreate.length ? result.plan.categoriesToCreate.join("、") : "（无）"}`);
      }
      for (const item of result.plan.interfaces || []) {
        lines.push(`  ${ACTION_MARK[item.action] || item.action}  ${item.method} ${item.path}  《${item.title}》${item.willWrite === false ? "（跳过）" : ""}`);
      }
    }
    return lines.join("\n");
  }
  if (result.alreadyApplied) {
    return `该待审核草稿已应用过（${result.pendingId}），未重复写入 YApi`;
  }
  const r = result.applyResult || {};
  return [
    `已应用待审核草稿：${result.pendingId}（status=${result.status}）`,
    `新增 ${r.created ?? 0} 个，更新 ${r.updated ?? 0} 个，跳过 ${r.skipped ?? 0} 个；mergeMode=${r.mergeMode || ""}，未删除任何已有接口`,
    r.createdCategories && r.createdCategories.length
      ? `新建分类：${r.createdCategories.map((c) => c.name || c).join("、")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function humanStatus(result) {
  return [
    `${result.tool} v${result.version}（文档格式 v${result.formatVersion}）`,
    `YApi 地址：${result.baseUrl || "（未配置）"}`,
    `项目 ID：${result.projectId || "（未配置，可由 token 自动识别）"}`,
    `认证：token=${result.tokenConfigured ? "已配置" : "未配置"}，登录账号=${result.loginConfigured ? `已配置（${result.emailMasked}）` : "未配置"}`,
    `同步策略：autoSync=${result.autoSync}，requireReview=${result.requireReview}，owner=${result.owner}，mergeMode=${result.mergeMode}`,
    `待审核草稿目录：${result.pendingDir}`,
    `待审核：${result.pendingByStatus.pending} 个 pending，${result.pendingByStatus.applied} 个 applied，${result.pendingByStatus.rejected} 个 rejected`,
    result.configFileExists ? `配置文件：${result.configFile}` : `配置文件：${result.configFile}（不存在，使用环境变量/默认值）`,
    result.configFileError ? `配置提示：${result.configFileError}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function humanHealth(result) {
  const lines = [
    `健康检查：${result.ok ? "通过" : "未通过"}`,
    `YApi 地址：${result.baseUrl || "（未配置）"}`,
    `可达性：${result.reachable ? `可达（HTTP ${result.httpStatus}，${result.yapiDetected ? "已识别为 YApi" : "响应不像 YApi"}）` : "不可达"}`,
    `认证：token=${result.auth.tokenConfigured ? "已配置" : "未配置"}，登录账号=${result.auth.loginConfigured ? "已配置" : "未配置"}${result.auth.checked ? `，校验结果=${result.auth.verified ? `通过（${result.auth.mode}）` : "未通过"}` : ""}`,
    `待审核草稿：${result.pendingCount} 个 pending`,
  ];
  if (result.auth.error) lines.push(`认证错误：${result.auth.error}`);
  if (result.error) lines.push(`错误：${result.error}`);
  if (result.warnings && result.warnings.length) lines.push(`提示：${result.warnings.join("；")}`);
  return lines.join("\n");
}

function humanPendingList(result) {
  if (result.total === 0) return `待审核草稿（status=${result.status}）：无`;
  const lines = [`待审核草稿（status=${result.status}）：共 ${result.total} 个`];
  for (const item of result.items) {
    const s = item.summary || {};
    lines.push(
      `  - ${item.id}  [${item.status}]  ${item.createdAt}  请求人=${item.requestedBy || "未指定"}  ${item.note ? `备注=${item.note}` : ""}`,
    );
    lines.push(
      `      新增 ${s.newCount ?? 0} / 更新 ${s.updatedCount ?? 0} / 未变 ${s.unchangedCount ?? 0} / 共 ${s.total ?? 0}；接口：${(item.interfaces || []).map((i) => `${i.method} ${i.path}`).join("，") || "（无）"}`,
    );
    if (item.applyResult && item.applyResult.ok) {
      lines.push(`      应用结果：新增 ${item.applyResult.created}，更新 ${item.applyResult.updated}，跳过 ${item.applyResult.skipped}（${item.applyResult.appliedAt}）`);
    }
  }
  return lines.join("\n");
}

function humanGetPending(result) {
  const p = result.pending || {};
  const lines = [
    `待审核草稿：${p.id}  status=${p.status}`,
    `创建：${p.createdAt}  更新：${p.updatedAt}`,
    `请求人：${p.requestedBy || "未指定"}  备注：${p.note || "（无）"}`,
    `目标：${p.target?.baseUrl || "（未配置）"}  projectId=${p.target?.projectId ?? "（未解析）"}`,
    `摘要：新增 ${p.summary?.newCount ?? 0}，更新 ${p.summary?.updatedCount ?? 0}，未变 ${p.summary?.unchangedCount ?? 0}，共 ${p.summary?.total ?? 0}${p.diffAvailable === false ? `（未做 diff：${p.diffWarning || ""}）` : ""}`,
  ];
  if (p.lastApplyError) lines.push(`上次应用失败：${p.lastApplyError.error || JSON.stringify(p.lastApplyError)}`);
  lines.push("接口：");
  for (const item of p.interfaces || []) {
    lines.push(`  - ${item.method} ${item.path}  《${item.title}》 [${item.category}] ${item.action}${item.changes && item.changes.length ? `：${item.changes.join("；")}` : ""}`);
  }
  if (p.applyResult) lines.push(`应用结果：${JSON.stringify(p.applyResult)}`);
  lines.push(`草稿文件：${result.pendingFile}（完整 docs 保存在该 JSON 文件中）`);
  return lines.join("\n");
}

function humanSearch(result) {
  const lines = [
    `在项目 ${result.projectId} 中匹配到 ${result.total} 个接口${result.truncated ? `（仅显示前 ${result.returned} 个）` : ""}：`,
  ];
  for (const item of result.items) {
    lines.push(`  - [${item.method}] ${item.path}  《${item.title}》 [${item.category}] id=${item.id}`);
  }
  if (result.items.length === 0) lines.push("  （无匹配结果）");
  return lines.join("\n");
}

function humanGetInterface(result) {
  const i = result.interface || {};
  return [
    `接口 #${i.id}：${i.method} ${i.path}  《${i.title}》`,
    `分类：${i.category || "（未知）"}（catid=${i.categoryId ?? "?"}）  状态：${i.status}`,
    `标签：${(i.tags || []).join("、") || "（无）"}`,
    i.desc ? `简述：${i.desc}` : "",
    i.markdown || "",
    result.truncated ? `注意：字段 ${result.truncatedFields.join("、")} 内容过长已截断` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function humanCategories(result) {
  if (!result.categories.length) return `项目 ${result.projectId} 暂无分类`;
  return [
    `项目 ${result.projectId} 分类（${result.total} 个）：`,
    ...result.categories.map((c) => `  - #${c.id} ${c.name}（${c.interfaceCount} 个接口）${c.description ? `：${c.description}` : ""}`),
  ].join("\n");
}

function humanProjectInfo(result) {
  const p = result.project || {};
  return [
    `项目 #${p.id}：${p.name}`,
    `类型：${p.projectType || "（未知）"}  basepath：${p.basepath || "（空）"}`,
    `描述：${p.description || "（无）"}`,
    `标签：${(p.tags || []).map((t) => (typeof t === "string" ? t : t.name)).join("、") || "（无）"}`,
    `分类数：${(p.categories || []).length}`,
  ].join("\n");
}

function outputResult(result, flags, humanFormatter, { usageError = false } = {}) {
  const jsonMode = flags.json === true;
  if (jsonMode) {
    writeJson(result);
  } else if (result.ok) {
    const text = humanFormatter ? humanFormatter(result) : JSON.stringify(result, null, 2);
    console.log(text);
  } else {
    console.error(`错误：${result.error || "未知错误"}${result.code ? `（${result.code}）` : ""}`);
    if (Array.isArray(result.errors) && result.errors.length > 0) {
      for (const err of result.errors) {
        console.error(`  - ${err.path ? `${err.path}: ` : ""}${err.message}`);
      }
    }
    if (result.hint) console.error(`提示：${result.hint}`);
    if (result.nextSteps && result.nextSteps.length) {
      console.error("下一步：");
      for (const step of result.nextSteps) console.error(`  - ${step}`);
    }
  }
  const code = result.ok === false ? (usageError ? 2 : 1) : 0;
  process.exitCode = code;
  return code;
}

function needValue(flags, name, label) {
  const value = flags[name];
  if (value === undefined || value === true || String(value).trim() === "") {
    throw new UsageError(`缺少参数 ${label || `--${name}`}`);
  }
  return String(value).trim();
}

export async function runCli(argv, { env = process.env } = {}) {
  let parsed;
  try {
    parsed = parseArgv(argv || []);
  } catch (error) {
    const jsonMode = (argv || []).includes("--json");
    const result = { ok: false, code: "BAD_REQUEST", error: error.message };
    if (jsonMode) writeJson(result);
    else console.error(`用法错误：${error.message}\n运行 --help 查看用法`);
    process.exitCode = 2;
    return 2;
  }
  const { positional, flags } = parsed;
  const jsonMode = flags.json === true;
  const command = positional[0] || "";

  if (flags.version) {
    console.log(`${PKG_NAME} ${PKG_VERSION}`);
    return 0;
  }
  if (flags.help || command === "help") {
    console.log(helpText());
    return 0;
  }
  if (flags.listTools) {
    writeJson(listTools());
    return 0;
  }

  // 默认 / mcp / serve：启动 stdio MCP 服务器
  if ((!command && !flags.call) || command === "mcp" || command === "serve") {
    startServer();
    return null;
  }

  const runtime = makeRuntime(flags, env);

  const run = async (fn) => {
    try {
      const result = await fn();
      return result;
    } catch (error) {
      const code = error?.code || "INTERNAL_ERROR";
      return {
        ok: false,
        code,
        error: redactText(error?.message || String(error), runtime.config || {}),
      };
    }
  };

  try {
    if (flags.call) {
      const toolName = String(flags.call);
      const rawArgs = positional.join(" ");
      let args = {};
      if (rawArgs && rawArgs.trim()) {
        try {
          args = JSON.parse(rawArgs);
        } catch (error) {
          throw new UsageError(`--call 的参数不是合法 JSON：${error.message}`);
        }
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new UsageError("--call 的参数必须是 JSON 对象");
      }
      const result = await runtime.callTool(toolName, args);
      return outputResult(result, flags, null);
    }

    if (command === "status") {
      if (flags.check) {
        const result = await run(() => runtime.callTool("yapi_health_check", { checkAuth: false }));
        return outputResult(result, flags, humanHealth);
      }
      const result = await run(() => runtime.callTool("yapi_status", {}));
      return outputResult(result, flags, humanStatus);
    }

    if (command === "health-check" || command === "health") {
      const result = await run(() =>
        runtime.callTool("yapi_health_check", { checkAuth: flags.checkAuth === true }),
      );
      return outputResult(result, flags, humanHealth);
    }

    if (command === "validate") {
      const file = positional[1];
      if (!file) throw new UsageError("用法：validate <file> [--no-normalized] [--json]");
      const result = await run(() =>
        runtime.callTool("yapi_validate_docs", {
          filePath: file,
          includeNormalized: flags.noNormalized !== true,
        }),
      );
      return outputResult(result, flags, humanValidate);
    }

    if (command === "preview") {
      const file = positional[1];
      if (!file) {
        throw new UsageError("用法：preview <file> [--note <text>] [--requested-by <name>] [--json]");
      }
      const args = { filePath: file };
      if (flags.note !== undefined && flags.note !== true) args.note = String(flags.note);
      if (flags.requestedBy !== undefined && flags.requestedBy !== true) {
        args.requestedBy = String(flags.requestedBy);
      }
      const result = await run(() => runtime.callTool("yapi_preview_sync", args));
      return outputResult(result, flags, humanPreview);
    }

    if (command === "apply" || command === "apply-pending") {
      let pendingId;
      if (command === "apply-pending") {
        if (positional[1]) pendingId = positional[1];
        else if (flags.pending !== undefined && flags.pending !== true) pendingId = String(flags.pending);
        else if (flags.pendingId !== undefined && flags.pendingId !== true) pendingId = String(flags.pendingId);
        else if (flags.id !== undefined && flags.id !== true) pendingId = String(flags.id);
        if (!pendingId) {
          throw new UsageError("用法：apply-pending <id> --confirm [--dry-run] [--json]");
        }
      } else {
        if (flags.pending !== undefined && flags.pending !== true) pendingId = String(flags.pending);
        else if (flags.pendingId !== undefined && flags.pendingId !== true) pendingId = String(flags.pendingId);
        else if (flags.id !== undefined && flags.id !== true) pendingId = String(flags.id);
        if (!pendingId && positional[1]) {
          throw new UsageError(
            "apply 需要 --pending <id>（或 --id <id>）；若只有文档文件，请先运行 preview <file> 生成待审核草稿",
          );
        }
        if (!pendingId) {
          throw new UsageError("用法：apply --pending <id> --confirm [--dry-run] [--json]");
        }
      }
      const args = {
        pendingId: String(pendingId).trim(),
        confirm: flags.confirm === true,
        dryRun: flags.dryRun === true,
      };
      const result = await run(() => runtime.callTool("yapi_apply_sync", args));
      return outputResult(result, flags, humanApply);
    }

    if (command === "list-pending") {
      const args = { status: "pending" };
      if (flags.status !== undefined && flags.status !== true) args.status = String(flags.status);
      if (flags.includeDocs === true) args.includeDocs = true;
      const result = await run(() => runtime.callTool("yapi_list_pending", args));
      return outputResult(result, flags, humanPendingList);
    }

    if (command === "get-pending") {
      const id = positional[1] || (flags.pending !== undefined ? flags.pending : "");
      if (!id || id === true) throw new UsageError("用法：get-pending <id> [--json]");
      const result = await run(() => runtime.callTool("yapi_get_pending", { pendingId: String(id) }));
      return outputResult(result, flags, humanGetPending);
    }

    if (command === "reject-pending") {
      const id = positional[1] || (flags.pending !== undefined ? flags.pending : "");
      if (!id || id === true) throw new UsageError("用法：reject-pending <id> [--reason <text>] [--by <name>] [--json]");
      const args = { pendingId: String(id) };
      if (flags.reason !== undefined && flags.reason !== true) args.reason = String(flags.reason);
      if (flags.rejectedBy !== undefined && flags.rejectedBy !== true) args.rejectedBy = String(flags.rejectedBy);
      const result = await run(() => runtime.callTool("yapi_reject_pending", args));
      return outputResult(result, flags, (r) => `已拒绝待审核草稿：${r.pendingId}${r.alreadyRejected ? "（此前已拒绝）" : ""}${r.rejectReason ? `，原因：${r.rejectReason}` : ""}`);
    }

    if (command === "search") {
      const keyword = positional.slice(1).join(" ");
      const args = { keyword };
      if (flags.category !== undefined && flags.category !== true) args.category = String(flags.category);
      if (flags.method !== undefined && flags.method !== true) args.method = String(flags.method);
      if (flags.limit !== undefined && flags.limit !== true) {
        const n = Number(flags.limit);
        if (!Number.isInteger(n)) throw new UsageError("--limit 必须是 1~100 的整数");
        args.limit = n;
      }
      const result = await run(() => runtime.callTool("yapi_search_interfaces", args));
      return outputResult(result, flags, humanSearch);
    }

    if (command === "get") {
      const args = {};
      if (positional[1]) args.path = positional[1];
      if (flags.id !== undefined && flags.id !== true) args.id = String(flags.id);
      if (!args.path && args.id === undefined) {
        throw new UsageError("用法：get <path> [--method <M>] [--json] 或 get --id <id> [--json]");
      }
      if (args.path && args.id !== undefined) {
        throw new UsageError("get 的 <path> 与 --id 只能二选一");
      }
      if (flags.method !== undefined && flags.method !== true) args.method = String(flags.method);
      const result = await run(() => runtime.callTool("yapi_get_interface", args));
      return outputResult(result, flags, humanGetInterface);
    }

    if (command === "list-categories") {
      const result = await run(() => runtime.callTool("yapi_list_categories", {}));
      return outputResult(result, flags, humanCategories);
    }

    if (command === "project-info") {
      const result = await run(() => runtime.callTool("yapi_project_info", {}));
      return outputResult(result, flags, humanProjectInfo);
    }

    throw new UsageError(`未知命令：${command}\n运行 --help 查看用法`);
  } catch (error) {
    if (error instanceof UsageError) {
      const result = { ok: false, code: "BAD_REQUEST", error: error.message };
      return outputResult(result, flags, null, { usageError: true });
    }
    const result = {
      ok: false,
      code: "INTERNAL_ERROR",
      error: redactText(error?.message || String(error), runtime.config || {}),
    };
    return outputResult(result, flags, null);
  }
}
