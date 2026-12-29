// 同步核心业务：校验 → preview(pending) → apply(merge) / reject / list，以及只读查询与状态。
// 所有返回对象均以 ok:true/false 表示结果，错误信息经脱敏，不含 token / 密码。
import fs from "node:fs";
import path from "node:path";
import {
  FORMAT_VERSION,
  PKG_VERSION,
  publicConfigSummary,
  redactText,
} from "./config.mjs";
import {
  YapiApiError,
  YapiAuthError,
  YapiError,
} from "./errors.mjs";
import { buildYApiPayload, mapStatus, MERGE_MODE_DESC, yapiKey } from "./convert.mjs";
import { computeDiff, diffKey, normalizeStoredPath } from "./diff.mjs";
import {
  createPendingFile,
  generatePendingId,
  isSafePendingId,
  listPendingRecords,
  pendingCounts,
  pendingFilePath,
  readPendingRecord,
  summarizePending,
  updatePendingRecord,
  PENDING_STATUSES,
} from "./pending.mjs";
import { MAX_DOC_BYTES, validateAndNormalizeDocs } from "./validate.mjs";
import { YapiClient } from "./yapi-client.mjs";

const MAX_NOTE_LENGTH = 2000;
const MAX_REQUESTED_BY_LENGTH = 100;
const MAX_DETAIL_FIELD_CHARS = 20000;

function errorResult(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function pendingErrorCode(error) {
  if (!error) return "PENDING_IO";
  if (error.code === "NOT_FOUND") return "PENDING_NOT_FOUND";
  if (error.code === "PENDING_INVALID" || error.code === "PENDING_IO") return error.code;
  return error.code || "PENDING_IO";
}

function redactFor(config, text) {
  return redactText(text, config);
}

function nowIso() {
  return new Date().toISOString();
}

// ---------- 请求人 / 审核策略 ----------
export function isOwnerRequested(requestedBy, ownerList) {
  const value = String(requestedBy || "").trim().toLowerCase();
  // 未署名请求按最严格的 owner 流程处理，避免匿名绕过审核
  if (!value) return true;
  return (ownerList || []).some((owner) => String(owner).trim().toLowerCase() === value);
}

export function evaluatePolicy(config, { requestedBy = "", pendingId = "" } = {}) {
  const trimmed = String(requestedBy || "").trim();
  const ownerRequest = isOwnerRequested(trimmed, config.ownerList || [config.owner]);
  const globalRequireReview = Boolean(config.requireReview);
  const requireReview = globalRequireReview || ownerRequest;
  const directApplyAllowed = !ownerRequest && !globalRequireReview && Boolean(config.autoSync);
  let reviewReason = "";
  if (ownerRequest) {
    reviewReason = trimmed
      ? `请求人「${trimmed}」属于 owner（${config.owner}），必须"先审后同步"`
      : "未提供 requestedBy，按 owner 流程处理（必须\"先审后同步\"）";
  } else if (globalRequireReview) {
    reviewReason = "当前配置要求先审后同步（YAPI_REQUIRE_REVIEW=true）";
  } else if (!config.autoSync) {
    reviewReason = "当前为主动同步模式（YAPI_AUTO_SYNC=false），需要先生成待审核草稿再确认应用";
  }
  return {
    requestedBy: trimmed,
    owner: config.owner,
    ownerList: config.ownerList || [config.owner],
    isOwner: ownerRequest,
    autoSync: Boolean(config.autoSync),
    requireReview,
    configRequireReview: globalRequireReview,
    directApplyAllowed,
    hasPendingId: Boolean(pendingId),
    reviewReason,
  };
}

function reviewRequiredResult(policy, config) {
  return errorResult(
    "REVIEW_REQUIRED",
    `${policy.reviewReason}。请先调用 yapi_preview_sync 生成待审核草稿（pendingId），人工确认后再调用 yapi_apply_sync({ pendingId, confirm: true })。`,
    {
      policy,
      nextSteps: [
        "调用 yapi_preview_sync({ docs 或 filePath, requestedBy, note }) 生成待审核草稿",
        "人工/程少审核 diff 与完整草稿内容",
        "确认后调用 yapi_apply_sync({ pendingId, confirm: true })，或 CLI: node bin/cli.mjs apply-pending <pendingId> --confirm --json",
      ],
      config: {
        autoSync: Boolean(config.autoSync),
        requireReview: Boolean(config.requireReview),
        owner: config.owner,
      },
    },
  );
}

// ---------- 文档输入 ----------
export function loadAndValidateDocs({ docs, filePath } = {}) {
  const hasDocs = docs !== undefined && docs !== null && docs !== "";
  const hasFile = filePath !== undefined && filePath !== null && String(filePath).trim() !== "";
  if (hasDocs && hasFile) {
    return {
      ok: false,
      errors: [{ path: "", message: "docs 与 filePath 只能提供一个，请勿同时传入" }],
      warnings: [],
      errorsTruncated: false,
      warningsTruncated: false,
      normalized: null,
      stats: null,
      sourceFile: "",
    };
  }
  if (!hasDocs && !hasFile) {
    return {
      ok: false,
      errors: [{ path: "", message: "缺少文档内容：请提供 docs（对象/数组/JSON 字符串）或 filePath（本地 JSON 文件路径）" }],
      warnings: [],
      errorsTruncated: false,
      warningsTruncated: false,
      normalized: null,
      stats: null,
      sourceFile: "",
    };
  }
  if (hasFile) {
    const resolved = path.resolve(String(filePath).trim());
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch (error) {
      const reason = error && error.code === "ENOENT" ? "文件不存在" : `无法访问（${error?.code || "IO_ERROR"}）`;
      return {
        ok: false,
        errors: [{ path: "", message: `读取文档文件失败：${reason}：${resolved}` }],
        warnings: [],
        errorsTruncated: false,
        warningsTruncated: false,
        normalized: null,
        stats: null,
        sourceFile: resolved,
      };
    }
    if (!stat.isFile()) {
      return {
        ok: false,
        errors: [{ path: "", message: `文档路径不是文件：${resolved}` }],
        warnings: [],
        errorsTruncated: false,
        warningsTruncated: false,
        normalized: null,
        stats: null,
        sourceFile: resolved,
      };
    }
    if (stat.size > MAX_DOC_BYTES) {
      return {
        ok: false,
        errors: [{ path: "", message: `文档文件过大（${stat.size} 字节，上限 ${MAX_DOC_BYTES} 字节）：${resolved}` }],
        warnings: [],
        errorsTruncated: false,
        warningsTruncated: false,
        normalized: null,
        stats: null,
        sourceFile: resolved,
      };
    }
    let text;
    try {
      text = fs.readFileSync(resolved, "utf8");
    } catch (error) {
      return {
        ok: false,
        errors: [{ path: "", message: `读取文档文件失败（${error?.code || "IO_ERROR"}）：${resolved}` }],
        warnings: [],
        errorsTruncated: false,
        warningsTruncated: false,
        normalized: null,
        stats: null,
        sourceFile: resolved,
      };
    }
    const result = validateAndNormalizeDocs(text);
    return { ...result, sourceFile: resolved };
  }
  const result = validateAndNormalizeDocs(docs);
  return { ...result, sourceFile: "" };
}

function publicErrors(result) {
  return {
    errors: result.errors || [],
    warnings: result.warnings || [],
    errorsTruncated: Boolean(result.errorsTruncated),
    warningsTruncated: Boolean(result.warningsTruncated),
    stats: result.stats || null,
  };
}

// ---------- 与 YApi 对比 ----------
function flattenMenu(menuList) {
  const categories = [];
  const interfaces = [];
  for (const cat of Array.isArray(menuList) ? menuList : []) {
    if (!cat || typeof cat !== "object") continue;
    const id = Number(cat._id ?? cat.id);
    const name = String(cat.name || "");
    categories.push({
      id,
      name,
      description: String(cat.desc ?? cat.description ?? ""),
      index: Number.isFinite(Number(cat.index)) ? Number(cat.index) : 0,
    });
    for (const item of Array.isArray(cat.list) ? cat.list : []) {
      if (!item || typeof item !== "object") continue;
      interfaces.push({
        id: Number(item._id ?? item.id),
        title: String(item.title || ""),
        method: String(item.method || "").toUpperCase(),
        path: String(item.path || ""),
        catid: Number(item.catid ?? id),
        category: name,
        status: String(item.status || "undone"),
        tag: Array.isArray(item.tag) ? item.tag : [],
      });
    }
  }
  return { categories, interfaces };
}

async function prepareDiff(config, doc) {
  const skip = (warning) => ({
    available: false,
    warning,
    diff: null,
    categories: [],
    projectId: config.projectId || null,
    client: null,
  });
  if (!config.baseUrl) {
    return skip("未配置 YAPI_BASE_URL，已跳过与 YApi 现有接口的对比");
  }
  if (!config.token && !(config.email && config.password)) {
    return skip("未配置 YAPI_TOKEN 或 YAPI_EMAIL / YAPI_PASSWORD，已跳过与 YApi 现有接口的对比");
  }
  const client = new YapiClient(config);
  try {
    const projectId = await client.resolveProjectId();
    const menu = await client.listMenu(projectId);
    const flattened = flattenMenu(menu);
    const diff = await computeDiff({
      doc,
      categories: flattened.categories,
      existingInterfaces: flattened.interfaces,
      getDetail: (id) => client.getInterface(id),
      mergeMode: config.mergeMode,
    });
    return {
      available: true,
      warning: "",
      diff,
      categories: flattened.categories,
      projectId,
      client,
    };
  } catch (error) {
    return {
      available: false,
      warning: `无法对比 YApi 现有接口：${redactFor(config, error?.message || String(error))}`,
      diff: null,
      categories: [],
      projectId: config.projectId || null,
      client,
    };
  }
}

// ---------- 状态 / 健康检查 ----------
export function getStatus(config, { pkgVersion = PKG_VERSION } = {}) {
  const summary = publicConfigSummary(config);
  const counts = pendingCounts(config.pendingDir);
  return {
    ok: true,
    tool: "xhai-yapi-mcp",
    version: pkgVersion,
    formatVersion: FORMAT_VERSION,
    ...summary,
    pendingCount: counts.pending,
    pendingByStatus: {
      pending: counts.pending,
      applied: counts.applied,
      rejected: counts.rejected,
    },
    pendingTotal: counts.total,
    pendingInvalidFiles: counts.invalidFiles,
    mergeModeDescription: MERGE_MODE_DESC[config.mergeMode] || "",
    policySummary: {
      ownerFirstReview: true,
      directApplyCondition:
        "非 owner、YAPI_REQUIRE_REVIEW=false 且 YAPI_AUTO_SYNC=true 时，可直接 docs + confirm:true 同步；其余情况必须先 preview 生成 pending 再 apply",
    },
  };
}

export async function healthCheck(config, { checkAuth = false, pkgVersion = PKG_VERSION } = {}) {
  const counts = pendingCounts(config.pendingDir);
  const base = {
    ok: false,
    tool: "xhai-yapi-mcp",
    version: pkgVersion,
    formatVersion: FORMAT_VERSION,
    baseUrlConfigured: Boolean(config.baseUrl),
    baseUrl: config.baseUrl || "",
    reachable: false,
    httpStatus: 0,
    yapiDetected: false,
    auth: {
      tokenConfigured: Boolean(config.token),
      emailConfigured: Boolean(config.email),
      passwordConfigured: Boolean(config.password),
      loginConfigured: Boolean(config.email && config.password),
      checked: false,
      verified: null,
      mode: "",
      error: "",
    },
    projectId: config.projectId || null,
    projectIdConfigured: Boolean(config.projectId),
    pendingDir: config.pendingDir,
    pendingCount: counts.pending,
    error: "",
    warnings: [],
  };
  if (config.configFileError) base.warnings.push(config.configFileError);

  if (!config.baseUrl) {
    base.error = "未配置 YAPI_BASE_URL，请设置环境变量 YAPI_BASE_URL（例如 http://yapi.mock.test:3000）或在配置文件中填写 base_url";
    return base;
  }

  const client = new YapiClient(config);
  try {
    const { json, status } = await client.getServerStatus();
    base.reachable = true;
    base.httpStatus = status;
    base.yapiDetected = json && typeof json.errcode === "number";
    if (!base.yapiDetected) {
      base.error = "目标地址可达，但响应不像 YApi 接口（未返回 errcode 字段），请检查 YAPI_BASE_URL 是否正确";
      return base;
    }
  } catch (error) {
    base.reachable = false;
    base.error = redactFor(config, error?.message || String(error));
    return base;
  }

  if (checkAuth) {
    base.auth.checked = true;
    if (!config.token && !(config.email && config.password)) {
      base.auth.verified = false;
      base.auth.error = "未配置 YAPI_TOKEN 或 YAPI_EMAIL / YAPI_PASSWORD";
      base.error = base.auth.error;
      return base;
    }
    try {
      let verified = false;
      const tryToken = Boolean(config.token);
      if (tryToken) {
        try {
          if (config.projectId) {
            await client.call({
              method: "GET",
              path: "/api/interface/getCatMenu",
              query: { project_id: config.projectId },
              allowRetry: false,
            });
          } else {
            const id = await client.resolveProjectId();
            base.projectId = id;
            base.projectIdConfigured = true;
          }
          verified = true;
          base.auth.mode = "token";
        } catch (tokenError) {
          if (!(config.email && config.password)) throw tokenError;
        }
      }
      if (!verified && config.email && config.password) {
        await client.login();
        verified = true;
        base.auth.mode = "cookie";
        if (!config.projectId) {
          try {
            base.projectId = await client.resolveProjectId();
            base.projectIdConfigured = true;
          } catch {
            base.warnings.push("登录成功，但未配置 YAPI_PROJECT_ID，无法自动识别项目");
          }
        }
      }
      base.auth.verified = verified;
      base.auth.error = verified ? "" : "认证检查未通过";
      if (!verified) {
        base.error = "YApi 可达，但认证检查未通过";
        return base;
      }
    } catch (error) {
      base.auth.verified = false;
      base.auth.error = redactFor(config, error?.message || String(error));
      base.error = `YApi 可达，但认证检查未通过：${base.auth.error}`;
      return base;
    }
  }

  base.ok = true;
  return base;
}

// ---------- preview ----------
function normalizeRequesterInput(requestedBy) {
  if (requestedBy === undefined || requestedBy === null) return { value: "" };
  if (typeof requestedBy !== "string") {
    return { error: "requestedBy 必须是字符串" };
  }
  const value = requestedBy.trim();
  if (value.length > MAX_REQUESTED_BY_LENGTH) {
    return { error: `requestedBy 长度不能超过 ${MAX_REQUESTED_BY_LENGTH} 个字符` };
  }
  return { value };
}

function normalizeNoteInput(note) {
  if (note === undefined || note === null) return { value: "" };
  if (typeof note !== "string") return { error: "note 必须是字符串" };
  const value = note.trim();
  if (value.length > MAX_NOTE_LENGTH) {
    return { error: `note 长度不能超过 ${MAX_NOTE_LENGTH} 个字符` };
  }
  return { value };
}

function nextStepsFor(policy, pendingId) {
  const steps = [];
  if (policy.directApplyAllowed) {
    steps.push(
      `当前配置允许非 owner 直接同步（autoSync=true 且 requireReview=false）：可直接调用 yapi_apply_sync({ pendingId: "${pendingId}", confirm: true })，或传 docs + confirm:true`,
    );
  } else {
    steps.push("请审核 diff 与完整草稿（yapi_get_pending({ pendingId }) 可查看完整内容）");
    steps.push(`确认后调用 yapi_apply_sync({ pendingId: "${pendingId}", confirm: true })，或 CLI: node bin/cli.mjs apply-pending ${pendingId} --confirm --json`);
    steps.push(`如需拒绝，调用 yapi_reject_pending({ pendingId: "${pendingId}" })`);
  }
  return steps;
}

export async function previewSync(config, input = {}) {
  const { docs, filePath } = input || {};
  const requester = normalizeRequesterInput(input.requestedBy);
  if (requester.error) return errorResult("BAD_REQUEST", requester.error);
  const noteInput = normalizeNoteInput(input.note);
  if (noteInput.error) return errorResult("BAD_REQUEST", noteInput.error);

  const validated = loadAndValidateDocs({ docs, filePath });
  if (!validated.ok) {
    return errorResult("VALIDATION_FAILED", "文档校验失败，请根据 errors 修正后重试（未生成待审核草稿，也未访问 YApi）", {
      ...publicErrors(validated),
      diffAvailable: false,
      wroteToYApi: false,
    });
  }
  const doc = validated.normalized;
  const policy = evaluatePolicy(config, { requestedBy: requester.value, pendingId: "" });

  const prepared = await prepareDiff(config, doc);
  let interfaces;
  let summary;
  let diffAvailable = false;
  let diffWarning = prepared.warning || "";
  if (prepared.available && prepared.diff) {
    diffAvailable = true;
    interfaces = prepared.diff.interfaces.map((item) => ({
      index: item.index,
      title: item.title,
      method: item.method,
      path: item.path,
      category: item.category,
      action: item.action,
      changes: item.changes,
      existingId: item.existingId,
      existingPath: item.existingPath || "",
    }));
    summary = { ...prepared.diff.summary, diffAvailable: true };
  } else {
    interfaces = doc.interfaces.map((iface, index) => ({
      index,
      title: iface.title,
      method: iface.method,
      path: iface.path,
      category: iface.category,
      action: "create",
      changes: [],
      existingId: null,
      existingPath: "",
    }));
    summary = {
      newCount: doc.interfaces.length,
      updatedCount: 0,
      unchangedCount: 0,
      total: doc.interfaces.length,
      diffAvailable: false,
    };
  }

  const now = nowIso();
  const id = generatePendingId(new Date(), (candidate) => {
    try {
      return fs.existsSync(pendingFilePath(config.pendingDir, candidate));
    } catch {
      return true;
    }
  });
  const record = {
    id,
    formatVersion: FORMAT_VERSION,
    createdAt: now,
    updatedAt: now,
    status: "pending",
    requestedBy: requester.value,
    note: noteInput.value,
    target: {
      baseUrl: config.baseUrl || "",
      projectId: prepared.projectId || config.projectId || null,
    },
    policy,
    summary,
    diffAvailable,
    diffWarning,
    interfaces,
    docs: doc,
    appliedAt: "",
    applyResult: null,
    rejectedAt: "",
    rejectedBy: "",
    rejectReason: "",
    lastApplyError: null,
  };
  let pendingFile;
  try {
    pendingFile = createPendingFile(config.pendingDir, record);
  } catch (error) {
    return errorResult(error?.code || "PENDING_IO", redactFor(config, error?.message || String(error)));
  }

  return {
    ok: true,
    pendingId: id,
    id,
    status: "pending",
    createdAt: now,
    requestedBy: requester.value,
    note: noteInput.value,
    summary,
    diffAvailable,
    diffWarning,
    interfaces,
    policy,
    stats: validated.stats,
    warnings: validated.warnings,
    warningsTruncated: Boolean(validated.warningsTruncated),
    dryRun: true,
    wroteToYApi: false,
    pendingFile,
    nextSteps: nextStepsFor(policy, id),
  };
}

// ---------- apply ----------
function extractSavedId(data) {
  if (Array.isArray(data)) {
    const first = data[0];
    return first && typeof first === "object" ? Number(first._id ?? first.id) || null : null;
  }
  if (data && typeof data === "object") return Number(data._id ?? data.id) || null;
  return null;
}

// 真实 YApi 1.12 的 /api/interface/save 在「新增」时返回 data: []（即新增前 getByPath 的空结果），
// 不包含新接口 _id；因此对缺失的 ID 在全部写入完成后通过 list_menu 一次性回填（失败不影响写入结果）。
async function resolveSavedIds(client, projectId, saved) {
  if (!Array.isArray(saved) || saved.length === 0) return;
  const missing = saved.some((item) => item.id === null || item.id === undefined);
  if (!missing) return;
  try {
    const menu = await client.listMenu(projectId);
    const byKey = new Map();
    for (const cat of Array.isArray(menu) ? menu : []) {
      for (const item of Array.isArray(cat.list) ? cat.list : []) {
        const id = Number(item._id ?? item.id);
        if (!id) continue;
        const key = `${String(item.method || "").toUpperCase()} ${normalizeStoredPath(item.path)}`;
        if (!byKey.has(key)) byKey.set(key, id);
      }
    }
    for (const entry of saved) {
      if (entry.id !== null && entry.id !== undefined) continue;
      const found = byKey.get(
        `${String(entry.method || "").toUpperCase()} ${normalizeStoredPath(entry.path)}`,
      );
      if (found) entry.id = found;
    }
  } catch {
    // 回填失败时保留 id: null，不影响 apply 结果
  }
}

async function applyRecord(config, { record, pendingId, pendingFile, dryRun }) {
  const doc = record.docs;
  if (!doc || !Array.isArray(doc.interfaces) || doc.interfaces.length === 0) {
    return errorResult("PENDING_INVALID", "待审核草稿缺少有效的 docs.interfaces，无法应用；请重新 preview", {
      pendingId,
      status: record.status,
    });
  }
  if (!config.baseUrl) {
    return errorResult(
      "CONFIG",
      "未配置 YAPI_BASE_URL，无法写入 YApi。请设置环境变量 YAPI_BASE_URL（例如 http://yapi.mock.test:3000）",
      { pendingId, status: record.status },
    );
  }
  if (!config.token && !(config.email && config.password)) {
    return errorResult(
      "CONFIG",
      "未配置 YApi 认证凭据：请设置 YAPI_TOKEN（项目 token，推荐）或 YAPI_EMAIL / YAPI_PASSWORD（登录态）",
      { pendingId, status: record.status },
    );
  }

  const client = new YapiClient(config);
  let projectId;
  try {
    projectId = await client.resolveProjectId();
  } catch (error) {
    return errorResult(error?.code === "CONFIG" ? "CONFIG" : "AUTH", redactFor(config, error?.message || String(error)), {
      pendingId,
      status: record.status,
    });
  }

  let existingCats;
  try {
    const rawCats = await client.getCatMenu(projectId);
    existingCats = rawCats.map((cat) => ({
      id: Number(cat._id ?? cat.id),
      name: String(cat.name || ""),
      description: String(cat.desc ?? ""),
    }));
  } catch (error) {
    return errorResult(
      mapErrorCode(error),
      `读取 YApi 分类列表失败：${redactFor(config, error?.message || String(error))}`,
      { pendingId, status: record.status, projectId },
    );
  }

  const categoryDescriptions = new Map(
    (doc.categories || []).map((cat) => [cat.name, cat.description || ""]),
  );
  const neededCategories = [];
  for (const iface of doc.interfaces) {
    if (!neededCategories.includes(iface.category)) neededCategories.push(iface.category);
  }
  const categoryByName = new Map(existingCats.map((cat) => [cat.name, cat]));
  const categoriesToCreate = neededCategories.filter((name) => !categoryByName.has(name));

  const interfacePlans = doc.interfaces.map((iface, index) => {
    const meta = Array.isArray(record.interfaces) ? record.interfaces[index] : null;
    const action = meta && ["create", "update", "unchanged"].includes(meta.action) ? meta.action : "create";
    return {
      index,
      title: iface.title,
      method: iface.method,
      path: iface.path,
      category: iface.category,
      action,
      existingId: meta && meta.existingId ? Number(meta.existingId) : null,
      existingPath: meta && meta.existingPath ? String(meta.existingPath) : "",
    };
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      wroteToYApi: false,
      pendingId,
      id: pendingId,
      status: record.status,
      projectId,
      mergeMode: config.mergeMode,
      mergeModeDescription: MERGE_MODE_DESC[config.mergeMode] || "",
      plan: {
        categoriesToCreate,
        categoriesExisting: neededCategories.filter((name) => categoryByName.has(name)),
        interfaces: interfacePlans.map((plan) => ({
          ...plan,
          willWrite: plan.action !== "unchanged",
        })),
      },
      summary: record.summary || null,
      note: "dryRun：已完成配置/校验/只读查询，但未向 YApi 发送任何写请求",
    };
  }

  const createdCategories = [];
  for (const name of categoriesToCreate) {
    try {
      const created = await client.addCat(projectId, name, categoryDescriptions.get(name) || "");
      categoryByName.set(name, { id: created.id, name, description: categoryDescriptions.get(name) || "" });
      createdCategories.push({ id: created.id, name });
    } catch (error) {
      const message = redactFor(config, error?.message || String(error));
      const failure = {
        at: nowIso(),
        code: mapErrorCode(error),
        error: `创建分类「${name}」失败：${message}`,
        createdCategories,
        failed: [],
      };
      try {
        updatePendingRecord(config.pendingDir, pendingId, (rec) => ({ ...rec, lastApplyError: failure }));
      } catch {
        // 记录失败信息失败不影响主错误返回
      }
      return errorResult(failure.code, failure.error, {
        pendingId,
        status: record.status,
        pendingFile,
        applyResult: { ok: false, createdCategories, failed: [] },
      });
    }
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const failed = [];
  const saved = [];
  let aborted = false;

  for (const plan of interfacePlans) {
    const iface = doc.interfaces[plan.index];
    if (plan.action === "unchanged") {
      skipped += 1;
      continue;
    }
    if (aborted) {
      failed.push({
        index: plan.index,
        title: plan.title,
        method: plan.method,
        path: plan.path,
        code: "ABORTED",
        error: "因前序接口认证/权限失败，未尝试写入",
      });
      continue;
    }
    const cat = categoryByName.get(iface.category);
    if (!cat) {
      failed.push({
        index: plan.index,
        title: plan.title,
        method: plan.method,
        path: plan.path,
        code: "CATEGORY_MISSING",
        error: `未找到分类「${iface.category}」对应的 YApi 分类 ID`,
      });
      continue;
    }
    const payload = buildYApiPayload(iface, {
      projectId,
      catId: cat.id,
      categoryName: iface.category,
      doc,
      mergeMode: config.mergeMode,
      note: record.note || "",
    });
    // 已有接口在 YApi 中可能是 :id 写法（文档统一为 {id}）：更新时沿用原 path，
    // 保证 /api/interface/save 按 path+method 精确匹配到已有记录，避免重复新增。
    if (
      plan.action === "update" &&
      plan.existingPath &&
      normalizeStoredPath(plan.existingPath) === normalizeStoredPath(iface.path)
    ) {
      payload.path = plan.existingPath;
    }
    try {
      const result = await client.saveInterface(payload);
      const savedId = extractSavedId(result.data);
      if (plan.action === "update") updated += 1;
      else created += 1;
      saved.push({
        title: plan.title,
        method: plan.method,
        path: payload.path,
        action: plan.action,
        id: savedId,
      });
    } catch (error) {
      const code = mapErrorCode(error);
      const message = redactFor(config, error?.message || String(error));
      failed.push({
        index: plan.index,
        title: plan.title,
        method: plan.method,
        path: plan.path,
        code,
        errcode: error instanceof YapiApiError ? error.errcode : undefined,
        error: message,
      });
      if (error instanceof YapiAuthError || (error instanceof YapiApiError && error.errcode === 40033)) {
        aborted = true;
      }
    }
  }

  await resolveSavedIds(client, projectId, saved);

  const appliedAt = nowIso();
  if (failed.length === 0) {
    const applyResult = {
      ok: true,
      appliedAt,
      engine: "save",
      mergeMode: config.mergeMode,
      mergeModeDescription: MERGE_MODE_DESC[config.mergeMode] || "",
      projectId,
      created,
      updated,
      skipped,
      failed: [],
      createdCategories,
      saved,
      note: "已通过 /api/interface/save（YApi merge 模式底层接口）幂等写入：仅新增/更新文档中出现的接口，不删除其他已有接口",
    };
    try {
      const { record: updatedRecord, file } = updatePendingRecord(config.pendingDir, pendingId, (rec) => ({
        ...rec,
        status: "applied",
        appliedAt,
        applyResult,
        lastApplyError: null,
      }));
      return {
        ok: true,
        pendingId,
        id: pendingId,
        status: updatedRecord.status,
        dryRun: false,
        wroteToYApi: true,
        applyResult,
        pendingFile: file || pendingFile,
      };
    } catch (error) {
      return errorResult(
        error?.code || "PENDING_IO",
        `YApi 写入成功（新增 ${created}，更新 ${updated}，跳过 ${skipped}），但更新待审核草稿状态失败：${redactFor(config, error?.message || String(error))}`,
        { pendingId, status: "pending", applyResult, pendingFile },
      );
    }
  }

  const partial = {
    ok: false,
    at: appliedAt,
    mergeMode: config.mergeMode,
    projectId,
    created,
    updated,
    skipped,
    failed,
    createdCategories,
    saved,
  };
  try {
    updatePendingRecord(config.pendingDir, pendingId, (rec) => ({ ...rec, lastApplyError: partial }));
  } catch {
    // 忽略记录失败
  }
  const suffix = aborted ? "（因认证/权限错误已中止后续接口）" : "";
  const isPartial = created + updated > 0;
  return errorResult(
    isPartial ? "APPLY_PARTIAL_FAILURE" : "APPLY_FAILED",
    `写入 YApi 失败${suffix}：成功 ${created + updated} 个（新增 ${created}、更新 ${updated}），跳过 ${skipped} 个，失败 ${failed.length} 个；首个错误：${failed[0]?.error || "未知"}`,
    {
      pendingId,
      id: pendingId,
      status: record.status,
      dryRun: false,
      wroteToYApi: created + updated > 0,
      pendingFile,
      applyResult: partial,
      hint: "待审核草稿保持 pending，可修正问题后重试 yapi_apply_sync({ pendingId, confirm: true })；已成功写入的接口不受影响，重试是幂等的。",
    },
  );
}

function mapErrorCode(error) {
  if (!error) return "APPLY_FAILED";
  if (error instanceof YapiAuthError) return "AUTH";
  if (error instanceof YapiError) {
    if (error.code === "NETWORK") return "NETWORK";
    if (error.code === "CONFIG") return "CONFIG";
    if (error.code === "NOT_FOUND") return "NOT_FOUND";
    if (error.code === "HTTP") return "HTTP";
    if (error.code === "RESPONSE") return "RESPONSE";
    return "APPLY_FAILED";
  }
  return "INTERNAL_ERROR";
}

export async function applySync(config, input = {}) {
  const args = input || {};
  const dryRun = args.dryRun === true;
  if (!dryRun && args.confirm !== true) {
    return errorResult(
      "CONFIRM_REQUIRED",
      "写入 YApi 前必须显式传入 confirm: true 确认（未确认时不会发送任何写请求）",
      {
        hint: '请确认待同步内容后调用 yapi_apply_sync({ pendingId, confirm: true })，CLI 使用: node bin/cli.mjs apply-pending <id> --confirm --json',
        dryRun: false,
        wroteToYApi: false,
      },
    );
  }
  if (args.confirm !== undefined && args.confirm !== true && args.confirm !== false) {
    return errorResult("BAD_REQUEST", "confirm 必须是布尔值 true（或 dryRun:true 时省略）");
  }
  const requester = normalizeRequesterInput(args.requestedBy);
  if (requester.error) return errorResult("BAD_REQUEST", requester.error);
  const noteInput = normalizeNoteInput(args.note);
  if (noteInput.error) return errorResult("BAD_REQUEST", noteInput.error);

  const pendingId =
    args.pendingId === undefined || args.pendingId === null ? "" : String(args.pendingId).trim();
  const hasDocs = args.docs !== undefined && args.docs !== null && args.docs !== "";
  const hasFile = args.filePath !== undefined && args.filePath !== null && String(args.filePath).trim() !== "";

  if (pendingId) {
    if (!isSafePendingId(pendingId)) {
      return errorResult(
        "PENDING_INVALID",
        `待审核草稿 ID 不合法：${pendingId.slice(0, 80)}（仅允许字母、数字、下划线和短横线，长度 6~64）`,
      );
    }
    let pending;
    try {
      pending = readPendingRecord(config.pendingDir, pendingId);
    } catch (error) {
      return errorResult(
        pendingErrorCode(error),
        redactFor(config, error?.message || String(error)),
        { pendingId },
      );
    }
    const { record, file } = pending;

    if (record.status === "applied") {
      return {
        ok: true,
        alreadyApplied: true,
        pendingId,
        id: pendingId,
        status: "applied",
        dryRun: false,
        wroteToYApi: false,
        message: "该待审核草稿已应用，未重复发送写入请求",
        applyResult: record.applyResult || null,
        pendingFile: file,
      };
    }
    if (record.status === "rejected") {
      return errorResult("PENDING_REJECTED", "该待审核草稿已被拒绝，不能应用；请修改文档后重新调用 yapi_preview_sync 生成新的草稿", {
        pendingId,
        status: "rejected",
        rejectedAt: record.rejectedAt || "",
        rejectReason: record.rejectReason || "",
      });
    }

    if (hasDocs || hasFile) {
      const check = loadAndValidateDocs({ docs: args.docs, filePath: args.filePath });
      if (!check.ok) {
        return errorResult("VALIDATION_FAILED", "传入的 docs/filePath 校验失败（与待审核草稿无关，未写入 YApi）", {
          ...publicErrors(check),
        });
      }
      if (JSON.stringify(check.normalized) !== JSON.stringify(record.docs)) {
        return errorResult(
          "PENDING_DOCS_MISMATCH",
          "传入的 docs/filePath 与待审核草稿中保存的内容不一致；请只传 pendingId 使用草稿内容，或重新 preview 生成新草稿",
          { pendingId },
        );
      }
    }

    const policy = evaluatePolicy(config, { requestedBy: record.requestedBy, pendingId });
    if (!Array.isArray(record.interfaces)) record.interfaces = [];
    if (record.status !== "pending") {
      return errorResult("PENDING_INVALID", `待审核草稿状态异常：${record.status}`, { pendingId });
    }
    const result = await applyRecord(config, { record, pendingId, pendingFile: file, dryRun });
    result.policy = policy;
    return result;
  }

  // 无 pendingId：docs/filePath + confirm:true 的直接同步路径（受策略限制）
  if (!hasDocs && !hasFile) {
    return errorResult(
      "BAD_REQUEST",
      "缺少参数：请提供 pendingId（推荐，先 preview 生成草稿），或提供 docs / filePath 并带 confirm: true",
    );
  }
  if (hasDocs && hasFile) {
    return errorResult("BAD_REQUEST", "docs 与 filePath 只能提供一个，请勿同时传入");
  }
  const policy = evaluatePolicy(config, { requestedBy: requester.value, pendingId: "" });
  const validated = loadAndValidateDocs({ docs: args.docs, filePath: args.filePath });
  if (!validated.ok) {
    return errorResult("VALIDATION_FAILED", "文档校验失败，请根据 errors 修正后重试（未写入 YApi）", {
      ...publicErrors(validated),
      wroteToYApi: false,
    });
  }
  if (dryRun) {
    // dryRun：只读校验 + 只读对比，不写 YApi，也不写待审核草稿
    const prepared = await prepareDiff(config, validated.normalized);
    let interfaces;
    let summary;
    let categoriesToCreate = null;
    if (prepared.available && prepared.diff) {
      interfaces = prepared.diff.interfaces.map((item) => ({
        index: item.index,
        title: item.title,
        method: item.method,
        path: item.path,
        category: item.category,
        action: item.action,
        changes: item.changes,
        existingId: item.existingId,
        willWrite: item.action !== "unchanged",
      }));
      summary = { ...prepared.diff.summary, diffAvailable: true };
      const existingNames = new Set(prepared.categories.map((cat) => cat.name));
      const needed = [];
      for (const iface of validated.normalized.interfaces) {
        if (!needed.includes(iface.category)) needed.push(iface.category);
      }
      categoriesToCreate = needed.filter((name) => !existingNames.has(name));
    } else {
      interfaces = validated.normalized.interfaces.map((iface, index) => ({
        index,
        title: iface.title,
        method: iface.method,
        path: iface.path,
        category: iface.category,
        action: "create",
        changes: [],
        existingId: null,
        willWrite: true,
      }));
      summary = {
        newCount: validated.normalized.interfaces.length,
        updatedCount: 0,
        unchangedCount: 0,
        total: validated.normalized.interfaces.length,
        diffAvailable: false,
      };
    }
    return {
      ok: true,
      dryRun: true,
      wroteToYApi: false,
      status: "dry-run",
      policy,
      summary,
      diffAvailable: Boolean(prepared.available),
      diffWarning: prepared.warning || "",
      plan: {
        categoriesToCreate,
        categoriesKnown: Boolean(prepared.available),
        interfaces,
      },
      note: "dryRun：仅完成校验/策略检查/只读对比，未向 YApi 发送任何写请求，也未写入待审核草稿",
    };
  }
  if (!policy.directApplyAllowed) {
    return reviewRequiredResult(policy, config);
  }
  // 允许直接同步：内部生成一条 pending 记录用于审计，再应用（幂等）
  const preview = await previewSync(config, {
    docs: args.docs,
    filePath: args.filePath,
    note: noteInput.value,
    requestedBy: requester.value,
  });
  if (!preview.ok) return preview;
  const { record, file } = readPendingRecord(config.pendingDir, preview.pendingId);
  const result = await applyRecord(config, { record, pendingId: preview.pendingId, pendingFile: file, dryRun: false });
  return { ...result, directSynced: true, policy };
}

// ---------- 待审核草稿操作 ----------
export function listPending(config, { status = "pending", includeDocs = false } = {}) {
  const normalizedStatus = status === undefined || status === null || status === "" ? "pending" : String(status);
  if (normalizedStatus !== "all" && !PENDING_STATUSES.includes(normalizedStatus)) {
    return errorResult("BAD_REQUEST", `status 仅支持 all / ${PENDING_STATUSES.join(" / ")}，当前为 "${normalizedStatus}"`);
  }
  try {
    const { items, invalidFiles } = listPendingRecords(config.pendingDir, { status: normalizedStatus });
    const counts = pendingCounts(config.pendingDir);
    return {
      ok: true,
      pendingDir: config.pendingDir,
      status: normalizedStatus,
      counts,
      total: items.length,
      invalidFiles,
      items: items.map((record) => summarizePending(record, { includeDocs })),
    };
  } catch (error) {
    return errorResult(pendingErrorCode(error), redactFor(config, error?.message || String(error)));
  }
}

export function getPending(config, { pendingId } = {}) {
  const id = pendingId === undefined || pendingId === null ? "" : String(pendingId).trim();
  if (!id) return errorResult("BAD_REQUEST", "缺少参数 pendingId");
  if (!isSafePendingId(id)) return errorResult("PENDING_INVALID", `待审核草稿 ID 不合法：${id.slice(0, 80)}`);
  try {
    const { record, file } = readPendingRecord(config.pendingDir, id);
    return {
      ok: true,
      pendingDir: config.pendingDir,
      pendingFile: file,
      pending: { ...record, pendingFile: file },
      summary: record.summary || null,
    };
  } catch (error) {
    return errorResult(pendingErrorCode(error), redactFor(config, error?.message || String(error)), {
      pendingId: id,
    });
  }
}

export function rejectPending(config, { pendingId, reason = "", rejectedBy = "" } = {}) {
  const id = pendingId === undefined || pendingId === null ? "" : String(pendingId).trim();
  if (!id) return errorResult("BAD_REQUEST", "缺少参数 pendingId");
  if (!isSafePendingId(id)) return errorResult("PENDING_INVALID", `待审核草稿 ID 不合法：${id.slice(0, 80)}`);
  let pending;
  try {
    pending = readPendingRecord(config.pendingDir, id);
  } catch (error) {
    return errorResult(pendingErrorCode(error), redactFor(config, error?.message || String(error)), {
      pendingId: id,
    });
  }
  const { record, file } = pending;
  if (record.status === "applied") {
    return errorResult("PENDING_ALREADY_APPLIED", "该待审核草稿已应用写入 YApi，不能再拒绝", {
      pendingId: id,
      status: "applied",
      applyResult: record.applyResult || null,
    });
  }
  if (record.status === "rejected") {
    return {
      ok: true,
      alreadyRejected: true,
      pendingId: id,
      id,
      status: "rejected",
      rejectedAt: record.rejectedAt || "",
      rejectedBy: record.rejectedBy || "",
      rejectReason: record.rejectReason || "",
      pendingFile: file,
    };
  }
  if (typeof reason !== "string") return errorResult("BAD_REQUEST", "reason 必须是字符串");
  if (typeof rejectedBy !== "string") return errorResult("BAD_REQUEST", "rejectedBy 必须是字符串");
  const trimmedReason = reason.trim().slice(0, 500);
  const trimmedBy = rejectedBy.trim().slice(0, 100);
  const rejectedAt = nowIso();
  try {
    const { record: updated, file: updatedFile } = updatePendingRecord(config.pendingDir, id, (rec) => ({
      ...rec,
      status: "rejected",
      rejectedAt,
      rejectedBy: trimmedBy,
      rejectReason: trimmedReason,
    }));
    return {
      ok: true,
      pendingId: id,
      id,
      status: "rejected",
      rejectedAt: updated.rejectedAt,
      rejectedBy: updated.rejectedBy,
      rejectReason: updated.rejectReason,
      pendingFile: updatedFile || file,
    };
  } catch (error) {
    return errorResult(error?.code || "PENDING_IO", redactFor(config, error?.message || String(error)), {
      pendingId: id,
    });
  }
}

// ---------- YApi 只读查询 ----------
async function createAuthedClient(config) {
  if (!config.baseUrl) {
    throw new YapiError(
      "未配置 YAPI_BASE_URL，无法访问 YApi。请设置环境变量 YAPI_BASE_URL（例如 http://yapi.mock.test:3000）",
      { code: "CONFIG" },
    );
  }
  const client = new YapiClient(config);
  client.ensureAuthConfigured();
  const projectId = await client.resolveProjectId();
  return { client, projectId };
}

function readError(config, error) {
  return errorResult(mapErrorCode(error), redactFor(config, error?.message || String(error)));
}

export async function searchInterfaces(config, { keyword = "", category = "", method = "", limit = 20 } = {}) {
  if (keyword !== undefined && keyword !== null && typeof keyword !== "string") {
    return errorResult("BAD_REQUEST", "keyword 必须是字符串");
  }
  if (category !== undefined && category !== null && typeof category !== "string") {
    return errorResult("BAD_REQUEST", "category 必须是字符串");
  }
  if (method !== undefined && method !== null && typeof method !== "string") {
    return errorResult("BAD_REQUEST", "method 必须是字符串");
  }
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    return errorResult("BAD_REQUEST", "limit 必须是 1~100 的整数");
  }
  let target;
  try {
    target = await createAuthedClient(config);
  } catch (error) {
    return readError(config, error);
  }
  const { client, projectId } = target;
  try {
    const menu = await client.listMenu(projectId);
    const flattened = flattenMenu(menu);
    const terms = String(keyword || "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const wantedMethod = String(method || "").trim().toUpperCase();
    const wantedCategory = String(category || "").trim();
    const filtered = flattened.interfaces.filter((item) => {
      if (wantedMethod && item.method !== wantedMethod) return false;
      if (wantedCategory && item.category !== wantedCategory) return false;
      if (terms.length === 0) return true;
      const haystack = `${item.title} ${item.path} ${item.method} ${item.category} ${(item.tag || []).join(" ")}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    const items = filtered.slice(0, limit);
    return {
      ok: true,
      projectId,
      keyword: String(keyword || ""),
      filters: { category: wantedCategory, method: wantedMethod },
      total: filtered.length,
      returned: items.length,
      truncated: filtered.length > items.length,
      items,
    };
  } catch (error) {
    return readError(config, error);
  }
}

function truncateField(value) {
  if (typeof value !== "string") return { value, truncated: false };
  if (value.length <= MAX_DETAIL_FIELD_CHARS) return { value, truncated: false };
  return {
    value: `${value.slice(0, MAX_DETAIL_FIELD_CHARS)}\n…（内容过长已截断，共 ${value.length} 字符）`,
    truncated: true,
  };
}

function normalizeInterfaceDetail(raw, { category, categoryId } = {}) {
  const data = raw && typeof raw === "object" ? raw : {};
  const truncatedFields = [];
  const pick = (key, transform) => {
    const result = truncateField(data[key]);
    if (result.truncated) truncatedFields.push(key);
    return transform ? transform(result.value) : result.value;
  };
  const detail = {
    id: Number(data._id ?? data.id) || null,
    title: data.title ?? "",
    method: String(data.method ?? "").toUpperCase(),
    path: data.path ?? "",
    category: category ?? "",
    categoryId: categoryId ?? (Number(data.catid) || null),
    catid: Number(data.catid) || null,
    status: data.status ?? "undone",
    tags: Array.isArray(data.tag) ? data.tag : [],
    desc: pick("desc", (v) => (v === undefined || v === null ? "" : v)),
    markdown: pick("markdown", (v) => (v === undefined || v === null ? "" : v)),
    req_headers: Array.isArray(data.req_headers) ? data.req_headers : [],
    req_query: Array.isArray(data.req_query) ? data.req_query : [],
    req_params: Array.isArray(data.req_params) ? data.req_params : [],
    req_body_type: data.req_body_type ?? "",
    req_body_form: Array.isArray(data.req_body_form) ? data.req_body_form : [],
    req_body_other: pick("req_body_other", (v) => (v === undefined || v === null ? "" : v)),
    req_body_is_json_schema: Boolean(data.req_body_is_json_schema && data.req_body_is_json_schema !== "false"),
    res_body_type: data.res_body_type ?? "",
    res_body: pick("res_body", (v) => (v === undefined || v === null ? "" : v)),
    res_body_is_json_schema: Boolean(data.res_body_is_json_schema && data.res_body_is_json_schema !== "false"),
    api_opened: Boolean(data.api_opened),
    add_time: data.add_time ?? null,
    up_time: data.up_time ?? null,
  };
  return { detail, truncatedFields };
}

export async function getInterfaceDetail(config, { id, path: apiPath, method } = {}) {
  const hasId = id !== undefined && id !== null && String(id).trim() !== "";
  const hasPath = apiPath !== undefined && apiPath !== null && String(apiPath).trim() !== "";
  if (!hasId && !hasPath) {
    return errorResult("BAD_REQUEST", "缺少参数：请提供 id，或 path（可配 method）");
  }
  if (hasId && (typeof id !== "number" && typeof id !== "string")) {
    return errorResult("BAD_REQUEST", "id 必须是数字或数字字符串");
  }
  if (hasId && !/^[1-9]\d*$/.test(String(id).trim())) {
    return errorResult("BAD_REQUEST", "id 必须是正整数（YApi 接口 ID）");
  }
  if (hasPath && typeof apiPath !== "string") {
    return errorResult("BAD_REQUEST", "path 必须是字符串");
  }
  if (method !== undefined && method !== null && typeof method !== "string") {
    return errorResult("BAD_REQUEST", "method 必须是字符串");
  }
  let target;
  try {
    target = await createAuthedClient(config);
  } catch (error) {
    return readError(config, error);
  }
  const { client, projectId } = target;
  try {
    let interfaceId = hasId ? Number(String(id).trim()) : null;
    let category = "";
    let categoryId = null;
    if (!interfaceId) {
      const menu = await client.listMenu(projectId);
      const flattened = flattenMenu(menu);
      const wantedPath = normalizeStoredPath(String(apiPath).trim());
      const wantedMethod = String(method || "").trim().toUpperCase();
      const matches = flattened.interfaces.filter((item) => {
        if (normalizeStoredPath(item.path) !== wantedPath) return false;
        if (wantedMethod && item.method !== wantedMethod) return false;
        return true;
      });
      if (matches.length === 0) {
        return errorResult(
          "NOT_FOUND",
          `未在 YApi 项目（ID ${projectId}）中找到路径为 ${apiPath}${wantedMethod ? ` [${wantedMethod}]` : ""} 的接口`,
        );
      }
      if (matches.length > 1) {
        return errorResult(
          "AMBIGUOUS",
          `路径 ${apiPath} 匹配到 ${matches.length} 个接口，请通过 method 或 id 指定`,
          {
            candidates: matches.map((item) => ({
              id: item.id,
              title: item.title,
              method: item.method,
              path: item.path,
              category: item.category,
            })),
          },
        );
      }
      interfaceId = matches[0].id;
      category = matches[0].category;
      categoryId = matches[0].catid;
    }
    const raw = await client.getInterface(interfaceId);
    if (!category) {
      const catId = Number(raw.catid) || null;
      categoryId = categoryId || catId;
      if (catId) {
        try {
          const cats = await client.getCatMenu(projectId);
          const found = cats.find((cat) => Number(cat._id ?? cat.id) === catId);
          if (found) category = String(found.name || "");
        } catch {
          // 分类名查询失败不影响详情返回
        }
      }
    }
    const { detail, truncatedFields } = normalizeInterfaceDetail(raw, { category, categoryId });
    return {
      ok: true,
      projectId,
      interface: detail,
      truncated: truncatedFields.length > 0,
      truncatedFields,
    };
  } catch (error) {
    return readError(config, error);
  }
}

export async function listCategories(config) {
  let target;
  try {
    target = await createAuthedClient(config);
  } catch (error) {
    return readError(config, error);
  }
  const { client, projectId } = target;
  try {
    const menu = await client.listMenu(projectId);
    const flattened = flattenMenu(menu);
    const counts = new Map();
    for (const item of flattened.interfaces) {
      counts.set(item.catid, (counts.get(item.catid) || 0) + 1);
    }
    return {
      ok: true,
      projectId,
      total: flattened.categories.length,
      categories: flattened.categories.map((cat) => ({
        id: cat.id,
        name: cat.name,
        description: cat.description,
        index: cat.index,
        interfaceCount: counts.get(cat.id) || 0,
      })),
    };
  } catch (error) {
    return readError(config, error);
  }
}

export async function projectInfo(config) {
  let target;
  try {
    target = await createAuthedClient(config);
  } catch (error) {
    return readError(config, error);
  }
  const { client, projectId } = target;
  try {
    const data = await client.getProject(projectId);
    return {
      ok: true,
      projectId,
      project: {
        id: Number(data._id ?? data.id ?? projectId),
        name: data.name ?? "",
        description: data.desc ?? "",
        basepath: data.basepath ?? "",
        projectType: data.project_type ?? "",
        groupId: data.group_id ?? null,
        tags: Array.isArray(data.tag) ? data.tag : [],
        categories: Array.isArray(data.cat)
          ? data.cat.map((cat) => ({
              id: Number(cat._id ?? cat.id),
              name: String(cat.name || ""),
            }))
          : [],
        up_time: data.up_time ?? null,
      },
    };
  } catch (error) {
    return readError(config, error);
  }
}

export { diffKey, yapiKey, mapStatus, normalizeStoredPath };
