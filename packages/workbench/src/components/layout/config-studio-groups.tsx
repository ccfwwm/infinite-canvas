import { useId, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, Image, Type, Video } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { ModelCapability } from "@infinite-canvas/shared/models";
import { decodeGroupModel, encodeGroupModel, loadChannelConfig, useConfigStore } from "@workbench/stores/use-config-store";
import { modelCapabilityLabels } from "@workbench/constant/labels";
import { connectStudioGroup, fetchStudioGroups, fetchStudioModels, studioSession, type StudioGroup, type StudioModel } from "@workbench/services/creative-studio";

type ModelPreference = {
    capability: ModelCapability;
    key: "imageModel" | "textModel" | "videoModel" | "audioModel";
    title: string;
    Icon: ComponentType<{ className?: string }>;
};
const preferences: ModelPreference[] = [
    { capability: "image", key: "imageModel", title: "图片创作", Icon: Image },
    { capability: "text", key: "textModel", title: "文本创作", Icon: Type },
    { capability: "video", key: "videoModel", title: "视频创作", Icon: Video },
    { capability: "audio", key: "audioModel", title: "音频创作", Icon: AudioLines },
];
const groupsForCapability = (groups: StudioGroup[], capability: ModelCapability) => {
    if (capability === "text") return groups;
    if (capability === "image") return groups.filter(({ name, platform }) => name.startsWith("生图分组") || platform === "imagevideo");
    return groups.filter(({ platform }) => platform === "imagevideo");
};
const selectClass = "h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60";
const studioCatalogKey = () => ["studio-catalog", studioSession!.user_id];

function useGroupModels(groupId: string) {
    return useQuery({
        queryKey: [...studioCatalogKey(), groupId],
        queryFn: ({ signal }) => fetchStudioModels(groupId, signal),
        enabled: Boolean(groupId),
    });
}

export function ConfigStudioGroups({ signal }: { signal: AbortSignal }) {
    const queryClient = useQueryClient();
    const groups = useQuery({
        queryKey: studioCatalogKey(),
        queryFn: ({ signal }) => fetchStudioGroups(signal),
    });
    return <section className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
        <header className="mb-5 flex flex-wrap items-start justify-between gap-2">
            <div>
                <h2 className="text-base font-semibold">模型分组</h2>
                <p className="mt-1 text-sm text-muted-foreground">按创作类型选择分组和默认模型。选择模型后自动配置密钥并保存到当前账号。</p>
            </div>
            <Button variant="ghost" size="sm" disabled={groups.isFetching} onClick={() => void queryClient.invalidateQueries({ queryKey: studioCatalogKey() })}>刷新分组与模型</Button>
        </header>
        {groups.isPending && <p role="status" className="text-sm text-muted-foreground">正在读取当前账号的分组…</p>}
        {groups.isError && <p role="alert" className="mb-4 text-sm text-destructive">{groups.error.message}</p>}
        {groups.data && (groups.data.length === 0
            ? <p className="text-sm text-muted-foreground">当前账号暂无可用分组。<a className="ml-2 underline underline-offset-4" href={studioSession!.provider + "/keys"} target="_blank" rel="noreferrer">在词元互联查看</a></p>
            : <>
                <div className="grid gap-3 md:grid-cols-2">
                    {preferences.map((preference) => <ModelPreferenceCard key={preference.key} preference={preference} groups={groupsForCapability(groups.data, preference.capability)} signal={signal} />)}
                </div>
                <GroupCatalog groups={groups.data} />
            </>)}
    </section>;
}

function ModelPreferenceCard({ preference, groups, signal }: { preference: ModelPreference; groups: StudioGroup[]; signal: AbortSignal }) {
    const id = useId();
    const { Icon, title, key, capability } = preference;
    const saved = useConfigStore((state) => state.config[key]);
    const defaultModel = decodeGroupModel(saved);
    const [groupChoice, setGroupChoice] = useState<string>();
    const group = groups.find(({ id }) => id === (groupChoice ?? defaultModel?.groupId));
    const query = useGroupModels(group?.id ?? "");
    const models = query.data?.filter((model) => model.scriptId && model.capability === capability) ?? [];
    const model = group?.id === defaultModel?.groupId ? models.find(({ name }) => name === defaultModel?.model) : undefined;
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const invalidDefault = Boolean(saved && ((!group && groupChoice === undefined) || (group?.id === defaultModel?.groupId && query.isSuccess && !model)));

    const save = async (name: string) => {
        if (!group || !name) return;
        setPending(true);
        setError("");
        try {
            const available = await connectStudioGroup(group, signal);
            await loadChannelConfig();
            signal.throwIfAborted();
            if (!available.some((entry) => entry.name === name && entry.capability === capability && entry.scriptId)) {
                void query.refetch();
                throw new Error("这个模型已不在分组中，请重新选择");
            }
            useConfigStore.getState().updateConfig(key, encodeGroupModel(group.id, name));
        } catch (cause) {
            if (!signal.aborted) setError(cause instanceof Error ? cause.message : "模型保存失败，请重试");
        } finally {
            if (!signal.aborted) setPending(false);
        }
    };

    return <section aria-labelledby={id} className="min-w-0 rounded-xl border border-border bg-muted/20 p-3.5 sm:p-4">
        <header className="mb-3.5 flex items-center justify-between gap-2">
            <h3 id={id} className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 text-muted-foreground" />{title}</h3>
            <span className="text-xs text-muted-foreground">{pending ? "正在保存…" : model ? "已配置" : "待配置"}</span>
        </header>
        <label className="mb-1 block text-xs font-medium" htmlFor={id + "-group"}><span className="sr-only">{title}</span>分组</label>
        <select id={id + "-group"} className={selectClass} value={group?.id ?? ""} disabled={pending} onChange={(event) => {
            setGroupChoice(event.target.value);
            setError("");
        }}>
            <option value="">选择分组</option>
            {groups.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        <label className="mb-1 mt-3 block text-xs font-medium" htmlFor={id + "-model"}><span className="sr-only">{title}</span>默认模型</label>
        <select id={id + "-model"} className={selectClass} value={model?.name ?? ""} disabled={pending || !models.length} onChange={(event) => void save(event.target.value)}>
            <option value="" disabled>{!group ? "先选择分组" : query.isPending ? "正在加载模型…" : query.isError ? "读取失败" : models.length ? "选择模型" : "此分组没有可用模型"}</option>
            {models.map(({ name }) => <option key={name} value={name}>{name}</option>)}
        </select>
        {invalidDefault && <p className="mt-2 text-xs text-muted-foreground">原默认模型已不可用，请重新选择。</p>}
        {group && <div className="mt-2 text-xs leading-5 text-muted-foreground">
            <GroupRates group={group} />
            {model && describePrices(model.pricing).map((line) => <p key={line}>{line}</p>)}
        </div>}
        {query.isError && <p role="alert" className="mt-2 text-xs text-destructive">{query.error.message} <button type="button" className="underline" onClick={() => void query.refetch()}>重试</button></p>}
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error} <a className="underline" href={studioSession!.provider + "/keys"} target="_blank" rel="noreferrer">检查分组和密钥</a></p>}
    </section>;
}

function GroupCatalog({ groups }: { groups: StudioGroup[] }) {
    const id = useId();
    const [groupId, setGroupId] = useState("");
    const group = groups.find(({ id }) => id === groupId);
    const query = useGroupModels(group?.id ?? "");
    return <section className="mt-6 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">全部可用分组 <span className="ml-1 text-xs font-normal text-muted-foreground">{groups.length} 个</span></h3>
            <a className="text-xs text-muted-foreground underline-offset-4 hover:underline" href={studioSession!.provider + "/usage"} target="_blank" rel="noreferrer">查看实际用量与扣费</a>
        </div>
        <label className="sr-only" htmlFor={id}>查询分组模型</label>
        <select id={id} className={selectClass + " mt-3 sm:max-w-sm"} value={group?.id ?? ""} onChange={(event) => setGroupId(event.target.value)}>
            <option value="">选择分组，查看所有模型</option>
            {groups.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
        {group && <div className="mt-2 text-xs text-muted-foreground"><GroupRates group={group} /></div>}
        {group && query.isPending && <p role="status" className="mt-3 text-sm text-muted-foreground">正在读取模型…</p>}
        {query.isError && <p role="alert" className="mt-3 text-sm text-destructive">{query.error.message} <button type="button" className="underline" onClick={() => void query.refetch()}>重试</button></p>}
        {query.data?.length === 0 && <p className="mt-3 text-sm text-muted-foreground">词元互联在此分组未返回模型。</p>}
        {!!query.data?.length && <ul className="mt-2 divide-y divide-border">{query.data.map((model) => <li key={model.name} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2 text-sm">
            <div className="min-w-0">
                <p className="break-all font-medium">{model.name}</p>
                {describePrices(model.pricing).map((line) => <p key={line} className="text-xs leading-5 text-muted-foreground">{line}</p>)}
            </div>
            <span className="text-xs text-muted-foreground">{model.scriptId && model.capability ? modelCapabilityLabels[model.capability] : "创意坊暂不支持调用"}</span>
        </li>)}</ul>}
    </section>;
}

function GroupRates({ group }: { group: StudioGroup }) {
    return <p>
        {group.subscription ? "订阅分组" : "按量计费"} · 分组倍率 {group.rate}×
        {group.imageRate != null && (" · 生图 " + group.imageRate + "×")}
        {group.videoRate != null && (" · 视频 " + group.videoRate + "×")}
        {group.peak && (" · 高峰 " + group.peak.start + "–" + group.peak.end + "，" + group.peak.rate + "×")}
    </p>;
}

function describePrices(price: StudioModel["pricing"]) {
    if (!price) return ["价格与计费条件详见词元互联"];
    const amount = (value: number) => Number(value.toPrecision(10));
    const quote = (input: number | null, output: number | null, perRequest: number | null) => {
        if (price.billing_mode === "token") {
            const rates = [
                input == null ? null : `输入 ${price.currency} ${amount(input * 1_000_000)}`,
                output == null ? null : `输出 ${price.currency} ${amount(output * 1_000_000)}`,
            ].filter(Boolean);
            return rates.length ? `${rates.join(" · ")} / 百万词元` : "";
        }
        if (perRequest == null) return "";
        const unit = { image: "张", video: "秒", second: "秒", minute: "分钟", request: "次", per_request: "次" }[price.unit ?? price.billing_mode];
        return unit ? `${price.currency} ${amount(perRequest)} / ${unit}` : "";
    };
    const base = quote(price.input_price, price.output_price, price.per_request_price);
    const tiers = (price.intervals ?? []).flatMap((tier) => {
        const rate = quote(
            tier.input_price ?? (price.input_price == null ? null : price.input_price * (tier.input_multiplier ?? 1)),
            tier.output_price ?? (price.output_price == null ? null : price.output_price * (tier.output_multiplier ?? 1)),
            tier.per_request_price ?? price.per_request_price,
        );
        const label = tier.tier_label || (tier.max_tokens == null ? `至少 ${tier.min_tokens} 词元` : `${tier.min_tokens}–${tier.max_tokens} 词元`);
        return rate ? [`${label} · ${rate}`] : [];
    });
    const lines = [...new Set([...(base ? [`基础价 · ${base}`] : []), ...tiers])];
    return lines.length ? lines : ["按词元互联当前价卡计费"];
}
