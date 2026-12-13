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
        localStorage.setItem(connectedKey(), JSON.stringify([...new Set([...stored, group.id])]));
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
    const selected = readSelectedGroups();
    if (!selected.length) return;
    try {
        const groups = await fetchStudioGroups();
        await Promise.allSettled(groups.filter(({ id }) => selected.includes(id)).map((group) => loadStudioGroup(group)));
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
