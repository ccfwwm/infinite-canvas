import type { ChannelModel, ModelChannel } from "@infinite-canvas/shared/channels";
import type { ModelCapability } from "@infinite-canvas/shared/models";
import type { ChannelAdapter } from "./channels/runtime";

export const creativeStudio = import.meta.env?.VITE_CREATIVE_STUDIO === "1";
export const creativeStudioName = "词元创意坊";
export const creativeStudioIcon = "/creative-studio.png";
export const studioSessionChanges = "creative-studio-session";
export const studioSignedOut = "creative-studio:signed-out";
export const studioSessionExpired = "creative-studio:session-expired";
export const studioAccountChanged = "creative-studio:account-changed";

type StudioSession = { user_id: string; email: string; provider: string };
export let studioSession: StudioSession | undefined;
export let studioSigningOut = false;

export function setStudioSigningOut(value: boolean) {
    studioSigningOut = value;
}

export function setStudioSession(session: StudioSession) {
    studioSession = session;
}

export function studioPreferenceKey(key: string) {
    return creativeStudio ? `creative-studio-v1:${studioSession!.user_id}:${key}` : key;
}

export type StudioConfigPreferences = Record<string, unknown>;
export type StudioPreferences = { selectedGroups: string[]; config: StudioConfigPreferences };

const defaultStudioPreferences: StudioPreferences = { selectedGroups: [], config: {} };
const studioPreferenceKeys = new Set(["agentSettings", "model", "imageModel", "videoModel", "textModel", "audioModel", "audioVoice", "audioFormat", "audioSpeed", "audioInstructions", "videoSize", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark", "videoMode", "systemPrompt", "reasoningEffort", "quality", "size", "background", "count", "canvasImageCount", "autoFocusOnSelect", "generationOptions"]);
let studioPreferences: StudioPreferences = defaultStudioPreferences;
let studioPreferencesLoaded = false;
let preferenceSaveTimer: ReturnType<typeof setTimeout> | undefined;
let preferenceSaveInFlight = false;
let preferenceSaveWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];

function normalizeStudioPreferences(value: unknown): StudioPreferences {
    if (!value || typeof value !== "object" || Array.isArray(value)) return defaultStudioPreferences;
    const input = value as { selectedGroups?: unknown; config?: unknown };
    const selectedGroups = Array.isArray(input.selectedGroups)
        ? [...new Set(input.selectedGroups.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)))].slice(0, 100)
        : [];
    const config = input.config && typeof input.config === "object" && !Array.isArray(input.config)
        ? Object.fromEntries(Object.entries(input.config).filter(([key]) => studioPreferenceKeys.has(key)))
        : {};
    return { selectedGroups, config };
}

export function getStudioConfigPreferences() {
    return studioPreferences.config;
}

export function hasStudioPreferences() {
    return studioPreferencesLoaded;
}

export async function loadStudioPreferences() {
    if (!creativeStudio) return studioPreferences;
    try {
        const value = await studioRequest<StudioPreferences>("/preferences");
        studioPreferences = normalizeStudioPreferences(value);
        studioPreferencesLoaded = (value as StudioPreferences & { hasPreferences?: unknown }).hasPreferences === true;
    } catch {
        // 配置服务暂时不可用时继续使用本地缓存，避免阻塞工作台启动。
    }
    return studioPreferences;
}

function schedulePreferenceSave(delay = 500) {
    if (preferenceSaveTimer) clearTimeout(preferenceSaveTimer);
    preferenceSaveTimer = setTimeout(() => void flushPreferenceSave(), delay);
}

async function flushPreferenceSave() {
    preferenceSaveTimer = undefined;
    if (preferenceSaveInFlight || !preferenceSaveWaiters.length || !creativeStudio) return;
    preferenceSaveInFlight = true;
    const waiters = preferenceSaveWaiters.splice(0);
    const snapshot = structuredClone(studioPreferences);
    try {
        await studioRequest("/preferences", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(snapshot) });
        waiters.forEach(({ resolve }) => resolve());
    } catch (error) {
        waiters.forEach(({ reject }) => reject(error));
    } finally {
        preferenceSaveInFlight = false;
        if (preferenceSaveWaiters.length) schedulePreferenceSave(0);
    }
}

export function saveStudioPreferences(value: Partial<StudioPreferences>) {
    if (!creativeStudio) return Promise.resolve();
    studioPreferences = normalizeStudioPreferences({
        ...studioPreferences,
        ...value,
        config: { ...studioPreferences.config, ...(value.config ?? {}) },
    });
    return new Promise<void>((resolve, reject) => {
        preferenceSaveWaiters.push({ resolve, reject });
        schedulePreferenceSave();
    });
}

export function saveStudioConfig(config: StudioConfigPreferences) {
    return saveStudioPreferences({ config });
}

type Price = {
    currency: string;
    unit?: string;
    billing_mode: string;
    input_price: number | null;
    output_price: number | null;
    per_request_price: number | null;
    intervals?: Array<{
        tier_label?: string;
        min_tokens: number;
        max_tokens: number | null;
        input_price: number | null;
        output_price: number | null;
        input_multiplier: number | null;
        output_multiplier: number | null;
        per_request_price: number | null;
    }>;
};

export type StudioGroup = {
    id: string;
    name: string;
    platform: string;
    rate: number;
    imageRate: number | null;
    videoRate: number | null;
    subscription: boolean;
    peak: { start: string; end: string; rate: number } | null;
};

export function studioGroupSupports(group: StudioGroup, capability: ModelCapability) {
    if (capability === "text") return true;
    if (group.platform === "imagevideo" && /^图片(?:音频视频|视频音频|音视频)分组/.test(group.name)) return true;
    return capability === "image" && group.name.startsWith("生图分组");
}

export type StudioModel = {
    name: string;
    capability: ModelCapability | null;
    scriptId?: string;
    pricing: Price | null;
};

export type StudioAccount = { username: string; balance: number };

export async function studioRequest<T>(path: string, options?: RequestInit): Promise<T> {
    const headers = new Headers(options?.headers);
    if (studioSession) headers.set("X-Creative-Studio-User", studioSession.user_id);
    const response = await fetch("/api/studio" + path, { ...options, headers, cache: "no-store" });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        if (data?.error?.code === "account_changed") window.dispatchEvent(new Event(studioAccountChanged));
        else if (response.status === 401 && studioSession && !studioSigningOut) window.dispatchEvent(new Event(studioSessionExpired));
        throw Object.assign(new Error(data?.error?.message || "词元互联暂时不可用"), { status: response.status });
    }
    return data as T;
}

const groupBase = (groupId: string) => `/users/${studioSession!.user_id}/groups/${groupId}`;
const connectedKey = () => `creative-studio:${studioSession!.user_id}:groups`;
const connectedGroups = new Map<string, ModelChannel>();
export const fetchStudioGroups = (signal?: AbortSignal) => studioRequest<StudioGroup[]>("/groups", { signal });
export const fetchStudioModels = (groupId: string, signal?: AbortSignal) => studioRequest<StudioModel[]>(groupBase(groupId) + "/models", { signal });
export const fetchStudioAccount = (signal?: AbortSignal) => studioRequest<StudioAccount>("/account", { signal });

async function loadStudioGroup(group: StudioGroup, signal?: AbortSignal, connect = false) {
    const base = groupBase(group.id);
    const models = connect
        ? await studioRequest<StudioModel[]>(base + "/connect", { method: "POST", signal })
        : await fetchStudioModels(group.id, signal);
    signal?.throwIfAborted();
    const usable = models.flatMap(({ name, capability, scriptId }): ChannelModel[] =>
        capability && scriptId && studioGroupSupports(group, capability) ? [{ name, capability, scriptId }] : []);
    connectedGroups.set(group.id, {
        id: group.id,
        name: group.name,
        baseUrl: window.location.origin + "/api/studio" + base,
        groups: [{ id: group.id, name: group.name, apiKey: "", hasApiKey: true, models: usable }],
    });
    if (connect) {
        const stored = readSelectedGroups();
        const selectedGroups = [...new Set([...stored, ...studioPreferences.selectedGroups, group.id])];
        localStorage.setItem(connectedKey(), JSON.stringify(selectedGroups));
        void saveStudioPreferences({ selectedGroups }).catch(() => undefined);
    }
    return models;
}

export const connectStudioGroup = (group: StudioGroup, signal?: AbortSignal) => loadStudioGroup(group, signal, true);

function readSelectedGroups(): string[] {
    try {
        const groups: unknown = JSON.parse(localStorage.getItem(connectedKey()) || "[]");
        return Array.isArray(groups) ? groups.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)) : [];
    } catch {
        return [];
    }
}

export async function restoreStudioGroups() {
    const selected = studioPreferencesLoaded ? studioPreferences.selectedGroups : readSelectedGroups();
    if (!selected.length) return;
    try {
        const groups = await fetchStudioGroups();
        await Promise.allSettled(groups.filter(({ id }) => selected.includes(id)).map((group) => loadStudioGroup(group)));
        if (!studioPreferencesLoaded) void saveStudioPreferences({ selectedGroups: selected }).catch(() => undefined);
    } catch {
        // The workbench and local projects are still available when the gateway is down.
    }
}

export function createStudioChannels(): ChannelAdapter {
    const snapshot = () => [...connectedGroups.values()];
    return {
        load: async () => snapshot(),
        save: async () => snapshot(),
        listModels: async (channel, group) => channel.groups.find(({ id }) => id === group.id)?.models.map(({ name }) => name) ?? [],
    };
}
