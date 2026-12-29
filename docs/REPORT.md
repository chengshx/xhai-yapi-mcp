# xhai-yapi-mcp v0.2.1 交付与验证汇报

> 任务 1：设计示例平台接口文档 JSON 格式，并实现 Node 零依赖 MCP 服务 `xhai-yapi-mcp`（v0.1.0）。
> 任务 2：按 YApi v1.12.0 源码契约完成客户端兼容性修复，并在本地 mock YApi 服务上完成验证（v0.1.1）。
> 任务 3：在接口级新增可选 `frontend` 前端 TS 调用片段（service + types），渲染进 YApi `markdown`、diff 独立识别，校验/schema/示例/文档/测试/README 全部更新（v0.2.0）。
> 任务 4（本次）：修复 YApi 预览页「备注」（`desc` HTML）与编辑页「备注」（`markdown`）不一致——`desc` 改为最终 `markdown` 的安全 HTML 渲染（`src/markdown-html.mjs`），`summary` 纳入 `markdown` 开头，diff 识别历史 `desc` 不一致并修正，版本升至 v0.2.1。

## 1. 交付物清单

| 路径 | 说明 |
| --- | --- |
| `README.md` | 总说明：安全声明、v0.2.1（备注 desc/markdown）/v0.2.0（frontend）/v0.1.1 更新、配置、策略矩阵、MCP 工具表、CLI 用法、格式指引、草稿契约、集成约定、YApi 契约核实、markdown/大小限制评估、Mock 验证结果、限制、测试结果 |
| `docs/PS_API_DOC_FORMAT.md` | 示例平台接口文档 JSON 格式中文规范（含 3.6 `frontend` 前端调用片段；summary 纳入 markdown、`desc`=HTML(markdown) 映射与安全渲染规则、diff 与历史接口修复说明；校验规则、编写规则、最小示例） |
| `docs/PENDING_FORMAT.md` | 待审核草稿文件契约（路径/ID/原子写、字段表、状态机、applyResult/lastApplyError、安全约束、UI 集成；changes 含「前端 TS 片段变更」与「备注 HTML（desc）修正（与 markdown 不一致）」） |
| `docs/REPORT.md` | 本汇报 |
| `schema/ps-api-doc.schema.json` | JSON Schema（draft 2020-12），顶层 `oneOf` 支持 4 种输入形态；Interface 增加 `frontend`（`$defs.Frontend`，`anyOf` 至少 serviceCode/typesCode 之一） |
| `examples/ps-api-doc.example.json` | 基于 mock 接口的 6 接口完整样例；第一个接口带 `frontend`（`mock-web` TS 服务函数 + `ApiResult<T>`/`DemoInfo` 类型定义），其余接口不带 |
| `examples/ps-api-doc.minimal.json` | 最小可校验示例（无 `frontend`，说明可选与向后兼容） |
| `bin/cli.mjs` | 入口：默认/`mcp` 启动 stdio MCP 服务，或执行 CLI 子命令 |
| `src/*.mjs` | `config / errors / http / validate / convert / diff / yapi-client / pending / sync / tools / mcp-server / cli / markdown-html`（零第三方依赖，Node ≥ 18 ESM） |
| `tests/` | 零依赖 `node:test` 测试 + mock YApi 1.12 HTTP 服务（10 个测试文件 + mock，共 99 个测试） |
| `config.example.json` / `LICENSE` / `.gitignore` / `package.json` | 配置示例（无凭据）、MIT、忽略规则、`xhai-yapi-mcp@0.2.1` |

仓库与文档中不含任何真实账号、Token、密码或内网凭据；示例地址统一使用 mock 地址 `http://yapi.mock.test:3000`。

## 2. 示例平台文档格式规范要点

**设计依据**：按示例平台（mock）的常见接口约定设计，不依赖注解自动生成，采用结构化 JSON 描述接口。

- **响应包装**：对外接口统一 `ApiResult { code, msg, data }`（示例成功码 200、失败码 500）；分页 `PageResult` 在顶层加 `count`（总条数，不是 `data.total`）；全局异常处理器把异常包装成 `FailResult`；也有直接返回 `JSONObject`/`MemoryFile` 的接口。
- **鉴权与路径**：`/open/` 公开；`/access/`、`/outerAccess/` 需 `API_ACCESS_TOKEN` + `API_SYSTEM_CODE` 请求头/参数；部分 `/open/` 接口需业务头如 `X_SERVICE_TOKEN`；内部接口依赖登录会话。
- **参数绑定**：`@RequestParam`（常与 `@PostMapping` 连用）、`@RequestBody JSONObject`/DTO、`@PathVariable`、`MultipartFile`（字段名即参数名）、`HttpServletRequest.getHeader`。

**格式设计**：

- 顶层 4 种输入：完整文档对象（`docVersion/project/defaults/categories/dictionaries/interfaces`）、单接口对象、接口数组、`{ docs: [...] }` 包裹对象（另兼容 `{document}`/`{api}`/`{interface}`）。
- 接口字段：`title`、`method`、`path`（必填）；`category`、`summary`、`description`（Markdown）、`notes`、`status`（`designing/developing/testing/released/deprecated`，默认 `developing`）、`deprecated`、`tags`、`author`、`operationId`；未知字段报错（`x-` 扩展除外）。
- 请求：`request.headers / query / pathParams / body / example`；`body.contentType` ∈ `application/json`、`application/x-www-form-urlencoded`、`multipart/form-data`、`text/plain`、`application/xml`（支持 `json/form/multipart/text/xml` 简写与自动推断）；JSON body 支持任意 `children/items` 嵌套；表单/multipart 为扁平 `fields`（`file` 仅 multipart）；`text/xml` 用 `example` 原文；可用原始 `jsonSchema`（与 `fields` 二选一）。
- 字段项：`name`、`type`（`string/integer/number/boolean/array/object/file/any`，兼容 `String/Long/BigDecimal/Boolean/Date/LocalDateTime/List<T>/Map<K,V>/MultipartFile` 等 Java 别名）、`required`、`description`、`default`、`example`、`enum`、`enumDescriptions`（数组或对象）、`dictionary`（引用顶层 `dictionaries` 并展开）、`children`、`items`、`format`。
- 路径规范化：`/a/:id` → `/a/{id}`（`:` 与 `{}` 统一）；`pathParams` 与 `{name}` 双向对齐（缺失自动补 string 必填并警告、多余报错）；path 规则对齐 YApi `verifyPath`（`^/[a-zA-Z0-9\-/_:!.{}]*$`，不允许查询串）。
- 响应：`response.wrapper` 默认 `ps`（`{code,msg,data}`，`successCode` 默认 200，`isPage:true` 自动追加顶层 `count`）；`none` 无包装；`custom` 用 `fields` 描述根字段；`data` 字段树/`fields`/`example`/`errors`/`headers`。
- 校验：内置零依赖手写校验器，中文 `errors[{path,message}]` + `warnings` + `stats` + `normalized`；上限 2MB / 500 接口 / 单接口 2000 字段 / 10 层嵌套；校验失败不联网、不写文件。
- YApi 映射：`title/path/method/catid/desc/markdown/status(released→done, 其余→undone)/tag/req_headers/req_query/req_params/req_body_type/req_body_form/req_body_other/req_body_is_json_schema/res_body_type/res_body/res_body_is_json_schema/dataSync/message`；`desc` 与 query/header 的类型/枚举/默认值写入说明；响应包装生成完整 JSON Schema 写入 `res_body`；`is_json_schema` 两个字段使用布尔 `true` / `false`（v0.1.1 修正）。
- 分类不存在处理：apply 时先 `getCatMenu` 按名称精确匹配复用，不存在则 `POST /api/interface/add_cat` 创建（`desc` 取 `categories[].description`）；缺省分类归入 `defaults.category`（默认「默认分类」）；创建失败中止且不写接口。

## 3. MCP 工具清单（12 个，统一 `yapi_*`）

| 工具 | 作用 | 读/写 |
| --- | --- | --- |
| `yapi_health_check` | 探测 `/api/user/status`、配置摘要、可选 `checkAuth` 验证凭据 | 只读（联网） |
| `yapi_status` | 本地配置摘要 + pending 统计 + 格式版本（不访问 YApi、不返回凭据） | 只读（本地） |
| `yapi_validate_docs` | 校验/规范化示例平台文档（`docs` 对象/数组/字符串 或 `filePath`） | 只读（本地） |
| `yapi_preview_sync` | 校验 + 只读 diff → 写待审核草稿，返回 `pendingId/summary/interfaces/policy/nextSteps`；不写 YApi | 写本地草稿 |
| `yapi_apply_sync` | 按 `pendingId` 应用（或策略允许时 `docs/filePath + confirm:true`）；必须 `confirm:true`；`dryRun:true` 只读预演 | **写 YApi** |
| `yapi_list_pending` | 列出草稿摘要（默认 `status=pending`；`all/applied/rejected` 可选） | 只读（本地） |
| `yapi_get_pending` | 读取单个草稿完整内容（含 `docs`） | 只读（本地） |
| `yapi_reject_pending` | 拒绝草稿 `pending → rejected` | 写本地草稿 |
| `yapi_search_interfaces` | 关键词/分类/method 搜索接口摘要 | 只读（联网） |
| `yapi_get_interface` | 按 `id` 或 `path(+method)` 获取接口详情 | 只读（联网） |
| `yapi_list_categories` | 分类及各分类接口数量 | 只读（联网） |
| `yapi_project_info` | 项目基本信息（白名单字段，不返回 env/脚本） | 只读（联网） |

MCP 协议：newline-delimited JSON-RPC 2.0 stdio；`initialize/notifications/ping/tools/list/tools/call/shutdown`；失败返回结构化 `{ok:false, code, error}` 且 `isError:true`。

## 4. 关键 CLI 命令

```bash
node bin/cli.mjs                                   # 默认启动 stdio MCP 服务器（等同 mcp）
node bin/cli.mjs mcp | serve
node bin/cli.mjs status [--check] [--json]
node bin/cli.mjs health-check [--check-auth] [--json]
node bin/cli.mjs validate <file> [--no-normalized] [--json]
node bin/cli.mjs preview <file> [--note <text>] [--requested-by <name>] [--json]
node bin/cli.mjs apply --pending <id> --confirm [--dry-run] [--json]
node bin/cli.mjs apply-pending <id> --confirm [--dry-run] [--json]
node bin/cli.mjs list-pending [--status pending|applied|rejected|all] [--include-docs] [--json]
node bin/cli.mjs get-pending <id> [--json]
node bin/cli.mjs reject-pending <id> [--reason <text>] [--by <name>] [--json]
node bin/cli.mjs search [keyword...] [--category <c>] [--method <M>] [--limit N] [--json]
node bin/cli.mjs get <path> [--method <M>] [--json] / get --id <id> [--json]
node bin/cli.mjs list-categories [--json] / project-info [--json]
node bin/cli.mjs --list-tools / --call <tool> ['<json>'] / --config <file> / --help / --version
```

`--json` 模式 stdout 只输出一个 JSON 文档（成功与失败均如此）；退出码 0 成功 / 1 业务失败 / 2 用法错误。

**审核策略**（`requestedBy` 为空按 owner 保守处理）：默认（`requireReview=true`）所有人 `preview` → 确认 → `apply({pendingId, confirm:true})`；`requireReview=false` 且 `autoSync=true` 时仅非 owner 可 `docs + confirm:true` 直接同步（内部生成审计 pending）；owner（`YAPI_OWNER`，默认值见 `src/config.mjs`）无论开关如何都必须「先审后同步」。

## 5. 待审核草稿契约（`<pendingDir>/<id>.json`）

- 默认目录：Windows `%LOCALAPPDATA%\xhai-yapi-mcp\yapi-pending`；其它平台 `~/.config/xhai-yapi-mcp/pending`。
- ID：`YYYYMMDD-HHmmss-<6位hex>`，正则 `^[A-Za-z0-9][A-Za-z0-9_-]{5,63}$`；同目录临时文件 + fsync + rename 原子写，`0600`。
- 字段：`id, formatVersion("1.0"), createdAt, updatedAt, status(pending|applied|rejected), requestedBy, note, target{baseUrl,projectId}, policy, summary{newCount,updatedCount,unchangedCount,total,diffAvailable}, diffAvailable, diffWarning, interfaces[{index,title,method,path,category,action(create|update|unchanged),changes[],existingId,existingPath}], docs(规范化文档), appliedAt, applyResult, rejectedAt, rejectedBy, rejectReason, lastApplyError`。
- 流转：`pending → applied`（全部成功，写 `applyResult`）或 `pending → rejected`；apply 失败保持 `pending` 并写 `lastApplyError`（可重试、幂等）；已 applied 再 apply 幂等返回 `alreadyApplied:true`；rejected 不能 apply；已 applied 不能 reject；重复 reject 幂等。
- 不保存任何 token/密码/邮箱；写入前对错误信息脱敏。

## 6. 测试结果（自动化，mock）

- 命令：`npm test`（= `node --test tests/*.test.mjs`）、`npm run check:syntax`。
- **结果（2026-12-29，Node.js ≥ 18）：99 个测试全部通过（99/99，0 失败）**；语法检查通过。
- 分布：`config.test.mjs` 5、`markdown-html.test.mjs` 9、`validate.test.mjs` 13、`convert.test.mjs` 12、`pending.test.mjs` 5、`yapi-client.test.mjs` 12、`sync.test.mjs` 24、`cli.test.mjs` 9、`mcp.test.mjs` 8、`schema.test.mjs` 2。
- 覆盖：文档校验合法/非法/边界、Java 类型/字典/嵌套/文件上传/分页、**frontend 校验与渲染（位置/围栏转义/仅一类/无 frontend 兼容/`splitFrontendSection`）**、**Markdown→HTML 渲染器全部语法与安全转义/危险链接拦截/大代码块体积**、**summary 纳入 markdown 开头与去重、desc===renderMarkdownToHtml(markdown)**、**历史 desc=summary 接口修正、仅 desc 不一致时精确 diff、summary 变更不误报**、YApi payload 转换、pending 原子写与状态流转、preview 不写 YApi、apply 缺 confirm 拒绝、merge 更新/不删除人工接口/重复同步 unchanged、frontend 幂等与「前端 TS 片段变更」diff 识别、部分失败与重试、`40011` 双义（`服务器出错...` 不中止）与 `saved[].id` 回填、owner/requireReview/autoSync 策略矩阵、无凭据/token 无效/网络不可达降级与错误码、CLI 全部子命令与退出码、MCP 协议/工具列表/调用/参数错误、凭据不出现在任何输出/草稿/错误中。
- 测试只访问本地 mock YApi 服务，未访问任何真实 YApi 服务，未携带任何真实凭据。

## 7. YApi 1.12 契约核实结论（源码 + mock 验证）

- token 认证：`openApiRouter` 白名单（含 `interface/save`、`add_cat`、`getCatMenu`、`list_menu`、`interface/get`、`list`、`project/get`、`open/import_data` 等）接受 `token` 参数（query 或 body），服务端用 token 对应项目覆盖 `project_id`；`/api/project/get` 可只带 token 自动识别项目（mock 已验证）。
- 登录：`POST /api/user/login`（email + 明文 password JSON）→ Cookie `_yapi_token`、`_yapi_uid`；密码错 errcode 405，用户不存在 404（mock 已验证）。
- `/api/open/import_data`（POST，参数合并 query/body）：`type`（1.12 服务端仅内置 `swagger`，需插件启用）、`token`、`json`（序列化字符串）、`url`、`merge`（`normal`/`good`/`merge`，旧 `dataSync` 废弃兼容）；内部通过 `127.0.0.1:${port}` 回环调 `add_cat`/`interface/save`（或 `normal` 时 `interface/add`）/`project/up`（basePath 非空会改项目 basepath）。
- `/api/interface/save`：按 `project_id + path + method` 精确匹配，存在则 `up`、不存在则 `add`；`handleHeaders` 对 form/json 补/改 Content-Type 且 form 要求 `req_body_form`/`req_headers` 为数组（自动补的 Content-Type 项带 `required: "1"`）；`dataSync=good` 且 `res_body_is_json_schema` 时 `res_body = mergeJsonSchema(旧, 新)`；`req_body_is_json_schema`/`res_body_is_json_schema` 在 `schemaMap` 为 string 经 ajv coerce 后由 Mongoose 落库为 Boolean，**传布尔 true/false 正确；传空字符串 `""` 触发 CastError → `40011 服务器出错...`**；新增成功返回 `data: []`，更新返回含已有 `_id` 的数组（mock 均已覆盖）。
- `errcode 40011` 双义（mock 覆盖）：`请登录...`（未登录/会话失效，可触发登录回退）与 `服务器出错...`（`createAction` 捕获的服务端异常，按普通接口错误处理）。
- 默认 apply 采用 `/api/interface/save`（+ `getCatMenu`/`add_cat`）而非 `import_data`：行为与 `import_data(merge=good/merge)` 底层一致，避免 swagger 插件依赖与 `127.0.0.1:port` 回环问题，并可逐接口报错；`toSwagger2()` 与 `YapiClient.importData()` 已实现并测试，留作备用/对比。

## 8. Mock YApi 验证结果（2026-12-29）

环境：仓库内置本地 mock YApi HTTP 服务（`tests/mock-yapi-server.mjs`，按 YApi v1.12.0 源码契约实现）；示例 mock 服务基址 `http://yapi.mock.test:3000`，mock 项目「示例项目（Mock）」（`projectId=1`），初始仅 1 个分类「默认分类」、0 个接口。所有验证数据均位于 mock 服务内，测试结束即重置；未访问任何真实 YApi 服务。

**通过的验证项**：

- health-check --check-auth：token 模式、仅邮箱/密码登录（Cookie）模式、`YAPI_PROJECT_ID` 留空由 token 自动识别（得到 1）均通过。
- 项目 token 权限：`getCatMenu` / `list_menu` / `get` / `add_cat` / `save` 均可用。
- `project-info` / `list-categories` / `search` / `get`（按 path+method、按 id、不存在返回 NOT_FOUND）均正常。
- 首次同步（`examples/ps-api-doc.example.json` 6 接口，分类改为临时分类「Mock 验证」）：preview 6 create → apply 创建分类 1 个 + 6 接口；字段校验通过：path/method/catid/status=done/desc/req_query(required "1"/"0", example)/req_params/req_headers(X_SERVICE_TOKEN；自动 Content-Type application/json 与 multipart/form-data)/req_body_type(json/form)/req_body_form(file)/req_body_other(JSON Schema 含 4 必填字段与字典 enum)/res_body(示例平台包装 {code,msg,data}；分页追加 count；数组 items)/markdown 中文/标签。
- 重复 preview / apply：同一文档再次 preview 为 6 unchanged（自动 Content-Type、布尔 is_json_schema 不误判）；apply 跳过 6、不发送 save；重复 apply 已 applied 草稿返回 alreadyApplied。
- 修改文档（改标题 + 新增 query 参数 + 响应新增字段 + 新增接口 + 已有 `:id` 路径接口匹配 `{id}` 文档 + 人工哨兵接口）：diff 精确为 2 update + 1 create + 5 unchanged；apply `created=1 updated=2 skipped=5`；`:id` 路径保留且未新建 `{id}` 重复接口；人工哨兵与未变更接口内容未动；其他分类未受影响。
- `good` 合并（`dataSync=good`）：从响应 data 移除新增字段 `updatedFlag` 并改标题 → apply 后 mock 中 `updatedFlag` 被移除、标题更新；再次 preview 8 unchanged（与 `mergeJsonSchema` 行为一致）。
- 登录态 Cookie 写入：仅邮箱/密码（无 token）完成标题更新（update 1 / unchanged 7）。
- `YAPI_MERGE_MODE=merge`：更新 `applyResult.mergeMode=merge`、标题更新，再次 preview（merge 模式）8 unchanged。
- token 失效 + 登录回退：无效 token + 账号 → health-check 自动回退 `mode=cookie`、search 成功；无效 token 且无登录账号 → health-check `ok=false`/`auth.verified=false`、search `AUTH` 错误，不泄露 token。
- 错误密码：`errcode 405` → “YApi 登录失败：邮箱或密码错误（errcode 405）”，不泄露密码。
- 网络不可达、超时、离线 preview：health/search 返回 `NETWORK` / 超时中文错误；preview 降级 `ok=true, diffAvailable=false` 并生成 create 草稿。
- 响应大小上限：mock 服务强制 120 字节上限 → `RESPONSE`「响应过大」；CLI 默认 2MB 上限对 3MB 本地响应 → `RESPONSE`「响应过大（超过 2097152 字节上限）」。
- MCP 工具（`bin/cli.mjs --call`）：`yapi_status`、`yapi_health_check`、`yapi_validate_docs`、`yapi_project_info`、`yapi_list_categories`、`yapi_search_interfaces`、`yapi_get_interface`、`yapi_list_pending`、`yapi_get_pending`、`yapi_preview_sync`、`yapi_apply_sync`（缺 confirm 拒绝 / dryRun / confirm 应用 / owner 直接 apply 被 `REVIEW_REQUIRED` 拒绝）、`yapi_reject_pending` 全部返回稳定 JSON，脱敏检查 `leaked=0`。
- 凭据泄漏检查：全部输出（stdout/stderr）与 pending 文件均未出现 token / 密码 / 完整邮箱。

**v0.1.0 → v0.1.1 兼容性修复记录**：

1. `req_body_is_json_schema` / `res_body_is_json_schema` 传空字符串 `""` → YApi 1.12.0 抛 CastError，返回 `errcode 40011 / "服务器出错..."`。改为布尔 `true` / `false` 后正常落库；mock 已覆盖空字符串触发 40011 的模拟。
2. `errcode 40011` 同时表示「请登录...」与「服务器出错...」：客户端此前把所有 40011 当认证失败（触发登录回退并中止后续接口）。改为仅 `请登录`/含 `token` 的 40011 与 `42014` 视为认证失败；`服务器出错...` 作为普通接口错误（`YapiApiError`，`code: "API"`，`errcode: 40011`），记录失败后继续后续接口。mock 与新测试覆盖。
3. `/api/interface/save` 新增接口返回 `data: []`（不含新 `_id`），导致 `saved[].id` 为 null；v0.1.1 在写入完成后通过一次 `list_menu` 回填缺失的 `saved[].id`（更新接口仍直接取响应数组中的 `_id`）。mock 改为新增返回 `[]` 并新增断言。

**尚未覆盖的场景**：

1. `/api/open/import_data`（`type=swagger`，需 `import-swagger` 插件与 `127.0.0.1:port` 回环可用）在真实 YApi 部署中的行为与该工具 `save` 路径的对比（请求格式与 `toSwagger2` 已由本地测试覆盖）。
2. `40033` 没有权限、`40022`/`400` 参数错误、并发 apply 同一 `pendingId` 等边界（部分由 mock 单元测试覆盖）。
3. YApi 启用 LDAP/SSO 时的登录（此时仅能使用 `YAPI_TOKEN`）；HTTPS 自签证书下的 `YAPI_SKIP_SSL`。
4. 数百接口规模下 `list_menu` 响应大小/耗时与 `YAPI_MAX_RESPONSE_BYTES` 调整（2MB 上限机制已用本地 3MB 响应验证）。
5. 与工作台插件 / 开发助手桥接的实际集成（按 README「与工作台插件 / 开发助手桥接的集成约定」）。

## 9. 工作台插件集成注意事项

- 工作台插件通过环境变量注入 `YAPI_BASE_URL` / `YAPI_TOKEN` / `YAPI_PROJECT_ID`（或 `YAPI_EMAIL`+`YAPI_PASSWORD`），显式设置 `YAPI_PENDING_DIR` 便于 UI 读取草稿；不要把凭据写入文档 JSON、命令行参数或 UI 显示。
- 推荐流程：`node bin/cli.mjs validate <file> --no-normalized --json` → `preview <file> --requested-by <名> --note <说明> --json` → 展示 `summary`/`interfaces[].action`/`changes` → 负责人确认后 `apply-pending <id> --confirm --json`（或 `apply --pending <id> --confirm --json`）；拒绝用 `reject-pending <id> --reason <...> --by <名> --json`；查看草稿 `get-pending <id> --json` 或直接读 `<pendingDir>/<id>.json`。
- `--json` 模式下 stdout 仅一个 JSON 文档、退出码 0/1/2；失败时 JSON 含 `ok:false, code, error`（业务失败）或 `code: "BAD_REQUEST"`（用法错误，退出码 2）；`health-check` 失败时以 `ok:false` + `error` + 结构化 `reachable`/`auth` 字段呈现，无顶层 `code`（可按 `ok` 与 `auth.verified` 判断）。
- owner 流程：`requestedBy` 缺省按 owner 处理；owner 直接 `apply(filePath/docs + confirm:true)` 会被 `REVIEW_REQUIRED` 拒绝，必须 preview → apply pending。非 owner 直连需 `YAPI_REQUIRE_REVIEW=false` + `YAPI_AUTO_SYNC=true`（默认配置下所有用户都是先审后同步）。
- 错误码处理：`VALIDATION_FAILED`（展示 `errors`）、`CONFIRM_REQUIRED`、`REVIEW_REQUIRED`（展示 `nextSteps`）、`PENDING_REJECTED`、`PENDING_ALREADY_APPLIED`、`PENDING_NOT_FOUND`、`PENDING_DOCS_MISMATCH`、`CONFIG`、`AUTH`、`NETWORK`、`APPLY_FAILED`/`APPLY_PARTIAL_FAILURE`（展示 `applyResult.failed`，草稿保持 pending 可重试）。
- 实现提示：不要把空字符串传给 `is_json_schema`（v0.1.1 已修复；插件若自行构造 YApi 请求需用布尔 true/false）；`/api/interface/save` 新增返回 `data: []` 属正常，可用 `applyResult.saved[].id`；YApi 对未登录 `/api/user/status` 返回 `errcode 40011`（HTTP 200）属正常。
- 工作台插件若调用 `search`/`get`/`list-categories` 等只读工具，建议缓存并按需刷新；写入类操作注意 `pendingCount` 与会话状态刷新（`list-pending`/`get-pending`）。

## 10. 未决问题 / 限制

- **owner 身份是流程约定**：`requestedBy` 由调用方传入并按 `YAPI_OWNER` 匹配，不是强身份认证；审核确认动作即带 `confirm:true` 的 apply，不校验确认人身份（由工作台 UI/部署流程控制）。
- **`YAPI_MERGE_MODE=good` 的“智能合并”按 YApi 实际实现**：只递归合并同名响应字段/数组并保留旧顶层属性，不保留新 schema 中已删除的旧属性（mock 已验证 `updatedFlag` 被移除）；默认 `good`，可按需改 `merge`。
- **不删除接口**：文档移除接口/删除请求体都不会同步删除 YApi 数据（`req_body_*` 不传则 YApi 保留旧值）。
- **修改 path/method 等同新建**（旧接口保留，不删除）；`:id` 与 `{id}` 仅路径风格不同按同一接口匹配并保留原 path（mock 已验证）。
- **并发**：同一 pendingId 并发 apply 无跨进程锁，依赖 `save` 幂等与原子写；极端并发可能重复写相同内容。
- **`import_data` 未作为 apply 默认引擎**：`toSwagger2 + importData` 留作备用；未在真实 YApi 环境验证 `import_data`。
- **未覆盖的真实环境场景**：见第 8 节「尚未覆盖的场景」。

## 11. v0.2.0 前端 TS 调用片段（`frontend`）扩展（2026-12-29）

**新增字段最终结构（接口级可选 `frontend` 对象）**

```json
"frontend": {
  "repo": "mock-web",
  "serviceFile": "src/app/services/website-open/demo-controller-svr.service.ts",
  "serviceCode": "import { Injectable } from '@angular/core'; ... export class DemoControllerSvr { getDemoArea(...) { ... } }",
  "typesFile": "src/app/domains/website-open/demo.domain.ts",
  "typesCode": "export interface ApiResult<T> { code: number; msg: string; data: T; } export interface DemoInfo { ... }",
  "notes": "前端通过 /apiservice 代理访问 /open/demoController/getDemoArea；HttpParams 参数以 query 形式发送。"
}
```

- 字段全部为字符串、可选（至少提供 `serviceCode` 或 `typesCode` 之一；`{}`、仅 `repo`/`notes` 报错）；`serviceCode`/`typesCode` ≤ 20000 字符、`serviceFile`/`typesFile` ≤ 500、`repo` ≤ 100、`notes` ≤ 5000；未知字段报错（`x-` 扩展除外）；代码 CRLF→LF 并去尾部空白（保留行首缩进）；仅写 types 却带 `serviceFile`（或仅写 service 却带 `typesFile`）给出告警。
- 兼容：`frontend` 缺省或 `null` 时规范化结果为 `null`，校验/转换/diff 行为与旧版一致；`examples/ps-api-doc.minimal.json` 保持不带 `frontend`。
- Schema：`schema/ps-api-doc.schema.json` 的 `Interface` 增加 `"frontend": { "$ref": "#/$defs/Frontend" }`，`Frontend` 定义字段与长度上限 + `anyOf: [{required:["serviceCode"]},{required:["typesCode"]}]`。

**YApi 渲染位置与示例**

- `src/convert.mjs#buildMarkdown()` 在「请求示例」之后、「备注」之前插入 `### 前端调用片段（TypeScript）` 小节：依次输出 `- 前端仓库：\`...\``、`- 接口服务文件：\`...\``、`- 类型定义文件：\`...\``、`接口服务函数（TypeScript）：` + `ts` 代码块（`serviceCode`）、`请求/响应类型定义（TypeScript）：` + `ts` 代码块（`typesCode`）、`说明：<notes>`；缺项自动省略；代码含连续反引号时自动加长围栏（如 4 个反引号）；无 `frontend` 时不出现该小节。
- YApi 无独立前端代码字段，故渲染进 `markdown`；`buildMarkdown()` 生成的 `markdown` 随 `/api/interface/save` 写入。

**diff 与幂等**

- `src/convert.mjs#splitFrontendSection()` 按代码围栏安全拆出「前端调用片段」小节与其余 markdown；`src/diff.mjs#compareInterface()` 分别比较：仅前端小节变化 → `["前端 TS 片段变更"]`（新增/移除分别加 `（新增）`/`（移除）` 后缀）；其余 markdown 变化 → 仍为 `详细描述 / 响应与示例文档（markdown）变更`；两者都变则都报告；无变化为 `unchanged`。

**markdown 大小评估**

- YApi 1.12.0：`markdown` 为 MongoDB String，无单独长度校验（BSON 16MB 上限）；`server/app.js:30` 的 `koa-body` 配置 `jsonLimit: '2mb'`、`formLimit: '1mb'`、`textLimit: '1mb'` → `/api/interface/save` JSON 请求体上限约 2MB。
- frontend 单接口上限约 46KB 字符（service 20000 + types 20000 + notes 5000 + 路径/仓库），渲染 markdown 增加约同量级，远低于 2MB 请求上限；整体文档仍受本工具输入 2MB 与 YApi 2MB 请求体约束。

**测试**

- `npm test` 85/85 通过（validate 13：新增 frontend 合法/非法/边界测试；convert 10：新增 frontend 渲染与 `splitFrontendSection` 测试 + 示例第一个接口断言；sync 21：新增 frontend 幂等/改·增·删 diff 标签/非前端 markdown 不误报/组合变更端到端测试；schema/cli/mcp 补充 frontend 断言）。示例文档因带 frontend 自动进入现有 CLI/MCP 全流程测试。

**Mock 验证（2026-12-29）**

- preview：对 `examples/ps-api-doc.example.json` 预览 → 6 create、`diffAvailable=true`，pending 草稿 `docs.interfaces[0].frontend` 完整（`repo`/`serviceFile`/`serviceCode`/`typesFile`/`typesCode`/`notes`），其余接口 `frontend: null`，mock 项目未写入。
- 受控 apply 与 diff：
  - v1 双片段 + notes → 创建成功；接口 `markdown` 含 `### 前端调用片段（TypeScript）`、仓库/文件路径、TS 服务函数、类型定义、中文说明，无 `\r`；重复 preview 为 1 unchanged。
  - v2 仅改 `serviceCode` → preview `changes` 精确为 `["前端 TS 片段变更"]`；apply 后 markdown 含新注释；重复 preview 为 1 unchanged。
  - 单元测试覆盖接近上限的长度校验、围栏转义、仅修改/新增/移除 frontend 的 diff 标签。

**对工作台 / 开发助手的使用说明与注意事项**

- 开发助手整理文档时：从 `mock-web` / `mock-app` 对应 `*.service.ts` 与 `domains/*.domain.ts` / `*.d.ts` 摘取该接口的 TS 服务函数与请求/响应类型（脱敏内网地址、token、人名），放入接口的 `frontend.serviceCode` / `frontend.typesCode`（可只填一类），建议同时填 `repo`/`serviceFile`/`typesFile`/`notes`；先 `validate` 再 `preview`。
- 工作台 UI：审核页可直接展示 `pending.docs.interfaces[].frontend`（建议对代码做 TS 高亮）；`changes` 中的 `前端 TS 片段变更`（及 `新增`/`移除`）可作为“本接口前端调用片段有更新”的提示；YApi 页面展示位置在接口详情 markdown 的「前端调用片段（TypeScript）」小节（请求示例之后、备注之前）。
- 注意：`frontend` 仅写入 `markdown`（YApi 无独立字段），若有人在 YApi 页面手工改写了该小节格式，下次 preview 可能将其识别为普通 markdown 变更；`toSwagger2` 导出不包含 frontend 片段；单条代码 ≤20000 字符，避免塞入整个文件；旧文档无需迁移。

## 12. v0.2.1 备注 `desc`/`markdown` 一致性修复（2026-12-29）

**根因（已按 YApi 1.12.0 源码核实）**

- `client/containers/Project/Interface/InterfaceList/View.js`：预览页「备注」用 `dangerouslySetInnerHTML` 渲染 `curData.desc`（HTML）。
- `InterfaceEditForm.js`：编辑页「备注」编辑器绑定 `state.markdown || state.desc`，保存时写 `desc = editor.getHtml()`、`markdown = editor.getMarkdown()`。
- 旧版实现（≤ v0.2.0）：`buildYApiPayload` 把 `desc` 设为纯文本 `summary`、`markdown` 设为 `buildMarkdown` 全文，经 `/api/interface/save` 写入后，预览页备注只显示 summary（纯文本），编辑页备注显示完整 markdown（含摘要/基本信息/参数表格/响应/示例/错误码/frontend TS 片段），两者不一致。

**修复实现（v0.2.1）**

- 新增零依赖安全渲染器 `src/markdown-html.mjs` → `renderMarkdownToHtml(markdown)`（等价 YApi 编辑器 `editor.getHtml()`）：
  - 支持标题 h1-h6、段落/换行（段落内换行 → `<br>`）、加粗（`**x**`/`__x__`）、斜体（`*x*`/`_x_`，避免误伤 `snake_case`）、删除线、行内代码（含反引号、HTML 转义）、链接（拒绝 `javascript:`/`vbscript:`/`data:`/`file:` 及空白混淆，属性值转义）、引用、有序/无序列表（含缩进嵌套）、围栏代码块（```` ```ts ````/`~~~`/长围栏 → `<pre><code class="language-ts">`，保留换行并转义）、GFM 表格（`\|` 转义、`:---`/`:---:`/`---:` 对齐、列补齐/截断）、水平线。
  - 所有文本/代码/表格/链接属性中的 `& < > " '` 转义；原始 HTML 不透传执行（仅还原 markdown 表格中由本工具生成的显式 `<br>`）。
  - 性能/体积线性：大代码块（30~45KB markdown）渲染后约 1.3~1.6 倍，无原始 `<script>`。
- `src/convert.mjs#buildMarkdown()`：在正文最前（废弃提示之后）加入摘要行——`summary` 非空且未被 `description` 包含时写入 `**摘要：** <summary>`（多行折叠为空格）；若 `description` 已包含该摘要则不重复，保证 summary 信息不丢失且不重复。
- `src/convert.mjs#buildYApiPayload()`：`desc = renderMarkdownToHtml(markdown)`，`markdown` 保持完整 Markdown 全文；移除旧 `desc = summary || description 首行` 逻辑。
- `src/diff.mjs#compareInterface()`：移除旧「接口简述（desc）变更」比较；`desc` 作为派生字段处理——计算 `expectedOldDesc = renderMarkdownToHtml(detail.markdown)`，仅当旧接口 `desc` 与其旧 markdown 渲染不一致时追加 `备注 HTML（desc）修正（与 markdown 不一致）` 并触发 `update`。markdown 变化（含 summary 纳入）按原逻辑报告通用 markdown / 前端片段变更；旧 desc 一致时不会因派生变化误报；重复 preview 仍为 `unchanged`。
- 历史接口（旧版同步，`desc` 为纯文本 summary）：重新 `preview → apply` 一次即可修复——apply 写入 HTML `desc` 与含摘要行的 `markdown`；若旧 markdown 缺摘要行会同时报告 markdown 变更；`merge` 模式仅更新该接口字段，不删除其他接口。
- 体积评估：示例接口 markdown 3064 → desc 4540 字符、payload 约 12KB；接近上限的 frontend 片段 markdown 45362 → desc 68867 字符、整个 payload 约 160KB，远低于 YApi `/api/interface/save` 的 2MB JSON 请求体限制（`koa-body` `jsonLimit: '2mb'`；`desc`/`markdown` 均无单独长度校验，MongoDB BSON 16MB 上限）。

**测试与验证**

- `npm test` 99/99 通过；`npm run check:syntax` 通过（新增 `src/markdown-html.mjs` 语法检查）。
- 新增 `tests/markdown-html.test.mjs` 9 个测试覆盖全部渲染语法、安全转义、危险链接、嵌套列表、表格、大代码块体积；`tests/convert.test.mjs` 新增 summary/desc 与大面积 frontend 体积测试；`tests/sync.test.mjs` 新增历史 desc 迁移、仅 desc 不一致精确 diff、summary 变更不误报测试；既有 frontend 精确 changes 断言保持通过。
- 真实 YApi 1.12.0 验证与历史接口（84/87）修复建议见第 13 节。
