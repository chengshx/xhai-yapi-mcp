import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  createMockYapiServer,
  MOCK_EMAIL,
  MOCK_PASSWORD,
  MOCK_TOKEN,
  MOCK_TOKEN_OTHER,
  SENSITIVE_MARKERS,
} from "./mock-yapi-server.mjs";
import { YapiClient } from "../src/yapi-client.mjs";
import { redactText } from "../src/config.mjs";

let mock;

before(async () => {
  mock = await createMockYapiServer();
});

after(async () => {
  await mock.close();
});

beforeEach(() => {
  mock.reset();
});

function makeConfig(overrides = {}) {
  return {
    baseUrl: mock.origin,
    projectId: 1,
    token: MOCK_TOKEN,
    email: "",
    password: "",
    autoSync: false,
    requireReview: true,
    owner: "程少",
    ownerList: ["程少"],
    mergeMode: "good",
    pendingDir: "",
    timeoutMs: 5000,
    maxResponseBytes: 2 * 1024 * 1024,
    skipSsl: false,
    ...overrides,
  };
}

function assertNoSecrets(value) {
  const text = JSON.stringify(value);
  for (const marker of SENSITIVE_MARKERS) {
    assert.equal(text.includes(marker), false, `输出不应包含敏感值 ${marker}`);
  }
}

async function closedPort() {
  const server = http.createServer(() => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test("yapi-client：token 认证 + 自动识别项目 ID + 只读查询", async () => {
  const cat = mock.seedCategory(1, "已有分类", "分类说明");
  const iface = mock.seedInterface(1, cat._id, {
    title: "已有接口",
    path: "/open/existing",
    method: "POST",
    res_body: "{}",
  });
  const client = new YapiClient(makeConfig({ projectId: 0 }));
  const status = await client.getServerStatus();
  assert.equal(status.json.errcode, 0);

  const projectId = await client.resolveProjectId();
  assert.equal(projectId, 1, "未配置 YAPI_PROJECT_ID 时应通过 token 自动识别");
  assert.equal(client.lastAuthMode, "token");

  const cats = await client.getCatMenu(projectId);
  assert.equal(cats.length, 1);
  assert.equal(cats[0].name, "已有分类");

  const menu = await client.listMenu(projectId);
  assert.equal(menu.length, 1);
  assert.equal(menu[0].list.length, 1);
  assert.equal(menu[0].list[0]._id, iface._id);

  const list = await client.listInterfaces(projectId);
  assert.equal(list.length, 1);
  assert.equal(list[0].path, "/open/existing");

  const detail = await client.getInterface(iface._id);
  assert.equal(detail.title, "已有接口");
  assert.equal(detail._id, iface._id);

  const project = await client.getProject(1);
  assert.equal(project.name, "示例项目（Mock）");

  const created = await client.addCat(1, "新分类", "说明");
  assert.ok(created.id > 0);
  assert.equal(mock.categoriesOf(1).some((c) => c.name === "新分类"), true);

  // token 放在请求 body（POST）或 query（GET），且不泄露到返回值
  const getCatReq = mock.requestsBy("GET", "/api/interface/getCatMenu")[0];
  assert.equal(getCatReq.query.token, MOCK_TOKEN);
  assert.equal(getCatReq.auth.mode, "token");
  const addCatReq = mock.requestsBy("POST", "/api/interface/add_cat")[0];
  assert.equal(addCatReq.body.token, MOCK_TOKEN);
  assert.equal(addCatReq.query.token, undefined, "POST 请求 token 放在 body 中，避免出现在 URL");
  assertNoSecrets({ project, cats, detail, status });
});

test("yapi-client：项目 token 属于其他项目时只能看到自己项目的数据", async () => {
  mock.seedCategory(2, "项目2分类");
  mock.seedInterface(2, mock.categoriesOf(2)[0]._id, { path: "/other/only", method: "GET" });
  const client = new YapiClient(makeConfig({ token: MOCK_TOKEN_OTHER, projectId: 2 }));
  const menu = await client.listMenu(2);
  assert.equal(menu.length, 1);
  assert.equal(menu[0].list[0].path, "/other/only");
  const cats = await client.getCatMenu(1);
  assert.equal(cats.length, 1);
  assert.equal(cats[0].name, "项目2分类", "token 认证时 YApi 会用 token 所属项目覆盖 project_id");
});

test("yapi-client：token 无效抛 YapiAuthError，提示检查 YAPI_TOKEN，不泄露 token 明文", async () => {
  const badToken = "invalid-secret-token-xyz";
  const client = new YapiClient(makeConfig({ token: badToken, projectId: 1 }));
  await assert.rejects(
    () => client.getCatMenu(1),
    (error) => {
      assert.equal(error.code, "AUTH");
      assert.match(error.message, /YAPI_TOKEN/);
      assert.equal(error.message.includes(badToken), false);
      return true;
    },
  );
  assertNoSecrets(await client.getServerStatus());
});

test("yapi-client：errcode 40011 区分「服务器出错...」与「请登录...」（真实 YApi 1.12 两者同码）", async () => {
  const cat = mock.seedCategory(1, "form 分类");
  // 1) 40011 + 服务器出错... → 普通 API 错误，不触发登录回退
  const client1 = new YapiClient(makeConfig({ email: MOCK_EMAIL, password: MOCK_PASSWORD }));
  mock.failNextSave(40011, "服务器出错...");
  await assert.rejects(
    () =>
      client1.saveInterface({
        project_id: 1,
        catid: cat._id,
        title: "服务端异常测试",
        path: "/open/server-error",
        method: "POST",
      }),
    (error) => {
      assert.equal(error.name, "YapiApiError");
      assert.equal(error.code, "API");
      assert.equal(error.errcode, 40011);
      assert.match(error.message, /服务器出错/);
      return true;
    },
  );
  assert.equal(mock.requestsBy("POST", "/api/user/login").length, 0, "服务器错误不应触发登录回退");
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 1);

  // 2) 40011 + 请登录... → 认证失败：有登录账号时回退 Cookie 重试一次并成功
  mock.reset();
  const cat2 = mock.seedCategory(1, "回退分类");
  const client2 = new YapiClient(makeConfig({ email: MOCK_EMAIL, password: MOCK_PASSWORD }));
  mock.failNextSave(40011, "请登录...");
  const saved = await client2.saveInterface({
    project_id: 1,
    catid: cat2._id,
    title: "认证回退测试",
    path: "/open/auth-fallback",
    method: "POST",
  });
  assert.equal(saved.errcode, 0);
  assert.equal(mock.requestsBy("POST", "/api/user/login").length, 1);
  assert.equal(mock.requestsBy("POST", "/api/interface/save").length, 2);
  assert.equal(client2.lastAuthMode, "cookie");
});

test("yapi-client：登录态模式（email/password → Cookie），不回退 token，cookie 自动携带", async () => {
  const cat = mock.seedCategory(1, "登录态分类");
  const client = new YapiClient(makeConfig({ token: "", email: MOCK_EMAIL, password: MOCK_PASSWORD }));
  const projectId = await client.resolveProjectId();
  assert.equal(projectId, 1);
  const cats = await client.getCatMenu(1);
  assert.equal(cats.length, 1);
  assert.equal(cats[0]._id, cat._id);

  const loginRequests = mock.requestsBy("POST", "/api/user/login");
  assert.equal(loginRequests.length, 1, "同一 client 只登录一次");
  assert.equal(loginRequests[0].body.email, MOCK_EMAIL);
  assert.equal(loginRequests[0].body.password, MOCK_PASSWORD);
  assert.equal(client.lastAuthMode, "cookie");
  assert.equal(client.cookies.has("_yapi_token"), true);
  assert.equal(client.cookies.has("_yapi_uid"), true);

  const afterLogin = mock.requests.filter((r) => r.path !== "/api/user/login");
  for (const req of afterLogin) {
    assert.ok(req.cookies._yapi_token, "登录后的请求应携带 _yapi_token Cookie");
    assert.equal(req.query.token, undefined, "登录态请求不应带 token 参数");
    assert.equal(req.body.token, undefined);
  }
});

test("yapi-client：token 失效但配置了登录账号时自动回退 Cookie 登录重试一次", async () => {
  mock.seedCategory(1, "回退分类");
  const client = new YapiClient(
    makeConfig({ token: "stale-invalid-token-123", email: MOCK_EMAIL, password: MOCK_PASSWORD }),
  );
  const cats = await client.getCatMenu(1);
  assert.equal(cats.length, 1);
  assert.equal(client.lastAuthMode, "cookie");
  const loginRequests = mock.requestsBy("POST", "/api/user/login");
  assert.equal(loginRequests.length, 1);
  // 首次带无效 token 失败 → 登录 → 重试不再带 token
  const catReqs = mock.requestsBy("GET", "/api/interface/getCatMenu");
  assert.equal(catReqs.length, 2);
  assert.equal(catReqs[0].query.token, "stale-invalid-token-123");
  assert.equal(catReqs[1].query.token, undefined);
  assert.ok(catReqs[1].cookies._yapi_token);
});

test("yapi-client：登录失败（密码错误/用户不存在/缺少账号/未返回Cookie）", async () => {
  const wrongPass = new YapiClient(makeConfig({ token: "", email: MOCK_EMAIL, password: "WrongPassword!" }));
  await assert.rejects(
    () => wrongPass.login(),
    (error) => {
      assert.equal(error.code, "AUTH");
      assert.match(error.message, /邮箱或密码错误/);
      assert.equal(error.message.includes("WrongPassword!"), false);
      return true;
    },
  );

  const noUser = new YapiClient(makeConfig({ token: "", email: "no-such-user@example.test", password: "x" }));
  await assert.rejects(
    () => noUser.login(),
    (error) => {
      assert.equal(error.code, "AUTH");
      assert.match(error.message, /用户不存在/);
      return true;
    },
  );

  const noCreds = new YapiClient(makeConfig({ token: "", email: "", password: "" }));
  await assert.rejects(
    () => noCreds.login(),
    (error) => error.code === "CONFIG" && /YAPI_EMAIL/.test(error.message),
  );
  await assert.rejects(
    () => noCreds.getCatMenu(1),
    (error) => error.code === "CONFIG" && /YAPI_TOKEN/.test(error.message),
  );

  // 服务端返回成功但缺少 Set-Cookie
  const fakeClient = new YapiClient(makeConfig({ token: "", email: MOCK_EMAIL, password: MOCK_PASSWORD }), {
    requestImpl: async () => ({
      status: 200,
      headers: {},
      text: JSON.stringify({ errcode: 0, errmsg: "ok", data: { uid: 1 } }),
      bytes: 40,
    }),
  });
  await assert.rejects(
    () => fakeClient.login(),
    (error) => error.code === "AUTH" && /Cookie/.test(error.message),
  );
});

test("yapi-client：未配置 projectId 且仅有登录账号时报错提示配置 YAPI_PROJECT_ID", async () => {
  const client = new YapiClient(makeConfig({ token: "", email: MOCK_EMAIL, password: MOCK_PASSWORD, projectId: 0 }));
  await assert.rejects(
    () => client.resolveProjectId(),
    (error) => error.code === "CONFIG" && /YAPI_PROJECT_ID/.test(error.message),
  );
});

test("yapi-client：未配置 baseUrl / 网络失败 / 超时 / 响应过大 / 非 JSON 响应", async () => {
  const noBase = new YapiClient(makeConfig({ baseUrl: "" }));
  await assert.rejects(
    () => noBase.getServerStatus(),
    (error) => error.code === "CONFIG" && /YAPI_BASE_URL/.test(error.message),
  );

  // 网络失败（连接被拒绝）
  const port = await closedPort();
  const offline = new YapiClient(makeConfig({ baseUrl: `http://127.0.0.1:${port}` }));
  await assert.rejects(
    () => offline.getServerStatus(),
    (error) => {
      assert.equal(error.code, "NETWORK");
      assert.match(error.message, /无法访问 YApi 服务/);
      assert.match(error.message, /连接被拒绝|网络请求失败/);
      assert.equal(/token=|password=/i.test(error.message), false);
      return true;
    },
  );

  // 超时
  mock.setDelay(350);
  const slow = new YapiClient(makeConfig({ timeoutMs: 120 }));
  await assert.rejects(
    () => slow.getServerStatus(),
    (error) => error.code === "NETWORK" && /超时/.test(error.message),
  );
  mock.setDelay(0);

  // 响应过大
  mock.seedCategory(1, "用于触发响应大小上限的分类");
  const tiny = new YapiClient(makeConfig({ maxResponseBytes: 40 }));
  await assert.rejects(
    () => tiny.getCatMenu(1),
    (error) => error.code === "RESPONSE" && /响应过大/.test(error.message),
  );

  // 非 JSON 响应（HTML，例如 baseUrl 指到了 YApi 前端页面而路由错误）
  const htmlServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<!doctype html><html><body>YApi</body></html>");
  });
  await new Promise((resolve) => htmlServer.listen(0, "127.0.0.1", resolve));
  try {
    const htmlClient = new YapiClient(
      makeConfig({ baseUrl: `http://127.0.0.1:${htmlServer.address().port}` }),
    );
    await assert.rejects(
      () => htmlClient.getServerStatus(),
      (error) => error.code === "RESPONSE" && /不是合法 JSON/.test(error.message),
    );
  } finally {
    await new Promise((resolve) => htmlServer.close(resolve));
  }
});

test("yapi-client：HTTP 错误与 YApi errmsg 中的敏感信息被脱敏", async () => {
  // HTTP 500 且响应体包含 token / 密码
  mock.setHttpErrorOnce(500, {
    errcode: 500,
    errmsg: "internal error",
    echo: `token=${MOCK_TOKEN}&password=${MOCK_PASSWORD}`,
  });
  const client = new YapiClient(makeConfig());
  await assert.rejects(
    () => client.getCatMenu(1),
    (error) => {
      assert.equal(error.code, "HTTP");
      assert.match(error.message, /HTTP 500/);
      assert.equal(error.message.includes(MOCK_TOKEN), false);
      assert.equal(error.message.includes(MOCK_PASSWORD), false);
      return true;
    },
  );

  // YApi errcode 错误信息中带 token
  mock.failNextSave(500, `数据库异常 token=${MOCK_TOKEN} password=${MOCK_PASSWORD}`);
  await assert.rejects(
    () =>
      client.saveInterface({
        project_id: 1,
        catid: 999,
        title: "x",
        path: "/open/x",
        method: "POST",
      }),
    (error) => {
      assert.equal(error.code, "API");
      assert.equal(error.errcode, 500);
      assert.equal(error.message.includes(MOCK_TOKEN), false);
      assert.equal(error.message.includes(MOCK_PASSWORD), false);
      assert.match(error.message, /\*\*\*/);
      return true;
    },
  );
});

test("yapi-client：redactText 脱敏规则（token/password/URL/JSON，且不误伤 tokenConfigured）", () => {
  const cfg = { token: "tok-secret-123", password: "pw-secret-456" };
  const text = redactText(
    'token=tok-secret-123&password=pw-secret-456 "token":"abc" url=http://user:pass@host/x {"password":"pw"} tokenConfigured=true',
    cfg,
  );
  assert.equal(text.includes("tok-secret-123"), false);
  assert.equal(text.includes("pw-secret-456"), false);
  assert.equal(text.includes("abc"), false);
  assert.equal(text.includes("user:pass"), false);
  assert.equal(text.includes("tokenConfigured=true"), true);
  assert.equal(redactText("nothing secret here"), "nothing secret here");
});

test("yapi-client：importData 通过表单 POST /api/open/import_data（type=swagger, merge, token）", async () => {
  const client = new YapiClient(makeConfig());
  const swagger = {
    swagger: "2.0",
    info: { title: "PS API", version: "1.0" },
    paths: { "/open/a": { post: { summary: "A", responses: { 200: { description: "ok" } } } } },
  };
  const result = await client.importData({ type: "swagger", json: swagger, merge: "good" });
  assert.equal(result.errcode, 0);
  assert.match(result.errmsg, /成功导入接口 1 个/);

  const req = mock.requestsBy("POST", "/api/open/import_data")[0];
  assert.ok(req);
  assert.match(req.headers["content-type"], /application\/x-www-form-urlencoded/);
  assert.equal(req.body.type, "swagger");
  assert.equal(req.body.merge, "good");
  assert.equal(req.body.token, MOCK_TOKEN);
  assert.deepEqual(JSON.parse(req.body.json), swagger);

  const noToken = new YapiClient(makeConfig({ token: "" }));
  await assert.rejects(
    () => noToken.importData({ type: "swagger", json: swagger }),
    (error) => error.code === "CONFIG" && /YAPI_TOKEN/.test(error.message),
  );
});
