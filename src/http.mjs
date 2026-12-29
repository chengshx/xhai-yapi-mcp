// 零依赖 HTTP 客户端（node:http / node:https）：超时、响应大小上限、可选跳过 SSL 校验。
// 错误信息只包含脱敏后的 origin + pathname，绝不包含查询串中的 token。
import http from "node:http";
import https from "node:https";
import { YapiNetworkError, YapiResponseError } from "./errors.mjs";

const NETWORK_CODE_MESSAGES = {
  ECONNREFUSED: "连接被拒绝（目标服务可能未启动或端口未开放）",
  ECONNRESET: "连接被重置",
  ENOTFOUND: "域名无法解析",
  EHOSTUNREACH: "目标主机不可达",
  ENETUNREACH: "网络不可达",
  EPIPE: "连接已断开",
  EAI_AGAIN: "域名解析临时失败",
};

export function safeEndpoint(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "(无效地址)";
  }
}

function buildError(error, endpoint, timeoutMs) {
  const code = error && error.code ? String(error.code) : "";
  if (code === "ETIMEDOUT" || (error && error.name === "TimeoutError")) {
    return new YapiNetworkError(`请求 YApi 超时（${timeoutMs}ms）：${endpoint}`, {
      details: "TIMEOUT",
    });
  }
  const reason = NETWORK_CODE_MESSAGES[code] || "网络请求失败";
  return new YapiNetworkError(`无法访问 YApi 服务：${endpoint}（${reason}）`, {
    details: code || "NETWORK",
  });
}

export function httpRequest({
  method = "GET",
  url,
  headers = {},
  body = null,
  timeoutMs = 15000,
  maxBytes = 2 * 1024 * 1024,
  skipSsl = false,
} = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new YapiNetworkError(`YApi 地址不是合法 URL：${safeEndpoint(url)}`));
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      reject(new YapiNetworkError("YApi 地址仅支持 http:// 或 https://"));
      return;
    }
    const endpoint = safeEndpoint(url);
    const isHttps = parsed.protocol === "https:";
    const transport = isHttps ? https : http;
    const payload =
      body === null || body === undefined
        ? null
        : Buffer.isBuffer(body)
          ? body
          : Buffer.from(String(body), "utf8");

    const requestHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
      if (value === undefined || value === null) continue;
      requestHeaders[key] = String(value);
    }
    if (payload) requestHeaders["Content-Length"] = String(payload.length);

    let settled = false;
    let timer = null;
    let req = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };

    try {
      req = transport.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: String(method || "GET").toUpperCase(),
          headers: requestHeaders,
          rejectUnauthorized: !skipSsl,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          res.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
              finish(
                reject,
                new YapiResponseError(
                  `YApi 响应过大（超过 ${maxBytes} 字节上限），已中止读取：${endpoint}`,
                ),
              );
              res.destroy();
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            if (settled) return;
            const buffer = Buffer.concat(chunks);
            finish(resolve, {
              status: res.statusCode || 0,
              headers: res.headers || {},
              buffer,
              text: buffer.toString("utf8"),
              bytes: buffer.length,
            });
          });
          res.on("error", (error) => {
            if (settled) return;
            if (error && error.code === "ERR_STREAM_DESTROYED") return;
            finish(reject, buildError(error, endpoint, timeoutMs));
          });
        },
      );
    } catch (error) {
      reject(buildError(error, endpoint, timeoutMs));
      return;
    }

    timer = setTimeout(() => {
      if (settled) return;
      const error = new Error("timeout");
      error.code = "ETIMEDOUT";
      if (req) req.destroy();
      finish(reject, buildError(error, endpoint, timeoutMs));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    req.on("error", (error) => {
      if (settled) return;
      finish(reject, buildError(error, endpoint, timeoutMs));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

// 解析 Set-Cookie 响应头中的 name=value（忽略属性）
export function parseSetCookie(headerValue) {
  const list = Array.isArray(headerValue)
    ? headerValue
    : headerValue
      ? [String(headerValue)]
      : [];
  const cookies = [];
  for (const raw of list) {
    const first = String(raw).split(";")[0] || "";
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!name) continue;
    cookies.push({ name, value });
  }
  return cookies;
}
