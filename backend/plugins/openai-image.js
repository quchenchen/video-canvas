/**
 * OpenAI 图片插件（内置，契约 v1）。
 *
 * 对接 OpenAI Images API（以及兼容它的中转站），同步出图：
 *   - 文生图：POST /v1/images/generations（JSON）
 *   - 图生图 / 编辑：有参考图时 POST /v1/images/edits（multipart）
 * 接口依据 OpenAI 官方 OpenAPI 规范；没验证过的地方见文末“未验证”。
 *
 * 官方 gpt-image 的 base64 图片由宿主保存为素材；兼容返回 URL 的模型。
 *
 * 渠道怎么填：
 *   - Key  ：OpenAI 的 API Key（sk-...），由宿主按 Bearer 注入；
 *   - base_url：官方填 https://api.openai.com（路径里已带 /v1，base_url 不要再写 /v1）；兼容中转站填它的根地址；
 *   - 设置 pathPrefix：接口路径的版本前缀，默认 /v1；上游不是 /v1（如火山方舟 /api/v3）时改这里，不带版本段填 /。
 *   - 设置 flavor：openai（默认，走 /v1/images/generations 与 /v1/images/edits）或 native（走原生 /v1/api/generate）；
 *   - 设置 refFormat：只在 native 下生效，dataUrl（默认，内联传输）或 url（要求上游能访问素材地址）。
 *
 * 写法说明：goja 只保证 ES5.1 + 部分 ES6，所以这里用 var / function，不用可选链与空值合并。
 * 插件没有网络与文件能力，只把任务翻译成请求描述、把响应翻译成统一结果。
 *
 * 模型系列（按 ctx.model.upstreamModel 判断）：
 *   dall-e-2                 size 256x256 / 512x512 / 1024x1024，n 1-10，发 response_format:"url"，不发 quality / style；编辑只能 1 张
 *   dall-e-3                 size 1024x1024 / 1792x1024 / 1024x1792，n 只能 1，quality standard / hd，style vivid / natural，发 response_format:"url"；不支持编辑
 *   gpt-image-* / chatgpt-image-*（基础型号，如 gpt-image-2 / 2.5 / 2.6）
 *                            size 收比例字符串（"16:9"）或像素值；quality low / medium / high / auto；不发 response_format / style；
 *                            编辑可多张（字段 image[]）
 *   gpt-image-*-vip / -flare / -sunburst（像素型号）
 *                            size 只收像素值，不收 "1:1" 这种比例写法；按 aspect_ratio + resolution 查 GPT_PIXELS 表给像素
 *   nano-banana*             比例给 "16:9" 这类字符串即可（nano-banana-2 系另有 1:4 / 4:1 / 1:8 / 8:1）；
 *                            分辨率档位（1K / 2K / 4K）只有 flavor=native 的原生接口能表达
 *   其它名字                  按通用处理：不发 response_format，size / quality / style 原样透传
 *
 * 用户输入（宿主按模型能力 capabilities 校验后传入）：
 *   prompt（必填）、op（t2i / i2i）、images（参考图，有则走编辑）、n 或 count、size、quality、style、
 *   aspect_ratio、resolution（1K / 2K / 4K）、background（transparent）、output_format（png / gif / svg）
 *   size 优先用用户给的；没给时有 aspect_ratio 就按系列换算；都没有就不发，让上游用默认。
 *   resolution 只在像素型号（vip / flare / sunburst）与原生接口下有意义：
 *     - openai 形态：像素型号用它选 1K / 2K / 4K 那一档像素，其它型号忽略；
 *     - native 形态：一律作为 imageSize 发给上游。
 * 产物：URL 或宿主保存的图片素材，URL 的 MIME 按扩展名猜。
 *
 * 刻意没做：
 *   - 遮罩图 mask、input_fidelity；
 *   - 流式出图（stream / partial_images）。
 *
 * 未验证：
 *   - native 形态按上游开放文档写（/v1/api/generate：model、prompt、images、aspectRatio、imageSize、quality、
 *     background、outputFormat、replyType），本仓库暂无走该形态的渠道，未跑过真实上游；
 *   - 内容审核只按错误码 content_policy_violation / moderation_blocked 与“content policy / safety system”文案识别，其它措辞按 terminal 处理。
 */
module.exports = {
  meta: {
    apiVersion: 1,
    key: "openai-image",
    name: "OpenAI · 图片",
    version: "1.4.0-beta-Q",
    vendor: "openai",
    description: "对接 OpenAI Images API：文生图与图片编辑（同步，支持 URL 与 base64 图片）；可切原生接口",
    auth: { type: "bearer" },
    endpoints: {
      image: { mode: "sync", method: "POST", path: "/v1/images/generations" },
    },
    channelSettings: {
      pathPrefix: {
        type: "string",
        label: "接口路径前缀",
        description: "接口路径里版本段的前缀，默认 /v1；上游是 /v4、/api/v3 之类时改成对应值；上游路径不带版本段就填 /",
        default: "/v1",
      },
      flavor: {
        type: "enum",
        label: "接口形态",
        description: "openai：OpenAI 兼容的 /images/generations 与 /images/edits；native：原生 /api/generate（aspectRatio + imageSize）",
        options: ["openai", "native"],
        required: true,
        default: "openai",
      },
      refFormat: {
        type: "enum",
        label: "参考图传输格式（native）",
        description: "原生形态把参考图放在 images 数组里：dataUrl 内联传输最稳，url 要求上游能直接访问到素材地址",
        options: ["dataUrl", "url"],
        required: true,
        default: "dataUrl",
      },
    },
  },

  buildSubmitRequest: function (ctx) {
    var input = ctx.input || {};
    if (flavorOf(ctx) === "native") {
      return buildNativeRequest(ctx);
    }
    if (refList(input.images).length > 0) {
      return buildEditRequest(ctx);
    }
    return buildGenerateRequest(ctx);
  },

  parseSubmitResponse: function (ctx, resp) {
    return { immediate: parseImageResponse(resp.body || {}) };
  },

  // 非 2xx：OpenAI 错误体 {error:{message,type,code}}。额度 → provider_balance，内容策略 → moderation，
  // 429 与 5xx → retryable，其余（400 / 401 / 403 / 404）terminal。
  classifyError: function (ctx, resp) {
    var msg = errorMessageOf(resp.body) || (resp.text || "").slice(0, 300);
    var code = errorCodeOf(resp.body);
    var out = { class: classifyOf(code, errorTypeOf(resp.body), msg, resp.status), message: msg || "上游返回 HTTP " + resp.status };
    if (code) {
      out.code = code;
    }
    return out;
  },

  buildCheckRequest: function (ctx) {
    return { method: "GET", path: apiPath(ctx, "/models"), timeout: 15 };
  },

  buildImportRequest: function (ctx, args) {
    return { method: "GET", path: apiPath(ctx, "/models"), timeout: 30 };
  },

  // 只导入图片类模型（dall-e- / gpt-image- / chatgpt-image-）。
  parseImportResponse: function (ctx, resp, args) {
    var list = resp.body && isArray(resp.body.data) ? resp.body.data : [];
    var drafts = [];
    for (var i = 0; i < list.length; i++) {
      var id = list[i] && list[i].id;
      if (typeof id !== "string" || id === "" || seriesOf(id) === "other") {
        continue;
      }
      drafts.push({ upstreamModel: id, kind: "image", label: id });
    }
    return drafts;
  },
};

// ---------------------------------------------------------------------------
// 请求
// ---------------------------------------------------------------------------

// 接口路径 = 渠道设置 pathPrefix + 后半段（如 /images/generations）。
// 前缀没填或只有空白按默认 /v1；"/" 表示不加前缀；缺前导斜杠会补上，末尾斜杠会去掉。
function apiPath(ctx, rest) {
  var settings = ctx.channel && ctx.channel.settings ? ctx.channel.settings : {};
  var prefix = typeof settings.pathPrefix === "string" ? settings.pathPrefix.replace(/^\s+|\s+$/g, "") : "";
  if (prefix === "") {
    prefix = "/v1";
  }
  prefix = prefix.replace(/\/+$/, "");
  if (prefix !== "" && prefix.charAt(0) !== "/") {
    prefix = "/" + prefix;
  }
  return prefix + rest;
}

// aspect_ratio 换算用的 size：dall-e 系只有固定几档，gpt 基础型号收比例字符串（见 sizeFor）。
var SIZES = {
  dalle2: ["1024x1024"],
  dalle3: ["1024x1024", "1792x1024", "1024x1792"],
};

// gpt-image-*-vip / -flare / -sunburst 的像素型号：文档只收像素值，不收 "1:1" 这种比例写法。
// 行是比例，列是 1K / 2K / 4K；1:3 与 3:1 文档只给两档，2K 取 4K 那档。
var GPT_PIXELS = {
  "1:1": ["1024x1024", "2048x2048", "2880x2880"],
  "16:9": ["1280x720", "2048x1152", "3840x2160"],
  "9:16": ["720x1280", "1152x2048", "2160x3840"],
  "4:3": ["1152x864", "2304x1728", "3264x2448"],
  "3:4": ["864x1152", "1728x2304", "2448x3264"],
  "3:2": ["1536x1024", "2048x1360", "3504x2336"],
  "2:3": ["1024x1536", "1360x2048", "2336x3504"],
  "5:4": ["1120x896", "2240x1792", "3200x2560"],
  "4:5": ["896x1120", "1792x2240", "2560x3200"],
  "21:9": ["1456x624", "2912x1248", "3840x1648"],
  "9:21": ["624x1456", "1248x2912", "1648x3840"],
  "1:3": ["688x2048", "1280x3840", "1280x3840"],
  "3:1": ["2048x688", "3840x1280", "3840x1280"],
  "2:1": ["1536x768", "3072x1536", "3840x1920"],
  "1:2": ["768x1536", "1536x3072", "1920x3840"],
};

// 分辨率档位 → GPT_PIXELS 的列。
var LEVELS = { "1k": 0, "2k": 1, "4k": 2 };

// 按模型名前缀判断系列：dalle2 / dalle3 / gpt（gpt-image- 与 chatgpt-image-）/ other。
function seriesOf(model) {
  var s = String(model || "").toLowerCase();
  if (/^dall-e-2/.test(s)) {
    return "dalle2";
  }
  if (/^dall-e-3/.test(s)) {
    return "dalle3";
  }
  if (/^(gpt-image-|chatgpt-image-)/.test(s)) {
    return "gpt";
  }
  return "other";
}

// 像素型号：只收像素尺寸，比例要自己换算。
function pixelOnlyOf(model) {
  return /(-vip|-flare|-sunburst)$/i.test(String(model || ""));
}

function refFormatOf(ctx) {
  var settings = ctx.channel && ctx.channel.settings ? ctx.channel.settings : {};
  return String(settings.refFormat || "dataUrl").toLowerCase() === "url" ? "url" : "dataUrl";
}

function flavorOf(ctx) {
  var settings = ctx.channel && ctx.channel.settings ? ctx.channel.settings : {};
  return String(settings.flavor || "openai").toLowerCase() === "native" ? "native" : "openai";
}

function buildGenerateRequest(ctx) {
  var input = ctx.input || {};
  var model = ctx.model.upstreamModel;
  var series = seriesOf(model);
  var prompt = requirePrompt(input, model);

  var body = { model: model, prompt: prompt };
  var n = imageCount(input, series, model);
  if (n !== undefined) {
    body.n = n;
  }
  var size = sizeFor(series, model, input);
  if (size) {
    body.size = size;
  }
  var quality = firstString(input.quality);
  if (quality && series !== "dalle2") {
    body.quality = quality;
  }
  var background = firstString(input.background);
  if (background) {
    body.background = background;
  }
  var format = firstString(input.output_format, input.outputFormat);
  if (format) {
    body.output_format = format;
  }
  var style = firstString(input.style);
  if (style && (series === "dalle3" || series === "other")) {
    body.style = style;
  }
  if (series === "dalle2" || series === "dalle3") {
    body.response_format = "url"; // gpt-image 系发这个字段官方会 400，所以只对 dall-e 发
  }
  return { method: "POST", path: apiPath(ctx, "/images/generations"), json: body, responseType: "image_json", timeout: 120 };
}

// 原生接口（渠道 flavor=native，base_url 填上游根地址）：
// 文生图与图生图同一条 /api/generate，参考图放 images 数组（公网 URL 或 base64），分辨率用 imageSize 档位。
function buildNativeRequest(ctx) {
  var input = ctx.input || {};
  var model = ctx.model.upstreamModel;
  var prompt = requirePrompt(input, model);
  var body = { model: model, prompt: prompt, replyType: "json" };

  var images = refList(input.images);
  if (images.length > 0) {
    var format = refFormatOf(ctx);
    var refs = [];
    for (var i = 0; i < images.length; i++) {
      refs.push({ __fileRef: images[i], as: format });
    }
    body.images = refs;
  }
  var ratio = firstString(input.aspect_ratio, input.ratio);
  if (ratio) {
    body.aspectRatio = ratio;
  }
  var level = levelOf(firstString(input.resolution, input.image_size));
  if (level !== undefined) {
    body.imageSize = ["1K", "2K", "4K"][level];
  }
  var quality = firstString(input.quality);
  if (quality) {
    body.quality = quality;
  }
  var background = firstString(input.background);
  if (background) {
    body.background = background;
  }
  var format = firstString(input.output_format, input.outputFormat);
  if (format) {
    body.outputFormat = format;
  }
  return { method: "POST", path: apiPath(ctx, "/api/generate"), json: body, responseType: "image_json", timeout: 600 };
}

function buildEditRequest(ctx) {
  var input = ctx.input || {};
  var model = ctx.model.upstreamModel;
  var series = seriesOf(model);
  var prompt = requirePrompt(input, model);
  var images = refList(input.images);

  if (series === "dalle3") {
    throw new Error(model + " 不支持图片编辑，不能带参考图");
  }
  if (series === "dalle2" && images.length > 1) {
    throw new Error(model + " 编辑只支持 1 张参考图");
  }

  var fields = { model: model, prompt: prompt };
  var n = imageCount(input, series, model);
  if (n !== undefined) {
    fields.n = String(n);
  }
  var size = sizeFor(series, model, input);
  if (size) {
    fields.size = size;
  }
  var quality = firstString(input.quality);
  if (quality && series !== "dalle2") {
    fields.quality = quality;
  }
  var format = firstString(input.output_format, input.outputFormat);
  if (format) {
    fields.output_format = format;
  }
  if (series === "dalle2") {
    fields.response_format = "url";
  }

  // gpt-image 系固定用 image[]（可多张）；其它系列一张用 image，多张用 image[]
  var partName = series === "gpt" || images.length > 1 ? "image[]" : "image";
  var parts = [];
  for (var i = 0; i < images.length; i++) {
    parts.push({ name: partName, fileRef: images[i] });
  }
  return { method: "POST", path: apiPath(ctx, "/images/edits"), multipart: { fields: fields, parts: parts }, responseType: "image_json", timeout: 120 };
}

function requirePrompt(input, model) {
  var prompt = input.prompt === undefined || input.prompt === null ? "" : String(input.prompt);
  if (prompt === "") {
    throw new Error(model + " 需要提示词");
  }
  return prompt;
}

// 出图张数：用户没给就不发（上游默认 1）；给了必须是 1-10 的整数，dall-e-3 只能 1。
function imageCount(input, series, model) {
  var n = typeof input.count === "number" ? input.count : typeof input.n === "number" ? input.n : undefined;
  if (n === undefined) {
    return undefined;
  }
  var max = series === "dalle3" ? 1 : 10;
  if (n !== Math.floor(n) || n < 1 || n > max) {
    throw new Error(model + " 一次出图张数必须是 1 到 " + max + " 的整数");
  }
  return n;
}

// size 怎么给，按系列走不同规则（依据上游接口文档）：
//   - 用户显式给了 size 就原样用；
//   - 像素型号（vip / flare / sunburst）只收像素值，用 aspect_ratio + resolution 查 GPT_PIXELS 表；
//   - gpt 基础型号（2 / 2.5 / 2.6）与 nano-banana 系收比例字符串，直接用 "16:9"；
//   - dall-e 系只有固定几档，按比例选最接近的；
//   - 都没有就不发，让上游用默认。
function sizeFor(series, model, input) {
  var size = firstString(input.size);
  if (size) {
    return size;
  }
  var raw = firstString(input.aspect_ratio, input.ratio);
  if (!raw) {
    return "";
  }
  if (raw.toLowerCase() === "auto" || raw.toLowerCase() === "adaptive") {
    return "auto";
  }
  var ratio = parseRatio(raw);
  if (!ratio) {
    return "";
  }
  if (series === "dalle2") {
    return "1024x1024";
  }
  if (series === "dalle3") {
    return nearestSize(SIZES.dalle3, ratio);
  }
  if (series === "gpt" && pixelOnlyOf(model)) {
    var level = levelOf(firstString(input.resolution, input.image_size));
    return pixelSize(raw, level === undefined ? 0 : level);
  }
  // gpt 基础型号与 nano-banana 系：文档明确收比例格式（如 "16:9"），原样发
  return raw;
}

// 比例在像素表里没有时，退到 1K 那一列并挑最接近的一档。
function pixelSize(raw, level) {
  var row = GPT_PIXELS[raw] || GPT_PIXELS[normalizeRatio(raw)];
  if (row) {
    return row[level] || row[0];
  }
  return nearestSize(["1024x1024", "2048x2048", "2880x2880"], parseRatio(raw) || 1);
}

// "2K" / "2k" / "2" → 1；不是档位返回 undefined。
function levelOf(v) {
  var s = String(v === undefined || v === null ? "" : v).toLowerCase().replace(/\s+/g, "");
  if (s === "1k" || s === "1") {
    return LEVELS["1k"];
  }
  if (s === "2k" || s === "2") {
    return LEVELS["2k"];
  }
  if (s === "4k" || s === "4") {
    return LEVELS["4k"];
  }
  return undefined;
}

// 把 "1x1" / "16 x 9" 之类写法收敛成表里的键。
function normalizeRatio(raw) {
  var m = /^(\d+(?:\.\d+)?)\s*[:x*]\s*(\d+(?:\.\d+)?)$/.exec(String(raw || "").trim());
  if (!m) {
    return "";
  }
  return m[1] + ":" + m[2];
}

function nearestSize(list, ratio) {
  var best = list[0];
  var bestDiff = Infinity;
  for (var i = 0; i < list.length; i++) {
    var m = /^(\d+)x(\d+)$/.exec(list[i]);
    if (!m) {
      continue;
    }
    var diff = Math.abs(Math.log(ratio / (Number(m[1]) / Number(m[2]))));
    if (diff < bestDiff - 1e-9) {
      best = list[i];
      bestDiff = diff;
    }
  }
  return best;
}

// "16:9" -> 1.777…；不是 W:H 形式（如 adaptive）返回 0。
function parseRatio(v) {
  var m = /^(\d+(?:\.\d+)?)\s*[:x*]\s*(\d+(?:\.\d+)?)$/.exec(String(v === undefined || v === null ? "" : v).trim());
  if (!m) {
    return 0;
  }
  var a = parseFloat(m[1]);
  var b = parseFloat(m[2]);
  return a > 0 && b > 0 ? a / b : 0;
}

// ---------------------------------------------------------------------------
// 响应
// ---------------------------------------------------------------------------

// 图片 URL 作为 url 产物，宿主保存的 base64 图片按受控索引引用。
// 兼容两种响应：OpenAI 兼容的 {data:[{url|b64_json}]} 与原生的 {status, results:[{url}]}。
function parseImageResponse(body) {
  var list = isArray(body.data) ? body.data : isArray(body.results) ? body.results : [];
  var outputs = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item) {
      continue;
    }
    if (typeof item.url === "string" && /^https?:\/\//i.test(item.url)) {
      outputs.push({ type: "url", url: item.url, media_type: "image", mime: mimeOfImage(item.url) });
    } else if (typeof item.asset_index === "number") {
      outputs.push({ type: "asset", asset_index: item.asset_index });
    }
  }
  if (outputs.length > 0) {
    return { status: "succeeded", outputs: outputs };
  }
  var msg = errorMessageOf(body);
  if (msg) {
    return failedWith(classifyOf(errorCodeOf(body), errorTypeOf(body), msg, 200), msg, errorCodeOf(body));
  }
  return failedWith("terminal", "上游没有返回图片");
}

function mimeOfImage(url) {
  var m = /\.([a-z0-9]{2,5})(?:\?|#|$)/i.exec(url);
  var ext = m ? m[1].toLowerCase() : "";
  if (ext === "jpg" || ext === "jpeg") {
    return "image/jpeg";
  }
  if (ext === "webp") {
    return "image/webp";
  }
  if (ext === "gif") {
    return "image/gif";
  }
  return "image/png";
}

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

function failedWith(cls, message, code) {
  var err = { class: cls, message: message };
  if (code) {
    err.code = code;
  }
  return { status: "failed", error: err };
}

// 错误分类（HTTP 非 2xx 与 200 + error 体共用）：额度 / 账单 → provider_balance；内容策略 → moderation；
// 429 与 5xx → retryable；其余 terminal（显式给出，避免宿主默认规则按文案里的 quota / credit 之类的词误判）。
function classifyOf(code, type, msg, status) {
  var c = String(code || "").toLowerCase();
  var t = String(type || "").toLowerCase();
  var lower = String(msg || "").toLowerCase();
  if (c === "insufficient_quota" || t === "insufficient_quota" || /billing/.test(c) || /billing/.test(t) || /billing hard limit|exceeded your current quota/.test(lower)) {
    return "provider_balance";
  }
  if (c === "content_policy_violation" || c === "moderation_blocked" || /content[ _-]?policy|safety system/.test(lower)) {
    return "moderation";
  }
  if (status === 429 || status >= 500) {
    return "retryable";
  }
  return "terminal";
}

// 从响应里取错误信息：兼容 {error:{message,type,code}} 与 {error:"..."}。
function errorMessageOf(body) {
  if (!body || typeof body !== "object") {
    return "";
  }
  var e = body.error;
  if (e && typeof e === "object" && typeof e.message === "string" && e.message) {
    return e.message;
  }
  if (typeof e === "string" && e) {
    return e;
  }
  return "";
}

function errorCodeOf(body) {
  var e = body && typeof body === "object" ? body.error : null;
  return e && typeof e === "object" && typeof e.code === "string" ? e.code : "";
}

function errorTypeOf(body) {
  var e = body && typeof body === "object" ? body.error : null;
  return e && typeof e === "object" && typeof e.type === "string" ? e.type : "";
}

function refList(v) {
  return isArray(v) ? v : [];
}

function firstString() {
  for (var i = 0; i < arguments.length; i++) {
    if (typeof arguments[i] === "string" && arguments[i] !== "") {
      return arguments[i];
    }
  }
  return "";
}

function isArray(v) {
  return Object.prototype.toString.call(v) === "[object Array]";
}
