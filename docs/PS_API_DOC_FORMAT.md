# 示例平台接口文档 JSON 格式规范（v1.0）

> 适用对象：需要整理、手写接口文档并同步到 YApi 的前后端开发与开发助手。
> 对应实现：`xhai-yapi-mcp`（`src/validate.mjs` 校验与规范化、`src/convert.mjs` 转换为 YApi 格式、`schema/ps-api-doc.schema.json` JSON Schema）。
> 完整样例：[`examples/ps-api-doc.example.json`](../examples/ps-api-doc.example.json)（6 个 mock 接口）；最小样例：[`examples/ps-api-doc.minimal.json`](../examples/ps-api-doc.minimal.json)。

本文档先说明格式设计所依据的示例平台（mock）接口约定，再给出完整字段说明、校验规则、YApi 转换映射与编写规则。

---

## 1. 为什么单独设计这个格式（示例平台 mock 约定）

示例项目（Mock） `mock-api-project` 采用 Spring Boot 风格的常见约定（无 Swagger/springfox 依赖），本格式按以下 mock 约定设计：

| 关注点 | 示例平台约定 | 对文档格式的影响 |
| --- | --- | --- |
| 响应包装 | 对外 API 服务使用 `ApiResult { code, msg, data }`（示例成功码 `200`、失败码 `500`）；分页用 `PageResult extends ApiResult`，在顶层多一个 `count`（总条数，**不是** `data.total`） | 提供 `response.wrapper: "ps"` 默认包装；`isPage: true` 自动生成 `count` 字段；同时支持 `wrapper: "none"` / `"custom"` 兼容直接返回 `JSONObject`、`MemoryFile` 等接口 |
| 全局异常 | 全局异常处理器（`@RestControllerAdvice`）捕获异常返回 `FailResult`：`{ code: 500, msg: 根因消息, data: 异常信息 }` | 业务错误码通常在 `message` 中区分（`code` 都是 500）；错误码列表用 `errors: [{ code, message, description }]` |
| 路径前缀与鉴权 | `/open/` 公开（`@RequestMapping(PathConstant.openUrl + "/xxx")`）；`/access/`、`/outerAccess/` 需要令牌（`API_ACCESS_TOKEN`、`API_SYSTEM_CODE` 请求头或参数）；部分 `/open/` 接口另需业务请求头（如 `X_SERVICE_TOKEN`）；内部业务接口依赖登录会话 | `request.headers` 列表 + 文档级 `defaults.headers`；鉴权说明可写在接口 `description` / `notes` |
| 参数绑定 | `@RequestParam`（大量用于 `@PostMapping`，可放 query 或 `application/x-www-form-urlencoded` 表单体）、`@RequestBody JSONObject` / DTO、`@PathVariable`、`MultipartFile`（字段名即参数名，如 `multipartFile`）、`HttpServletRequest.getHeader`、直接写形参（`String demoName`，等同 query 参数） | `request.query` / `request.pathParams` / `request.headers` / `request.body`（JSON、表单、multipart 文件、纯文本、XML） |
| 分页参数 | 命名不统一：`PageResult` 接口用 `offset`（页码）/`limit`（每页条数），也有 `pageIndex`/`pageSize` | query 参数按实际命名如实写，示例中记录默认值 |
| 返回类型 | 常见返回 `Map`/`JSONObject`/`List<Dict>`/实体/DTO，字段无 Swagger 注解，只能从代码与库表确认 | 字段树支持逐层 `children` / `items` 描述，也允许省略结构化 `data` 只给 `example` |
| 字典/枚举 | 项目内有 `enums`、业务字典，枚举值常以字符串编码传递 | 文档级 `dictionaries` + 字段级 `enum`/`enumDescriptions`/`dictionary` |
| 路径写法 | 注解中 `PathConstant.openUrl` 末尾带 `/`，拼接 `"/demoController"` 后注解值为 `/open//demoController`，Tomcat/Spring 实际按 `/open/demoController` 匹配 | `path` 写规范化后的单斜杠路径（如 `/open/demoController/getDemoArea`）；同步到 YApi 时 path 需与 YApi 已有接口保持一致 |

> 结论：示例平台接口文档不可能依赖注解自动生成，必须提供**便于手写/由开发助手整理**、同时**能无损映射到 YApi** 的结构化 JSON：文档级（项目/分类/默认值/字典）+ 接口级（元信息 + 请求 + 响应 + 错误码 + 示例）+ 可嵌套字段树。

---

## 2. 顶层输入形态

`yapi_validate_docs` / `yapi_preview_sync` / CLI 均接受以下四种形态（`schema/ps-api-doc.schema.json` 用 `oneOf` 描述）：

1. **完整文档对象**（推荐）：包含 `docVersion`、`project`、`defaults`、`categories`、`dictionaries`、`interfaces`。
2. **单个接口对象**：顶层含 `method` 且含 `path` 或 `title`，例如 `{ "title": "...", "method": "POST", "path": "/open/..." }`。
3. **接口数组**：`[ 接口对象, ... ]`，每个元素是一个接口。
4. **包裹对象**：`{ "docs": [ 接口对象或完整文档对象, ... ] }`（也兼容 `{ "document": 文档对象 }`、`{ "api": 接口对象 }`、`{ "interface": 接口对象 }`）。包裹对象中的文档会合并分类/字典/默认值。

所有接口最终会被规范化为统一文档结构后再进行 diff / 转换 / 写入待审核草稿。

---

## 3. 完整字段说明

### 3.1 文档级字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `docVersion` | string | 否 | 格式版本，当前仅支持 `"1.0"`；省略按 `"1.0"`；其它值报错 |
| `description` | string | 否 | 文档整体说明 |
| `project` | object | 否 | `{ name, module, description, baseUrl, owner }`，用于 YApi markdown 中的项目/模块展示及文档说明；`baseUrl` 仅说明用途，不参与请求 |
| `defaults` | object | 否 | 文档级默认值：`category`（默认 `"默认分类"`）、`status`（默认 `"developing"`）、`responseWrapper`（默认 `"ps"`）、`headers`（默认请求头数组）、`tags`（默认标签数组）、`author`（默认作者） |
| `categories` | array | 否 | 分类定义，元素为 `{ name, description?, desc?, order? }` 或分类名字符串；同名重复报错。接口引用了未声明的分类会自动补全并给出告警 |
| `dictionaries` | array | 否 | 命名枚举字典：`{ name, description?, items: [{ value, label?, description? }] }`；`value` 只能是 string/number/boolean 且在字典内唯一 |
| `interfaces` | array | **是** | 接口列表，1~500 个；至少 1 个 |

> 文档级、接口级、请求/响应/字段对象均允许 `x-` 前缀的自定义扩展字段，校验器不检查其内容。

### 3.2 接口级字段（`interfaces[]`）

| 字段 | 类型 | 必填 | 说明 | YApi 映射 |
| --- | --- | --- | --- | --- |
| `title` | string | **是** | 接口标题，1~200 字符 | `title` |
| `method` | string | **是** | `GET / POST / PUT / DELETE / PATCH / HEAD / OPTIONS`（大小写不敏感，规范化为大写） | `method` |
| `path` | string | **是** | 以 `/` 开头，≤300 字符；不允许 `?`、`#`、空格、中文；仅允许 `A-Z a-z 0-9 - _ / : . ! { } =`；路径参数写 `{name}`（`/a/:id` 会规范化为 `/a/{id}`） | `path` |
| `operationId` | string | 否 | 可选唯一标识，文档内不可重复 | 仅用于文档（不写入 YApi） |
| `category` | string | 否 | 分类名，默认取 `defaults.category`；YApi 中不存在时同步会自动创建 | 解析为 `catid`（见 5.2） |
| `summary` | string | 否 | 简短描述（≤200 字符） | 纳入 `markdown` 开头（`**摘要：** <summary>`；若 `description` 已包含则不重复）。YApi 无独立 summary 字段 |
| `description` | string | 否 | 详细描述，支持 Markdown（≤100000 字符） | 写入 `markdown` 开头（摘要行之后） |
| `notes` | string | 否 | 备注（≤20000 字符） | 追加到 `markdown` 的「备注」章节 |
| `status` | string | 否 | `designing`（设计中，默认）/ `developing`（开发中）/ `testing`（测试中）/ `released`（已发布）/ `deprecated`（已废弃） | `released` → `done`，其余 → `undone`；`deprecated` 在 markdown 顶部标注 |
| `deprecated` | boolean | 否 | `true` 等价于 `status: "deprecated"`；与显式 `status` 冲突时告警并按废弃处理 | 同上 |
| `tags` | string[] | 否 | 标签数组（≤20 个，每个 ≤50 字符），与 `defaults.tags` 合并去重 | `tag` |
| `author` | string | 否 | 作者/整理人，默认取 `defaults.author` | 写入 markdown 基本信息 |
| `request` | object | 否 | 请求定义，见 3.3 | `req_*` |
| `response` | object | 否 | 响应定义，见 3.4；省略时按默认包装生成并告警 | `res_*` |
| `frontend` | object | 否 | 前端调用片段：TS 接口服务函数与请求/响应类型定义，见 3.6 | 渲染到 `markdown` 的「前端调用片段（TypeScript）」小节 |

同一文档内 `method + 规范化后的 path` 必须唯一，重复报错；`operationId` 重复报错。

### 3.3 请求定义（`request`）

```json
{
  "headers": [ 参数项 ],
  "query": [ 参数项 ],
  "pathParams": [ 参数项 ],
  "body": { "contentType": "application/json", "required": true, "fields": [ 字段项 ], "example": {} },
  "example": { "headers": {}, "query": {}, "body": {} }
}
```

- **`headers`**：请求头数组。`name` 仅允许字母/数字/下划线/短横线；`required` 为布尔值（默认为 `false`；`defaults.headers` 的 `required` 统一按 `false`，接口自身定义的按原文）。不要填写真实 token（示例值写占位符，如 `"demo-token"`）。
- **`query`**：查询参数 / `@RequestParam` 参数（也用于 `@PostMapping` 的 query 参数）。支持类型：`string / integer / number / boolean / array / any`；数组参数必须提供 `items`（元素仅支持基础类型）；**不支持 `children` 嵌套**。
  - 编写建议：示例平台 `@PostMapping` + `@RequestParam` 的接口，参数放 `query` 最贴近前端实际调用（`?demoCode=xxx`）；若对方以表单体提交，可改在 `body` 中写 `contentType: "application/x-www-form-urlencoded"` 的 `fields`，两者不要重复。
- **`pathParams`**：路径参数（`@PathVariable`）。类型仅支持 `string / integer / number / boolean / any`，必须必填（`required: false` 会报错）；`name` 必须与 `path` 中的 `{name}` 一一对应：
  - `path` 中有 `{id}` 但 `pathParams` 没写 → 自动补为 `string` 必填并告警；
  - `pathParams` 写了 `id` 但 `path` 中没有 `{id}` → 报错。
  - 规范化按 `path` 中出现的顺序排列 `pathParams`。
- **`body`**：见 3.3.1。
- **`example`**：请求示例（任意 JSON，建议 `{ headers, query, body }` 结构），仅用于写入 markdown「请求示例」，不参与 YApi 字段。

#### 3.3.1 请求体（`request.body`）

| 字段 | 说明 |
| --- | --- |
| `contentType` | 取值：`application/json`、`application/x-www-form-urlencoded`、`multipart/form-data`、`text/plain`、`application/xml`；也接受简写 `json` / `form` / `multipart` / `text` / `xml`（自动补全）。省略时推断：含 `file` 字段 → `multipart/form-data`；否则含 `fields` → `application/json`；含 `jsonSchema` → `application/json`；`example` 为字符串 → `text/plain`；否则不推断 |
| `required` | 布尔值，默认 `false`（YApi 不使用该字段，写入 markdown） |
| `description` | 请求体说明 |
| `fields` | 字段数组（字段项定义见 3.5） |
| `jsonSchema` | 原始 JSON Schema 对象（与 `fields` 二选一，仅 `application/json`） |
| `example` | 请求体示例。JSON/表单为对象或数组；`text/plain`、`application/xml` 必须为字符串 |

各类型的约束：

| contentType | 允许的字段类型 | 嵌套 | 说明 |
| --- | --- | --- | --- |
| `application/json` | `string / integer / number / boolean / array / object / any` | 支持 `children`（object）与 `items`（array，可继续嵌套 `children`） | 未提供 `fields` 时需提供 `jsonSchema` 或 `example` |
| `application/x-www-form-urlencoded` | `string / integer / number / boolean / any` | 不支持嵌套 | 不允许 `file`、`jsonSchema` |
| `multipart/form-data` | `string / integer / number / boolean / file / any` | 不支持嵌套 | `file` 字段对应 `MultipartFile`（如 `multipartFile`） |
| `text/plain`、`application/xml` | 不允许 `fields` / `jsonSchema` | - | 用 `example` 字符串提供原文示例 |

> 文件上传示例（`multipart/form-data`）：
> ```json
> {
>   "contentType": "multipart/form-data",
>   "required": true,
>   "fields": [
>     { "name": "multipartFile", "type": "file", "required": true, "description": "上传文件", "example": "feedback.png" }
>   ]
> }
> ```

### 3.4 响应定义（`response`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `wrapper` | string | 响应包装，默认取 `defaults.responseWrapper`（默认 `"ps"`）：<br>`ps`：示例平台统一 `{ code, msg, data }`；<br>`none`：无包装，响应体即 `data`；<br>`custom`：自定义根结构，使用 `fields` 描述 |
| `isPage` | boolean | 仅 `wrapper=ps`：`true` 表示分页（`PageResult`），生成顶层 `count`（integer，总条数）字段 |
| `successCode` | integer | 仅 `wrapper=ps`：成功返回码，默认 `200`（范围 100~599） |
| `description` | string | 响应说明 |
| `data` | object \| array | `wrapper=ps` 时描述 `data` 字段；`wrapper=none` 时描述整个响应体。写成字段数组时等价于 `{ "type": "object", "children": [...] }`（简写） |
| `fields` | array | 仅 `wrapper=custom` 必填：完整响应根字段列表（如 `{ code, msg, data }`） |
| `example` | object \| array \| string | 完整响应示例（建议包含包装字段，如 `{ code, msg, data, count }`）；仅用于 YApi 示例/markdown，不参与 Schema |
| `errors` | array | 错误码列表：`{ code: number\|string, message: string, description?: string }`；`code + message` 完全相同才告警重复；示例平台业务失败通常 `code: 500`、`message` 各不相同 |
| `headers` | array | 响应头列表（字段项定义，`required` 统一按 `false`） |

行为与校验：

- `wrapper = "ps"` 时**禁止**使用 `fields`（用 `data`）；`wrapper = "none"` 时禁止 `isPage`、`successCode`、`fields`；`wrapper = "custom"` 时必须提供 `fields`，禁止 `data`、`isPage`、`successCode`。
- `wrapper = "ps"` 时无论是否提供 `data`，转换为 YApi 时都生成标准包装 Schema：
  - 有 `data`：`data` 递归转换；无 `data`：`data` 为任意（`{}`）。
  - `isPage: true` 时增加 `count` 并加入 `required`。
- 未提供 `response` 或 `response` 未提供 `data/fields/example` 时，只给出告警，不阻断校验。
- 字段树 `data`（`wrapper=none`）与 `fields`（`wrapper=custom`）不允许 `file` 类型。

### 3.5 字段定义（参数项 / 字段项 / Schema 节点）

字段项（`request.headers/query/pathParams`、`request.body.fields`、`response.headers/fields`、`data` 内 `children`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | **是** | 字段名（1~100 字符）。query 建议 `^[A-Za-z_][A-Za-z0-9_.\-\[\]]*$`；header 仅 `A-Za-z0-9_-`；form/json 字段允许中文但不建议；同层重名报错（header 不区分大小写） |
| `type` | 否 | 规范类型，默认 `string`；支持别名与 Java 类型（见 3.5.1） |
| `format` | 否 | 字符串格式提示：`date`、`date-time`、`int64`、`uuid` 等（`Date`/`LocalDateTime` 自动补 `date`/`date-time`；显式提供时优先） |
| `required` | 否 | 布尔值，默认 `false`；路径参数固定为 `true` |
| `description` | 否 | 字段说明（≤5000 字符） |
| `default` | 否 | 默认值，类型需与 `type` 兼容（`null` 允许） |
| `example` | 否 | 示例值，类型需与 `type` 兼容（`null` 允许）；`file` 字段为文件名字符串 |
| `enum` | 否 | 枚举值数组（1~200 项，元素为 string/number/boolean 且与 `type` 兼容，重复值告警） |
| `enumDescriptions` | 否 | 字符串数组（须与 `enum` 等长）或 `{ 枚举值: 说明 }` 对象；必须与 `enum` 或 `dictionary` 同时出现 |
| `dictionary` | 否 | 引用文档顶层 `dictionaries[].name`；与 `enum` 互斥；规范化时自动展开为 `enum` + `enumDescriptions`（`label：description`） |
| `children` | 否 | 仅 `type=object` 且仅 JSON Body / 响应 `data` / `fields` 中支持：子字段数组 |
| `items` | 条件 | `type=array` 时**必填**：可写基础类型字符串（如 `"string"`），或 Schema 节点对象 `{ type, description, children, items, enum, ... }`。`items` 为 `array`/`object` 时须用对象形式 |

Schema 节点（用于 `response.data`、`items`）与字段项相同，但没有 `name` 与 `required`；省略 `type` 时：有 `children` 视为 `object`，有 `items` 视为 `array`，空对象 `{}` 视为 `any`，否则 `string`。

#### 3.5.1 类型取值与 Java 别名

规范类型：`string`、`integer`、`number`、`boolean`、`array`、`object`、`file`（仅文件上传字段）、`any`。

为方便直接从 Java 代码抄写，以下别名自动映射（大小写不敏感）：

| 规范类型 | 接受的别名 / Java 类型 |
| --- | --- |
| `string` | `String`、`str`、`varchar`、`char`、`text`、`Date`、`LocalDate`（补 `format: "date"`）、`LocalDateTime`、`Date-Time`、`timestamp`（补 `format: "date-time"`） |
| `integer` | `Integer`、`int`、`Long`、`long`、`Short`、`Byte`、`BigInteger` |
| `number` | `Double`、`Float`、`BigDecimal`、`Decimal` |
| `boolean` | `Boolean`、`bool` |
| `array` | `List<T>`、`Array<T>`、`Set`、`Collection`、`T[]`（需配合 `items`） |
| `object` | `Map<K,V>`、`JSONObject`、`JSON`、`Object`、`DTO`、`Entity`、`VO`（需配合 `children` 描述字段） |
| `file` | `MultipartFile`、`File`、`Upload`、`Binary`（仅 `multipart/form-data`） |

#### 3.5.2 字典与枚举示例

```json
{
  "dictionaries": [
    {
      "name": "feedbackType",
      "description": "反馈信息类型",
      "items": [
        { "value": "1", "label": "功能建议", "description": "功能使用建议" },
        { "value": "2", "label": "数据纠错", "description": "示例数据有误" }
      ]
    }
  ],
  "interfaces": [
    {
      "title": "新增反馈信息",
      "method": "POST",
      "path": "/open/demoController/addFeedback",
      "request": {
        "body": {
          "contentType": "application/json",
          "fields": [
            { "name": "feedbackType", "type": "string", "required": true, "dictionary": "feedbackType", "description": "问题类型" }
          ]
        }
      }
    }
  ]
}
```

规范化后 `feedbackType` 字段得到 `enum: ["1","2"]`、`enumDescriptions: ["功能建议：功能使用建议","数据纠错：示例数据有误"]`。也可以直接写 `enum` + `enumDescriptions`（不使用字典）。

### 3.6 前端调用片段（`frontend`，可选）

需求背景：程少要求「接口文档里能看到前端怎么调用」。在接口级新增可选 `frontend` 对象，用于记录前端仓库（如 `mock-web`、`mock-app`）中的 **TS 接口服务函数** 与 **请求/响应类型定义** 片段，同步到 YApi 时渲染进接口的详细描述（`markdown`）。

```json
"frontend": {
  "repo": "mock-web",
  "serviceFile": "src/app/services/website-open/demo-controller-svr.service.ts",
  "serviceCode": "export function getDemoArea(demoCode: string): Promise<ApiResult<DemoInfo>> { ... }",
  "typesFile": "src/app/domains/website-open/demo.domain.ts",
  "typesCode": "export interface ApiResult<T> { code: number; msg: string; data: T; }",
  "notes": "前端通过 /apiservice 代理访问接口；参数走 query。"
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `repo` | string | 否 | 前端仓库名（如 `mock-web`、`mock-app`），去除首尾空白，1~100 字符 |
| `serviceFile` | string | 否 | 接口服务函数所在文件路径（如 `src/app/services/.../*.ts`），1~500 字符 |
| `serviceCode` | string | 条件 | TS 接口服务函数代码片段，1~20000 字符（与 `typesCode` 至少提供其一） |
| `typesFile` | string | 否 | 请求/响应类型定义文件路径，1~500 字符 |
| `typesCode` | string | 条件 | TS 请求/响应类型定义代码片段，1~20000 字符（与 `serviceCode` 至少提供其一） |
| `notes` | string | 否 | 前端调用说明/注意事项，1~5000 字符 |

规则：

- **至少填写 `serviceCode` 或 `typesCode` 之一**：可以只填 service（只记录接口服务函数）或只填 types（只记录请求/响应类型定义）；两者都填或只填其一时都合法；`{}`、只有 `repo`/`notes` 时报错「frontend 至少需要提供 serviceCode 或 typesCode 之一」。
- **类型与长度**：所有字段值必须是字符串（`null` 视为未填）；`serviceCode`/`typesCode` ≤ 20000 字符，`serviceFile`/`typesFile` ≤ 500 字符，`repo` ≤ 100 字符，`notes` ≤ 5000 字符；空字符串/纯空白内容报错。未知字段报错（沿用现有模式），`x-` 前缀扩展字段允许但不进入规范化结果。
- **代码规范化**：代码片段把 `CRLF`/`CR` 规范化为 `LF`，去除末尾空白/空行，**保留行首缩进**；文件路径/`repo`/`notes` 去除首尾空白。代码可包含反引号、中文、注释等任意字符。
- **告警**：只提供 `typesCode` 却写了 `serviceFile` 时告警「提供了 frontend.serviceFile 但未提供 frontend.serviceCode（仅类型片段）」；只提供 `serviceCode` 却写了 `typesFile` 时给出对应告警（不阻断）。
- **可选**：没有 `frontend` 或 `frontend: null` 时，规范化结果中 `frontend` 为 `null`，校验、转换、diff 行为与旧版一致。
- **编写来源**：直接从 `mock-web`/`mock-app` 中对应的 service 与 domain/types 文件摘取签名（可裁剪无关 import/方法），并脱敏内网地址、人名、token 等敏感信息。

**YApi 渲染效果**：`frontend` 片段渲染在接口 `markdown` 的「### 前端调用片段（TypeScript）」小节，位置在「请求示例」之后、「备注」之前（无「请求示例」/「备注」时按现有顺序自然衔接）。示例（来自 `examples/ps-api-doc.example.json` 的 `getDemoArea` 接口）：

````markdown
### 前端调用片段（TypeScript）

- 前端仓库：`mock-web`
- 接口服务文件：`src/app/services/website-open/demo-controller-svr.service.ts`
- 类型定义文件：`src/app/domains/website-open/demo.domain.ts`

接口服务函数（TypeScript）：

```ts
import { Injectable } from '@angular/core';
// ...（serviceCode 原文）
```

请求/响应类型定义（TypeScript）：

```ts
export interface ApiResult<T> {
  code: number;
  msg: string;
  data: T;
}
// ...（typesCode 原文）
```

说明：前端通过 /apiservice 代理访问 /open/demoController/getDemoArea；HttpParams 参数以 query 形式发送，与服务端 @RequestParam("demoCode") 对应。
````

- 只填 `serviceCode` 时只渲染「接口服务函数（TypeScript）」；只填 `typesCode` 时只渲染「请求/响应类型定义（TypeScript）」；`repo`/文件路径/`notes` 未提供时对应行省略。
- 代码块使用 `ts` 语言标记；若代码内容本身含连续反引号，围栏会自动加长（如 4 个反引号 ```` ``` ````），避免破坏 markdown 结构。
- **diff 识别**：仅修改/新增/移除 `frontend` 时，`changes` 报告 `前端 TS 片段变更` / `前端 TS 片段变更（新增）` / `前端 TS 片段变更（移除）`，不会与普通的 `详细描述 / 响应与示例文档（markdown）变更` 混淆；其他 markdown 内容变化仍报告通用 markdown 变更。重复同步同一文档时，提取出的前端小节相同，diff 为 `unchanged`（幂等）。
- **大小评估**：frontend 单接口上限约 2×20000 + 5000 + 路径/仓库（≈ 46KB 字符），远低于 YApi 1.12 的 JSON 请求体限制（`koa-body` `jsonLimit: '2mb'`，源码 `server/app.js`；`markdown` 为 MongoDB String，无单独长度校验，BSON 文档上限 16MB）。详见 README「限制与已知边界」。

---

## 4. 校验规则、限制与消息

校验器 `validateAndNormalizeDocs()` 输出：

```json
{
  "ok": true,
  "errors": [{ "path": "interfaces[0].title", "message": "接口标题 title 必填且必须是非空字符串" }],
  "warnings": [{ "path": "...", "message": "..." }],
  "errorsTruncated": false,
  "warningsTruncated": false,
  "normalized": { "docVersion": "1.0", "project": {}, "defaults": {}, "categories": [], "dictionaries": [], "interfaces": [] },
  "stats": { "interfaces": 6, "categories": 2, "dictionaries": 1, "fields": 40, "errors": 0, "warnings": 0 }
}
```

- 校验失败时 `normalized` 为 `null`，**不会**访问 YApi、**不会**写入待审核草稿、**不会**生成任何文件。
- `errors` / `warnings` 最多各返回 100 条（`errorsTruncated` / `warningsTruncated` 标记是否截断，`stats.errors` / `stats.warnings` 为总数）。
- 未知字段会被拒绝（`存在未知字段 "xxx"`）以防拼写错误；`x-` 前缀扩展字段除外。

**典型错误**（均为中文、带字段路径）：

- 输入形态：`文档不是合法 JSON`、`文档内容过大`、`无法识别文档结构`、`接口数组不能为空`、`不支持的文档格式版本`；
- 必填与格式：`title/method/path 必填`、`method 仅支持 ...`、`path 必须以 / 开头`、`path 不能包含查询串`、`path 仅允许 ...`、`路径参数 "{x}" 名称不合法`；
- 唯一性：`接口重复：POST /open/xxx`、`operationId 重复`、`分类名重复`、`字段名重复`；
- 字段：`type 为 array 时必须提供 items`、`只有 type 为 object 的字段才能提供 children`、`此处不支持类型 object`（query/form 等位置）、`default/example 与字段类型不匹配`、`enum 元素与字段类型不匹配`、`enumDescriptions 长度必须与 enum 一致`、`字典 "x" 未定义`、`不能同时提供 enum 与 dictionary`；
- 路径参数：`request.pathParams 定义了路径参数 "x"，但 path 中不存在 {x}`、`路径参数必须是必填`；
- 响应：`wrapper 仅支持 ps / none / custom`、`wrapper 为 custom 时必须提供 response.fields`、`wrapper 为 ps 时请使用 response.data`、`wrapper 为 none 时不要使用 isPage/successCode`；
- 前端片段：`frontend 必须是对象`、`frontend 至少需要提供 serviceCode 或 typesCode 之一`、`frontend.xxx 必须是字符串`、`frontend.serviceCode 长度不能超过 20000`、`frontend.serviceFile 长度不能超过 500`、`frontend.xxx 提供了字符串但内容为空`、`存在未知字段 "xxx"`；
- 限制：嵌套超过 10 层、单接口字段超过 2000、接口数超过 500、输入超过 2MB 等。

**典型告警**（不阻断）：

- 引用但未在 `categories` 声明的分类（自动补全）；
- `path` 中有 `{id}` 但 `pathParams` 未声明（自动补为 string 必填）；
- 未提供 `response`、`request.body` 为空对象、`request.body.fields` 缺失等；
- 请求头中手写了 `Content-Type`（提示 YApi 会自动处理）；
- `deprecated: true` 与显式 `status` 冲突（按废弃处理）；
- `frontend` 只写了 `typesCode` 却提供 `serviceFile`（或只写 `serviceCode` 却提供 `typesFile`）。

**上限**：输入大小 2MB、接口数 500、单层字段数 500、单接口字段总数 2000、嵌套深度 10、enum 200 项、字典 100 个、错误码 100 项、标签 20 个；每个接口 `frontend.serviceCode` / `typesCode` ≤ 20000 字符、`serviceFile` / `typesFile` ≤ 500 字符、`repo` ≤ 100 字符、`notes` ≤ 5000 字符。

---

## 5. 转换为 YApi 格式的映射

转换逻辑位于 `src/convert.mjs` 的 `buildYApiPayload()`，产物是 YApi 1.12 `/api/interface/save` 的请求字段（字段已按 YApi 源码逐项核实，见 README「YApi 1.12 契约核实」）。

### 5.1 字段映射表

| 示例平台文档 | YApi 字段 | 说明 |
| --- | --- | --- |
| `title` | `title` | 必填 |
| `method` | `method` | 大写；YApi `add/up` 要求 |
| `path` | `path` | 规范化后路径；若 diff 命中的已有接口在 YApi 中是 `:id` 写法，更新时沿用原 path（避免 save 按精确 path 误判为新增） |
| `category` | `catid` | 见 5.2 |
| `summary` | （纳入 `markdown` 开头） | YApi 无独立 summary 字段：`summary` 非空且未被 `description` 包含时，在 markdown 最开头写入 `**摘要：** <summary>`（多行折叠为空格）；`description` 已包含该摘要时不重复添加，避免信息丢失与重复 |
| `description` | `markdown` 开头 | 位于摘要行之后（若存在） |
| `description` + `notes` + 自动生成章节 | `markdown` | YApi **编辑页「备注」**绑定的 Markdown 全文；自动生成：基本信息、请求头/路径参数/Query/请求体字段表、响应说明与 data 字段表、响应示例、错误码、请求示例、前端 TS 片段、备注 |
| 最终 `markdown` | `desc` | **`desc` = 最终 `markdown` 的 HTML 渲染**（`src/markdown-html.mjs` 安全转义，等价 YApi 编辑器 `editor.getHtml()`），供 YApi **预览页「备注」**用 `dangerouslySetInnerHTML` 渲染；与 `markdown` 表达同一份备注内容，预览与编辑一致 |
| `status` | `status` | `released` → `done`；其余 → `undone` |
| `tags` | `tag` | 字符串数组 |
| `request.headers` | `req_headers[]` | `{ name, value, example, desc, required: "1"\|"0" }`；`value`/`example` 来自字段 example/default；`desc` 自动附加类型、默认值、枚举说明 |
| `request.query` | `req_query[]` | 同上；YApi 无类型列，类型/默认值/枚举写入 `desc` |
| `request.pathParams` | `req_params[]` | `{ name, example, desc }`（至少包含 path 中全部 `{x}`） |
| `request.body`（JSON） | `req_body_type: "json"`、`req_body_is_json_schema: true`、`req_body_other: <JSON Schema 字符串>` | `fields` 转 JSON Schema；或直接使用 `jsonSchema` |
| `request.body`（form / multipart） | `req_body_type: "form"`、`req_body_is_json_schema: false`、`req_body_form[]` | 每项 `{ name, type: "text"\|"file", example, desc, required: "1"\|"0" }`；Content-Type 由 YApi `handleHeaders` 自动补 |
| `request.body`（text / xml） | `req_body_type: "text"`（text/plain）或 `"raw"`（application/xml）、`req_body_other: <原文>` | `req_body_is_json_schema: false` |
| 未提供 `request.body` | 不发送 `req_body_*` | YApi 更新时未传字段保留旧值（见限制） |
| `response`（ps） | `res_body_type: "json"`、`res_body_is_json_schema: true`、`res_body: <包装 Schema>` | `{ code, msg, data, [count] }`，`required: ["code","msg","data", ("count")]` |
| `response`（custom） | 同上 | `fields` 转 object Schema |
| `response`（none） | 有 `data`：JSON Schema；只有示例：`res_body` 为示例文本，`res_body_is_json_schema: false` | 字符串示例 → `res_body_type: "text"`；对象/数组示例 → `"json"` |
| `response.example`、`errors`、`headers` | markdown（响应示例、错误码表、响应头表） | YApi 无独立错误码字段，写入 markdown |
| `frontend` | markdown「### 前端调用片段（TypeScript）」小节（请求示例之后、备注之前） | 渲染仓库/文件信息、`serviceCode` 与 `typesCode` 两个 `ts` 代码块、`notes`；无 frontend 不渲染；diff 单独报告「前端 TS 片段变更」 |
| `author`、`operationId`、状态中文名 | markdown「基本信息」 | 不写入 YApi 独立字段 |
| `mergeMode` | `dataSync` | 见 5.3 |
| `note`（来自请求参数） | `message` | `xhai-yapi-mcp 同步：<note>`，作为 YApi 更新日志说明 |

> **`req_body_is_json_schema` / `res_body_is_json_schema` 的写法（按 YApi 1.12.0 契约，mock 已覆盖）**：这两个字段在 YApi `schemaMap` 中声明为 string（ajv `coerceTypes: true`），最终由 Mongoose 落库为 Boolean。转换器发送布尔 `true` / `false`：`true` 经 ajv 变为 `"true"` 后由 Mongoose 正确落库为 `true`；`false` 经 ajv 变为 `"false"` 后由 Mongoose 正确落库为 `false`。**不能传空字符串 `""`**——YApi 1.12.0 会因 Boolean 转换异常返回 `errcode 40011 / errmsg "服务器出错..."`（v0.1.1 已修复并通过 mock 验证）。

> **备注一致性（`desc` 与 `markdown`，v0.2.1 修复）**：YApi 1.12.0 源码中，预览页（`client/containers/Project/Interface/InterfaceList/View.js`）的「备注」用 `dangerouslySetInnerHTML` 渲染 `desc`（HTML），编辑页（`InterfaceEditForm.js`）的「备注」绑定 `markdown || desc`，保存时写 `desc = editor.getHtml()`、`markdown = editor.getMarkdown()`。旧版把 `desc` 设为纯文本 `summary`、`markdown` 设为完整 Markdown，导致预览只显示 summary、编辑却显示完整 Markdown（两者不一致）。现约定：**`markdown` 是完整的备注 Markdown；`desc` 是同一份 `markdown` 渲染出的 HTML**（包含摘要、基本信息、参数/响应表格、代码块、前端 TS 片段等所有章节）。HTML 渲染规则：
>
> - 支持标题 h1-h6、段落/换行（段落内 `\n` → `<br>`）、加粗（`**x**`/`__x__`）、斜体（`*x*`/`_x_`，不误伤 `snake_case`）、删除线（`~~x~~`）、行内代码（`` `x` ``/```` ``x`` ````；内部 HTML 转义）、链接（`[text](url)`，仅允许安全地址，拒绝 `javascript:`/`vbscript:`/`data:`/`file:`，属性值转义）、引用（`>`）、有序/无序列表（含缩进嵌套）、围栏代码块（```` ```ts ````/`~~~` 等 → `<pre><code class="language-ts">`，保留换行并转义）、GFM 表格（含 `\|` 转义与 `:---`/`:---:`/`---:` 对齐 → `<table><thead>...<tbody>...`）、水平线（`---`/`***`/`___`）。
> - 所有文本、表格单元格、代码块、链接属性中的 `& < > " '` 均做 HTML 转义；原始 HTML 标签不透传执行（仅把 markdown 表格单元格中由本工具生成的显式字面 `<br>` 还原为换行）。
> - 体积：`desc` 约为 `markdown` 的 1.1~1.6 倍（示例接口 markdown 3064 字符 → desc 4540 字符；接近上限的 frontend 片段 markdown 45362 字符 → desc 68867 字符，整个 `/api/interface/save` payload 约 160KB，远低于 YApi 2MB JSON 请求体上限）。

> **diff 与历史接口修复（v0.2.1）**：`desc` 是派生字段，diff 以 `markdown` 为准——旧接口的 `desc` 若与其旧 `markdown` 的 HTML 渲染一致，仅 `markdown` 变化时只报告 markdown/前端片段变更，不额外误报 desc；若旧接口 `desc` 与其旧 `markdown` 渲染结果不一致（如旧版把 `desc` 写成纯文本 summary），则 `changes` 报告 `备注 HTML（desc）修正（与 markdown 不一致）` 并触发 `update`，apply 时同时写入修正后的 HTML `desc` 与 `markdown`，再次 preview 即为 `unchanged`。**已由旧版本同步过的接口重新 `preview → apply` 一次即可完成修复**（若旧 markdown 缺少摘要行，还会同时报告 `详细描述 / 响应与示例文档（markdown）变更`）。

### 5.2 分类处理（分类不存在时）

同步（apply）时按以下顺序确定 `catid`：

1. 调用 `GET /api/interface/getCatMenu?project_id=<id>` 取当前项目全部分类；
2. 收集文档接口实际使用到的分类名（去重，保持出现顺序）；
3. 分类名在 YApi 中已存在（精确匹配）→ 复用其 `_id`，不重复创建；
4. 不存在 → 调用 `POST /api/interface/add_cat` 创建（`name` 为分类名，`desc` 取文档 `categories` 中对应 `description`，缺省为空字符串），记录到 `applyResult.createdCategories`；
5. 若接口未写 `category`，使用 `defaults.category`（默认 `"默认分类"`）；该分类不存在时同样自动创建。项目原本没有任何分类时，效果与 YApi `import_data` 自动建立“默认分类”一致；
6. 分类创建失败：中止本次 apply，不写入任何接口，待审核草稿保持 `pending` 并记录 `lastApplyError`。

> 文档说明：分类名区分大小写、按精确字符串匹配；YApi 的 `add_cat` 本身不做重名校验，重名复用由本工具在客户端完成。不要手工在 YApi 建同名不同空格的分类。

### 5.3 merge 语义（`YAPI_MERGE_MODE`）

YApi `/api/interface/save` 按 `project_id + path + method` 精确查找已有接口：存在则更新、不存在则新增，**任何分支都不会删除接口**。`dataSync` 控制更新行为：

| 取值 | 文档说明 | 实际行为（已核实 YApi 1.12 源码） | 本项目用法 |
| --- | --- | --- | --- |
| `normal` | 普通模式 | `import_data` 内部走 `/api/interface/add`，已存在则返回 40022 跳过，不更新 | 不用于 apply |
| `good`（默认） | 智能合并 | `save` → `up`，响应体为 JSON Schema 时把 `res_body` 替换为 `mergeJsonSchema(旧, 新)`：同名 object `properties` 递归合并、同名 array `items` 递归合并；新 schema 中不存在的旧 property 不保留；旧 schema 有而新 schema 未覆盖的顶层属性（如旧 `description`/`required`）保留 | 默认 `YAPI_MERGE_MODE=good` |
| `merge` | 完全覆盖 | `save` → `up`，文档提供的字段全部覆盖旧值 | `YAPI_MERGE_MODE=merge` 可选 |

**不删除保证**：

- 同步只对本次文档中出现的接口调用 `/api/interface/save`（以及为缺失分类调用 `add_cat`）；
- 从不调用任何删除/清空接口（`/api/interface/del`、`/api/interface/upIndex` 等）；
- 未出现在本次文档中的已有接口（包括人工在 YApi 维护的接口）、其他分类保持原样；
- 重复同步幂等：
  - 相同文档再次 preview：diff 全部为 `unchanged`（`good` 模式按 `mergeJsonSchema(旧, 新) == 旧` 判断是否变化；`desc` 按是否等于旧 `markdown` 的 HTML 渲染判断一致性，不因派生变化误报）；
  - 对 `unchanged` 接口 apply 时直接跳过，不发送写请求；
  - 已 `applied` 的待审核草稿再次 apply 直接返回已有结果，不重复写；
  - 上次部分失败后重试：已成功的接口由 `save` 幂等覆盖，旧的失败项重试；
  - 旧版已同步接口（`desc` 为纯文本 summary）重新 preview 会识别为 update（含 `备注 HTML（desc）修正（与 markdown 不一致）`），apply 后 `desc` 修正为 HTML、`markdown` 纳入摘要行，再次 preview 为 `unchanged`。

**已知边界**（详细见 README「限制」）：

- 文档删除某个请求体时（旧文档有 JSON body，新文档不写 `body`），转换器不发送 `req_body_*`，YApi 会保留旧请求体字段——不会被清空；
- `merge=good` 对响应 Schema 的合并是 YApi 自身算法，不保留新 schema 中已删除的旧字段（与字面“智能合并”略有差异），若需完全确定请用 `merge`；
- 修改接口的 `path`/`method` 会新建一条接口而不是重命名旧接口（匹配按 path+method）；
- `frontend` 片段渲染在 `markdown` 中（YApi 没有独立的前端代码字段），YApi 页面显示 markdown 时即可看到；离开 xhai-yapi-mcp 单独在 YApi 页面修改了前端小节导致格式变化时，下次 preview 可能将 `markdown` 识别为变更（仍属于同一 `update`）；
- 若在 YApi 页面手工编辑并保存备注，YApi 会用其富文本编辑器重新生成 `desc`/`markdown`，格式可能与 `xhai-yapi-mcp` 的渲染不完全一致；下次 preview 会按文档重新同步并修正 `desc`/`markdown`（diff 以 markdown 为准，desc 不一致时报告 `备注 HTML（desc）修正（与 markdown 不一致）`）。

### 5.4 Swagger 2.0 导出（备用）

`src/convert.mjs` 的 `toSwagger2(normalizedDoc)` 可把规范化文档导出为 Swagger 2.0 JSON（顶层 `swagger: "2.0"`、`tags` 来自分类、`paths` 按接口生成 parameters/responses，不设置 `basePath`），配合 `YapiClient.importData({ type: "swagger", json, merge })` 可走 `/api/open/import_data`。默认 apply **不使用**该路径（原因见 README 的 YApi 契约核实），保留用于手动导入或部署后对比验证。Swagger 2.0 导出不包含 `frontend` 片段、错误码表等非 OpenAPI 结构内容（需要完整内容请使用默认 `save` 路径）。

---

## 6. 编写规则与建议流程

1. **一个文件一个业务模块**：如 `demo.json` 对应 `DemoController`，`demo-area.json` 对应 `DemoAreaController`；文件名任意，JSON 后缀。
2. **从 Controller 提取信息**：
   - 类注解 `@RequestMapping` + 方法注解得到路径；注意 `/open/`、`/access/`、`/outerAccess/` 前缀及 `PathConstant` 常量；
   - `@RequestParam` → `request.query`（POST 也适用）或表单 `body.fields`；
   - `@RequestBody` → `request.body`（`contentType: "application/json"`），`JSONObject` 逐字段确认 `get("xxx")` 的必填性；
   - `@PathVariable` → `path` 中的 `{name}` + `request.pathParams`；
   - `MultipartFile` → `multipart/form-data` 的 `file` 字段（字段名即 `@RequestParam` 名）；
   - 方法内 `getHeader("XXX")` / `HeaderUtils.getHeaderByKey("XXX")` → `request.headers`（标必填）；
   - 返回 `new SuccessResult(...)` / `new FailResult(...)` / `new PageResult(count, list)` → `response.example`、`response.errors`、`response.isPage`。
3. **响应字段**：能从实体/DTO 确认的写 `response.data`（对象用 `children`，列表用 `type: "array"` + `items`，分页 `isPage: true`）；不确定的至少写 `response.example`，并在 `notes` 中注明“字段以实际返回为准”。
4. **错误信息**：把 Controller 中显式返回的 `FailResult("...")`、`BizException("...")`、`AssertUtils.ThrowArgNullException(..., "...")` 文案写入 `response.errors[].message`，便于前端/测试按 message 匹配。
5. **脱敏**：文档中**禁止**出现真实 token、密码、手机号、身份证号、真实用户姓名/住址；示例用 `"demo-xxx"`、`"张**"`、`"示例园区"`。
6. **状态与标签**：已上线接口用 `status: "released"`（可省略，若 `defaults.status` 已设）；新增开发中接口用 `developing`；下线接口用 `deprecated: true`；`tags` 不要超过 3~5 个，保持与 YApi 项目标签体系一致。
7. **校验优先**：写完先运行
   ```bash
   node bin/cli.mjs validate docs/api/demo.json --json
   ```
   或 MCP `yapi_validate_docs`，修正所有 `errors`（`warnings` 按需处理）。
8. **先 preview 再 apply**：
   ```bash
   node bin/cli.mjs preview docs/api/demo.json --requested-by demo-user --json
   node bin/cli.mjs apply-pending <pendingId> --confirm --json
   ```
   - 程少（owner）提交的变更按流程必须由人工/程少确认（`--confirm`）后再 apply；
   - 保留 YApi 中人工维护、未出现在本次文档中的接口——同步不会删除它们；
   - 修改已有接口时建议先看 preview 返回的 `changes` 摘要，确认只改动了预期字段。
9. **前端调用片段（可选）**：从 `mock-web` / `mock-app` 的 service 文件与 types/domain 文件摘取该接口对应的 TS 调用代码与请求/响应类型，写入 `frontend.serviceCode` / `frontend.typesCode`（可只写其一），并填写 `repo`、`serviceFile`、`typesFile`、`notes`；改前端调用方式时只需更新 `frontend` 后重新 `preview`，diff 会单独提示「前端 TS 片段变更」；代码含敏感信息（内网地址、真实 token、人名）时先脱敏。
10. **摘要（summary）与备注**：`summary` 是简短摘要（≤200 字符），会写入 YApi 备注 markdown 开头的 `**摘要：** ...` 行（`description` 已包含时不重复）；YApi 的 `desc`（预览页 HTML）与 `markdown`（编辑页 Markdown）由工具自动生成并保持一致，无需手写 HTML；修改摘要/详细描述后重新 `preview` 即可（旧版本同步过、`desc` 为纯文本的接口，重新 `preview → apply` 一次即自动修正为 HTML）。

---

## 7. 最小示例

```json
{
  "docVersion": "1.0",
  "project": { "name": "示例项目（Mock）", "module": "mock-api-service" },
  "interfaces": [
    {
      "title": "获取示例区域基础信息",
      "method": "POST",
      "path": "/open/demoController/getDemoArea",
      "summary": "根据示例区域编码获取示例区域基础信息",
      "request": {
        "query": [
          { "name": "demoCode", "type": "string", "required": true, "description": "示例区域编码", "example": "demo-001" }
        ]
      },
      "response": {
        "example": { "code": 200, "msg": "请求成功", "data": { "demoCode": "demo-001", "demoName": "示例园区" } }
      }
    }
  ]
}
```

该最小示例的完整效果等价于 `examples/ps-api-doc.minimal.json`：省略的字段会被规范化补为默认值——`status: developing`、`category: 默认分类`、`response.wrapper: ps`、`response.successCode: 200`、`author: ""`、`tags: []`、`defaults.responseWrapper: ps` 等。

更完整的 mock 接口样例见 [`examples/ps-api-doc.example.json`](../examples/ps-api-doc.example.json)，覆盖：Query 参数、请求头鉴权（`X_SERVICE_TOKEN`）、JSON Body（字典枚举）、multipart 文件上传、分页 `PageResult`（`count`）、错误码、标签与分类、Markdown 描述与示例，以及第一个接口 `getDemoArea` 的 `frontend` 片段（`mock-web` 的 TS 服务函数 + `ApiResult<T>`/`DemoInfo` 类型定义，见 3.6）。最小样例 [`examples/ps-api-doc.minimal.json`](../examples/ps-api-doc.minimal.json) 不含 `frontend`，用于说明该字段完全可选、旧文档无需改动。
