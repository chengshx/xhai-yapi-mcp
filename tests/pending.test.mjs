import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PENDING_ID_RE,
  PENDING_STATUSES,
  createPendingFile,
  createPendingRecord,
  ensurePendingDir,
  generatePendingId,
  isSafePendingId,
  listPendingRecords,
  pendingCounts,
  pendingFilePath,
  readPendingRecord,
  summarizePending,
  updatePendingRecord,
  writeJsonAtomic,
} from "../src/pending.mjs";

function tmpDir(prefix = "xhai-yapi-pending-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sampleRecord(overrides = {}) {
  return createPendingRecord({
    id: generatePendingId(new Date("2026-12-28T10:00:00")),
    createdAt: "2026-12-28T10:00:00.000Z",
    status: "pending",
    requestedBy: "demo-user",
    note: "测试草稿",
    summary: { newCount: 1, updatedCount: 0, unchangedCount: 0, total: 1, diffAvailable: true },
    interfaces: [
      {
        index: 0,
        title: "示例接口",
        method: "POST",
        path: "/open/demo",
        category: "默认分类",
        action: "create",
        changes: [],
        existingId: null,
      },
    ],
    docs: { docVersion: "1.0", interfaces: [{ title: "示例接口", method: "POST", path: "/open/demo" }] },
    ...overrides,
  });
}

test("pending：ID 生成格式与安全校验", () => {
  const id = generatePendingId(new Date("2026-12-28T10:11:12"));
  assert.match(id, /^20261228-101112-[0-9a-f]{6}$/);
  assert.equal(isSafePendingId(id), true);
  assert.equal(PENDING_ID_RE.test(id), true);

  // 碰撞时重试
  const first = generatePendingId(new Date("2026-12-28T10:11:12"));
  let calls = 0;
  const retried = generatePendingId(new Date("2026-12-28T10:11:12"), () => {
    calls += 1;
    return calls === 1;
  });
  assert.notEqual(calls, 0);
  assert.equal(isSafePendingId(retried), true);
  assert.notEqual(retried, undefined);
  assert.equal(first.length, retried.length);

  for (const bad of [
    "",
    "abc",
    "../evil",
    "../../etc/passwd",
    "a/b",
    "a\\b",
    "id with space",
    "id.json",
    "-leading-dash",
    "x".repeat(65),
    null,
    undefined,
    123,
  ]) {
    assert.equal(isSafePendingId(bad), false, `应拒绝非法 ID: ${String(bad)}`);
  }
  const dir = tmpDir();
  assert.throws(() => pendingFilePath(dir, "../escape"), (err) => err.code === "PENDING_INVALID");
  assert.throws(() => pendingFilePath(dir, "short"), (err) => err.code === "PENDING_INVALID");
  // 合法 ID 路径位于 pendingDir 内
  const file = pendingFilePath(dir, "20261228-101112-abcdef");
  assert.equal(path.dirname(file), path.resolve(dir));
  assert.equal(path.basename(file), "20261228-101112-abcdef.json");
});

test("pending：创建/读取/更新（原子写、无残留临时文件、契约字段齐全）", () => {
  const dir = path.join(tmpDir(), "nested", "pending");
  const record = sampleRecord();
  const file = createPendingFile(dir, record);
  assert.equal(fs.existsSync(file), true);
  assert.deepEqual(fs.readdirSync(dir), [`${record.id}.json`]);

  const { record: read, file: readFile } = readPendingRecord(dir, record.id);
  assert.equal(readFile, file);
  assert.equal(read.id, record.id);
  assert.equal(read.status, "pending");
  assert.equal(read.requestedBy, "demo-user");
  assert.equal(read.note, "测试草稿");
  assert.equal(read.formatVersion, "1.0");
  assert.equal(read.createdAt, "2026-12-28T10:00:00.000Z");
  assert.equal(read.updatedAt, "2026-12-28T10:00:00.000Z");
  assert.equal(read.applyResult, null);
  assert.deepEqual(read.summary, {
    newCount: 1,
    updatedCount: 0,
    unchangedCount: 0,
    total: 1,
    diffAvailable: true,
  });
  assert.equal(read.interfaces.length, 1);
  assert.equal(read.interfaces[0].action, "create");
  assert.equal(read.interfaces[0].title, "示例接口");
  assert.equal(read.interfaces[0].method, "POST");
  assert.equal(read.interfaces[0].path, "/open/demo");
  assert.equal(read.interfaces[0].category, "默认分类");
  assert.ok(read.interfaces[0].changes);
  assert.equal(read.docs.docVersion, "1.0");
  assert.equal(PENDING_STATUSES.includes(read.status), true);
  // 文件权限（POSIX 下应为 600；Windows 上跳过严格断言）
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }

  const { record: updated } = updatePendingRecord(
    dir,
    record.id,
    (rec) => ({ ...rec, status: "applied", appliedAt: "2026-12-28T10:05:00.000Z", applyResult: { ok: true } }),
    { now: "2026-12-28T10:05:00.000Z" },
  );
  assert.equal(updated.status, "applied");
  assert.equal(updated.updatedAt, "2026-12-28T10:05:00.000Z");
  assert.equal(updated.createdAt, "2026-12-28T10:00:00.000Z");
  assert.deepEqual(updated.applyResult, { ok: true });
  // 目录中不应残留临时文件
  assert.deepEqual(fs.readdirSync(dir), [`${record.id}.json`]);
  const reread = readPendingRecord(dir, record.id).record;
  assert.equal(reread.status, "applied");

  // 并发/多次写同一文件不破坏 JSON
  writeJsonAtomic(file, reread);
  assert.equal(readPendingRecord(dir, record.id).record.status, "applied");
});

test("pending：不存在/损坏/非法状态文件返回清晰错误", () => {
  const dir = tmpDir();
  ensurePendingDir(dir);
  assert.throws(() => readPendingRecord(dir, "20261228-101112-abcdef"), (err) => err.code === "NOT_FOUND");

  fs.writeFileSync(path.join(dir, "20261228-101112-aaaaaa.json"), "{bad json");
  assert.throws(() => readPendingRecord(dir, "20261228-101112-aaaaaa"), (err) => err.code === "PENDING_INVALID");

  fs.writeFileSync(
    path.join(dir, "20261228-101112-bbbbbb.json"),
    JSON.stringify({ id: "20261228-101112-bbbbbb", status: "weird" }),
  );
  assert.throws(() => readPendingRecord(dir, "20261228-101112-bbbbbb"), (err) => err.code === "PENDING_INVALID");

  assert.throws(() => readPendingRecord(dir, "../escape"), (err) => err.code === "PENDING_INVALID");
});

test("pending：列表排序、状态过滤、损坏文件容错与计数", () => {
  const dir = tmpDir();
  const r1 = sampleRecord({
    id: "20261228-100000-aaaaaa",
    createdAt: "2026-12-28T10:00:00.000Z",
    status: "pending",
  });
  const r2 = sampleRecord({
    id: "20261228-110000-bbbbbb",
    createdAt: "2026-12-28T11:00:00.000Z",
    status: "applied",
  });
  const r3 = sampleRecord({
    id: "20261228-120000-cccccc",
    createdAt: "2026-12-28T12:00:00.000Z",
    status: "rejected",
  });
  createPendingFile(dir, r1);
  createPendingFile(dir, r2);
  createPendingFile(dir, r3);
  fs.writeFileSync(path.join(dir, "20261228-130000-dddddd.json"), "not json");
  fs.writeFileSync(path.join(dir, "ignore.txt"), "not a pending file");
  fs.writeFileSync(path.join(dir, "short.json"), "{}");

  const all = listPendingRecords(dir, { status: "all" });
  assert.deepEqual(all.items.map((item) => item.id), [r3.id, r2.id, r1.id]);
  assert.deepEqual(all.invalidFiles.sort(), ["20261228-130000-dddddd.json"]);

  const pendingOnly = listPendingRecords(dir, { status: "pending" });
  assert.deepEqual(pendingOnly.items.map((item) => item.id), [r1.id]);
  const applied = listPendingRecords(dir, { status: "applied" });
  assert.deepEqual(applied.items.map((item) => item.id), [r2.id]);

  const counts = pendingCounts(dir);
  assert.deepEqual(counts, { pending: 1, applied: 1, rejected: 1, total: 3, invalidFiles: 1 });

  // 目录不存在时返回空
  const missing = listPendingRecords(path.join(dir, "nope"), { status: "all" });
  assert.deepEqual(missing, { items: [], invalidFiles: [] });
});

test("pending：summarizePending 默认不含 docs，includeDocs 时包含", () => {
  const record = sampleRecord();
  const light = summarizePending(record);
  assert.equal("docs" in light, false);
  assert.equal(light.id, record.id);
  assert.equal(light.status, "pending");
  assert.equal(light.requestedBy, "demo-user");
  assert.equal(light.note, "测试草稿");
  assert.equal(light.summary.total, 1);
  assert.equal(light.interfaces.length, 1);
  assert.equal(light.applyResult, null);
  const full = summarizePending(record, { includeDocs: true });
  assert.equal(full.docs.docVersion, "1.0");
});
