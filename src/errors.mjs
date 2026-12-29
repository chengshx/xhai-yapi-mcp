// 统一错误类型：错误信息必须为中文且不包含 token / 密码等凭据（兜底由 redactText 处理）
export class YapiError extends Error {
  constructor(message, { code = "YAPI_ERROR", httpStatus = 0, path = "", details = "" } = {}) {
    super(message);
    this.name = "YapiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.path = path;
    this.details = details;
  }
}

export class YapiConfigError extends YapiError {
  constructor(message, options = {}) {
    super(message, { code: "CONFIG", ...options });
    this.name = "YapiConfigError";
  }
}

export class YapiAuthError extends YapiError {
  constructor(message, options = {}) {
    super(message, { code: "AUTH", ...options });
    this.name = "YapiAuthError";
  }
}

export class YapiNetworkError extends YapiError {
  constructor(message, options = {}) {
    super(message, { code: "NETWORK", ...options });
    this.name = "YapiNetworkError";
  }
}

export class YapiResponseError extends YapiError {
  constructor(message, options = {}) {
    super(message, { code: "RESPONSE", ...options });
    this.name = "YapiResponseError";
  }
}

export class YapiApiError extends YapiError {
  constructor(message, { errcode = 0, ...options } = {}) {
    super(message, { code: "API", ...options });
    this.name = "YapiApiError";
    this.errcode = errcode;
  }
}

export class YapiNotFoundError extends YapiError {
  constructor(message, options = {}) {
    super(message, { code: "NOT_FOUND", httpStatus: 404, ...options });
    this.name = "YapiNotFoundError";
  }
}
