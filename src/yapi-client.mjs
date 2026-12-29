// YApi 1.12.x 客户端（零依赖）：
// - 认证双通道：项目 token（YAPI_TOKEN，优先）或登录 Cookie（POST /api/user/login → _yapi_token/_yapi_uid）
// - 已核实的开放 API（token 可访问，见 YApi server/controllers/base.js openApiRouter）：
//   /api/interface/getCatMenu、/api/interface/list_menu、/api/interface/list、/api/interface/get、
//   /api/interface/add_cat、/api/interface/save、/api/interface/add、/api/interface/up、/api/project/get、/api/open/import_data
import { missingAuthMessage, redactText } from "./config.mjs";
import {
  YapiApiError,
  YapiAuthError,
  YapiConfigError,
  YapiError,
  YapiNetworkError,
  YapiResponseError,
} from "./errors.mjs";
import { httpRequest, parseSetCookie, safeEndpoint } from "./http.mjs";

// YApi 1.12 的 errcode 40011 有两种含义（见 server/controllers/base.js 与 server/utils/commons.js）：
//   - errmsg 为「请登录...」：未登录 / 会话失效 → 认证失败，可回退登录重试
//   - errmsg 为「服务器出错...」：createAction 捕获到服务端异常（如字段类型 CastError）→ 普通接口错误，不能当作认证失败重试或中止后续接口
// 真实 YApi 1.12 实测：对 Boolean 字段（req_body_is_json_schema / res_body_is_json_schema）传空字符串会触发「服务器出错...」
function isAuthFailure(json) {
  const errcode = Number(json?.errcode);
  const errmsg = String(json?.errmsg || "");
  if (errcode === 42014) return true;
  if (errcode === 40011) return /请登录|token/i.test(errmsg);
  return false;
}

export class YapiClient {
  constructor(config, { requestImpl } = {}) {
    this.config = config;
    this.requestImpl = requestImpl || httpRequest;
    this.cookies = new Map();
    this.loggedIn = false;
    this.loginPromise = null;
    this.resolvedProjectId = null;
    this.lastAuthMode = "";
  }

  redact(value) {
    return redactText(value, this.config);
  }

  baseUrl() {
    if (!this.config || !this.config.baseUrl) {
      throw new YapiConfigError(
        "未配置 YAPI_BASE_URL。请设置环境变量 YAPI_BASE_URL=http://yapi.mock.test:3000（或在配置文件中填写 base_url）。",
      );
    }
    return this.config.baseUrl;
  }

  buildUrl(pathname, query = {}) {
    const url = new URL(`${this.baseUrl()}${pathname}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value === undefined || value === null || value === "") continue;
      url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  cookieHeader() {
    if (this.cookies.size === 0) return "";
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  storeCookies(headers) {
    const setCookie = headers && headers["set-cookie"];
    const cookies = parseSetCookie(setCookie);
    for (const cookie of cookies) {
      if (cookie.name === "_yapi_token" || cookie.name === "_yapi_uid") {
        this.cookies.set(cookie.name, cookie.value);
      }
    }
    return cookies.length;
  }

  async rawRequest({ method = "GET", path: pathname, query = {}, body, form, timeoutMs, mode = "auto" }) {
    const url = this.buildUrl(pathname, query);
    const headers = {
      Accept: "application/json",
      "User-Agent": "xhai-yapi-mcp/0.2.0",
    };
    const cookie = this.cookieHeader();
    if (cookie) headers.Cookie = cookie;

    let payload;
    if (body !== undefined && body !== null) {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    } else if (form !== undefined && form !== null) {
      payload = new URLSearchParams(form).toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }

    let response;
    try {
      response = await this.requestImpl({
        method,
        url,
        headers,
        body: payload ?? null,
        timeoutMs: timeoutMs || this.config.timeoutMs,
        maxBytes: this.config.maxResponseBytes,
        skipSsl: Boolean(this.config.skipSsl),
      });
    } catch (error) {
      if (error instanceof YapiError) throw error;
      throw new YapiNetworkError(`请求 YApi 失败：${safeEndpoint(url)}`);
    }

    this.storeCookies(response.headers);

    if (response.status < 200 || response.status >= 300) {
      const snippet = this.redact(String(response.text || "").replace(/\s+/g, " ").slice(0, 200));
      throw new YapiError(
        `YApi 返回 HTTP ${response.status}：${snippet || "无响应内容"}`,
        { code: "HTTP", httpStatus: response.status, path: pathname },
      );
    }

    let json;
    try {
      json = JSON.parse(response.text);
    } catch {
      throw new YapiResponseError(
        `YApi 返回内容不是合法 JSON（HTTP ${response.status}，${safeEndpoint(url)}），请检查 YAPI_BASE_URL 是否指向 YApi 服务`,
        { httpStatus: response.status, path: pathname },
      );
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw new YapiResponseError("YApi 返回的 JSON 结构异常（不是对象）", {
        httpStatus: response.status,
        path: pathname,
      });
    }
    return { json, status: response.status, response };
  }

  async login() {
    if (!this.config.email || !this.config.password) {
      throw new YapiConfigError(
        ["未配置 YApi 登录账号（YAPI_EMAIL / YAPI_PASSWORD），无法登录 web API。", missingAuthMessage(this.config)].join(""),
      );
    }
    const { json, status } = await this.rawRequest({
      method: "POST",
      path: "/api/user/login",
      body: { email: this.config.email, password: this.config.password },
      mode: "none",
    });
    if (json.errcode === 0) {
      const hasToken = this.cookies.has("_yapi_token");
      const hasUid = this.cookies.has("_yapi_uid");
      if (!hasToken || !hasUid) {
        throw new YapiAuthError(
          "YApi 登录接口返回成功，但未收到 _yapi_token / _yapi_uid Cookie；无法维持登录态，请检查 YApi 反向代理是否透传 Set-Cookie",
          { httpStatus: status, path: "/api/user/login" },
        );
      }
      this.loggedIn = true;
      this.lastAuthMode = "cookie";
      return { email: this.config.email, loggedIn: true };
    }
    const errmsg = this.redact(String(json.errmsg || "").slice(0, 200));
    if (json.errcode === 405) {
      throw new YapiAuthError("YApi 登录失败：邮箱或密码错误（errcode 405）", {
        httpStatus: status,
        path: "/api/user/login",
      });
    }
    if (json.errcode === 404) {
      throw new YapiAuthError("YApi 登录失败：该邮箱对应的用户不存在（errcode 404）", {
        httpStatus: status,
        path: "/api/user/login",
      });
    }
    throw new YapiAuthError(
      `YApi 登录失败（errcode ${json.errcode}）：${errmsg || "未知错误"}`,
      { httpStatus: status, path: "/api/user/login" },
    );
  }

  async ensureLogin() {
    if (this.loggedIn && this.cookies.has("_yapi_token")) return;
    if (!this.loginPromise) {
      this.loginPromise = this.login().finally(() => {
        this.loginPromise = null;
      });
    }
    await this.loginPromise;
  }

  ensureAuthConfigured() {
    if (this.config.token || (this.config.email && this.config.password)) return;
    throw new YapiConfigError(missingAuthMessage(this.config));
  }

  // 统一调用：errcode != 0 抛错；token 失效且配置了登录账号时自动回退到 Cookie 登录重试一次
  async call({ method = "GET", path: pathname, query = {}, body, form, mode = "auto", allowRetry = true, timeoutMs }) {
    const useToken = mode === "auto" && Boolean(this.config.token);
    if (mode === "auto" && !useToken) {
      this.ensureAuthConfigured();
      await this.ensureLogin();
    } else if (mode === "login") {
      this.ensureAuthConfigured();
      await this.ensureLogin();
    }

    const callQuery = { ...query };
    let callBody = body === undefined || body === null ? undefined : { ...body };
    let callForm = form === undefined || form === null ? undefined : { ...form };

    if (useToken) {
      // 与 YApi createAction 参数合并逻辑一致：query + body 均可；POST 优先放 body，GET 放 query
      if (callBody !== undefined) callBody.token = this.config.token;
      else if (callForm !== undefined) callForm.token = this.config.token;
      else callQuery.token = this.config.token;
    }

    const { json, status } = await this.rawRequest({
      method,
      path: pathname,
      query: callQuery,
      body: callBody,
      form: callForm,
      timeoutMs,
      mode,
    });

    if (json.errcode === 0) {
      this.lastAuthMode = useToken ? "token" : "cookie";
      return json;
    }

    if (
      allowRetry &&
      useToken &&
      isAuthFailure(json) &&
      this.config.email &&
      this.config.password
    ) {
      // token 无效时回退到账号登录（不带 token），重试一次
      await this.ensureLogin();
      return this.call({
        method,
        path: pathname,
        query,
        body,
        form,
        mode: "login",
        allowRetry: false,
        timeoutMs,
      });
    }

    if (isAuthFailure(json)) {
      const errmsg = this.redact(String(json.errmsg || "").slice(0, 200));
      if (json.errcode === 42014 || errmsg.includes("token")) {
        throw new YapiAuthError(
          `YApi 项目 token 无效或已失效（errcode ${json.errcode}）。请检查 YAPI_TOKEN 是否为该项目「设置 → token 配置」中生成的 token，或配置 YAPI_EMAIL / YAPI_PASSWORD 使用登录态。`,
          { httpStatus: status, path: pathname },
        );
      }
      throw new YapiAuthError(
        `YApi 认证失败（errcode ${json.errcode}）：${errmsg || "请登录"}。请检查 YAPI_TOKEN 或 YAPI_EMAIL / YAPI_PASSWORD。`,
        { httpStatus: status, path: pathname },
      );
    }

    const errmsg = this.redact(String(json.errmsg || "").slice(0, 500));
    throw new YapiApiError(
      `YApi 接口返回错误（errcode ${json.errcode}）：${errmsg || "未知错误"}`,
      { errcode: Number(json.errcode) || 0, httpStatus: status, path: pathname },
    );
  }

  async resolveProjectId() {
    if (this.config.projectId) return this.config.projectId;
    if (this.resolvedProjectId) return this.resolvedProjectId;
    this.ensureAuthConfigured();

    let lastError = null;
    if (this.config.token) {
      try {
        // YApi 1.12 base.js：token 校验通过后会把 project_id 写入 ctx.params，project/get 可省略 id
        const json = await this.call({
          method: "GET",
          path: "/api/project/get",
          query: {},
          allowRetry: true,
        });
        const data = json.data || {};
        const id = Number(data._id ?? data.id);
        if (Number.isInteger(id) && id > 0) {
          this.resolvedProjectId = id;
          return id;
        }
      } catch (error) {
        lastError = error;
      }
    }
    const suffix = lastError ? `（自动识别失败：${this.redact(lastError.message)}）` : "";
    throw new YapiConfigError(
      `未配置 YAPI_PROJECT_ID，且无法通过当前凭据自动识别 token 所属项目${suffix}。请在 YApi 项目 URL 或项目设置中确认项目 ID 并配置 YAPI_PROJECT_ID。`,
    );
  }

  // ---------- 具体 YApi 接口 ----------
  async getServerStatus({ timeoutMs } = {}) {
    const { json, status } = await this.rawRequest({
      method: "GET",
      path: "/api/user/status",
      timeoutMs: timeoutMs || Math.min(this.config.timeoutMs || 8000, 8000),
    });
    return { json, status };
  }

  async getProject(projectId) {
    const id = projectId || this.config.projectId || undefined;
    const query = id ? { id } : {};
    const json = await this.call({ method: "GET", path: "/api/project/get", query });
    return json.data || {};
  }

  async getCatMenu(projectId) {
    const pid = Number(projectId);
    const json = await this.call({
      method: "GET",
      path: "/api/interface/getCatMenu",
      query: { project_id: pid },
    });
    return Array.isArray(json.data) ? json.data : [];
  }

  async listMenu(projectId) {
    const pid = Number(projectId);
    const json = await this.call({
      method: "GET",
      path: "/api/interface/list_menu",
      query: { project_id: pid },
    });
    return Array.isArray(json.data) ? json.data : [];
  }

  async listInterfaces(projectId) {
    const pid = Number(projectId);
    const json = await this.call({
      method: "GET",
      path: "/api/interface/list",
      query: { project_id: pid, limit: "all" },
    });
    if (json.data && Array.isArray(json.data.list)) return json.data.list;
    return Array.isArray(json.data) ? json.data : [];
  }

  async getInterface(id) {
    const json = await this.call({
      method: "GET",
      path: "/api/interface/get",
      query: { id: Number(id) || id },
    });
    if (!json.data || typeof json.data !== "object") {
      throw new YapiError(`YApi 未返回接口详情（id=${id}）`, { code: "RESPONSE" });
    }
    return json.data;
  }

  async addCat(projectId, name, desc = "") {
    const json = await this.call({
      method: "POST",
      path: "/api/interface/add_cat",
      body: {
        project_id: Number(projectId),
        name,
        desc: desc || "",
      },
    });
    const data = json.data || {};
    const id = Number(data._id ?? data.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new YapiError(`YApi 创建分类成功但未返回分类 ID："${name}"`, { code: "RESPONSE" });
    }
    return { id, name, raw: data };
  }

  async saveInterface(payload) {
    const json = await this.call({
      method: "POST",
      path: "/api/interface/save",
      body: payload,
      mode: "auto",
    });
    return json;
  }

  // 备用：/api/open/import_data（POST 表单；type=swagger；merge=normal|good|merge）。
  // YApi 1.12 中仅 swagger 插件注册了服务端导入器，且内部会回环访问 127.0.0.1:port。
  async importData({ type = "swagger", json, merge = "good" }) {
    const text = typeof json === "string" ? json : JSON.stringify(json);
    const form = { type, json: text, merge };
    if (!this.config.token) {
      throw new YapiConfigError("调用 /api/open/import_data 需要配置 YAPI_TOKEN（项目 token）");
    }
    const result = await this.call({
      method: "POST",
      path: "/api/open/import_data",
      form,
      mode: "auto",
    });
    return result;
  }
}
