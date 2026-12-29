// 零依赖 mock YApi 1.12.x HTTP 服务：模拟登录 Cookie、项目 token、分类/接口查询、add_cat、interface/save（含 merge 行为）与错误分支。
// 行为按 YApi v1.12.0 源码（server/controllers/base.js、interface.js、open.js、common/HandleImportData.js）核实后简化实现。
import http from "node:http";
import crypto from "node:crypto";

export const MOCK_EMAIL = "yapi-admin@example.test";
export const MOCK_PASSWORD = "MockPass_9f3a!";
export const MOCK_TOKEN = "mock-project-token-7c1d9e0a";
export const MOCK_TOKEN_OTHER = "mock-other-project-token-0000";
export const SENSITIVE_MARKERS = [
  MOCK_TOKEN,
  MOCK_PASSWORD,
  MOCK_TOKEN_OTHER,
];

const OPEN_ROUTES = new Set([
  "/api/interface/add",
  "/api/interface/save",
  "/api/interface/up",
  "/api/interface/get",
  "/api/interface/list",
  "/api/interface/list_menu",
  "/api/interface/add_cat",
  "/api/interface/getCatMenu",
  "/api/interface/list_cat",
  "/api/project/get",
  "/api/project/up",
  "/api/open/import_data",
]);

const PATH_RE = /^\/[a-zA-Z0-9\-/_:!\.\{\}\=]*$/;

const ALLOWED_SAVE_FIELDS = [
  "project_id",
  "catid",
  "title",
  "path",
  "method",
  "status",
  "desc",
  "markdown",
  "req_headers",
  "req_query",
  "req_params",
  "req_body_type",
  "req_body_form",
  "req_body_other",
  "req_body_is_json_schema",
  "res_body_type",
  "res_body",
  "res_body_is_json_schema",
  "tag",
  "message",
  "switch_notice",
  "custom_field_value",
  "api_opened",
];

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isPlainObjectStrict(obj) {
  return obj ? typeof obj === "object" && Object.getPrototypeOf(obj) === Object.prototype : false;
}

// 与 YApi common/mergeJsonSchema.js 同逻辑
function handleProperties(sourceProperties, mergeProperties) {
  if (!isPlainObjectStrict(mergeProperties)) return mergeProperties;
  if (!isPlainObjectStrict(sourceProperties)) return mergeProperties;
  for (const key of Object.keys(mergeProperties)) {
    mergeProperties[key] = handleSchema(sourceProperties[key], mergeProperties[key]);
  }
  return mergeProperties;
}

function handleSchema(source, merge) {
  if (!isPlainObjectStrict(source)) return merge;
  if (!isPlainObjectStrict(merge)) return merge;
  const result = {};
  Object.assign(result, source, merge);
  if (merge.type === "object") {
    result.properties = handleProperties(source.properties, merge.properties);
  } else if (merge.type === "array") {
    result.items = handleSchema(source.items, merge.items);
  }
  return result;
}

function mergeJsonSchema(sourceJsonSchema, mergeSchema) {
  return handleSchema(sourceJsonSchema, mergeSchema);
}

function normalizeYapiBool(value) {
  // YApi schemaMap 将 req_body_is_json_schema / res_body_is_json_schema 声明为 string，
  // ajv coerceTypes 后经 Mongoose Boolean 落库；空字符串 / false / "false" 为 false。
  if (value === true || value === 1) return true;
  if (typeof value === "string") return value === "true" || value === "1";
  return false;
}

function newIdGenerator(start) {
  let value = start;
  return () => {
    value += 1;
    return value;
  };
}

export async function createMockYapiServer({ users, projects } = {}) {
  const nextCatId = newIdGenerator(100);
  const nextInterfaceId = newIdGenerator(1000);
  const loginSessions = new Map();
  const requests = [];
  let failNextSave = null;
  let failNextAddCat = null;
  let forceHttpError = null;
  let delayMs = 0;

  const state = {
    users: users || [
      {
        uid: 1,
        email: MOCK_EMAIL,
        password: MOCK_PASSWORD,
        username: "程少",
        role: "admin",
      },
    ],
    tokens: new Map([
      [MOCK_TOKEN, 1],
      [MOCK_TOKEN_OTHER, 2],
    ]),
    projects: new Map(),
    categories: new Map(),
    interfaces: new Map(),
  };

  const defaultProjects =
    projects || [
      {
        _id: 1,
        name: "示例项目（Mock）",
        basepath: "",
        desc: "示例项目（Mock） 示例平台接口",
        project_type: "public",
        group_id: 1,
        uid: 1,
        tag: [],
      },
      {
        _id: 2,
        name: "其他项目",
        basepath: "",
        desc: "用于 token 交叉测试",
        project_type: "public",
        group_id: 1,
        uid: 1,
        tag: [],
      },
    ];
  for (const project of defaultProjects) {
    state.projects.set(Number(project._id), {
      ...project,
      add_time: 1760000000000,
      up_time: 1760000000000,
      env: [],
    });
  }

  function categoriesOf(projectId) {
    return [...state.categories.values()]
      .filter((cat) => cat.project_id === Number(projectId))
      .sort((a, b) => a.index - b.index);
  }

  function interfacesOf(projectId) {
    return [...state.interfaces.values()].filter((i) => i.project_id === Number(projectId));
  }

  function interfaceSummary(item) {
    return {
      _id: item._id,
      title: item.title,
      uid: item.uid,
      path: item.path,
      method: item.method,
      project_id: item.project_id,
      catid: item.catid,
      edit_uid: item.edit_uid || 0,
      status: item.status,
      add_time: item.add_time,
      up_time: item.up_time,
      index: item.index || 0,
      tag: item.tag || [],
    };
  }

  function seedCategory(projectId, name, desc = "") {
    const _id = nextCatId();
    const cat = {
      _id,
      name,
      project_id: Number(projectId),
      desc,
      uid: 1,
      add_time: Date.now(),
      up_time: Date.now(),
      index: categoriesOf(projectId).length,
    };
    state.categories.set(_id, cat);
    return cat;
  }

  function seedInterface(projectId, catid, fields = {}) {
    const _id = nextInterfaceId();
    const now = Date.now();
    const method = String(fields.method || "GET").toUpperCase();
    const path = fields.path || "/seed";
    const doc = {
      _id,
      title: fields.title || `示例接口 ${_id}`,
      uid: fields.uid ?? 1,
      path,
      method,
      project_id: Number(projectId),
      catid: Number(catid),
      edit_uid: 0,
      status: fields.status || "undone",
      desc: fields.desc || "",
      markdown: fields.markdown || "",
      add_time: now,
      up_time: now,
      type: /[{}:]/.test(path) ? "var" : "static",
      query_path: { path, params: [] },
      req_headers: fields.req_headers || [],
      req_query: fields.req_query || [],
      req_params: fields.req_params || [],
      req_body_type: fields.req_body_type,
      req_body_form: fields.req_body_form || [],
      req_body_other: fields.req_body_other || "",
      req_body_is_json_schema: normalizeYapiBool(fields.req_body_is_json_schema),
      res_body_type: fields.res_body_type || "json",
      res_body: fields.res_body || "",
      res_body_is_json_schema: normalizeYapiBool(fields.res_body_is_json_schema),
      tag: fields.tag || [],
      api_opened: false,
      index: fields.index || 0,
    };
    state.interfaces.set(_id, doc);
    return doc;
  }

  function applyHandleHeaders(doc) {
    // 复刻 YApi server/controllers/interface.js#handleHeaders
    if (doc.req_body_type === "form") {
      if (!Array.isArray(doc.req_body_form)) {
        throw new Error("handleHeaders: req_body_form is not iterable");
      }
      const isfile = doc.req_body_form.some((item) => item && item.type === "file");
      if (!Array.isArray(doc.req_headers)) {
        throw new Error("handleHeaders: req_headers is not iterable");
      }
      let found = false;
      for (const item of doc.req_headers) {
        if (item && item.name === "Content-Type") {
          item.value = isfile ? "multipart/form-data" : "application/x-www-form-urlencoded";
          found = true;
        }
      }
      if (!found) {
        doc.req_headers.unshift({
          name: "Content-Type",
          value: isfile ? "multipart/form-data" : "application/x-www-form-urlencoded",
        });
      }
    } else if (doc.req_body_type === "json") {
      let found = false;
      for (const item of doc.req_headers || []) {
        if (item && item.name === "Content-Type") {
          item.value = "application/json";
          found = true;
        }
      }
      if (!found) {
        if (!Array.isArray(doc.req_headers)) doc.req_headers = [];
        doc.req_headers.unshift({ name: "Content-Type", value: "application/json" });
      }
    }
  }

  function parseCookies(header) {
    const out = {};
    for (const part of String(header || "").split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
    return out;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function sendJson(res, status, payload, extraHeaders = {}) {
    const text = JSON.stringify(payload);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(text),
      ...extraHeaders,
    });
    res.end(text);
  }

  function ok(res, data = null, errmsg = "成功！") {
    return sendJson(res, 200, { errcode: 0, errmsg, data });
  }

  function fail(res, errcode, errmsg, httpStatus = 200) {
    return sendJson(res, httpStatus, { errcode, errmsg, data: null });
  }

  function resolveAuth(req, routePath, query, body) {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies._yapi_token && cookies._yapi_uid) {
      const uid = Number(cookies._yapi_uid);
      const sessionUid = loginSessions.get(cookies._yapi_token);
      if (sessionUid && sessionUid === uid) {
        const user = state.users.find((u) => u.uid === uid);
        if (user) {
          return { authed: true, mode: "cookie", uid, user, tokenProjectId: null };
        }
      }
    }
    const token = query.token ?? (body && body.token);
    if (token && typeof token === "string" && OPEN_ROUTES.has(routePath)) {
      const projectId = state.tokens.get(token);
      if (projectId) {
        return {
          authed: true,
          mode: "token",
          uid: 999999,
          user: { username: "system", role: "member", uid: 999999 },
          tokenProjectId: Number(projectId),
        };
      }
    }
    return { authed: false, mode: "none" };
  }

  function parseRequestBody(req, text) {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!text) return {};
    if (contentType.includes("application/json")) {
      try {
        return JSON.parse(text);
      } catch {
        return { __parseError: true };
      }
    }
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const params = new URLSearchParams(text);
      const out = {};
      for (const [k, v] of params.entries()) out[k] = v;
      return out;
    }
    return { __raw: text };
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    const routePath = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    const method = String(req.method || "GET").toUpperCase();
    const text = await readBody(req);
    const body = parseRequestBody(req, text);

    const record = {
      method,
      path: routePath,
      query,
      body,
      rawBody: text,
      headers: { ...req.headers },
      cookies: parseCookies(req.headers.cookie),
    };
    requests.push(record);
    record.auth = resolveAuth(req, routePath, query, body);

    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    if (forceHttpError) {
      const { status, body: errBody } = forceHttpError;
      forceHttpError = null;
      return sendJson(res, status, errBody || { errcode: 500, errmsg: "forced error" });
    }
    if (body && body.__parseError) {
      return fail(res, 400, "请求体不是合法 JSON", 400);
    }

    // ---- 公开路由 ----
    if (routePath === "/api/user/status" && method === "GET") {
      if (record.auth.authed) {
        return ok(res, {
          username: record.auth.user.username,
          role: record.auth.user.role,
          uid: record.auth.user.uid,
        });
      }
      return ok(res, {});
    }

    if (routePath === "/api/user/login" && method === "POST") {
      const email = String(body.email || "").trim();
      const password = String(body.password || "");
      if (!email) return fail(res, 400, "email不能为空");
      if (!password) return fail(res, 400, "密码不能为空");
      const user = state.users.find((u) => u.email === email);
      if (!user) return fail(res, 404, "该用户不存在");
      if (user.password !== password) return fail(res, 405, "密码错误");
      const sessionToken = crypto.randomBytes(16).toString("hex");
      loginSessions.set(sessionToken, user.uid);
      return sendJson(
        res,
        200,
        {
          errcode: 0,
          errmsg: "logout success...",
          data: {
            username: user.username,
            role: user.role,
            uid: user.uid,
            email: user.email,
            type: "site",
          },
        },
        {
          "Set-Cookie": [
            `_yapi_token=${sessionToken}; Path=/; HttpOnly`,
            `_yapi_uid=${user.uid}; Path=/`,
          ],
        },
      );
    }

    // ---- 需要认证的路由 ----
    const authRequired = [
      "/api/project/get",
      "/api/interface/getCatMenu",
      "/api/interface/list_menu",
      "/api/interface/list",
      "/api/interface/get",
      "/api/interface/add_cat",
      "/api/interface/save",
      "/api/interface/add",
      "/api/interface/up",
      "/api/open/import_data",
    ];
    if (!authRequired.includes(routePath)) {
      return sendJson(res, 404, { errcode: 404, errmsg: `mock: 未实现路由 ${method} ${routePath}` });
    }
    if (!record.auth.authed) {
      return fail(res, 40011, "请登录...");
    }
    const tokenProjectId = record.auth.tokenProjectId;

    if (routePath === "/api/project/get" && method === "GET") {
      let pid = Number(query.id || query.project_id);
      if (tokenProjectId) pid = tokenProjectId;
      const project = state.projects.get(pid);
      if (!project) return fail(res, 400, "不存在的项目");
      return ok(res, {
        ...project,
        cat: categoriesOf(pid),
        role: record.auth.mode === "cookie" ? "admin" : "member",
      });
    }

    if (routePath === "/api/interface/getCatMenu" && method === "GET") {
      let pid = tokenProjectId || Number(query.project_id);
      if (!pid || Number.isNaN(pid)) return fail(res, 400, "项目id不能为空");
      return ok(res, categoriesOf(pid));
    }

    if (routePath === "/api/interface/list_menu" && method === "GET") {
      let pid = tokenProjectId || Number(query.project_id);
      if (!pid) return fail(res, 400, "项目id不能为空");
      const project = state.projects.get(pid);
      if (!project) return fail(res, 406, "不存在的项目");
      const cats = categoriesOf(pid).map((cat) => ({
        ...cat,
        list: interfacesOf(pid)
          .filter((item) => item.catid === cat._id)
          .sort((a, b) => (a.index || 0) - (b.index || 0))
          .map(interfaceSummary),
      }));
      return ok(res, cats);
    }

    if (routePath === "/api/interface/list" && method === "GET") {
      let pid = tokenProjectId || Number(query.project_id);
      if (!pid) return fail(res, 400, "项目id不能为空");
      const project = state.projects.get(pid);
      if (!project) return fail(res, 407, "不存在的项目");
      let list = interfacesOf(pid).map(interfaceSummary);
      if (query.status) list = list.filter((item) => item.status === query.status);
      const count = list.length;
      const limit = query.limit === "all" ? "all" : Number(query.limit || 10);
      if (limit !== "all") {
        const page = Number(query.page || 1);
        list = list.slice((page - 1) * limit, page * limit);
      }
      return ok(res, { count, total: limit === "all" ? 1 : Math.ceil(count / limit), list });
    }

    if (routePath === "/api/interface/get" && method === "GET") {
      const id = Number(query.id);
      if (!id) return fail(res, 400, "接口id不能为空");
      const doc = state.interfaces.get(id);
      if (!doc) return fail(res, 490, "不存在的");
      if (tokenProjectId && Number(doc.project_id) !== tokenProjectId) {
        return fail(res, 400, "token有误");
      }
      return ok(res, { ...doc, __v: 0, username: record.auth.user.username });
    }

    if (routePath === "/api/interface/add_cat" && method === "POST") {
      if (failNextAddCat) {
        const f = failNextAddCat;
        failNextAddCat = null;
        return fail(res, f.errcode, f.errmsg);
      }
      const pid = tokenProjectId || Number(body.project_id);
      if (!pid) return fail(res, 400, "项目id不能为空");
      if (!state.projects.has(pid)) return fail(res, 400, "不存在的项目");
      const name = String(body.name || "").trim();
      if (!name) return fail(res, 400, "名称不能为空");
      const cat = seedCategory(pid, name, String(body.desc || ""));
      return ok(res, cat);
    }

    if (routePath === "/api/interface/save" && method === "POST") {
      if (failNextSave) {
        const f = failNextSave;
        failNextSave = null;
        return fail(res, f.errcode, f.errmsg);
      }
      const params = { ...query, ...body };
      const projectId = tokenProjectId || Number(params.project_id);
      if (!projectId || Number.isNaN(projectId)) return fail(res, 400, "请求参数 project_id 不能为空");
      if (!state.projects.has(projectId)) return fail(res, 400, "不存在的项目");
      const title = typeof params.title === "string" ? params.title.trim() : "";
      const pathValue = typeof params.path === "string" ? params.path.trim() : "";
      const methodValue = String(params.method || "GET").trim().toUpperCase();
      if (!title) return fail(res, 400, "请求参数 title 不能为空");
      if (!pathValue) return fail(res, 400, "请求参数 path 不能为空");
      if (!PATH_RE.test(pathValue)) {
        return fail(res, 400, "path第一位必需为 /, 只允许由 字母数字-/_:.! 组成");
      }
      const catid = Number(params.catid);
      if (!catid || Number.isNaN(catid)) return fail(res, 400, "请求参数 catid 不能为空");
      const cat = state.categories.get(catid);
      if (!cat || cat.project_id !== projectId) {
        return fail(res, 400, "请求参数 catid 对应的分类不存在");
      }
      // 真实 YApi 1.12 实测：对 Boolean 字段传空字符串会触发 CastError，
      // createAction 捕获后返回 errcode 40011 / errmsg「服务器出错...」（与「请登录...」同为 40011）
      if (params.req_body_is_json_schema === "" || params.res_body_is_json_schema === "") {
        return fail(res, 40011, "服务器出错...");
      }
      // 真实 YApi 的 handleHeaders 在 form 类型缺少 req_body_form / req_headers 时会抛异常 → 40011 服务器出错
      if (
        params.req_body_type === "form" &&
        (!Array.isArray(params.req_body_form) || !Array.isArray(params.req_headers))
      ) {
        return fail(res, 40011, "服务器出错...");
      }

      // 模拟 ajv removeAdditional：仅保留白名单字段
      const picked = {};
      for (const key of ALLOWED_SAVE_FIELDS) {
        if (params[key] !== undefined) picked[key] = params[key];
      }
      picked.project_id = projectId;
      picked.catid = catid;
      picked.title = title;
      picked.path = pathValue;
      picked.method = methodValue;

      const existing = interfacesOf(projectId).find(
        (item) => item.path === pathValue && item.method === methodValue,
      );

      if (existing) {
        const next = { ...existing };
        for (const [key, value] of Object.entries(picked)) {
          if (value !== undefined) next[key] = value;
        }
        next.method = methodValue;
        next.title = title;
        next.path = pathValue;
        next.catid = catid;
        // 与 YApi up 的 $set 语义一致：仅当 payload 传了该字段才更新，未传则保留旧值
        if ("req_body_is_json_schema" in picked) {
          next.req_body_is_json_schema = normalizeYapiBool(picked.req_body_is_json_schema);
        }
        if ("res_body_is_json_schema" in picked) {
          next.res_body_is_json_schema = normalizeYapiBool(picked.res_body_is_json_schema);
        }
        if (!("req_headers" in picked)) {
          next.req_headers = (existing.req_headers || []).map((h) => ({ ...h }));
        } else {
          next.req_headers = (picked.req_headers || []).map((h) => ({ ...h }));
        }
        if ("req_body_form" in picked) {
          next.req_body_form = (picked.req_body_form || []).map((f) => ({ ...f }));
        }
        applyHandleHeaders(next);
        // dataSync=good：合并 res_body JSON Schema（保留旧响应字段）
        if (next.res_body_is_json_schema && params.dataSync === "good") {
          try {
            const oldBody = JSON.parse(existing.res_body || "{}");
            const newBody = JSON.parse(picked.res_body || "{}");
            next.res_body = JSON.stringify(mergeJsonSchema(oldBody, newBody), null, 2);
          } catch {
            // 解析失败时保持新 res_body
          }
        }
        next.up_time = Date.now();
        state.interfaces.set(existing._id, next);
        return ok(res, [interfaceSummary(next)]);
      }

      // 新增：catid 必须是数字、path/method 不重复（save 已查过，不会重复）
      const _id = nextInterfaceId();
      const now = Date.now();
      const doc = {
        _id,
        title,
        uid: record.auth.uid,
        path: pathValue,
        method: methodValue,
        project_id: projectId,
        catid,
        edit_uid: 0,
        status: picked.status || "undone",
        desc: picked.desc || "",
        markdown: picked.markdown || "",
        add_time: now,
        up_time: now,
        type: /[{}:]/.test(pathValue) ? "var" : "static",
        query_path: { path: pathValue, params: [] },
        req_headers: (picked.req_headers || []).map((h) => ({ ...h })),
        req_query: (picked.req_query || []).map((q) => ({ ...q })),
        req_params: (picked.req_params || []).map((p) => ({ ...p })),
        req_body_type: picked.req_body_type,
        req_body_form: (picked.req_body_form || []).map((f) => ({ ...f })),
        req_body_other: picked.req_body_other || "",
        req_body_is_json_schema: normalizeYapiBool(picked.req_body_is_json_schema),
        res_body_type: picked.res_body_type || "json",
        res_body: picked.res_body || "",
        res_body_is_json_schema: normalizeYapiBool(picked.res_body_is_json_schema),
        tag: Array.isArray(picked.tag) ? picked.tag : [],
        api_opened: false,
        index: 0,
      };
      applyHandleHeaders(doc);
      state.interfaces.set(_id, doc);
      // 真实 YApi 1.12 的 save() 新增分支返回的是新增前 getByPath 的结果（空数组 data: []），不包含新接口 _id
      return ok(res, []);
    }

    if (routePath === "/api/open/import_data" && method === "POST") {
      if (body.type !== "swagger") {
        return fail(res, 40022, "不存在的导入方式");
      }
      if (!body.json) return fail(res, 40022, "json 或者 url 参数，不能都为空");
      let parsed;
      try {
        parsed = JSON.parse(body.json);
      } catch (error) {
        return fail(res, 40022, `json 格式有误:${error.message}`);
      }
      const paths = parsed && parsed.paths ? Object.keys(parsed.paths) : [];
      return ok(res, null, `成功导入接口 ${paths.length} 个, 已存在的接口 0 个`);
    }

    return sendJson(res, 404, { errcode: 404, errmsg: `mock: 未实现 ${method} ${routePath}` });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      // 对齐真实 YApi createAction 的兜底：HTTP 200 + errcode 40011 / errmsg 服务器出错...
      sendJson(res, 200, { errcode: 40011, errmsg: "服务器出错...", data: null });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    port,
    url: `${origin}/`,
    state,
    requests,
    resetRequests() {
      requests.length = 0;
    },
    requestsBy(method, routePath) {
      return requests.filter(
        (r) => r.method === String(method).toUpperCase() && r.path === routePath,
      );
    },
    failNextSave(errcode = 500, errmsg = "模拟保存失败") {
      failNextSave = { errcode, errmsg };
    },
    failNextAddCat(errcode = 500, errmsg = "模拟创建分类失败") {
      failNextAddCat = { errcode, errmsg };
    },
    setHttpErrorOnce(status, body) {
      forceHttpError = { status, body };
    },
    setDelay(ms) {
      delayMs = ms;
    },
    // 清空分类/接口/请求/登录会话，保留项目与 token 配置
    reset() {
      state.categories.clear();
      state.interfaces.clear();
      requests.length = 0;
      loginSessions.clear();
      failNextSave = null;
      failNextAddCat = null;
      forceHttpError = null;
      delayMs = 0;
    },
    seedCategory,
    seedInterface,
    categoriesOf,
    interfacesOf,
    findInterfaceByPath(projectId, path, method) {
      return interfacesOf(projectId).find(
        (item) => item.path === path && item.method === String(method).toUpperCase(),
      );
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
