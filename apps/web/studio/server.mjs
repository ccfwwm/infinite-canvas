import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const origin = readOrigin("CREATIVE_STUDIO_ORIGIN");
const provider = readOrigin("SUB2API_ORIGIN");
const upstreamOrigin = process.env.SUB2API_INTERNAL_ORIGIN ? readOrigin("SUB2API_INTERNAL_ORIGIN") : provider;
const secret = process.env.CREATIVE_STUDIO_SECRET;
const catalog = process.env.CREATIVE_STUDIO_CATALOG_FILE
    ? JSON.parse(await readFile(process.env.CREATIVE_STUDIO_CATALOG_FILE, "utf8"))
    : {};
if (!secret || secret.length < 32) throw new Error("CREATIVE_STUDIO_SECRET is required");

const actions = new Map([
    ["v1/responses", "text"],
    ["v1/chat/completions", "text"],
    ["v1/messages", "text"],
    ["v1/images/generations", "image"],
    ["v1/images/edits", "image"],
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
    if (url.protocol !== "https:" || value !== url.origin) throw new Error(`Invalid ${variable}`);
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

function redirect(res, target, cookie) {
    res.writeHead(303, { Location: target, ...(cookie ? { "Set-Cookie": cookie } : {}) });
    res.end();
}

function upstream(path, init, signal) {
    return fetch(upstreamOrigin + path, { ...init, redirect: "error", signal });
}

async function control(path, { grant, signal, method = "GET", body, user } = {}) {
    const headers = { Authorization: `Bearer ${secret}`, "Accept-Language": "zh-CN" };
    if (grant) headers["X-Creative-Studio-Grant"] = grant;
    if (user) headers["X-Creative-Studio-User"] = user;
    if (body) headers["Content-Type"] = "application/json";
    const response = await upstream("/api/v1/creative-studio" + path, { method, headers, body: body && JSON.stringify(body) }, signal);
    if (response.status === 204) return null;
    const value = await response.json().catch(() => null);
    if (!response.ok) throw new StudioError(response.status, value?.message);
    return value.data;
}

class StudioError extends Error {
    constructor(status, message = "词元互联暂时无法处理请求") {
        super(message);
        this.status = status;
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
    if (!/^(?:application\/(?:json|octet-stream|problem\+json)|text\/(?:event-stream|plain)|(?:audio|video)\/[a-z0-9.+-]+|image\/(?:webp|jpeg|png|gif))$/.test(mime)) {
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

async function modelsFor(key, group, signal) {
    const upstreamModels = await upstream("/v1/models", { headers: gatewayHeaders(key, {}) }, signal);
    if (!upstreamModels.ok) throw new StudioError(upstreamModels.status, "无法读取分组模型，请在词元互联检查分组和密钥");
    const body = await upstreamModels.json();
    const available = new Set((body.data ?? []).map(({ id }) => id));
    return (catalog[group] ?? []).filter(({ name }) => available.has(name));
}

function modelPrices(group, models, plaza) {
    const quotes = plaza?.groups?.find(({ id }) => String(id) === group)?.models ?? [];
    return models.map(({ name, capability, scriptId }) => {
        const quote = quotes.find((model) => model.name === name);
        const pricing = quote?.pricing && /^[A-Z]{3}$/.test(quote.sale_currency)
            ? { ...quote.pricing, currency: quote.sale_currency, unit: quote.billing_unit }
            : null;
        return { name, capability, scriptId, pricing };
    });
}

async function modelBody(req, signal) {
    const contentType = req.headers["content-type"] || "";
    const input = new Request(origin, { method: "POST", headers: { "content-type": contentType }, body: Readable.toWeb(req), duplex: "half", signal });
    try {
        if (contentType.startsWith("multipart/form-data;")) {
            const form = await input.formData();
            const models = form.getAll("model");
            if (models.length !== 1 || typeof models[0] !== "string") throw new Error("Invalid model");
            return [models[0], form];
        }
        if (contentType.startsWith("application/json")) {
            const body = await input.json();
            return [body.model, JSON.stringify(body)];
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

    if (method === "GET" && url.pathname === "/api/studio/login") {
        const next = safeReturn(url.searchParams.get("return"));
        const state = randomBytes(32).toString("base64url");
        const pending = encodeURIComponent(JSON.stringify([state, next]));
        return redirect(res, provider + "/creative-studio?state=" + state, sessionCookie(stateCookie, pending));
    }
    if (method === "POST" && url.pathname === "/api/studio/callback") {
        if (req.headers.origin !== provider || !cookie[stateCookie] || !req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) {
            throw new StudioError(403, "登录请求无效");
        }
        const input = new Request(origin, { method, headers: { "content-type": req.headers["content-type"] }, body: Readable.toWeb(req), duplex: "half", signal });
        const form = await input.formData();
        const [state, next] = JSON.parse(decodeURIComponent(cookie[stateCookie]));
        const code = form.get("code");
        if (typeof code !== "string" || !tokenPattern.test(code) || form.get("state") !== state || !tokenPattern.test(state)) {
            throw new StudioError(403, "登录请求无效");
        }
        let exchange;
        try {
            exchange = await control("/exchange", { method, body: { code, state }, signal });
        } catch (error) {
            if (error instanceof StudioError && [400, 401, 410].includes(error.status)) return redirect(res, "/?login=expired", sessionCookie(stateCookie, "", true));
            throw error;
        }
        if (grant && tokenPattern.test(grant)) await control("/logout", { grant, signal, method });
        return redirect(res, safeReturn(next), [sessionCookie(grantCookie, exchange.grant), sessionCookie(stateCookie, "", true)]);
    }
    if (method === "POST" && req.headers.origin !== origin) throw new StudioError(403, "请求来源无效");
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") throw new StudioError(403, "请求来源无效");
    if (!grant || !tokenPattern.test(grant)) throw new StudioError(401, "请使用词元互联账号登录");
    const options = { grant, signal, user: req.headers["x-creative-studio-user"] };
    if (method === "GET" && url.pathname === "/api/studio/session") {
        return json(res, 200, { ...await control("/session", options), provider });
    }
    if (method === "POST" && url.pathname === "/api/studio/logout") {
        await control("/logout", { ...options, method });
        res.setHeader("Set-Cookie", sessionCookie(grantCookie, "", true));
        res.writeHead(204).end();
        return;
    }
    if (method === "GET" && url.pathname === "/api/studio/groups") {
        const [groups, rates] = await Promise.all([control("/groups", options), control("/rates", options)]);
        return json(res, 200, groups.filter(({ id }) => Object.hasOwn(catalog, id)).map((group) => ({
            id: String(group.id), name: group.name, rate: rates?.[group.id] ?? group.rate_multiplier,
            imageRate: group.image_rate_independent ? group.image_rate_multiplier : null,
            videoRate: group.video_rate_independent ? group.video_rate_multiplier : null,
            subscription: group.subscription_type === "subscription", peak: group.peak_rate_enabled ? {
                start: group.peak_start, end: group.peak_end, rate: group.peak_rate_multiplier,
            } : null,
        })));
    }
    const target = url.pathname.match(/^\/api\/studio\/users\/(\d+)\/groups\/(\d+)\/(.+)$/);
    if (!target || !Object.hasOwn(catalog, target[2])) throw new StudioError(404, "分组或接口当前未开放");
    const [, user, group, endpoint] = target;
    const connecting = method === "POST" && endpoint === "connect";
    const listing = method === "POST" && endpoint === "models";
    const task = method === "GET" && endpoint.match(/^v1\/videos\/(?:generations\/)?[\w-]+(?:\/content)?$/);
    if (!connecting && !listing && !task && (method !== "POST" || !actions.has(endpoint))) throw new StudioError(404, "接口当前未开放");
    if (task && !catalog[group].some(({ capability }) => capability === "video")) throw new StudioError(404, "此分组未开放视频");
    const keyRequest = () => control(`/groups/${group}/key?create=${Number(connecting)}`, { ...options, user, method: "POST" });
    if (connecting || listing) {
        const [{ key }, plaza] = await Promise.all([
            keyRequest(),
            control("/pricing", { ...options, user }).catch(() => null),
        ]);
        return json(res, 200, modelPrices(group, await modelsFor(key, group, signal), plaza));
    }
    const { key } = await keyRequest();
    const headers = gatewayHeaders(key, req.headers);
    let body;
    if (!task) {
        const [model, input] = await modelBody(req, signal);
        if (!catalog[group].some((entry) => entry.name === model && entry.endpoints.includes(endpoint))) {
            throw new StudioError(422, "此模型在当前分组未开放该调用方式");
        }
        body = input;
        if (body instanceof FormData) headers.delete("content-type");
    }
    const response = await upstream("/" + endpoint, { method, headers, body }, signal);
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
        if (status === 401) res.setHeader("Set-Cookie", sessionCookie(grantCookie, "", true));
        json(res, status, { error: { message: error instanceof StudioError ? error.message : "词元互联服务暂时不可用" } });
    });
});
server.listen(process.env.PORT || 3107, "0.0.0.0");
