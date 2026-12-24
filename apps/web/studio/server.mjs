import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const origin = readOrigin("CREATIVE_STUDIO_ORIGIN");
const provider = readOrigin("SUB2API_ORIGIN");
const embedOrigins = [provider];
if (process.env.SUB2API_EXTRA_EMBED_ORIGIN) {
    const extra = readOrigin("SUB2API_EXTRA_EMBED_ORIGIN");
    if (extra !== provider) embedOrigins.push(extra);
}
const upstreamOrigin = process.env.SUB2API_INTERNAL_ORIGIN ? readOrigin("SUB2API_INTERNAL_ORIGIN") : provider;
const secret = process.env.CREATIVE_STUDIO_SECRET;
const catalog = process.env.CREATIVE_STUDIO_CATALOG_FILE
    ? JSON.parse(await readFile(process.env.CREATIVE_STUDIO_CATALOG_FILE, "utf8"))
    : {};
if (!secret || secret.length < 32) throw new Error("CREATIVE_STUDIO_SECRET is required");

const databaseFile = process.env.CREATIVE_STUDIO_DATABASE_FILE || "./creative-studio.sqlite";
await mkdir(dirname(databaseFile), { recursive: true });
const database = new DatabaseSync(databaseFile);
database.exec("PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS creative_studio_preferences (user_id TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
const preferenceKeys = new Set(["agentSettings", "model", "imageModel", "videoModel", "textModel", "audioModel", "audioVoice", "audioFormat", "audioSpeed", "audioInstructions", "videoSize", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark", "videoMode", "systemPrompt", "reasoningEffort", "quality", "size", "background", "count", "canvasImageCount", "autoFocusOnSelect", "generationOptions"]);

const actions = new Map([
    ["v1/responses", "text"],
    ["v1/chat/completions", "text"],
    ["v1/messages", "text"],
    ["v1/images/generations", "image"],
    ["v1/images/edits", "image"],
    ["v1beta/models/:model:generateContent", "image"],
    ["v1beta/models/:model:streamGenerateContent", "text"],
    ["v1/audio/generations", "audio"],
    ["v1/videos", "video"],
    ["v1/videos/generations", "video"],
    ["v1/audio/speech", "audio"],
]);
for (const [group, models] of Object.entries(catalog)) {
    if (!/^\d+$/.test(group) || !Array.isArray(models)
        || models.some(({ name, capability, scriptId, endpoints }) => typeof name !== "string" || !name
            || typeof scriptId !== "string" || !Array.isArray(endpoints) || !endpoints.length
            || endpoints.some((path) => actions.get(path) !== capability))
        || new Set(models.map(({ name }) => name)).size !== models.length) {
        throw new Error("Invalid Creative Studio model catalog");
    }
}

const grantCookie = "__Host-ciyuan-session";
const stateCookie = "__Host-ciyuan-login";
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function readOrigin(variable) {
    const value = process.env[variable];
    const url = new URL(value);
    if (url.protocol !== "https:" || value !== url.origin || value.includes("*")) throw new Error(`Invalid ${variable}`);
    return url.origin;
}

function safeReturn(value) {
    if (!value?.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f]/.test(value)) return "/";
    const url = new URL(value, origin);
    return url.origin === origin && !url.pathname.startsWith("/api/") ? url.pathname + url.search : "/";
}

function sessionCookie(name, value, clear = false) {
    return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax${clear ? "; Max-Age=0" : ""}`;
}

function cookies(req) {
    return Object.fromEntries((req.headers.cookie || "").split(";").flatMap((pair) => {
        const pos = pair.indexOf("=");
        return pos === -1 ? [] : [[pair.slice(0, pos).trim(), pair.slice(pos + 1)]];
    }));
}

function json(res, status, data) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
}

function normalizePreferences(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { selectedGroups: [], config: {} };
    const selectedGroups = Array.isArray(value.selectedGroups)
        ? [...new Set(value.selectedGroups.filter((id) => typeof id === "string" && /^\d+$/.test(id)))].slice(0, 100)
        : [];
    const config = value.config && typeof value.config === "object" && !Array.isArray(value.config)
        ? Object.fromEntries(Object.entries(value.config).filter(([key]) => preferenceKeys.has(key)))
        : {};
    return { selectedGroups, config };
}

function readPreferences(userId) {
    const row = database.prepare("SELECT value FROM creative_studio_preferences WHERE user_id = ?").get(userId);
    if (!row || typeof row.value !== "string") return { selectedGroups: [], config: {}, hasPreferences: false };
    try {
        return { ...normalizePreferences(JSON.parse(row.value)), hasPreferences: true };
    } catch {
        return { selectedGroups: [], config: {}, hasPreferences: false };
    }
}

function writePreferences(userId, value) {
    const preferences = normalizePreferences(value);
    const serialized = JSON.stringify(preferences);
    if (serialized.length > 128 * 1024) throw new StudioError(413, "配置内容过大");
    database.prepare("INSERT INTO creative_studio_preferences (user_id, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(userId, serialized, Date.now());
    return preferences;
}

async function sessionUser(options) {
    const session = await control("/session", { grant: options.grant, signal: options.signal });
    const userId = String(session?.user_id ?? "");
    if (!/^\d+$/.test(userId)) throw new StudioError(502, "无法确认当前账号");
    return userId;
}

async function requestJson(req, signal) {
    const length = Number(req.headers["content-length"] || 0);
    if (length > 128 * 1024) throw new StudioError(413, "配置内容过大");
    const input = new Request(origin, { method: req.method, headers: { "content-type": req.headers["content-type"] || "application/json" }, body: Readable.toWeb(req), duplex: "half", signal });
    const text = await input.text();
    if (text.length > 128 * 1024) throw new StudioError(413, "配置内容过大");
    try {
        return JSON.parse(text);
    } catch {
        throw new StudioError(400, "配置格式无效");
    }
}

function redirect(res, target, cookie) {
    res.writeHead(303, { Location: target, ...(cookie ? { "Set-Cookie": cookie } : {}) });
    res.end();
}

function upstream(path, init, signal) {
    return fetch(upstreamOrigin + path, { ...init, redirect: "error", signal });
}

async function control(path, { grant, signal, method = "GET", body, user } = {}) {
    const headers = {
        Authorization: `Bearer ${secret}`,
        "Accept-Language": "zh-CN",
        "X-Creative-Studio-Application": "canvas",
    };
    if (grant) headers["X-Creative-Studio-Grant"] = grant;
    if (user) headers["X-Creative-Studio-User"] = user;
    if (body) headers["Content-Type"] = "application/json";
    const response = await upstream("/api/v1/creative-studio" + path, { method, headers, body: body && JSON.stringify(body) }, signal);
    if (response.status === 204) return null;
    const value = await response.json().catch(() => null);
    if (response.status === 409 && !value) throw new StudioError(409, "创意坊账号已切换", "account_changed");
    if (!response.ok) throw new StudioError(response.status, value?.message);
    if (path.endsWith("/models")) {
        return { data: value.data, platform: response.headers.get("X-Creative-Studio-Group-Platform") };
    }
    return value.data;
}

class StudioError extends Error {
    constructor(status, message = "词元互联暂时无法处理请求", code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function gatewayHeaders(key, original) {
    const headers = new Headers({ Authorization: `Bearer ${key}` });
    for (const name of ["content-type", "accept", "anthropic-version", "anthropic-beta", "openai-beta", "idempotency-key", "range"]) {
        if (original[name]) headers.set(name, original[name]);
    }
    return headers;
}

async function sendUpstream(res, response, signal) {
    const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!/^(?:application\/(?:json|octet-stream|problem\+json)|text\/(?:event-stream|plain)|(?:audio|video)\/[a-z0-9.+-]+|image\/(?:avif|webp|jpeg|png|gif))$/.test(mime)) {
        await response.body?.cancel();
        throw new StudioError(502, "模型服务返回了不受支持的媒体类型");
    }
    const headers = {};
    for (const name of ["content-type", "content-range", "accept-ranges", "retry-after", "x-request-id"]) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
    }
    res.writeHead(response.status, headers);
    if (response.body) await pipeline(Readable.fromWeb(response.body), res, { signal });
    else res.end();
}

function modelProtocol(name, platform, media, configured) {
    if (platform === "imagevideo") {
        if (!media) return null;
        const operations = new Set(Array.isArray(media.operations) ? media.operations : []);
        if (media.media_type === "image" && operations.has("image")) {
            const endpoints = ["v1/images/generations"];
            if (operations.has("image_edit")) endpoints.push("v1/images/edits");
            return { capability: "image", scriptId: "studio-async-image", endpoints };
        }
        if (media.media_type === "image" && operations.has("gemini_image")) {
            return { capability: "image", scriptId: "gemini-image", endpoints: ["v1beta/models/:model:generateContent"] };
        }
        if (media.media_type === "video" && operations.has("video")) {
            return { capability: "video", scriptId: "studio-async-video", endpoints: ["v1/videos"] };
        }
        if (media.media_type === "audio" && operations.has("speech")) {
            return { capability: "audio", scriptId: "studio-async-speech", endpoints: ["v1/audio/speech"] };
        }
        if (media.media_type === "audio" && operations.has("audio")) {
            return { capability: "audio", scriptId: "studio-async-audio", endpoints: ["v1/audio/generations"] };
        }
        return null;
    }
    if (configured) return configured;
    const model = name.toLowerCase();
    if (platform === "gemini") {
        if (media?.media_type === "image" && media.operations.includes("image") || /^(?:gemini.*(?:image|nano-banana)|imagen)/.test(model)) {
            return { capability: "image", scriptId: "gemini-image", endpoints: ["v1beta/models/:model:generateContent"] };
        }
        if (!media && /^gemini[-.]/.test(model)) {
            return { capability: "text", scriptId: "gemini-text", endpoints: ["v1beta/models/:model:streamGenerateContent"] };
        }
        if (media) return null;
    }
    if (media?.media_type === "image" && media.operations.includes("image") ||
        /^gpt-image-[\w.-]+$/.test(model) && platform === "openai") {
        const endpoints = ["v1/images/generations"];
        if (!media || media.operations.includes("image_edit")) endpoints.push("v1/images/edits");
        return { capability: "image", scriptId: "openai-image", endpoints };
    }
    if (media?.media_type === "video" && media.operations.includes("video")) {
        return { capability: "video", scriptId: "openai-video", endpoints: ["v1/videos"] };
    }
    if (media || /embed|rerank|moderation|tts|audio|transcri|whisper|image|sora/.test(model)) return null;
    if ((platform === "anthropic" || platform === "composite") && /^claude[-.]/.test(model)) {
        return { capability: "text", scriptId: "anthropic-text", endpoints: ["v1/messages"] };
    }
    if (["openai", "composite"].includes(platform) && /^(?:gpt-[56](?:[.-]|$)|o[134](?:-|$))/.test(model)) {
        return { capability: "text", scriptId: "openai-text", endpoints: ["v1/responses"] };
    }
    if (["openai", "composite", "grok", "deepseek"].includes(platform) && /^(?:deepseek[-.]|gpt-4(?:[o.-]|$)|grok[-.]|qwen[-.]|kimi[-.]|glm[-.]|doubao[-.]|gemini[-.])/.test(model)) {
        return { capability: "text", scriptId: "openai-chat-text", endpoints: ["v1/chat/completions"] };
    }
    return null;
}

async function modelsFor(group, options, priced) {
    const [listing, plaza] = await Promise.all([
        control(`/groups/${group}/models`, options),
        control("/pricing", options).catch(() => null),
    ]);
    const details = plaza?.groups?.find(({ id }) => String(id) === group);
    const quotes = new Map(details?.models?.map((model) => [model.name, model]));
    const media = new Map(details?.media_models?.map((model) => [model.model, model]));
    const configured = new Map((catalog[group] ?? []).map((model) => [model.name, model]));
    const names = new Set(listing.data.map(({ id }) => id).filter((id) => typeof id === "string" && id));
    return [...names].map((name) => {
        const protocol = modelProtocol(name, listing.platform, media.get(name), configured.get(name));
        const quote = quotes.get(name);
        const pricing = quote?.pricing && /^[A-Z]{3}$/.test(quote.sale_currency)
            ? { ...quote.pricing, currency: quote.sale_currency, unit: quote.billing_unit }
            : null;
        if (priced) return {
            name, capability: protocol?.capability ?? media.get(name)?.media_type ?? null,
            scriptId: protocol?.scriptId, pricing,
        };
        return { name, protocol };
    });
}

async function modelBody(req, signal, pathModel) {
    const contentType = req.headers["content-type"] || "";
    const input = new Request(origin, { method: "POST", headers: { "content-type": contentType }, body: Readable.toWeb(req), duplex: "half", signal });
    try {
        if (!pathModel && contentType.startsWith("multipart/form-data;")) {
            const form = await input.formData();
            const models = form.getAll("model");
            if (models.length !== 1 || typeof models[0] !== "string") throw new Error("Invalid model");
            return [models[0], form];
        }
        if (contentType.startsWith("application/json")) {
            const body = await input.json();
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid request body");
            if (pathModel && body.model !== undefined && body.model !== pathModel) throw new Error("Conflicting models");
            return [pathModel ?? body.model, JSON.stringify(body)];
        }
    } catch {
        signal.throwIfAborted();
    }
    throw new StudioError(400, "模型请求格式无效");
}

async function serve(req, res, signal) {
    const url = new URL(req.url, origin);
    const cookie = cookies(req);
    const grant = cookie[grantCookie];
    const method = req.method;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (method === "GET" && url.pathname === "/api/studio/embed") {
        const state = randomBytes(32).toString("base64url");
        const pending = encodeURIComponent(JSON.stringify([state, safeReturn(url.searchParams.get("return")), "embed"]));
        res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${state}'; frame-ancestors ${embedOrigins.join(" ")}`,
            "Set-Cookie": sessionCookie(stateCookie, pending),
        });
        res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>词元创意坊</title><p role="status">正在连接词元创意坊…</p>
            <script nonce="${state}">
                const origins = ${JSON.stringify(embedOrigins)};
                const ancestor = location.ancestorOrigins?.[0];
                // no-referrer 可能隐藏父页面来源，此时由浏览器逐一匹配指定的目标。
                for (const target of origins.includes(ancestor) ? [ancestor] : origins) {
                    window.parent.postMessage({ type: "creative-studio:authorize", state: "${state}" }, target);
                }
            </script></html>`);
        return;
    }
    if (method === "GET" && url.pathname === "/api/studio/login") {
        const next = safeReturn(url.searchParams.get("return"));
        const state = randomBytes(32).toString("base64url");
        const pending = encodeURIComponent(JSON.stringify([state, next]));
        const launch = new URL("/creative-studio", provider);
        launch.searchParams.set("state", state);
        launch.searchParams.set("application", "canvas");
        launch.searchParams.set("callback_path", "/api/studio/callback");
        if (url.searchParams.get("switch") === "1") launch.searchParams.set("switch_account", "1");
        return redirect(res, launch.href, sessionCookie(stateCookie, pending));
    }
    if (url.pathname === "/api/studio/callback" && (method === "GET" || method === "POST")) {
        let state, code, next = "/";
        if (method === "GET") {
            const ticket = req.headers["x-desktop-handoff"] ?? "";
            if (req.headers.origin || req.headers["sec-fetch-mode"] !== "navigate" || !/^[\w-]{43}\.[\w-]{43}$/.test(ticket)) {
                throw new StudioError(403, "请从桌面客户端重新打开词元创意坊");
            }
            [code, state] = ticket.split(".");
        } else {
            if (!embedOrigins.includes(req.headers.origin) || !cookie[stateCookie] || !req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) {
                throw new StudioError(403, "登录请求无效");
            }
            let mode;
            [state, next, mode] = JSON.parse(decodeURIComponent(cookie[stateCookie]));
            if (mode !== "embed" && req.headers.origin !== provider) throw new StudioError(403, "登录请求无效");
            const input = new Request(origin, { method, headers: { "content-type": req.headers["content-type"] }, body: Readable.toWeb(req), duplex: "half", signal });
            const form = await input.formData();
            code = form.get("code");
            if (typeof code !== "string" || !tokenPattern.test(code) || form.get("state") !== state || !tokenPattern.test(state)) {
                throw new StudioError(403, "登录请求无效");
            }
        }
        let exchange;
        try {
            exchange = await control("/exchange", { method: "POST", body: { code, state }, signal });
        } catch (error) {
            if (error instanceof StudioError && [400, 401, 410].includes(error.status)) return redirect(res, "/?login=expired", sessionCookie(stateCookie, "", true));
            throw error;
        }
        if (grant && tokenPattern.test(grant)) {
            await control("/logout", { grant, signal, method: "POST" }).catch((error) => {
                if (error.status !== 401) throw error;
            });
        }
        return redirect(res, safeReturn(next), [sessionCookie(grantCookie, exchange.grant), sessionCookie(stateCookie, "", true)]);
    }
    if (["POST", "PUT"].includes(method) && req.headers.origin !== origin) throw new StudioError(403, "请求来源无效");
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") throw new StudioError(403, "请求来源无效");
    if (!grant || !tokenPattern.test(grant)) throw new StudioError(401, "请使用词元互联账号登录");
    const options = { grant, signal, user: req.headers["x-creative-studio-user"] };
    if (method === "GET" && url.pathname === "/api/studio/session") {
        return json(res, 200, { ...await control("/session", options), provider });
    }
    if (method === "POST" && url.pathname === "/api/studio/logout") {
        await control("/logout", { ...options, method }).catch((error) => {
            if (error.status !== 401) throw error;
        });
        res.setHeader("Set-Cookie", sessionCookie(grantCookie, "", true));
        res.writeHead(204).end();
        return;
    }
    if (method === "GET" && url.pathname === "/api/studio/account") {
        return json(res, 200, await control("/account", options));
    }
    if (url.pathname === "/api/studio/preferences" && (method === "GET" || method === "PUT")) {
        const userId = await sessionUser(options);
        if (method === "GET") return json(res, 200, readPreferences(userId));
        return json(res, 200, writePreferences(userId, await requestJson(req, signal)));
    }
    if (method === "GET" && url.pathname === "/api/studio/groups") {
        const [groups, rates] = await Promise.all([control("/groups", options), control("/rates", options)]);
        return json(res, 200, groups.map((group) => ({
            id: String(group.id), name: group.name, platform: group.platform, rate: group.effective_rate_multiplier ?? rates?.[group.id] ?? group.rate_multiplier,
            imageRate: group.image_rate_independent ? group.image_rate_multiplier : null,
            videoRate: group.video_rate_independent ? group.video_rate_multiplier : null,
            subscription: group.subscription_type === "subscription", peak: group.peak_rate_enabled ? {
                start: group.peak_start, end: group.peak_end, rate: group.peak_rate_multiplier,
            } : null,
        })));
    }
    const target = url.pathname.match(/^\/api\/studio\/users\/(\d+)\/groups\/(\d+)\/(.+)$/);
    if (!target) throw new StudioError(404, "分组或接口当前未开放");
    const [, user, group, endpoint] = target;
    const connecting = method === "POST" && endpoint === "connect";
    const listing = method === "GET" && endpoint === "models";
    const task = method === "GET" && /^v1\/(?:videos\/(?:generations\/)?[\w-]+(?:\/content)?|tasks\/mt_[\w-]+(?:\/artifacts\/[\w-]+\/content)?)$/.test(endpoint);
    const geminiRequest = method === "POST" && endpoint.match(/^v1beta\/models\/([\w.-]+):(generateContent|streamGenerateContent)$/);
    let query = "";
    if (geminiRequest && url.searchParams.size) {
        if (geminiRequest[2] !== "streamGenerateContent" || url.searchParams.size !== 1 || url.searchParams.get("alt") !== "sse") {
            throw new StudioError(400, "Gemini 请求参数无效");
        }
        query = "?alt=sse";
    }
    const supported = connecting || listing || task || method === "POST" && (actions.has(endpoint) || Boolean(geminiRequest));
    if (!supported) {
        throw new StudioError(404, "接口当前未开放");
    }
    const groupOptions = { ...options, user };
    const keyRequest = () => control(`/groups/${group}/key?create=${Number(connecting)}`, { ...options, user, method: "POST" });
    if (listing) return json(res, 200, await modelsFor(group, groupOptions, true));
    if (connecting) {
        const available = await modelsFor(group, groupOptions, true);
        if (!available.some(({ scriptId }) => scriptId)) throw new StudioError(422, "此分组暂无可用于创作的模型");
        await keyRequest();
        return json(res, 200, available);
    }
    let body;
    if (!task) {
        const [model, input] = await modelBody(req, signal, geminiRequest?.[1]);
        const available = await modelsFor(group, groupOptions, false);
        const protocolEndpoint = geminiRequest ? `v1beta/models/:model:${geminiRequest[2]}` : endpoint;
        if (!available.find(({ name }) => name === model)?.protocol?.endpoints.includes(protocolEndpoint)) {
            throw new StudioError(422, "此模型在当前分组未开放该调用方式");
        }
        body = input;
    }
    const { key } = await keyRequest();
    const headers = gatewayHeaders(key, req.headers);
    if (body instanceof FormData) headers.delete("content-type");
    const response = await upstream("/" + endpoint + query, { method, headers, body }, signal);
    if (!response.ok && [401, 402, 403, 429].includes(response.status)) {
        const data = await response.json().catch(() => null);
        const explanation = data?.error?.message ?? data?.message;
        throw new StudioError(response.status === 401 ? 409 : response.status,
            typeof explanation === "string" ? explanation.replaceAll(key, "[已隐藏]") : "词元互联拒绝此请求，请检查分组、余额、订阅或额度");
    }
    return sendUpstream(res, response, signal);
}

const server = createServer((req, res) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    serve(req, res, abort.signal).catch((error) => {
        if (abort.signal.aborted || res.headersSent) return res.destroy();
        const status = error instanceof StudioError ? error.status : 502;
        json(res, status, { error: { message: error instanceof StudioError ? error.message : "词元互联服务暂时不可用", code: error.code } });
    });
});
server.listen(process.env.PORT || 3107, "0.0.0.0");
