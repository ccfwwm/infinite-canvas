import type { ChannelModel, ModelChannel } from "@infinite-canvas/shared/channels";
import type { ChannelAdapter } from "./channels/runtime";

export const creativeStudio = import.meta.env?.VITE_CREATIVE_STUDIO === "1";
export const creativeStudioName = "词元创意坊";
export const creativeStudioIcon = "/creative-studio.png";
export const studioSessionChanges = "creative-studio-session";
export const studioSignedOut = "creative-studio:signed-out";

type StudioSession = { user_id: string; email: string; provider: string };
export let studioSession: StudioSession | undefined;
export let studioSigningOut = false;

export function setStudioSigningOut(value: boolean) {
    studioSigningOut = value;
}

export function setStudioSession(session: StudioSession) {
    studioSession = session;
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
    rate: number;
    imageRate: number | null;
    videoRate: number | null;
    subscription: boolean;
    peak: { start: string; end: string; rate: number } | null;
};

export type StudioModel = ChannelModel & { pricing: Price | null };

export async function studioRequest<T>(path: string, options?: RequestInit): Promise<T> {
    const headers = new Headers(options?.headers);
    if (studioSession) headers.set("X-Creative-Studio-User", studioSession.user_id);
    const response = await fetch("/api/studio" + path, { ...options, headers, cache: "no-store" });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
        if (response.status === 401 && studioSession && !studioSigningOut) window.dispatchEvent(new Event("creative-studio:session-expired"));
        throw new Error(data?.error?.message || "词元互联暂时不可用");
    }
    return data as T;
}

const groupBase = (groupId: string) => `/users/${studioSession!.user_id}/groups/${groupId}`;
const connectedKey = () => `creative-studio:${studioSession!.user_id}:groups`;
const connectedGroups = new Map<string, ModelChannel>();
export const fetchStudioGroups = (signal?: AbortSignal) => studioRequest<StudioGroup[]>("/groups", { signal });

export async function loadStudioGroup(group: StudioGroup, signal: AbortSignal | undefined, connect: boolean) {
    const base = groupBase(group.id);
    const models = await studioRequest<StudioModel[]>(base + (connect ? "/connect" : "/models"), { method: "POST", signal });
    signal?.throwIfAborted();
    connectedGroups.set(group.id, {
        id: group.id,
        name: group.name,
        baseUrl: window.location.origin + "/api/studio" + base,
        groups: [{ id: group.id, name: group.name, apiKey: "", hasApiKey: true, models }],
    });
    if (connect) {
        const stored = readSelectedGroups();
        localStorage.setItem(connectedKey(), JSON.stringify([...new Set([...stored, group.id])]));
    }
    return models;
}

function readSelectedGroups(): string[] {
    return JSON.parse(localStorage.getItem(connectedKey()) || "[]");
}

export async function restoreStudioGroups() {
    const selected = readSelectedGroups();
    if (!selected.length) return;
    try {
        const groups = await fetchStudioGroups();
        await Promise.allSettled(groups.filter(({ id }) => selected.includes(id)).map((group) => loadStudioGroup(group, undefined, false)));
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
