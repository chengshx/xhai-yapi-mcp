# xhai-yapi-mcp

示例平台接口文档 → YApi 同步 MCP 服务与 CLI（v0.2.1）：校验/规范化「示例平台接口文档 JSON」（含可选的前端 TS 调用片段 `frontend`），与 YApi 现有接口做 diff 生成待审核草稿，按 merge 模式写入 YApi（**只新增/更新文档中出现的接口，绝不删除其他已有接口**），并提供只读查询。

> **作者 / Creator：程少（xhai）** · License: MIT · **零第三方依赖** · Node.js ≥ 18
> 目标部署环境：内网离线 YApi 1.12.x（示例 mock 地址 `http://yapi.mock.test:3000`）。接口契约按 YApi v1.12.0 源码逐项核实（见下文「YApi 1.12 契约核实」），并通过本地 mock YApi 服务完成验证（见「Mock YApi 验证结果」）；仓库内**不包含任何真实账号、Token、密码或内网凭据**。

## 安全声明（先读）

- **写操作必须显式确认**：`yapi_apply_sync` / CLI `apply-pending` 必须传入 `confirm: true` / `--confirm`，否则直接拒绝且**不发送任何写请求**；`dryRun: true` / `--dry-run` 只读预演并明确标注 `wroteToYApi: false`。
- **先审后同步（owner 强制）**：请求人 `requestedBy` 为 owner（`YAPI_OWNER`，默认值见 `src/config.mjs`，可用逗号分隔多个）或未提供时，**必须先 `yapi_preview_sync` 生成待审核草稿，人工/负责人确认后再 `yapi_apply_sync({ pendingId, confirm: true })`**；即使关闭审核、开启 `autoSync` 也不能跳过。其他成员在 `YAPI_REQUIRE_REVIEW=false` 且 `YAPI_AUTO_SYNC=true` 时可用 `docs + confirm: true` 直接同步（仍生成一条审计 pending 记录）。
- **绝不删除已有接口**：apply 仅调用 `POST /api/interface/save`（按 `project_id + path + method` 存在则更新、不存在则新增）与 `POST /api/interface/add_cat`（创建缺失分类）；**没有任何删除接口/清空分类的工具或调用**。人工维护、未出现在本次文档中的接口不受影响；重复同步幂等（相同文档再次 preview 全部为 `unchanged`，apply 跳过不写）。
- **不提供删除工具**：MCP 工具中没有删除接口、删除分类、修改项目设置的能力。
- **防泄漏**：`YAPI_TOKEN`、`YAPI_PASSWORD`、`YAPI_EMAIL` 不会出现在任何工具返回值、CLI 输出、错误信息（含 YApi 返回的 `errmsg`/HTTP 响应片段）、日志或待审核草稿文件中；状态查询仅返回 `tokenConfigured` 等布尔值与掩码邮箱（如 `y***@example.test`）；错误信息统一经 `redactText` 兜底脱敏（把凭据替换为 `***`，并移除 URL 中的账号密码与 `token=`/`password=` 查询参数）。日志/调试输出只走 stderr（MCP 模式下 stdout 只输出 JSON-RPC）。
- **校验失败不联网**：文档校验失败时不会访问 YApi、不会生成待审核草稿、不会写入 YApi。
- **只读查询失败不崩溃**：无凭据 / token 无效 / 网络不可达 / 响应超时 / 响应超过大小上限（默认 2MB）时返回中文可操作错误，MCP 服务继续可用。
- **验证环境提示**：仓库自动化测试与本地验证均基于内置 mock YApi 服务（按 YApi 1.12 源码契约实现其行为），**不会访问任何真实 YApi 服务，也不携带任何真实凭据**；覆盖范围详见「Mock YApi 验证结果」。尚未覆盖的场景（`import_data(type=swagger)`、`40033` 无权限、LDAP/SSO、HTTPS 自签、并发 apply 等）见「尚未覆盖的场景」。

## v0.2.1 更新（备注 `desc`/`markdown` 一致性修复）

- **问题**：YApi 1.12.0 预览页「备注」用 `dangerouslySetInnerHTML` 渲染 `desc`（HTML），编辑页「备注」绑定 `markdown || desc` 并在保存时写 `desc = editor.getHtml()`、`markdown = editor.getMarkdown()`。v0.2.0 及之前把 `desc` 设为纯文本 `summary`、`markdown` 设为完整 Markdown，导致**预览只显示 summary、编辑页显示完整 Markdown**，两者不一致。
- **修复**：
  - `markdown` 保持完整备注 Markdown；新增零依赖安全渲染器 `src/markdown-html.mjs`（`renderMarkdownToHtml`），**`desc` = 最终 `markdown` 渲染出的 HTML**（等价 `editor.getHtml()`），预览与编辑表达同一份内容。
  - 渲染器支持：标题 h1-h6、段落/换行、加粗/斜体/删除线/行内代码、链接（拒绝 `javascript:`/`vbscript:`/`data:`/`file:` 等危险协议、属性转义）、引用、有序/无序列表（含嵌套）、围栏代码块（`<pre><code class="language-ts">`，支持长围栏/波浪线）、GFM 表格（`\|` 转义与对齐）、水平线；所有文本/代码/表格/属性中的 HTML 特殊字符均转义，原始 HTML 不透传。
  - `summary` 纳入 `markdown` 开头：`summary` 非空且未被 `description` 包含时，在 markdown 最前面加 `**摘要：** <summary>`（多行折叠为空格）；若 `description` 已包含同一摘要则不重复；YApi 无独立 summary 字段，信息不丢失。
  - `diff`/幂等：以 `markdown` 为准，`desc` 属派生字段。旧接口 `desc` 与其旧 `markdown` 渲染一致时，仅 markdown 变化不额外误报；旧接口 `desc` 与旧 markdown 渲染不一致（如旧版 `desc=summary` 纯文本）时，`changes` 增加 `备注 HTML（desc）修正（与 markdown 不一致）` 并触发 `update`，apply 修正 `desc` 为 HTML、`markdown` 纳入摘要，再次 preview 为 `unchanged`。
- 体积：示例接口 markdown 3064 字符 → desc HTML 4540 字符；接近上限 frontend 片段 markdown 45362 字符 → desc 68867 字符，整个 `/api/interface/save` JSON payload 约 160KB，仍远低于 YApi 2MB 请求上限（详见「限制与已知边界」）。
- 版本号升至 `0.2.1`，测试增至 99 个并全部通过；已同步的历史接口重新 `preview → apply` 一次即可自动修正 `desc`（无需手工改 YApi）。

## v0.2.0 更新（前端 TS 调用片段 `frontend`）

- **接口级新增可选 `frontend` 对象**：`repo`（前端仓库名，≤100 字符）、`serviceFile`（≤500）、`serviceCode`（TS 接口服务函数，≤20000 字符）、`typesFile`（≤500）、`typesCode`（TS 请求/响应类型定义，≤20000 字符）、`notes`（≤5000）；**至少提供 `serviceCode` 或 `typesCode` 之一**，只填其一也合法；未知字段报错（沿用现有模式）；代码片段 CRLF 规范化为 LF 并去尾部空白（保留行首缩进）。详见 [`docs/PS_API_DOC_FORMAT.md` 3.6 节](docs/PS_API_DOC_FORMAT.md)。
- **YApi 渲染**：`frontend` 渲染进接口 `markdown` 的「`### 前端调用片段（TypeScript）`」小节（请求示例之后、备注之前），包含仓库/文件路径、`serviceCode` 与 `typesCode` 两个 `ts` 代码块、说明；代码含连续反引号时自动加长围栏；无 `frontend` 时行为完全不变。
- **diff 识别**：仅修改/新增/移除 `frontend` 时 `changes` 报告 `前端 TS 片段变更` / `前端 TS 片段变更（新增）` / `前端 TS 片段变更（移除）`（不混入通用 markdown 变更）；重复同步相同文档仍为 `unchanged`（幂等）。
- **示例与 Mock 验证**：`examples/ps-api-doc.example.json` 第一个接口增加 `mock-web` 的 TS 服务函数 + `ApiResult<T>`/`DemoInfo` 类型定义（其余接口无 `frontend`，最小样例无 `frontend`）；已在本地 mock YApi 服务上完成 preview、受控 apply 与 diff 幂等验证，详见「Mock YApi 验证结果」的 v0.2.0 小节。
- 版本号升至 `0.2.0`，测试增至 85 个并全部通过。

## v0.1.1 更新（YApi 1.12.0 兼容性修复）

- **修复 `req_body_is_json_schema` / `res_body_is_json_schema` 的传值**：YApi 1.12.0 对这两个 Boolean 字段传空字符串 `""` 会触发 Mongoose CastError，返回 `errcode 40011 / errmsg "服务器出错..."`；改为布尔 `true` / `false` 后落库正确（`false` 经 ajv 转 `"false"` 后被 Mongoose 正确转换为 `false`）。mock 服务已同步覆盖该行为并新增测试。
- **修复 `errcode 40011` 的双重含义处理**：YApi 1.12.0 对「未登录/会话失效」返回 `40011 / "请登录..."`，对服务端异常同样返回 `40011 / "服务器出错..."`。v0.1.0 把所有 `40011` 当认证失败（触发登录回退/中止后续接口）；v0.1.1 仅在 `errmsg` 为 `请登录` / 含 `token` 或 `errcode 42014` 时判定认证失败，`服务器出错...` 按普通接口错误（`YapiApiError`，`code: "API"`，`errcode: 40011`）记录并继续后续接口。
- **修复新增接口 `saved[].id` 回填**：`/api/interface/save` 在新增时返回 `data: []`（新增前 `getByPath` 的空结果，不含新接口 `_id`）；v0.1.1 在写入完成后对缺失的 ID 通过一次 `list_menu` 回填 `applyResult.saved[].id`（更新接口仍直接取 `save` 返回数组中的 `_id`）。
- 版本号升至 `0.1.1`，测试增至 82 个并全部通过；相关行为已纳入本地 mock 服务与自动化测试。

## 功能特性（v0.2.1）

- **示例平台接口文档格式**：[`docs/PS_API_DOC_FORMAT.md`](docs/PS_API_DOC_FORMAT.md) + JSON Schema [`schema/ps-api-doc.schema.json`](schema/ps-api-doc.schema.json) + 基于 mock 接口的样例 [`examples/ps-api-doc.example.json`](examples/ps-api-doc.example.json)（6 个接口，其中第一个接口带 `frontend` 前端 TS 服务函数与类型定义片段）。
- **备注一致性（v0.2.1）**：`markdown` 为完整备注 Markdown（含 `summary` 摘要行），`desc` 由零依赖安全渲染器 `renderMarkdownToHtml(markdown)` 生成的 HTML，YApi 预览页与编辑页备注内容一致；历史 `desc=纯文本 summary` 接口可被 diff 识别并修正。
- **前端调用片段（`frontend`，v0.2.0）**：接口级可选对象，记录前端仓库/文件、TS 接口服务函数 `serviceCode`、TS 请求/响应类型定义 `typesCode`、说明 `notes`；校验严格（结构/类型/长度/未知字段），转换时渲染进 YApi `markdown` 的「前端调用片段（TypeScript）」小节，diff 单独报告「前端 TS 片段变更」。
- **文档校验与规范化**：`yapi_validate_docs` / `validate` — 零依赖手写校验器（中文错误路径、错误/告警、统计、规范化结果），支持单接口对象、接口数组、完整文档对象、`{ docs: [...] }` 包裹对象；支持 Java 类型别名、字典展开、`children/items` 嵌套、query/path/header/JSON/form/multipart/文本请求体、示例平台统一响应包装（`code/msg/data`、分页 `count`）、自定义/无包装、错误码、`frontend` 前端 TS 片段等。
- **Diff + 待审核草稿**：`yapi_preview_sync` / `preview` — 读取 YApi 现有接口（token 或登录 Cookie），生成 `create / update / unchanged` 与中文 `changes`；草稿原子写入 `pendingDir/<id>.json`（契约见 [`docs/PENDING_FORMAT.md`](docs/PENDING_FORMAT.md)），**不写 YApi**。无法对比（无凭据 / token 无效 / 网络不可达）时仍生成草稿并标注 `diffAvailable: false` 与原因。
- **Merge 应用**：`yapi_apply_sync` / `apply` / `apply-pending` — 显式确认后按 `YAPI_MERGE_MODE`（`good` 默认 / `merge`）逐接口 `save`，缺失分类自动创建（`add_cat`），已存在分类按名称复用；`unchanged` 跳过；成功写 `status=applied` + `applyResult`；部分失败保持 `pending` 并记录 `lastApplyError`，可重试（幂等）；已 `applied` 草稿重复 apply 幂等返回。
- **草稿管理**：`yapi_list_pending`、`yapi_get_pending`、`yapi_reject_pending`（及 CLI 同名子命令）。
- **只读查询**：`yapi_search_interfaces`、`yapi_get_interface`、`yapi_list_categories`、`yapi_project_info`、`yapi_health_check`、`yapi_status`。
- **CLI**：`bin/cli.mjs` 支持 `mcp`（默认）/ 全部子命令 / `--json` 稳定输出 / `--config` / `--list-tools` / `--call`。
- **双认证通道**：项目 token（`YAPI_TOKEN`，推荐）或邮箱密码登录（`YAPI_EMAIL` + `YAPI_PASSWORD`）；token 无效且配置了登录账号时自动回退 Cookie 登录重试一次。
- **备用 Swagger 导出**：`toSwagger2()` + `YapiClient.importData()` 已按 YApi `/api/open/import_data`（`type=swagger`、`merge=normal|good|merge`）核实并实现，默认 apply 不使用（原因见下）。

## 环境要求

- Node.js ≥ 18（使用内置 `fetch` 无关的 `node:http`/`node:https`、`node:test`；无需 `npm install`）
- 可访问的 YApi 1.12.x 服务（mock 示例基址 `http://yapi.mock.test:3000`）
- YApi 项目 token（项目 → 设置 → token 配置）**或** 具备项目查看/编辑权限的 YApi 账号（邮箱 + 密码）
- 可写的本地待审核草稿目录（Windows 默认 `%LOCALAPPDATA%\xhai-yapi-mcp\yapi-pending`；其它平台默认 `~/.config/xhai-yapi-mcp/pending`）

## 配置

优先级：**环境变量 > 配置文件**（`--config <file>` / `YAPI_CONFIG_FILE` / 默认 `~/.config/xhai-yapi-mcp/config.json`，`YAPI_CONFIG_DIR` 可覆盖目录）。配置文件支持 `snake_case`（推荐，见 [`config.example.json`](config.example.json)）与 `camelCase` 字段。仓库内不包含任何真实凭据。

### 环境变量

| 环境变量 | 配置文件字段 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `YAPI_BASE_URL` | `base_url` | 联网工具必填 | 空 | YApi 基址，如 `http://yapi.mock.test:3000`；支持 `http://`/`https://`；URL 内的账号密码/查询串/hash 会被丢弃 |
| `YAPI_PROJECT_ID` | `project_id` | 否 | 空 | YApi 项目 ID；未配置时若提供了 `YAPI_TOKEN` 会通过 `/api/project/get` 自动识别 token 所属项目 |
| `YAPI_TOKEN` | `token` | 与登录账号二选一 | 空 | 项目 token（开放 API：导入/查询；自动注入请求，POST 放 body、GET 放 query） |
| `YAPI_EMAIL` | `email` | 与 token / 密码配合 | 空 | YApi 登录邮箱（`POST /api/user/login`） |
| `YAPI_PASSWORD` | `password` | 与 `YAPI_EMAIL` 配合 | 空 | YApi 登录密码（不会输出/落盘） |
| `YAPI_AUTO_SYNC` | `auto_sync` | 否 | `false` | 自动同步开关：仅当**非 owner 且 `YAPI_REQUIRE_REVIEW=false`** 时允许 `docs + confirm:true` 直接同步；同时用于 `yapi_status` 展示与 `preview` 的 `policy` 提示 |
| `YAPI_REQUIRE_REVIEW` | `require_review` | 否 | `true` | 强制先审后同步：`true` 时所有 apply 必须基于已生成的 `pendingId` 草稿且 `confirm:true` |
| `YAPI_OWNER` | `owner` | 否 | 见 `src/config.mjs` | owner 名单（逗号分隔，大小写不敏感）；owner 的变更必须「先审后同步」，即使关闭审核/开启 autoSync 也不能直接同步 |
| `YAPI_MERGE_MODE` | `merge_mode` | 否 | `good` | `good`（YApi `dataSync=good` 智能合并响应 Schema）或 `merge`（完全覆盖已有接口字段）；两者都不删除未出现在文档中的接口 |
| `YAPI_PENDING_DIR` | `pending_dir` | 否 | 见下 | 待审核草稿目录。Windows 默认 `%LOCALAPPDATA%\xhai-yapi-mcp\yapi-pending`；其它平台默认 `~/.config/xhai-yapi-mcp/pending` |
| `YAPI_TIMEOUT_MS` | `timeout_ms` | 否 | `15000` | 单次 HTTP 请求超时（1000~120000 毫秒） |
| `YAPI_SKIP_SSL` | `skip_ssl` | 否 | `false` | `true` 时跳过 HTTPS 证书校验（仅建议可信内网/测试环境） |
| `YAPI_MAX_RESPONSE_BYTES` | `max_response_bytes` | 否 | `2097152` | YApi 响应大小上限（16KB~20MB），超过则中止读取并报错（防超大响应） |
| `YAPI_CONFIG_FILE` / `YAPI_CONFIG_DIR` | — | 否 | — | 显式指定配置文件 / 配置目录 |

- 布尔值接受 `true/false`、`1/0`、`yes/no`、`on/off`（大小写不敏感）；非法取值在配置加载时抛出中文 `CONFIG` 错误（MCP `initialize` 的 instructions 会提示，`yapi_status` 等返回 `{ ok:false, code:"CONFIG" }`；`yapi_validate_docs` 仍可用）。
- 使用 `--config <file>` 显式指定的文件不存在或不是合法 JSON 时报 `CONFIG` 错误；默认路径下的配置文件损坏只记录 `configFileError` 提示不阻断启动。
- 环境变量存在（即使为空字符串）即覆盖配置文件。

### 配置文件示例

```json
{
  "base_url": "http://yapi.mock.test:3000",
  "project_id": 1,
  "token": "",
  "email": "",
  "password": "",
  "auto_sync": false,
  "require_review": true,
  "owner": "owner",
  "merge_mode": "good",
  "pending_dir": "",
  "timeout_ms": 15000,
  "skip_ssl": false
}
```

## 同步与审核流程

```
示例平台接口文档 JSON
      │
      ▼  yapi_validate_docs / CLI validate        （不联网、不写文件）
   校验通过
      │
      ▼  yapi_preview_sync / CLI preview          （只读查询 YApi 做 diff；写 pendingDir/<id>.json；不写 YApi）
  待审核草稿 pendingId（status=pending，含 summary/interfaces/changes/docs/policy）
      │
      ├── 审核不通过 → yapi_reject_pending / reject-pending → status=rejected（不能 apply）
      │
      ▼  人工 / 负责人确认 → yapi_apply_sync({ pendingId, confirm: true }) / CLI apply-pending <id> --confirm
  YApi（/api/interface/save + 按需 /api/interface/add_cat；merge 模式；不删除未出现的接口）
      │
      ├── 全部成功 → status=applied，写入 appliedAt / applyResult；重复 apply 幂等
      └── 部分失败 → 保持 pending，写入 lastApplyError；可修正后重试（幂等）
```

### 审核策略矩阵

`requestedBy` 为空时按 owner 处理（防止匿名绕过审核）；`YAPI_OWNER` 可配置多个名字（逗号分隔）。

| `YAPI_REQUIRE_REVIEW` | `YAPI_AUTO_SYNC` | 请求人 | 直接 `docs + confirm:true`（无 pendingId） | `preview` → `apply({ pendingId, confirm:true })` |
| --- | --- | --- | --- | --- |
| `true`（默认） | 任意 | 任意（owner / 其他 / 未署名） | 拒绝 `REVIEW_REQUIRED` | 允许 |
| `false` | `false` | 非 owner | 拒绝 `REVIEW_REQUIRED`（主动同步模式） | 允许 |
| `false` | `false` | owner | 拒绝 `REVIEW_REQUIRED`（owner 必须先审后同步） | 允许 |
| `false` | `true` | 非 owner | **允许**（内部生成一条 pending 审计记录后应用） | 允许 |
| `false` / `true` | `true` / 任意 | owner | 拒绝 `REVIEW_REQUIRED`（owner 强制先审后同步） | 允许 |

说明：

- “先审后同步”的“确认”动作就是带 `confirm:true` 调用 `yapi_apply_sync({ pendingId })`（或工作台 UI 点击确认按钮 / CLI `apply-pending <id> --confirm`）。本工具不强制校验“确认人必须是 owner”（无独立身份认证体系，由部署环境与 UI 流程控制）；owner 身份仅由 `requestedBy` 与 `YAPI_OWNER` 匹配判断。
- 已存在的 pending 草稿不论 `autoSync`/`requireReview` 如何配置，都需要 `confirm:true` 才能 apply。
- `YAPI_AUTO_SYNC` 仅状态展示与上述直接同步判定使用；若部署方希望“任何情况下都必须两步”，保持默认 `require_review=true` 即可。

### Merge 语义

- 匹配键：`method`（大写）+ 规范化 path（`:id` 与 `{id}` 视为同一路径；已有接口为 `:id` 写法时更新沿用原 path，避免 `save` 按精确 path 误判为新增）。匹配时不区分分类。
- 文档中 `action=unchanged` 的接口在 apply 时跳过；`create`/`update` 逐接口调用 `POST /api/interface/save`（`dataSync` = `YAPI_MERGE_MODE`）。YApi `save` 内部按 `project_id + path + method` 存在则更新、不存在则新增。
- `YAPI_MERGE_MODE=good`（默认）：YApi 服务端对 `res_body` 应用 `mergeJsonSchema(旧, 新)`（同名 object `properties` / array `items` 递归合并；旧 schema 有而新 schema 未覆盖的顶层属性保留；新 schema 中不存在的旧 property 不保留）。diff 在 `good` 模式下按 `mergeJsonSchema(旧, 新)` 是否等于旧 schema 判断 `unchanged`，保证重复同步幂等。
- `YAPI_MERGE_MODE=merge`：新文档提供的字段完全覆盖旧值（完全覆盖）。
- **分类**：按名称精确匹配已有分类并复用；不存在时自动调用 `/api/interface/add_cat` 创建（`desc` 取文档 `categories[].description`），记录在 `applyResult.createdCategories`；接口未写分类时归入 `defaults.category`（默认 `默认分类`）。分类创建失败则中止 apply，不写任何接口。
- **不会发生的事**：不调用任何删除接口；不修改未出现在文档中的接口；不修改项目 basepath/环境变量/脚本；不创建/修改接口用例或测试集合。

## MCP 工具（12 个，统一 `yapi_*`）

MCP 协议：newline-delimited JSON-RPC 2.0（stdio），支持 `initialize` / `notifications/*` / `ping` / `tools/list` / `tools/call` / `shutdown`。工具失败时返回结构化 JSON（`{ ok:false, code, error, ... }`）并在 MCP 结果上标记 `isError: true`；不打印任何堆栈。

| 工具 | 作用 | 关键参数 | 读写 |
| --- | --- | --- | --- |
| `yapi_health_check` | 检查配置、YApi 可达性（`/api/user/status`）、可选验证认证；不泄露凭据 | `checkAuth?: boolean` | 只读（联网） |
| `yapi_status` | 本地配置摘要 + 待审核统计 + 格式版本；不访问 YApi、不返回 token/密码/完整邮箱 | `{}` | 只读（本地） |
| `yapi_validate_docs` | 校验并规范化示例平台接口文档；返回中文 `errors`/`warnings`/`stats`/`normalized` | `docs?`（对象/数组/JSON 字符串）或 `filePath?`（二选一）；`includeNormalized?: boolean` | 只读（本地） |
| `yapi_preview_sync` | 校验 + 只读对比 YApi → 生成待审核草稿（写 pending 文件）；**不写 YApi** | `docs?` / `filePath?`；`note?`；`requestedBy?` | 写本地草稿 |
| `yapi_apply_sync` | 按 `pendingId` 应用草稿（或满足策略时 `docs/filePath + confirm:true` 直接同步）；**必须 `confirm:true`**（`dryRun:true` 只读预演） | `pendingId?`、`docs?`、`filePath?`、`confirm?: boolean`、`dryRun?: boolean`、`requestedBy?`、`note?` | **写 YApi** |
| `yapi_list_pending` | 列出草稿摘要（默认 `status=pending`；`all` 查看全部）；默认不含 `docs` | `status?: "pending"\|"applied"\|"rejected"\|"all"`；`includeDocs?: boolean` | 只读（本地） |
| `yapi_get_pending` | 读取单个草稿完整内容（含 `docs`、`interfaces`、`applyResult`） | `pendingId` | 只读（本地） |
| `yapi_reject_pending` | 拒绝草稿（`pending → rejected`）；已 applied 拒绝；重复 reject 幂等 | `pendingId`、`reason?`、`rejectedBy?` | 写本地草稿 |
| `yapi_search_interfaces` | 按关键词（标题/路径/方法/分类/标签，空格分词 AND）搜索，可按分类、method 过滤 | `keyword?`、`category?`、`method?`、`limit?`（1~100，默认 20） | 只读（联网） |
| `yapi_get_interface` | 获取接口详情（含参数/响应/markdown；过长字段截断并标注） | `id?` 或 `path?`（+`method?`） | 只读（联网） |
| `yapi_list_categories` | 列出项目分类及各分类接口数量 | `{}` | 只读（联网） |
| `yapi_project_info` | 项目基本信息（名称、basepath、类型、标签、分类；不返回环境变量与脚本） | `{}` | 只读（联网） |

工具调用返回值为 JSON 文本（`content[0].text`）；`yapi_validate_docs` 校验失败时 `isError: true` 且 `text` 仍是 `{ ok:false, errors, warnings, stats, normalized:null }`。

### MCP 客户端接入示例

```json
{
  "mcpServers": {
    "xhai-yapi-mcp": {
      "command": "node",
      "args": ["/path/to/xhai-yapi-mcp/bin/cli.mjs", "mcp"],
      "env": {
        "YAPI_BASE_URL": "http://yapi.mock.test:3000",
        "YAPI_PROJECT_ID": "1",
        "YAPI_TOKEN": "<在 YApi 项目设置中生成的项目 token>",
        "YAPI_REQUIRE_REVIEW": "true",
        "YAPI_AUTO_SYNC": "false"
      }
    }
  }
}
```

- `node bin/cli.mjs`（不带参数）与 `node bin/cli.mjs mcp` / `serve` 等价，均启动 stdio MCP 服务器。
- 也可不写 `args` 中的 `mcp`；`--config <file>` 不能通过 MCP 的 args 便捷传递时可用 `YAPI_CONFIG_FILE` 或 `YAPI_CONFIG_DIR` 环境变量指定配置文件。

## CLI 用法

入口：`node bin/cli.mjs <命令> [选项]`（或 `npm link` 后的 `xhai-yapi-mcp`）。所有命令支持 `--json`（stdout 只输出一个可解析 JSON 文档，失败时也是 `{ ok:false, code, error, ... }`）与 `--config <file>`。

```bash
node bin/cli.mjs                                  # 启动 stdio MCP 服务器（默认；等同 mcp）
node bin/cli.mjs mcp | serve                      # 启动 stdio MCP 服务器
node bin/cli.mjs --help | --version
node bin/cli.mjs --list-tools                     # 打印工具定义 JSON
node bin/cli.mjs --call <tool> ['<json>']         # 直接调用某个 MCP 工具（调试用）

node bin/cli.mjs status [--check] [--json]        # 本地配置/待审核统计；--check 额外探测 YApi 可达性
node bin/cli.mjs health-check [--check-auth] [--json]
node bin/cli.mjs validate <file> [--no-normalized] [--json]
node bin/cli.mjs preview <file> [--note <text>] [--requested-by <name>] [--json]
node bin/cli.mjs apply --pending <id> --confirm [--dry-run] [--json]
node bin/cli.mjs apply-pending <id> --confirm [--dry-run] [--json]
node bin/cli.mjs list-pending [--status pending|applied|rejected|all] [--include-docs] [--json]
node bin/cli.mjs get-pending <id> [--json]
node bin/cli.mjs reject-pending <id> [--reason <text>] [--by <name>] [--json]
node bin/cli.mjs search [keyword...] [--category <c>] [--method <M>] [--limit N] [--json]
node bin/cli.mjs get <path> [--method <M>] [--json]
node bin/cli.mjs get --id <id> [--json]
node bin/cli.mjs list-categories [--json]
node bin/cli.mjs project-info [--json]
```

常用示例：

```bash
# 环境变量（当前终端）
export YAPI_BASE_URL=http://yapi.mock.test:3000
export YAPI_TOKEN='<project-token>'          # 或 YAPI_EMAIL / YAPI_PASSWORD
export YAPI_PROJECT_ID=1

# 1. 校验
node bin/cli.mjs validate examples/ps-api-doc.example.json --json

# 2. 生成待审核草稿（不写 YApi）
node bin/cli.mjs preview examples/ps-api-doc.example.json --requested-by demo-user --note "同步对外接口" --json

# 3. 查看待审核列表 / 草稿详情
node bin/cli.mjs list-pending --json
node bin/cli.mjs get-pending <pendingId> --json

# 4. 确认后应用（或在 UI 中由负责人确认）
node bin/cli.mjs apply-pending <pendingId> --confirm --json

# 5. 只读查询
node bin/cli.mjs search 示例 --json
node bin/cli.mjs get /api/demo/area --method POST --json
node bin/cli.mjs list-categories --json
node bin/cli.mjs project-info --json
```

- **退出码**：`0` 成功；`1` 业务失败（`ok:false`，`--json` 时 stdout 仍有完整 JSON）；`2` 用法/参数错误（未知命令/选项、缺必填参数、`--call` 的 JSON 非法等）。
- **`--json` 契约**：stdout 只包含单个 JSON 文档（2 空格缩进），不混入日志；非 `--json` 模式输出中文可读摘要，错误写到 stderr。
- **凭据**：环境变量（`YAPI_*`）或 `--config <file>` / `YAPI_CONFIG_FILE` / 默认 `~/.config/xhai-yapi-mcp/config.json` 提供；任何输出（stdout/stderr）与待审核草稿文件均不含 token/密码/完整登录邮箱。

## 示例平台接口文档格式指引

完整规范见 [`docs/PS_API_DOC_FORMAT.md`](docs/PS_API_DOC_FORMAT.md)；JSON Schema 见 [`schema/ps-api-doc.schema.json`](schema/ps-api-doc.schema.json)（draft 2020-12）；基于 mock 接口的样例见 [`examples/ps-api-doc.example.json`](examples/ps-api-doc.example.json)（`mock-api-service` 的 6 个 mock 接口：Query 参数、服务鉴权请求头、JSON Body + 字典枚举、multipart 文件上传、分页 `PageResult` 的 `count`、错误码、标签、Markdown 说明与示例），最小样例见 [`examples/ps-api-doc.minimal.json`](examples/ps-api-doc.minimal.json)。

最小示例：

```json
{
  "docVersion": "1.0",
  "project": { "name": "示例项目（Mock）", "module": "mock-api-service" },
  "interfaces": [
    {
      "title": "获取区域基础信息",
      "method": "POST",
      "path": "/api/demo/area",
      "summary": "根据区域编码获取区域基础信息",
      "request": {
        "query": [
          { "name": "areaCode", "type": "string", "required": true, "description": "区域编码", "example": "demo-001" }
        ]
      },
      "response": {
        "example": { "code": 200, "msg": "请求成功", "data": { "areaCode": "demo-001", "areaName": "示例区域" } }
      }
    }
  ]
}
```

要点速览：

- 顶层支持：完整文档对象 / 单接口对象 / 接口数组 / `{ docs: [...] }` 包裹对象。
- 接口：`title`、`method`、`path`（必填）；`category`、`summary`、`description`（Markdown）、`notes`、`status`（`designing/developing/testing/released/deprecated`，默认 `developing`）、`deprecated`、`tags`、`author`、`operationId`（可选）。
- 备注（v0.2.1）：`summary` 非空且未被 `description` 包含时写入 markdown 开头 `**摘要：** <summary>`（多行折叠为空格；已包含则不重复）；`description`、参数/响应表格、示例、错误码、`frontend`、`notes` 共同组成 `markdown`；同步时 **`desc` = `renderMarkdownToHtml(markdown)`**（HTML，预览页备注用），`markdown` 为 Markdown 全文（编辑页备注用），两者内容一致。
- 请求：`request.headers / query / pathParams / body / example`。`body.contentType` 支持 `application/json`、`application/x-www-form-urlencoded`、`multipart/form-data`、`text/plain`、`application/xml`（可写 `json`/`form`/`multipart`/`text`/`xml` 简写）。JSON body 支持任意 `children/items` 嵌套；表单/文件上传为扁平 `fields`（`type: "file"` 仅 multipart）。
- 字段：`name`、`type`（`string/integer/number/boolean/array/object/file/any`，兼容 `String/Long/BigDecimal/Boolean/Date/LocalDateTime/List<T>/Map<K,V>/MultipartFile` 等 Java 别名）、`required`、`description`、`default`、`example`、`enum`、`enumDescriptions`、`dictionary`（引用顶层 `dictionaries`）、`children`、`items`、`format`。
- 响应：`response.wrapper` 默认 `ps` → 示例平台 `{ code, msg, data }`，成功 `code=200`，`isPage: true` 时自动追加顶层 `count`；`none` 表示无包装；`custom` 用 `fields` 自定义根结构。可用 `data` 字段树、`jsonSchema`、`example`、`errors`、`headers`。
- 前端调用片段（可选，v0.2.0）：接口级 `frontend` 对象 = `{ repo?, serviceFile?, serviceCode?, typesFile?, typesCode?, notes? }`；**至少提供 `serviceCode`（TS 接口服务函数）或 `typesCode`（TS 请求/响应类型定义）之一**；长度上限 `serviceCode`/`typesCode` ≤ 20000、`serviceFile`/`typesFile` ≤ 500、`repo` ≤ 100、`notes` ≤ 5000；未知字段报错。转换时渲染到 YApi `markdown` 的「`### 前端调用片段（TypeScript）`」小节（请求示例之后、备注之前），包含仓库/文件路径与 `ts` 代码块（围栏自动转义）；仅修改/新增/移除 `frontend` 时 diff 报告 `前端 TS 片段变更` / `（新增）` / `（移除）`，重复同步仍 `unchanged`；无 `frontend` 时行为不变。示例见 `examples/ps-api-doc.example.json` 的第一个接口（`mock-web` 的 TS 服务函数 + `ApiResult<T>`/`DemoInfo` 类型定义）；`examples/ps-api-doc.minimal.json` 不带 `frontend`。
- 路径：以 `/` 开头，仅 `A-Z a-z 0-9 - _ / : . ! { } =`，不允许查询串；`/a/:id` 会规范化为 `/a/{id}`；`path` 中的 `{x}` 与 `request.pathParams` 自动对齐（未声明自动补 string 必填，声明多余报错）。
- 校验限制：输入 ≤2MB、接口 ≤500、单接口字段 ≤2000、嵌套 ≤10 层、enum ≤200 项、frontend 单接口代码合计约 ≤46KB 字符；未知字段报错（`x-` 扩展除外）。校验失败返回中文 `errors[{ path, message }]`，不联网、不写文件。
- 从后端 Controller 提取时的注意点（详见格式文档）：`@PostMapping` + `@RequestParam` 参数通常写 `request.query`；`@RequestBody JSONObject` 逐字段确认必填性；鉴权请求头（如 `X-Service-Token`）写为必填请求头；`new PageResult(count, list)` 用 `isPage: true`；业务错误文案写入 `errors[].message`；示例中**禁止出现真实 token、密码、身份证号、手机号、真实姓名**（用 `demo-xxx`、`示例区域`、`张**` 等占位）。
- 前端调用片段（`frontend`）编写：从 `mock-web` / `mock-app` 的 `*.service.ts`（接口服务函数，实际是 `HttpClient.post(...).toPromise()` / `http.post(...)` 等）与 `domains/*.domain.ts` / `*.d.ts`（`ApiResult<T>` 等请求/响应类型）摘取对应接口的片段，脱敏内网地址/token/人名后填入 `serviceCode` / `typesCode`，可只填一类；改前端调用方式后重新 `preview` 即可看到独立的 `前端 TS 片段变更`。详见 [`docs/PS_API_DOC_FORMAT.md` 3.6 节](docs/PS_API_DOC_FORMAT.md)。

## 待审核草稿契约

完整契约见 [`docs/PENDING_FORMAT.md`](docs/PENDING_FORMAT.md)。速览：

- 文件：`<pendingDir>/<id>.json`，`id` 形如 `20261228-221500-9fa3c1`（`^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$`）；写入用「同目录临时文件 + `fsync` + `rename`」原子写，POSIX 权限 `0600`；不保存任何凭据。
- 字段：`id`、`formatVersion`（`"1.0"`）、`createdAt`、`updatedAt`、`status`（`pending` / `applied` / `rejected`）、`requestedBy`、`note`、`target{baseUrl,projectId}`、`policy`、`summary{newCount,updatedCount,unchangedCount,total,diffAvailable}`、`diffAvailable`、`diffWarning`、`interfaces[{index,title,method,path,category,action,changes,existingId,existingPath}]`、`docs`（规范化后的完整示例平台文档）、`appliedAt`、`applyResult`、`rejectedAt`、`rejectedBy`、`rejectReason`、`lastApplyError`。
- 状态流转：`pending → applied`（全部成功）或 `pending → rejected`；apply 失败保持 `pending` 并写 `lastApplyError`；`applied` 幂等返回已有 `applyResult`；`rejected` 不能 apply；重复 reject 幂等；已 applied 不能 reject。
- 已应用/已拒绝的草稿文件保留作为审计记录。

## 与工作台插件 / 开发助手桥接的集成约定

1. **凭据注入**：由工作台插件/宿主进程通过环境变量（`YAPI_BASE_URL`、`YAPI_TOKEN` 或 `YAPI_EMAIL`+`YAPI_PASSWORD`、`YAPI_PROJECT_ID`）或配置文件注入，**不要**把凭据写进文档 JSON、命令参数或 UI 状态里；本工具不会在返回值/输出中回显凭据。 `YAPI_PENDING_DIR` 建议由插件显式指定（或使用默认目录），供 UI 读取草稿。
2. **MCP 方式**（工作台若内置 MCP 客户端）：注册 stdio 服务 `node bin/cli.mjs mcp`，按「MCP 工具」表调用；推荐顺序 `yapi_validate_docs` → `yapi_preview_sync` → 展示 diff → 用户确认后 `yapi_apply_sync({ pendingId, confirm: true })`。
3. **CLI 方式**（工作台插件直接 `execFile` / `spawn`）：统一加 `--json`，解析 stdout JSON；失败时退出码 `1` 且 JSON 含 `ok:false, code, error`；用法错误退出码 `2`。推荐：
   - 预览：`node bin/cli.mjs preview <file> --requested-by <当前用户> --note <说明> --json`
   - 列表：`node bin/cli.mjs list-pending --status pending --json`
   - 详情：`node bin/cli.mjs get-pending <id> --json`（或直接读 `pendingDir/<id>.json`）
   - 确认应用：`node bin/cli.mjs apply-pending <id> --confirm --json`（也可 `apply --pending <id> --confirm --json`）
   - 拒绝：`node bin/cli.mjs reject-pending <id> --reason <原因> --by <操作人> --json`
   - 状态/健康：`status --json`、`health-check --check-auth --json`
4. **开发助手桥接**：每次开发完成接口后，开发助手将接口整理为示例平台文档 JSON 文件（或直接通过 MCP 传 `docs` 对象），调用 `preview` 生成草稿并把 `pendingId` 与 `interfaces[].changes` 展示给用户/负责人确认，再调用 `apply-pending <id> --confirm --json`；若 `preview` 返回 `diffAvailable:false`（未配置凭据/网络暂不可达），仍会生成草稿，待 YApi 可用后再 apply（apply 时按 `create` 逐条 `/api/interface/save` 幂等处理）。owner（负责人）的变更必须经过这一确认步骤；其他成员在插件关闭审核且开启 `autoSync` 时可直接 `preview` + `apply`（或直接传 `docs + confirm` 由后端策略判定）。
5. **重要错误码处理**（在插件 UI 中建议分别提示）：`VALIDATION_FAILED`（展示 `errors` 列表）、`CONFIRM_REQUIRED`、`REVIEW_REQUIRED`（展示 `nextSteps`）、`PENDING_REJECTED`、`PENDING_ALREADY_APPLIED`、`PENDING_NOT_FOUND`、`PENDING_DOCS_MISMATCH`、`CONFIG`（提示配置缺失/非法，如 `YAPI_BASE_URL`/`YAPI_TOKEN`）、`AUTH`（token 无效/登录失败）、`NETWORK`、`APPLY_FAILED`/`APPLY_PARTIAL_FAILURE`（展示 `applyResult.failed`，草稿仍为 pending 可重试）。
6. **UI 读取草稿**：直接读取 `<pendingDir>/<id>.json` 或调用 `get-pending`/`list-pending`；`docs` 为规范化后的示例平台文档（结构见格式规范），`interfaces[].action` 为 `create/update/unchanged`，`changes` 为中文摘要数组。不要直接修改草稿文件，状态变更走 apply/reject。
7. **前端 TS 片段（`frontend`，v0.2.0）**：开发助手整理文档时从 `mock-web` / `mock-app` 的 service 与 domain/types 文件摘取对应接口的 TS 服务函数与类型定义填入接口 `frontend`（`serviceCode` / `typesCode` 至少其一，可只填一类）；工作台审核 UI 可直接展示 `pending.docs.interfaces[].frontend`（建议对 `serviceCode`/`typesCode` 做 TS 代码高亮）；同步后 YApi 页面在接口详情 markdown 的「前端调用片段（TypeScript）」小节（请求示例之后、备注之前）展示；仅修改/新增/移除前端片段时 preview 的 `changes` 为 `前端 TS 片段变更` / `前端 TS 片段变更（新增）` / `前端 TS 片段变更（移除）`，UI 可据此提示“前端调用片段有更新”；旧文档无 `frontend` 时行为不变、无需迁移。

## YApi 1.12 契约核实

以下结论基于 **YApi v1.12.0 源码**（`YMFE/yapi` tag `v1.12.0`：`server/controllers/base.js`、`interface.js`、`open.js`、`project.js`、`user.js`、`common/HandleImportData.js`、`common/mergeJsonSchema.js`、`common/config.js`、`exts/yapi-plugin-import-swagger/run.js` 等）逐项核对；实际部署后仍建议按下一节 Mock 验证项做只读健康检查与预演确认。

### 1. 认证与开放 API 白名单

- `/api/interface/save`、`/api/interface/add`、`/api/interface/up`、`/api/interface/get`、`/api/interface/list`、`/api/interface/list_menu`、`/api/interface/getCatMenu`、`/api/interface/add_cat`、`/api/interface/list_cat`、`/api/project/get`、`/api/project/up`、`/api/open/import_data` 等路由在 `baseController.init` 的 `openApiRouter` 白名单内：请求参数或 body 携带项目 `token` 即可通过校验（`$tokenAuth = true`，`$uid` 为 999999 或 token 解密出的用户），并且**服务端会用 token 对应的 `project_id` 覆盖客户端传的 `project_id`**（`ctx.params.project_id = checkId`）。
- 未带 token 时走 Cookie 登录态：`POST /api/user/login`（`email` + `password` 明文 JSON，服务端 `sha1(password + sha1(passsalt))` 校验）成功后返回 `Set-Cookie: _yapi_token=<jwt>; _yapi_uid=<uid>`；后续请求携带这两个 Cookie 即可访问有权限的项目接口。密码错误返回 `errcode 405`，用户不存在返回 `errcode 404`。
- token 无效时 YApi 1.12.0 返回 `errcode 40011`（`请登录...`），`errcode 42014`（`token 无效`）也可能出现；本项目客户端遇到这类认证失败且配置了 `YAPI_EMAIL`/`YAPI_PASSWORD` 时会自动回退到 Cookie 登录重试一次。
- **`errcode 40011` 有两种含义（按 YApi 1.12.0 行为，mock 已覆盖）**：`请登录...`（未登录/会话失效）与 `服务器出错...`（`createAction` 捕获到服务端动作异常，例如 Boolean 字段 CastError）。客户端只把 `请登录`/含 `token` 的 `40011` 与 `42014` 视为认证失败；`服务器出错...` 作为普通接口错误处理，不触发登录回退、不中止后续接口。
- `GET /api/project/get` 支持只带 `token` 不带 `id`（`base.js` 把 token 所属 `project_id` 写入 `ctx.params`，`project.get` 取 `params.id || params.project_id`），因此可用来**自动识别 `YAPI_PROJECT_ID`**（mock 已验证）。响应包含项目的 `cat` 分类数组、`env`、脚本等；本工具只返回白名单字段（不返回 `env`/脚本）。
- `GET /api/user/status` 无需登录，用于健康检查探活。YApi 1.12.0 在未登录时返回 HTTP 200 + `{ "errcode": 40011, "errmsg": "请登录...", "data": null }`（不是 `errcode: 0`）；健康检查以「HTTP 2xx 且返回 JSON 含数字 `errcode` 字段」判定为 YApi 可达，不要求 `errcode === 0`。

### 2. `/api/open/import_data`（已核实，默认 apply 不采用）

- 路由：`POST /api/open/import_data`（`server/router.js`），参数经 `Object.assign({}, query, body, route params)` 合并；文档推荐 `application/x-www-form-urlencoded`。
- 参数（`open.js` 的 `schemaMap.importData`）：
  - `type`（必填 string）：导入方式，由插件 `import_data` hook 注册。**YApi 1.12 服务端内置仅 `swagger`**（`exts/yapi-plugin-import-swagger/server.js`，且需该内置插件启用；`common/config.js` 默认 `exts` 列表包含 `import-swagger`）；`postman` / `har` / `yapi-json` 仅浏览器端解析，服务端 `import_data` 不支持。
  - `token`（必填 string）：项目 token。
  - `json`（string，必填其一）：**序列化后的 JSON 字符串**（不是对象）；也支持以 `http://`/`https://` 开头的 URL 或 `url` 参数（存在 SSRF 风险，本项目不传 URL）。
  - `merge`（string，默认 `normal`）：`normal` 普通模式 / `good` 智能合并 / `merge` 完全覆盖（旧参数 `dataSync` 已废弃但仍兼容并返回警告）。
- 行为（`open.js` + `common/HandleImportData.js`）：
  - 服务端解析 json → `importDataModule[type]` 得到 `{ basePath, cats: [{name, desc}], apis: [...] }`；
  - 分类不存在时通过 `POST /api/interface/add_cat` 创建、存在则按名称复用；无任何分类时自动创建“默认分类”；
  - `merge === 'normal'` 时逐条调 `POST /api/interface/add`（已存在返回 40022 计入“已存在”）；`merge !== 'normal'` 时逐条调 `POST /api/interface/save` 并传 `dataSync = merge`；
  - `basePath` 非空会调用 `/api/project/up` 修改项目 `basepath`（因此不要设置 `basePath`）；
  - 这些内部调用是 `axios.post('http://127.0.0.1:' + port + '/api/...')` 的**回环 HTTP 调用**（端口取 YApi `config.port`）——Docker 容器/反向代理/非本机监听等部署形态下可能失败；
  - 成功返回 `{ errcode: 0, errmsg: "成功导入接口 N 个, 已存在的接口 M 个", data: null }`；有错误时 `errcode: 404` 且 `errmsg` 为错误串拼接。
- **结论**：`import_data` 的 `merge=good/merge` 本质就是逐条调用本工具使用的 `/api/interface/save`（并依赖 swagger 插件与回环端口）。为避免插件启用状态、回环 `127.0.0.1:port` 失效、错误信息只有拼接字符串等问题，默认 apply 直接使用同一套开放 API：

### 3. `/api/interface/save`（默认 apply 使用的写入接口）

- `POST /api/interface/save`，JSON body；必填校验（`schemaMap.save`）：`project_id`、`catid`、`title`、`path`、`method` 非空（`project_id` 由 token 覆盖）。
- 查找：`project_id + path + method` **精确字符串匹配**；存在 → 对每条匹配记录设 `id` 后按 `up` schema 校验并执行 `up`；不存在 → 按 `add` schema 校验并执行 `add`（`add` 内置 `checkRepeat`，重复返回 40022）。
- 允许字段：`title, path, method, catid, status, desc, markdown, req_headers[], req_query[], req_params[], req_body_type, req_body_form[], req_body_other, req_body_is_json_schema, res_body_type, res_body, res_body_is_json_schema, tag[], dataSync, message, switch_notice, custom_field_value, api_opened` 等；其他字段会被 ajv `removeAdditional` 丢弃。
  - `req_query[]/req_headers[]` 项：`{ name, value, example, desc, required }`，`required` 取 `"1"`/`"0"` 字符串；`req_params[]`：`{ name, example, desc }`；`req_body_form[]`：`{ name, type: "text"|"file", example, desc, required }`。
  - `req_body_type` 模型枚举：`form / json / text / file / raw`；`res_body_type`：`json / text / xml / raw / json-schema`。
  - `handleHeaders`：`req_body_type=form` 时要求 `req_body_form` 与 `req_headers` 都是数组（否则服务端抛错），并自动补/改 `req_headers` 中的 `Content-Type`（含 `file` 字段 → `multipart/form-data`，否则 `application/x-www-form-urlencoded`）；`req_body_type=json` 时自动补/改 `Content-Type: application/json`。本工具始终发送 `req_headers` 数组，不手写 `Content-Type`。
  - `res_body` `merge=good`：当 `params.res_body_is_json_schema && params.dataSync === 'good'` 时，`res_body` 替换为 `mergeJsonSchema(旧, 新)`（见上「Merge 语义」）。
  - **备注字段（v0.2.1 核实）**：YApi 预览页（`client/containers/Project/Interface/InterfaceList/View.js`）用 `dangerouslySetInnerHTML` 渲染 `desc`（HTML）；编辑页（`InterfaceEditForm.js`）「备注」绑定 `markdown || desc`，保存时 `desc = editor.getHtml()`、`markdown = editor.getMarkdown()`。因此本工具写入 `desc = renderMarkdownToHtml(markdown)`、`markdown = 完整备注 Markdown`（含摘要行），保证预览与编辑一致；`desc` 与 `markdown` 均为 string 字段，无单独长度校验。
  - `req_body_is_json_schema` / `res_body_is_json_schema` 在 `schemaMap` 中声明为 string 且 ajv `coerceTypes: true`，最终由 Mongoose 落库为 Boolean。**YApi 1.12.0 行为（mock 已覆盖）**：传布尔 `true`/`false` 均正确落库为 `true`/`false`（`false` 经 ajv 转 `"false"` 后被 Mongoose 正确转换为 `false`）；**传空字符串 `""` 会触发 CastError，返回 `errcode 40011 / "服务器出错..."`**。v0.1.1 起转换器统一传布尔 `true` / `false`。
  - 成功响应：更新时 `data` 为 `getByPath` 数组（`[{ _id, res_body }]`，含已有接口 `_id`）；**新增时 `data` 为新增前 `getByPath` 的空数组 `[]`**（YApi 1.12.0 行为，mock 已覆盖，不含新接口 `_id`）。本工具对缺失的 `saved[].id` 在写入完成后通过一次 `GET /api/interface/list_menu` 按 `method + 规范化 path` 回填；`errmsg` 成功默认“成功！”。
  - `status` 落库为 `done`/`undone`；`handleHeaders` 自动补充的 `Content-Type` 项会带默认 `required: "1"`（mock 行为，diff 比较时若目标未显式定义 `Content-Type` 会忽略自动补充项）。
  - `verifyPath`：`^\/[a-zA-Z0-9\-\/_:!\.\{\}\=]*$`（允许 `{}` 与 `:`）。
- 查询接口：
  - `GET /api/interface/getCatMenu?project_id=<id>` → 分类数组（`_id, name, desc, index`）；
  - `GET /api/interface/list_menu?project_id=<id>` → 分类数组，每项含 `list: [...]` 接口摘要（`_id, title, path, method, catid, status, tag, ...`）——本工具用它在一次请求内完成 diff 与搜索；
  - `GET /api/interface/get?id=<id>` → 接口详情（token 认证时校验接口属于 token 项目）；
  - `GET /api/interface/list?project_id=<id>&limit=all` → `{ count, total, list }`；
  - `GET /api/interface/add_cat` 为 `POST`（`add_cat`）：`ctx.request.body` 直接读取 `{ name, project_id, desc }`（token 须放 body）；**不做重名校验**，重名复用由本客户端按名称匹配完成；
  - `GET /api/project/get`、`GET /api/user/status` 见上。
- `add_cat` 返回 `{ errcode:0, data: { _id, name, ... } }`；`save` 的错误码示例：`400`（参数/path 非法）、`40033`（没有权限）、`40022`（add 时重复，save 正常不会触发）、`40011`（`请登录...` 认证失败 或 `服务器出错...` 服务端异常，两者同码）。本工具仅在真实认证失败或 `40033` 时中止剩余接口写入；`服务器出错...` 记录为该接口失败并继续后续接口。

### 4. 为什么默认不用 `import_data`

1. `import_data` 服务端只支持 `type=swagger`，依赖 `import-swagger` 插件在部署配置中启用；Swagger 2.0 对示例平台文档中的 `desc`/`markdown`/错误码/标签等表达能力弱于直接写 YApi 字段（例如错误码只能挤进 markdown）。
2. `HandleImportData` 内部通过 `127.0.0.1:${port}` 回环调用 `/api/interface/add_cat`、`/api/interface/save`、`/api/project/up`，在 Docker/反向代理/端口映射场景易失败，且失败只返回拼接后的 `errmsg`。
3. 直接调用 `/api/interface/save` 与 `import_data(merge=good/merge)` 的底层行为一致，可以逐接口报告失败、精确复用分类、控制 `message`、保证不删除任何接口。

`src/convert.mjs#toSwagger2` 与 `YapiClient#importData` 仍已实现并测试了请求格式（`type=swagger`、`merge`、表单编码 `json` 字符串、`token`），可作为手动/备用导入通道或在目标环境对比验证 `import_data` 行为。

### 5. Markdown 字段与请求体大小限制（v0.2.0 评估）

- YApi 1.12.0 中接口 `markdown` 为 Mongoose `String`（`server/models/interface.js`），控制器 `schemaMap` 中为 `'string'`，**没有单独的长度校验**；实际存储受 MongoDB BSON 文档 16MB 上限约束。
- YApi 使用 `koa-body`（`server/app.js:30`）：`koaBody({ strict: false, multipart: true, jsonLimit: '2mb', formLimit: '1mb', textLimit: '1mb' })`。本工具调用 `/api/interface/save` 为 `application/json`，因此**单个接口请求体（payload JSON）上限约 2MB**（超过会被服务端拒绝；`import_data` 表单编码为 1MB）。
- `frontend` 单接口上限：`serviceCode` ≤ 20000 字符 + `typesCode` ≤ 20000 字符 + `notes` ≤ 5000 字符 + 仓库/路径/标题等，渲染后该小节约 ≤ 46KB 字符（纯中文 UTF-8 约 ≤ 140KB）；因此 frontend 片段不会触达 2MB 限制。
- `desc` 为 `markdown` 的 HTML 渲染（v0.2.1）：`/api/interface/save` 同时携带 `markdown` 与 `desc`，整体约为 markdown 的 2.2~2.6 倍字符；实测示例接口 markdown 3064 字符 → desc 4540 字符（payload 约 12KB）；接近上限的 frontend 片段（service 19xxx + types 19xxx + notes 5000）markdown 45362 字符 → desc 68867 字符，整个 JSON payload 约 160KB，仍远低于 YApi 2MB 限制。HTML 转义最多把 `<`/`&` 扩为 `&lt;`/`&amp;`（约 4~5 倍），极端全符号内容仍需留意 2MB 上限。
- 仍需注意：整个文档输入上限为 2MB（校验器）；若单接口同时包含超大 `description`（≤100000）、`jsonSchema`（≤200000）、`example`（未单独限制，占文档 2MB 预算）等，叠加 `desc` HTML 后可能接近 YApi 的 2MB JSON 请求体上限；YApi 页面渲染超大 markdown/HTML 也会变慢。建议按需精简示例，单接口 markdown 保持在几十 KB 级。

## Mock YApi 验证结果（2026-12-29）

验证环境：仓库内置的本地 mock YApi HTTP 服务（[`tests/mock-yapi-server.mjs`](tests/mock-yapi-server.mjs)，按 YApi v1.12.0 源码契约实现）；示例 mock 服务基址 `http://yapi.mock.test:3000`，mock 项目为「示例项目（Mock）」（`projectId=1`），初始仅 1 个分类「默认分类」、0 个接口。**未访问任何真实 YApi 服务，未使用任何真实账号、Token 或内网凭据**；测试数据全部位于 mock 服务内，测试结束即重置。

**通过的验证项**

| 验证项 | 结果 |
| --- | --- |
| `health-check --check-auth`（token） | 通过：可达、识别为 YApi、token 验证成功 `mode=token` |
| `health-check --check-auth`（仅邮箱/密码） | 通过：`POST /api/user/login` 成功，Set-Cookie `_yapi_token`/`_yapi_uid` 被正确收集，`mode=cookie` |
| `YAPI_PROJECT_ID` 留空 + token | 通过：`/api/project/get?token=...` 自动识别 `projectId=1` |
| 项目 token 权限 | 通过：`getCatMenu` / `list_menu` / `get` / `add_cat` / `save` 均可调用 |
| `project-info` / `list-categories` / `search` / `get` | 通过：项目名、分类、查询与详情正确 |
| 首次同步（`examples/ps-api-doc.example.json` 6 接口，分类改为「Mock 验证」） | preview 6 create；apply 创建分类 1 个 + 6 接口；字段校验通过：path/method/catid/status=done/query/required/req_headers/req_body_type/req_body_form(file)/req_body_other(JSON Schema)/res_body(示例平台包装 + 分页 count)/markdown/中文/标签 |
| 重复 preview / apply | 通过：同一文档再次 preview 为 6 unchanged（自动 Content-Type、布尔 is_json_schema 均不误判差异）；apply 跳过 6、不发送 save；重复 apply 已 applied 草稿返回 `alreadyApplied` |
| 修改文档（改标题 + 新增 query + 响应新增字段 + 新增接口 + 已有 `:id` 路径接口匹配 `{id}` 文档 + 人工哨兵接口） | 通过：diff 识别 2 update（`/api/demo/area`、`/api/demo/item/{id}` 匹配已有 `/api/demo/item/:id`）+ 1 create（`/api/demo/ping`）+ 5 unchanged；apply `created=1 updated=2 skipped=5`；`:id` 原路径保留未重复新建；人工维护接口（`/api/demo/manual-keep`）与未变更接口状态未动；「默认分类」未受影响 |
| good 合并（`dataSync=good`） | 通过：从响应 data 移除新增字段 `updatedFlag` 并改标题，apply 后 mock 中 `updatedFlag` 被移除、标题更新；再次 preview 8 unchanged（与 `mergeJsonSchema` 语义一致） |
| 登录态 Cookie 写入 | 通过：仅邮箱/密码（无 token）完成标题更新（update 1 / unchanged 7） |
| `YAPI_MERGE_MODE=merge` | 通过：更新 `applyResult.mergeMode=merge`、标题更新，再次 preview 8 unchanged |
| token 失效 + 登录回退 | 通过：无效 token + 账号 → health-check 自动回退 `mode=cookie`、search 成功；无效 token 且无登录账号 → `AUTH` 错误（不泄露 token） |
| 错误密码 | 通过：`errcode 405` → “YApi 登录失败：邮箱或密码错误（errcode 405）”，不泄露密码 |
| 网络不可达 / 超时 / 离线 preview | 通过：health/search 返回 `NETWORK` 错误；超时返回“请求 YApi 超时”；preview 降级 `ok=true, diffAvailable=false` 并生成 create 草稿 |
| 响应大小上限 | 通过：对 mock 服务强制 120 字节上限 → `RESPONSE`「响应过大」；CLI 默认 2MB 上限对 3MB 本地响应 → `RESPONSE`「响应过大（超过 2097152 字节上限）」 |
| MCP 工具（`bin/cli.mjs --call`） | 通过：`yapi_status`/`yapi_health_check`/`yapi_validate_docs`/`yapi_project_info`/`yapi_list_categories`/`yapi_search_interfaces`/`yapi_get_interface`/`yapi_list_pending`/`yapi_get_pending`/`yapi_preview_sync`/`yapi_apply_sync`（缺 confirm 拒绝 / dryRun / confirm 应用 / owner 直接 apply 被 `REVIEW_REQUIRED` 拒绝）/`yapi_reject_pending` 全部返回稳定 JSON |
| 凭据泄漏检查 | 全部输出（stdout/stderr）与 pending 文件均未出现 token / 密码 / 完整邮箱（逐命令子串检查，`leaked=0`） |

**兼容性修复记录（v0.1.0 → v0.1.1，按 YApi 1.12.0 契约并由 mock 覆盖）**

1. `req_body_is_json_schema` / `res_body_is_json_schema` 传空字符串 `""` → 触发 Mongoose CastError 返回 `errcode 40011 / "服务器出错..."`；改为布尔 `true` / `false` 后正常落库。
2. `errcode 40011` 同时表示「请登录...」与「服务器出错...」：客户端改为仅将 `请登录`/含 `token` 的 40011 与 `42014` 视为认证失败；`服务器出错...` 作为普通接口错误（`YapiApiError` / `code: "API"` / `errcode: 40011`）记录并继续后续接口。
3. `/api/interface/save` 新增接口返回 `data: []`，导致 `saved[].id` 为 `null`；v0.1.1 在写入完成后通过一次 `list_menu` 回填缺失 ID（更新接口仍直接取响应数组中的 `_id`）。

**v0.2.0 前端 TS 片段 `frontend` 验证（mock）**

- **无写入 preview**：对 `examples/ps-api-doc.example.json`（第一个接口带 `frontend`）执行 `preview` → `ok=true`、`summary: { newCount: 6, updatedCount: 0, unchangedCount: 0, total: 6, diffAvailable: true }`；pending 草稿 `docs.interfaces[0].frontend` 保留 `repo`、`serviceFile`、`serviceCode`、`typesFile`、`typesCode`、`notes`，其余接口 `frontend: null`；mock 项目仍为 0 接口（未写入）。`validate` 结果为 0 errors / 0 warnings。
- **受控 apply 与 diff**：
  - v1（service + types + notes）→ apply 创建成功；接口 `markdown` 含 `### 前端调用片段（TypeScript）`、前端仓库路径、`serviceFile`/`typesFile`、TS 服务函数与类型定义、中文 `notes`，无 `\r`；重复 `preview` 为 1 `unchanged`。
  - v2（仅改 `frontend.serviceCode`，追加一行注释）→ `preview` 为 `updatedCount: 1`，`changes` 精确为 `["前端 TS 片段变更"]`（未混入通用 markdown 变更）；apply 后 mock 中 `markdown` 含新注释；重复 `preview` 为 1 `unchanged`。
  - 单元测试同时覆盖 `frontend` 长度上限校验（`serviceCode`/`typesCode` ≤ 20000 字符等）、围栏转义与仅修改/新增/移除 `frontend` 的 diff 标签。

**v0.2.1 备注 `desc`/`markdown` 一致性验证（mock）**

- **渲染器单测**（`tests/markdown-html.test.mjs`，9 个测试）：覆盖 h1-h6、段落/换行、加粗/斜体/删除线、行内代码（含反引号与 HTML 转义）、链接（正常/相对地址、标题属性、危险协议拦截）、引用、有序/无序/嵌套列表、围栏代码块（`ts` 语言 class、长围栏/波浪线、换行与转义）、GFM 表格（对齐/`\|` 转义/行内格式/列补齐与截断）、水平线、原始 HTML/脚本转义、字面 `<br>`、中文、空/边界输入、~45KB 大代码块体积可控。
- **summary 与 desc**：`markdown` 开头写入 `**摘要：** <summary>`（`description` 已包含时不重复；多行折叠空格）；每个示例接口 `payload.desc === renderMarkdownToHtml(payload.markdown)`，包含 `<p><strong>摘要：</strong> …`、`<h3>基本信息</h3>`、`<table>`、`<pre><code class="language-ts">`、`<h3>前端调用片段（TypeScript）</h3>` 等；无 `<script>` 等未转义标签。
- **大 frontend 片段体积**：接近上限的 service/types/notes 生成 markdown 45362 字符、desc HTML 68867 字符、整个 payload 约 160KB，低于 YApi 2MB JSON 请求体上限。
- **幂等/历史修复**：全新 apply 后重复 preview 全部 `unchanged`；旧版 `desc=summary 纯文本` + 旧 markdown 接口 preview 识别为 `update`（changes 含 `备注 HTML（desc）修正（与 markdown 不一致）` 与 markdown 变更），apply 后 `desc === renderMarkdownToHtml(markdown)`、`markdown` 以 `**摘要：**` 开头，重复 preview `unchanged`；仅 `desc` 与 markdown 渲染不符（markdown 已一致）时 `changes` 精确为 `["备注 HTML（desc）修正（与 markdown 不一致）"]` 并修复；仅改 summary 时报告普通 markdown 变更，不出现旧「接口简述（desc）变更」或 desc 修正误报；frontend 变更的精确 changes 断言保持通过。

**尚未覆盖的场景**

1. `/api/open/import_data`（`type=swagger`，需 `import-swagger` 插件启用与 `127.0.0.1:port` 回环可用）在真实 YApi 部署中的行为（本工具已测试请求格式与 `toSwagger2` 输出）。
2. `40033` 没有权限、`40022`/`400` 参数错误、并发 apply 同一 `pendingId` 等边界（部分由 mock 单元测试覆盖）。
3. YApi 启用 LDAP/SSO 时的登录（此时仅能使用 `YAPI_TOKEN`）；HTTPS 自签证书下的 `YAPI_SKIP_SSL`。
4. 数百接口规模下 `list_menu` 响应大小/耗时与 `YAPI_MAX_RESPONSE_BYTES` 调整（2MB 上限机制已用本地 3MB 响应验证）。
5. 与工作台插件 / 开发助手桥接的实际联调（按「与工作台插件 / 开发助手桥接的集成约定」）。

## 限制与已知边界

- **不删除接口**：不提供删除接口/分类的能力；文档删除某个接口不会同步删除 YApi 中的接口（需人工在 YApi 删除）。
- **不覆盖未提供的请求体**：若旧接口在 YApi 中有请求体，而新文档没有 `request.body`，转换器不发送 `req_body_*`，YApi 会保留旧请求体字段（不会被清空）。
- **`good` 合并语义是 YApi 自身算法**：`mergeJsonSchema` 只合并同名嵌套结构，不保留新 schema 中已删除的旧响应字段（详见「Merge 语义」）；需要完全确定的覆盖行为请用 `YAPI_MERGE_MODE=merge`。
- **path/method 修改等于新建**：diff 按 `method + 规范化 path` 匹配；若接口改了 path 或 method，会作为新接口创建，旧接口保留（不删除）。
- **owner 身份非强认证**：`requestedBy` 由调用方（MCP 客户端/桥接/CLI 参数）传入，工具按约定判断 owner；没有账号体系级别的强身份校验，部署方需控制调用入口与 UI 流程。
- **并发**：同一 `pendingId` 被并发 apply 时没有分布式锁（依赖 YApi `save` 幂等与草稿状态覆盖写；极小概率重复写相同内容）；多个进程同时 `preview` 生成的 `id` 带随机串，不会冲突。
- **pending 目录权限**：Windows 无 POSIX `0600` 语义，目录位于用户 `%LOCALAPPDATA%` 下；请勿把 `YAPI_PENDING_DIR` 指向共享目录并写入敏感备注。
- **不管理 YApi 的脚本/环境/用例**：不读取/不修改 YApi 接口的预执行/后执行脚本、环境变量、Mock 数据、测试集合、项目成员；`yapi_project_info` 明确不返回 `env`/脚本。
- **`import_data` 不在 apply 路径**：部署后如确认 `import_data(type=swagger)` 可用且希望切换，需自行调用 `toSwagger2` + `importData` 或二次封装（或使用 `YapiClient.importData`）；Swagger 导出不支持错误码/字典描述等全部示例平台文档细节（部分进入 description 或丢失）。
- **响应详情截断**：`yapi_get_interface` 对 `desc`/`markdown`/`req_body_other`/`res_body` 超过 20000 字符的字段截断并标注 `truncated: true`。
- **`projectId` 自动识别仅支持 token**：只配置 `YAPI_EMAIL`/`YAPI_PASSWORD` 时必须显式配置 `YAPI_PROJECT_ID`。
- **备注 `desc`/`markdown`（v0.2.1）**：YApi 预览页备注渲染 `desc`（HTML）、编辑页备注绑定 `markdown`；本工具令 `desc = renderMarkdownToHtml(markdown)`、`markdown = 完整备注 Markdown`（含 `summary` 摘要行）。若之后在 YApi 页面手工编辑并保存备注，YApi 编辑器会按其自身格式重写 `desc`/`markdown`，下次 preview 会按文档重新同步（diff 以 markdown 为准，`desc` 不一致时报告 `备注 HTML（desc）修正（与 markdown 不一致）`）；旧版本同步的接口（`desc` 为纯文本 summary）重新 `preview → apply` 一次即可修复，无需手工改 YApi。
- **HTML 渲染范围**：`renderMarkdownToHtml` 覆盖 `buildMarkdown` 输出与常见 Markdown 语法（见 README「v0.2.1 更新」），不追求完整 CommonMark/GFM 兼容（例如原始 HTML 透传、图片、任务列表、脚注、引用内嵌套列表等不支持；原始 HTML 一律转义）。`desc` 为派生 HTML，body/req/res 字段不受影响。
- **待审核草稿状态依赖本地文件**：pending 目录被清理后无法 apply 旧草稿；`applied`/`rejected` 记录不自动清理（可人工归档/删除，非 MCP 能力）。
- **验证范围（mock，v0.1.1 / v0.2.0）**：自动化测试与本地验证基于仓库内置 mock YApi 服务（`tests/mock-yapi-server.mjs`，`projectId=1` 的 mock 项目）完成 token/登录态、preview/apply、`good`/`merge`/幂等、只读查询、`frontend` diff/渲染与脱敏验证，**未访问真实 YApi**；详见「Mock YApi 验证结果」。尚未覆盖的场景（`import_data`、`40033` 无权限、LDAP/SSO、HTTPS 自签、并发 apply、大数据量）见上文「尚未覆盖的场景」。
- **YApi markdown / 请求体大小**：`markdown` 无单独长度校验（受 MongoDB BSON 16MB 限制）；`/api/interface/save` JSON 请求体受 `koa-body` `jsonLimit: '2mb'` 限制；`frontend` 单接口上限约 46KB 字符，远低于 2MB 请求上限；整份文档输入仍受本工具 2MB 校验上限与 YApi 2MB 请求上限约束（大示例/描述/jsonSchema 需自行精简）。

## 测试

```bash
npm test            # 等价于 node --test tests/*.test.mjs
npm run check:syntax
```

**测试结果（2026-12-29，Node.js ≥ 18）**：`99` 个测试全部通过（`99/99`，`0` 失败）；`npm run check:syntax` 通过。

测试全部零依赖（`node:test` + `node:assert/strict`），使用本地 mock YApi HTTP 服务（[`tests/mock-yapi-server.mjs`](tests/mock-yapi-server.mjs)，按 YApi 1.12 源码契约模拟登录 Cookie、项目 token、`list_menu`/`getCatMenu`/`interface/get`、`add_cat`、`interface/save`（含 `handleHeaders`、`dataSync=good` 的 `mergeJsonSchema`、`removeAdditional` 白名单、新增返回 `data: []`、`is_json_schema` 空字符串 → `40011 服务器出错...`）、`/api/open/import_data`、`40011` 双义等错误分支）。自动化测试**仅访问本地 mock 服务，未访问真实 YApi、未携带任何真实凭据**：

| 测试文件 | 覆盖内容 |
| --- | --- |
| `tests/config.test.mjs` | 默认值与平台差异（`YAPI_PENDING_DIR` win32/其它）、环境变量优先、snake/camel 配置文件、`--config` 显式文件错误、非法配置值中文错误、URL 凭据清理、`redactText`/`maskEmail`/`publicConfigSummary` 脱敏 |
| `tests/markdown-html.test.mjs` | **Markdown→HTML 渲染器（9 个测试）**：标题 h1-h6、段落/换行、加粗/斜体/删除线/行内代码、链接与危险协议拦截/属性转义、引用、有序/无序/嵌套列表、围栏代码块（语言 class/长围栏/波浪线/转义/换行）、GFM 表格（对齐/`\|` 转义/补齐/截断）、水平线、原始 HTML 转义与字面 `<br>`、中文、空/边界输入、~45KB 大代码块体积 |
| `tests/validate.test.mjs` | 完整示例与最小示例、单接口/数组/`{docs}` 包裹对象、Java 类型别名/枚举/字典/嵌套/文件上传/分页/默认头合并；**frontend 合法双片段/仅 service/仅 types/CRLF 规范化/长度上限/未知字段/结构错误/告警**；缺字段、非法 method/path、未知字段、重复接口、pathParams 不一致、响应包装规则、类型/枚举不匹配、嵌套深度/接口数上限、2MB 输入上限等错误分支 |
| `tests/convert.test.mjs` | YApi payload 字段、示例平台包装/分页 `count`/无包装/自定义包装、JSON Schema 生成、`req_body_*`（json/form/file/text/xml，`is_json_schema` 为布尔 true/false）、markdown 生成与表格转义、**frontend 渲染位置/仅 service/仅 types/围栏转义/与备注顺序/无 frontend 兼容/`splitFrontendSection`**、**summary 纳入 markdown 开头（去重/换行）、desc === renderMarkdownToHtml(markdown)、大 frontend 片段 desc/payload 体积**、`toSwagger2` |
| `tests/pending.test.mjs` | ID 格式与路径安全（拒绝 `../` 等）、原子写与无残留临时文件、契约字段、读取/更新、状态过滤与排序、损坏文件容错、计数、`summarizePending` |
| `tests/yapi-client.test.mjs` | token 认证、`projectId` 自动识别、登录 Cookie 与自动回退、登录失败分支、`40011`「服务器出错...」vs「请登录...」区分、网络失败/超时/响应过大/非 JSON、HTTP 错误与 errmsg 脱敏、`importData` 表单参数 |
| `tests/sync.test.mjs` | 校验失败不联网；preview 生成草稿不写 YApi；apply 缺 confirm 拒绝；完整 preview→apply（分类创建/复用、6 个接口 payload 含 frontend、`saved[].id` 回填、不删除人工接口、无删除请求）；重复 apply 幂等；再次 preview 全部 unchanged；update diff/changes 与 `good`/`merge` 语义；`:id` 与 `{id}` 匹配保留原 path；**frontend 幂等/仅改、新增、移除 frontend 的 diff 标签/非 frontend markdown 变更不误报/组合变更**；**旧版 desc=summary 纯文本接口迁移修复、仅 desc 不一致触发「备注 HTML（desc）修正」且不改 markdown、summary 变更不误报**；部分失败/`40011` 服务器错误不中止/`40033` 中止/分类创建失败保持 pending 可重试；owner/requireReview/autoSync 策略矩阵；无凭据/token 无效/网络不可达降级；草稿状态流转（list/get/reject/apply 错误码）；dryRun；search/get/listCategories/projectInfo 与白名单裁剪；healthCheck/getStatus；`toSwagger2` + `importData` |
| `tests/cli.test.mjs` | `--help`/`--version`/`--list-tools`、`status`/`--check`/`health-check --check-auth`、`--config`、`validate`（含 frontend 透传）、`preview`、`apply`/`apply-pending`（缺 confirm/`--confirm`/`--dry-run`/幂等）、`list-pending`/`get-pending`/`reject-pending`、`search`/`get`/`list-categories`/`project-info`、`--json` 输出与退出码 0/1/2、`--call`、凭据不泄露 |
| `tests/mcp.test.mjs` | 子进程 stdio JSON-RPC：`initialize`/通知/`ping`/协议错误（-32700/-32600/-32601）、`tools/list` 工具集合与 schema/annotations、12 个工具的调用与参数错误、`isError` 语义、pending 全流程（含 frontend 文档）、无凭据/网络不可达/配置错误/登录态场景、无参数默认启动、凭据不泄露、stdin 关闭正常退出 |
| `tests/schema.test.mjs` | `schema/ps-api-doc.schema.json` 合法性、`$ref` 可解析、与校验器常量一致（含 `Frontend` 定义与长度上限）、示例字段与 schema 一致（含示例 frontend） |

## 目录结构

```
bin/cli.mjs                   入口（mcp 服务器 / CLI 子命令）
src/config.mjs                配置加载（env > config file）、默认 pendingDir、脱敏
src/errors.mjs                统一错误类型
src/http.mjs                  零依赖 HTTP 客户端（node:http/https、超时、大小上限、Cookie 解析、SKIP_SSL）
src/validate.mjs              示例平台文档校验与规范化（手写校验器）
src/convert.mjs               示例平台文档 → YApi /api/interface/save 字段、JSON Schema、Markdown、HTML(desc)、Swagger 2.0
src/markdown-html.mjs         零依赖安全 Markdown → HTML 渲染器（YApi desc，v0.2.1）
src/diff.mjs                  与 YApi 已有接口 diff（create/update/unchanged + changes；good 合并比较）
src/yapi-client.mjs           YApi 1.12 客户端（token / Cookie 双通道、各类开放 API）
src/pending.mjs               待审核草稿文件读写（原子写、ID 安全、状态）
src/sync.mjs                  同步核心业务（preview/apply/reject/list/get/health/status/只读查询）
src/tools.mjs                 MCP 工具定义与运行时
src/mcp-server.mjs            MCP stdio JSON-RPC 服务
src/cli.mjs                   CLI 参数解析与输出
docs/PS_API_DOC_FORMAT.md     示例平台接口文档 JSON 格式规范（中文）
docs/PENDING_FORMAT.md        待审核草稿文件契约（中文）
schema/ps-api-doc.schema.json JSON Schema（draft 2020-12）
examples/ps-api-doc.example.json    基于 mock 接口的完整样例（6 个接口）
examples/ps-api-doc.minimal.json    最小样例
config.example.json           配置示例（不含凭据）
tests/                        零依赖测试与 mock YApi 服务
```

## License

[MIT](LICENSE) © 2026 程少 (xhai)。本项目不是 YApi 官方项目；YApi 相关接口契约基于其开源仓库 v1.12.0 源码核实。
