// 待审核草稿存储：<pendingDir>/<id>.json；原子写（临时文件 + rename）；不保存任何凭据。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { YapiError, YapiNotFoundError } from "./errors.mjs";

export const PENDING_STATUSES = ["pending", "applied", "rejected"];
export const PENDING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$/;

export function isSafePendingId(id) {
  return typeof id === "string" && PENDING_ID_RE.test(id);
}

export function ensurePendingDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new YapiError(
      `无法创建待审核草稿目录（${error?.code || "IO_ERROR"}）：${dir}`,
      { code: "PENDING_DIR" },
    );
  }
  return dir;
}

export function pendingFilePath(dir, id) {
  if (!isSafePendingId(id)) {
    throw new YapiError(
      `待审核草稿 ID 不合法：${String(id).slice(0, 80)}（仅允许字母、数字、下划线和短横线，长度 6~64）`,
      { code: "PENDING_INVALID" },
    );
  }
  const base = path.resolve(dir);
  const file = path.resolve(base, `${id}.json`);
  if (!file.startsWith(base + path.sep)) {
    throw new YapiError("待审核草稿路径越界，已拒绝操作", { code: "PENDING_INVALID" });
  }
  return file;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatTimestamp(date) {
  const d = date instanceof Date ? date : new Date(date);
  return [
    d.getFullYear(),
    pad2(d.getMonth() + 1),
    pad2(d.getDate()),
    "-",
    pad2(d.getHours()),
    pad2(d.getMinutes()),
    pad2(d.getSeconds()),
  ].join("");
}

export function generatePendingId(now = new Date(), existsFn = null) {
  const stamp = formatTimestamp(now);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const rand = crypto.randomBytes(3).toString("hex");
    const id = `${stamp}-${rand}`;
    if (typeof existsFn !== "function" || !existsFn(id)) return id;
  }
  // 极端情况兜底：追加更长随机串
  return `${stamp}-${crypto.randomBytes(6).toString("hex")}`;
}

// 原子写：同目录临时文件 + rename（Windows 上 rename 覆盖目标同样可用）
export function writeJsonAtomic(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  const text = `${JSON.stringify(data, null, 2)}\n`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, text, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Windows 权限能力有限，忽略
    }
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw new YapiError(`写入待审核草稿失败（${error?.code || "IO_ERROR"}）：${path.basename(file)}`, {
      code: "PENDING_IO",
    });
  }
}

export function createPendingRecord({
  id,
  createdAt = new Date().toISOString(),
  status = "pending",
  requestedBy = "",
  note = "",
  summary,
  interfaces = [],
  docs,
  diffAvailable = true,
  diffWarning = "",
  target = null,
  policy = null,
  formatVersion = "1.0",
}) {
  if (!isSafePendingId(id)) {
    throw new YapiError("待审核草稿 ID 不合法", { code: "PENDING_INVALID" });
  }
  const now = createdAt;
  return {
    id,
    formatVersion,
    createdAt: now,
    updatedAt: now,
    status,
    requestedBy: String(requestedBy || ""),
    note: String(note || ""),
    target: target || null,
    policy: policy || null,
    summary: summary || { newCount: 0, updatedCount: 0, unchangedCount: 0, total: 0, diffAvailable },
    diffAvailable: Boolean(diffAvailable),
    diffWarning: String(diffWarning || ""),
    interfaces,
    docs,
    appliedAt: "",
    applyResult: null,
    rejectedAt: "",
    rejectedBy: "",
    rejectReason: "",
    lastApplyError: null,
  };
}

export function createPendingFile(pendingDir, record) {
  ensurePendingDir(pendingDir);
  if (!record.id) {
    record.id = generatePendingId(new Date(), (id) => {
      try {
        return fs.existsSync(pendingFilePath(pendingDir, id));
      } catch {
        return true;
      }
    });
  }
  const file = pendingFilePath(pendingDir, record.id);
  writeJsonAtomic(file, record);
  return file;
}

export function readPendingRecord(pendingDir, id) {
  const file = pendingFilePath(pendingDir, id);
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw new YapiNotFoundError(`待审核草稿不存在：${id}`, { path: file });
    }
    throw new YapiError(`读取待审核草稿失败（${error?.code || "IO_ERROR"}）：${id}`, {
      code: "PENDING_IO",
    });
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    throw new YapiError(`待审核草稿文件损坏，不是合法 JSON：${id}`, { code: "PENDING_INVALID" });
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new YapiError(`待审核草稿文件内容不是对象：${id}`, { code: "PENDING_INVALID" });
  }
  if (!PENDING_STATUSES.includes(record.status)) {
    throw new YapiError(`待审核草稿状态无效（${String(record.status)}）：${id}`, {
      code: "PENDING_INVALID",
    });
  }
  return { record: { ...record, id: record.id || id }, file };
}

export function updatePendingRecord(pendingDir, id, mutator, { now = new Date().toISOString() } = {}) {
  const { record, file } = readPendingRecord(pendingDir, id);
  const next = typeof mutator === "function" ? mutator({ ...record }) : { ...record };
  if (!next || typeof next !== "object") {
    throw new YapiError("更新待审核草稿失败：mutator 未返回对象", { code: "PENDING_IO" });
  }
  next.id = record.id || id;
  next.updatedAt = now;
  writeJsonAtomic(file, next);
  return { record: next, file };
}

export function listPendingRecords(pendingDir, { status = "all" } = {}) {
  const items = [];
  const invalidFiles = [];
  let entries = [];
  try {
    entries = fs.readdirSync(pendingDir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === "ENOENT") return { items, invalidFiles };
    throw new YapiError(`读取待审核草稿目录失败（${error?.code || "IO_ERROR"}）`, {
      code: "PENDING_IO",
    });
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -".json".length);
    if (!isSafePendingId(id)) continue;
    try {
      const { record } = readPendingRecord(pendingDir, id);
      if (status && status !== "all" && record.status !== status) continue;
      items.push(record);
    } catch {
      invalidFiles.push(entry.name);
    }
  }
  items.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { items, invalidFiles };
}

export function summarizePending(record, { includeDocs = false } = {}) {
  const summary = {
    id: record.id,
    formatVersion: record.formatVersion || "1.0",
    createdAt: record.createdAt || "",
    updatedAt: record.updatedAt || "",
    status: record.status,
    requestedBy: record.requestedBy || "",
    note: record.note || "",
    target: record.target || null,
    policy: record.policy || null,
    summary: record.summary || null,
    diffAvailable: record.diffAvailable !== false,
    diffWarning: record.diffWarning || "",
    interfaces: Array.isArray(record.interfaces) ? record.interfaces : [],
    appliedAt: record.appliedAt || "",
    applyResult: record.applyResult || null,
    rejectedAt: record.rejectedAt || "",
    rejectedBy: record.rejectedBy || "",
    rejectReason: record.rejectReason || "",
    lastApplyError: record.lastApplyError || null,
  };
  if (includeDocs) summary.docs = record.docs || null;
  return summary;
}

export function pendingCounts(pendingDir) {
  const counts = { pending: 0, applied: 0, rejected: 0, total: 0, invalidFiles: 0 };
  try {
    const { items, invalidFiles } = listPendingRecords(pendingDir, { status: "all" });
    counts.invalidFiles = invalidFiles.length;
    for (const record of items) {
      if (Object.prototype.hasOwnProperty.call(counts, record.status)) counts[record.status] += 1;
      counts.total += 1;
    }
  } catch {
    // 目录不可读时计数按 0 返回，具体错误由调用方需要时抛出
  }
  return counts;
}
