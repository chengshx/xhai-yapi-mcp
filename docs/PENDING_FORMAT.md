# 待审核草稿文件契约（Pending Draft Format v1）

> 适用：工作台插件的「待审核」设置卡片 / YApi 设置卡片 UI、开发助手桥接脚本、人工审阅。
> 实现：`src/pending.mjs`（读写与状态存储）、`src/sync.mjs`（preview / apply / reject / list / get 业务）。
> 工具：MCP `yapi_preview_sync`、`yapi_apply_sync`、`yapi_list_pending`、`yapi_get_pending`、`yapi_reject_pending`；CLI `preview`、`list-pending`、`get-pending`、`apply --pending`、`apply-pending`、`reject-pending`。

## 1. 文件位置与命名

- 目录：`YAPI_PENDING_DIR`（或配置文件 `pending_dir`）。
  - 默认 Windows：`%LOCALAPPDATA%\xhai-yapi-mcp\yapi-pending`（如 `C:\Users\<用户>\AppData\Local\xhai-yapi-mcp\yapi-pending`）；
  - 默认其它平台：`~/.config/xhai-yapi-mcp/pending`；
  - 目录不存在时首次写入自动创建（尽量 `0700`）；建议在 `status` 输出中读取实际路径（`pendingDir`）。
- 文件路径：`<pendingDir>/<id>.json`。
- `id` 规则：`YYYYMMDD-HHmmss-<6位随机hex>`（本地时间 + 随机串，例如 `20261228-221500-9fa3c1`），满足正则 `^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$`；碰撞时自动重试。任何工具/CLI 传入的 `pendingId` 都必须通过该正则校验（非法返回 `PENDING_INVALID`），并校验解析后的路径位于 `pendingDir` 内，防止路径遍历。
- 并发与原子写：写入时先写同目录临时文件 `.<name>.<pid>.<rand>.tmp`（`wx`、`0600`）→ `fsync` → `rename` 覆盖目标文件；失败时清理临时文件。读取方只会看到完整的旧文件或完整的新文件。
- 编码：UTF-8 JSON，2 空格缩进，末尾换行；文件权限 POSIX 下 `0600`（尽力设置，Windows 无严格等价物，目录位于用户目录内）。
- 一个 `<id>.json` 对应一次待审核同步草稿；已应用/已拒绝的文件**保留不删除**（作为审计记录）。列表读取时忽略非 `.json` 文件；文件名不匹配 ID 正则的文件被忽略；内容损坏的 `.json` 会被跳过并记录在 `invalidFiles` 中，不会阻断列表。

## 2. 文件字段契约

```json
{
  "id": "20261228-221500-9fa3c1",
  "formatVersion": "1.0",
  "createdAt": "2026-12-28T14:15:00.000Z",
  "updatedAt": "2026-12-28T14:15:00.000Z",
  "status": "pending",
  "requestedBy": "demo-user",
  "note": "补充 DemoController 接口文档",
  "target": { "baseUrl": "http://yapi.mock.test:3000", "projectId": 1 },
  "policy": {
    "requestedBy": "demo-user",
    "owner": "程少",
    "ownerList": ["程少"],
    "isOwner": false,
    "autoSync": false,
    "requireReview": true,
    "configRequireReview": true,
    "directApplyAllowed": false,
    "hasPendingId": false,
    "reviewReason": "当前配置要求先审后同步（YAPI_REQUIRE_REVIEW=true）"
  },
  "summary": {
    "newCount": 5,
    "updatedCount": 1,
    "unchangedCount": 0,
    "total": 6,
    "diffAvailable": true
  },
  "diffAvailable": true,
  "diffWarning": "",
  "interfaces": [
    {
      "index": 0,
      "title": "获取示例区域基础信息",
      "method": "POST",
      "path": "/open/demoController/getDemoArea",
      "category": "示例信息",
      "action": "update",
      "changes": ["标题变更：「旧标题」→「获取示例区域基础信息」", "响应 Schema 变更"],
      "existingId": 1001,
      "existingPath": "/open/demoController/getDemoArea"
    }
  ],
  "docs": { "docVersion": "1.0", "project": {}, "defaults": {}, "categories": [], "dictionaries": [], "interfaces": [] },
  "appliedAt": "",
  "applyResult": null,
  "rejectedAt": "",
  "rejectedBy": "",
  "rejectReason": "",
  "lastApplyError": null
}
```

### 2.1 顶层字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 草稿 ID，与文件名一致（`<id>.json`） |
| `formatVersion` | string | 草稿契约版本，当前 `"1.0"` |
| `createdAt` / `updatedAt` | string | ISO 8601 UTC 时间；每次创建/更新（apply 成功、失败记录、reject）都刷新 `updatedAt` |
| `status` | string | `pending` / `applied` / `rejected`（状态机见第 3 节） |
| `requestedBy` | string | 请求人（≤100 字符）。用于审核策略：匹配 `YAPI_OWNER`（默认值见 `src/config.mjs`，可逗号分隔多个）即视为 owner；为空/未提供按 owner 保守处理 |
| `note` | string | 变更备注（≤2000 字符），写入草稿，并在 apply 时作为 YApi `message`（`xhai-yapi-mcp 同步：<note>`） |
| `target` | object | `{ baseUrl, projectId }`：生成草稿时的目标 YApi（不含任何凭据） |
| `policy` | object | preview 时计算的策略快照（见上例字段；apply 时以草稿的 `requestedBy` 重新计算） |
| `summary` | object | `{ newCount, updatedCount, unchangedCount, total, diffAvailable }`；diff 不可用时 `newCount = total`，`diffAvailable: false` |
| `diffAvailable` | boolean | 是否成功对比了 YApi 现有接口；`false` 时 `diffWarning` 说明原因（如未配置凭据、token 无效、网络不可达） |
| `diffWarning` | string | diff 不可用/降级原因（中文、已脱敏）；正常为空字符串 |
| `interfaces` | array | 每个接口的同步项，顺序与 `docs.interfaces` 一致（`index` 为数组下标） |
| `docs` | object | 规范化后的完整示例平台接口文档（结构见 `docs/PS_API_DOC_FORMAT.md`，含接口级可选 `frontend` 前端 TS 片段规范化结果），apply 时以此为准（不再重新校验/读取原文件） |
| `appliedAt` | string | 应用成功的时间（ISO 8601），未应用为空字符串 |
| `applyResult` | object \| null | 应用成功时写入的结果摘要（见 2.3）；未应用为 `null` |
| `rejectedAt` | string | 拒绝时间，未拒绝为空字符串 |
| `rejectedBy` | string | 拒绝人（≤100 字符），可空 |
| `rejectReason` | string | 拒绝原因（≤500 字符），可空 |
| `lastApplyError` | object \| null | 最近一次 apply 失败的部分结果（见 2.4）；成功后清空为 `null` |

### 2.2 `interfaces[]` 每项

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `index` | number | 对应 `docs.interfaces[index]` |
| `title` | string | 接口标题（来自文档） |
| `method` | string | 大写 HTTP 方法 |
| `path` | string | 规范化后的接口路径（`{id}` 形式） |
| `category` | string | 分类名 |
| `action` | string | `create`（YApi 中不存在，将新增）/ `update`（存在且内容有差异）/ `unchanged`（存在且按 merge 语义无差异，apply 时跳过） |
| `changes` | string[] | 中文变更摘要（`update` 时最多 8 条，超出追加 `…等共 N 项变更`；`create` / `unchanged` 为空数组）。示例：`标题变更：「旧」→「新」`、`备注 HTML（desc）修正（与 markdown 不一致）`（旧接口 desc 与其旧 markdown 的 HTML 渲染不一致时触发；apply 会把 desc 修正为 HTML 并同步 markdown）、`详细描述 / 响应与示例文档（markdown）变更`、`前端 TS 片段变更` / `前端 TS 片段变更（新增）` / `前端 TS 片段变更（移除）`（仅 `frontend` 小节变化时单独报告，不混入通用 markdown 变更）、`接口状态变更：undone → done`、`所属分类变更：「A」→「B」`、`标签变更：[a] → [b]`、`请求头变更`、`Query 参数变更`、`路径参数变更`、`请求体类型变更：json → form`、`请求体 JSON Schema 变更`、`表单 / 文件上传字段变更`、`响应 Schema 变更`、`响应体类型变更` |
| `existingId` | number \| null | 匹配到的 YApi 接口 `_id`（`create` 为 `null`） |
| `existingPath` | string | 匹配到的 YApi 接口原始 path（例如 `:id` 写法；`create` 为空字符串）。apply 更新时若规范化后与文档 path 一致，会沿用该原始 path 调 `/api/interface/save` |

> `diffAvailable: false` 时：`interfaces[].action` 全部记为 `create`（apply 时仍通过 `/api/interface/save` 幂等处理：已存在的同 path+method 接口会被更新而不是重复新增），`changes` 为空数组，`existingId` 为 `null`。

### 2.3 `applyResult`（应用成功后写入）

```json
{
  "ok": true,
  "appliedAt": "2026-12-28T14:20:00.000Z",
  "engine": "save",
  "mergeMode": "good",
  "mergeModeDescription": "智能合并（YApi mergeJsonSchema：同名响应字段/数组递归合并，旧顶层属性保留；新 Schema 中不存在的旧属性不保留）",
  "projectId": 1,
  "created": 5,
  "updated": 1,
  "skipped": 0,
  "failed": [],
  "createdCategories": [{ "id": 101, "name": "示例信息" }],
  "saved": [
    { "title": "获取示例区域基础信息", "method": "POST", "path": "/open/demoController/getDemoArea", "action": "update", "id": 1001 }
  ],
  "note": "已通过 /api/interface/save（YApi merge 模式底层接口）幂等写入：仅新增/更新文档中出现的接口，不删除其他已有接口"
}
```

- `created` / `updated` / `skipped`：按草稿 `interfaces[].action` 统计（`create` → created，`update` → updated，`unchanged` → skipped）。
- `createdCategories`：本次自动新建的分类（`{ id, name }`）；已存在的分类不会出现在此数组。
- `saved`：成功写入的接口列表（`id` 为 YApi 返回的接口 ID，可能为 `null`）。
- `failed`: 成功时为空数组；失败时元素为 `{ index?, title, method, path, code, errcode?, error }`。

### 2.4 `lastApplyError`（apply 失败时写入，保持 `status: "pending"`）

```json
{
  "at": "2026-12-28T14:19:00.000Z",
  "code": "APPLY_PARTIAL_FAILURE",
  "error": "写入 YApi 失败：成功 1 个（新增 1、更新 0），跳过 0 个，失败 1 个；首个错误：...",
  "mergeMode": "good",
  "projectId": 1,
  "created": 1,
  "updated": 0,
  "skipped": 0,
  "failed": [
    {
      "index": 0,
      "title": "获取示例区域基础信息",
      "method": "POST",
      "path": "/open/demoController/getDemoArea",
      "code": "APPLY_FAILED",
      "errcode": 500,
      "error": "YApi 接口返回错误（errcode 500）：模拟数据库错误"
    }
  ],
  "createdCategories": [],
  "saved": []
}
```

- 失败的 apply **不会把草稿置为 `applied`**，草稿保持 `pending`，修正问题（或直接重试）后再次 `yapi_apply_sync({ pendingId, confirm: true })` 即可；已成功写入的接口不受影响，重试幂等。
- 配置/认证/前置读取错误（未配置 baseUrl、无凭据、`token 无效`、`读取分类列表失败` 等）不会发起写入，也**不会**写 `lastApplyError`（草稿保持原样）。
- 分类创建失败会写 `lastApplyError`（`failed: []`，`error: "创建分类「xxx」失败：..."`），不写入任何接口。

## 3. 状态机

```
                     preview 创建
                          │
                          ▼
                    ┌──────────┐
      reject ──────▶│ pending  │──── apply（confirm:true，全部成功） ──▶ ┌─────────┐
        │           └──────────┘                                         │ applied │
        │                ▲                                               └─────────┘
        │                └── apply 失败（保持 pending，写 lastApplyError，可重试）
        ▼
   ┌──────────┐
   │ rejected │   不能 apply；再次 reject 幂等返回 alreadyRejected:true
   └──────────┘
```

| 当前状态 | 操作 | 行为 |
| --- | --- | --- |
| `pending` | `apply`（`confirm: true`）全部成功 | → `applied`；写 `appliedAt`、`applyResult`，清空 `lastApplyError` |
| `pending` | `apply` 部分失败 / 分类创建失败 | 保持 `pending`；写 `lastApplyError`；返回 `ok:false`（`APPLY_PARTIAL_FAILURE` / `APPLY_FAILED`）；可重试 |
| `pending` | `apply` 无 `confirm:true`（且非 `dryRun`） | 拒绝 `CONFIRM_REQUIRED`，草稿不变，不发任何请求 |
| `pending` | `apply` 且 `dryRun: true` | 只读预演，返回 `plan`，草稿不变、不发写请求 |
| `pending` | `reject` | → `rejected`；写 `rejectedAt`/`rejectedBy`/`rejectReason` |
| `applied` | `apply` | 幂等：返回 `ok:true, alreadyApplied:true, wroteToYApi:false` 与已有 `applyResult`，不再发请求 |
| `applied` | `reject` | 拒绝：`PENDING_ALREADY_APPLIED` |
| `rejected` | `apply` | 拒绝：`PENDING_REJECTED`，不发请求 |
| `rejected` | `reject` | 幂等：`ok:true, alreadyRejected:true` |

`apply` 同时传 `pendingId` 与 `docs`/`filePath` 时：会校验传入文档与草稿 `docs` 一致，不一致返回 `PENDING_DOCS_MISMATCH`（避免误用旧草稿/新文档）。

## 4. 安全与脱敏约束

- 草稿文件**不包含** `YAPI_TOKEN`、`YAPI_PASSWORD`、`YAPI_EMAIL` 或任何 Cookie；`target` 仅记录 baseUrl 与 projectId。
- `note`（≤2000）、`requestedBy`（≤100）、`rejectReason`（≤500）、`rejectedBy`（≤100）有长度限制；`lastApplyError` / `applyResult` 中的错误信息经过脱敏（token/密码替换为 `***`）后才会写入。
- 工具/CLI 输出中不会打印完整草稿文件之外的其他本机敏感路径信息；`listPending` 摘要默认不包含 `docs`（用 `includeDocs: true` 或读取文件获取）。
- 请勿将真实凭据写入 `note`、`requestedBy`、`requestedBy` 字段（这些字段原样保存到草稿文件）。

## 5. 工作台插件 / 开发助手桥接集成方式

### 5.1 推荐流程（CLI，`--json` 输出稳定可解析）

```bash
# 1) 校验文档（可选，preview 也会校验）
node bin/cli.mjs validate <file> --no-normalized --json

# 2) 生成待审核草稿（不写 YApi）
node bin/cli.mjs preview <file> --requested-by demo-user --note "补充接口文档" --json
#    → { ok: true, pendingId, summary, diffAvailable, interfaces: [{title, method, path, category, action, changes, existingId}], policy, nextSteps, pendingFile, ... }

# 3) UI 读取/展示草稿：直接读取返回的 pendingFile，或
node bin/cli.mjs get-pending <pendingId> --json
node bin/cli.mjs list-pending --status pending --json

# 4) 审核确认后应用（必须 --confirm）
node bin/cli.mjs apply-pending <pendingId> --confirm --json
#    → { ok: true, pendingId, status: "applied", applyResult: {...}, pendingFile }

# 4') 或拒绝
node bin/cli.mjs reject-pending <pendingId> --reason "缺少错误码说明" --by reviewer --json
```

- CLI 退出码：`0` 成功；`1` 业务失败（stdout 仍有 JSON：`{ ok:false, code, error, ... }`）；`2` 用法/参数错误。
- `--json` 模式下 stdout 仅输出一个 JSON 文档（无日志/提示），stderr 为空或仅进程级错误；调用方直接 `JSON.parse(stdout)` 即可。
- `apply` 与 `apply-pending` 等价（`apply --pending <id> --confirm`）。

### 5.2 MCP 工具调用

```
yapi_preview_sync({ docs | filePath, requestedBy?, note? }) → { ok, pendingId, summary, interfaces, policy, nextSteps, pendingFile, ... }
yapi_list_pending({ status?: "pending"|"applied"|"rejected"|"all", includeDocs? })
yapi_get_pending({ pendingId }) → { ok, pendingFile, pending: { ...完整草稿, docs, interfaces, applyResult } }
yapi_apply_sync({ pendingId, confirm: true, dryRun? }) → { ok, status, applyResult, policy, ... }
yapi_reject_pending({ pendingId, reason?, rejectedBy? }) → { ok, status: "rejected", ... }
```

- 所有工具返回 JSON 文本（`content[0].text`）；`ok:false` 的调用在 MCP 层带 `isError: true`。
- 失败响应的 `code` 取值：`VALIDATION_FAILED`、`CONFIRM_REQUIRED`、`REVIEW_REQUIRED`、`PENDING_NOT_FOUND`、`PENDING_INVALID`、`PENDING_REJECTED`、`PENDING_ALREADY_APPLIED`、`PENDING_DOCS_MISMATCH`、`APPLY_FAILED`、`APPLY_PARTIAL_FAILURE`、`CONFIG`、`AUTH`、`NETWORK`、`HTTP`、`RESPONSE`、`NOT_FOUND`、`AMBIGUOUS`、`BAD_REQUEST`、`UNKNOWN_TOOL`。

### 5.3 UI 读取草稿的建议

- 列表页：调用 `list-pending --status pending --json`（或读取 `pendingDir` 下所有 `.json`，按 `createdAt` 倒序），展示 `id`、`createdAt`、`requestedBy`、`note`、`summary`、`interfaces[].action`、`changes`。
- 详情页：调用 `get-pending <id> --json` 获取完整 `pending`（含 `docs` 与 `interfaces`）；对 `action=create/update/unchanged` 可用不同标签（新增/更新/未变）；`policy.requireReview`/`policy.isOwner` 可用于提示是否需要 owner 确认。
- 确认按钮：调用 `apply-pending <id> --confirm --json`，成功后用返回的 `applyResult` 展示新增/更新/跳过/新建分类结果；若失败展示 `error` 与 `applyResult.failed`，草稿仍为 `pending` 可重试或拒绝。
- **不要**直接修改草稿文件内容（除展示外）；状态变更一律通过 `apply` / `reject` 完成，避免与并发写冲突。
