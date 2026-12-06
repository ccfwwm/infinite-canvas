import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { loadChannelConfig } from "@workbench/stores/use-config-store";
import { modelCapabilityLabels } from "@workbench/constant/labels";
import { fetchStudioGroups, loadStudioGroup, studioSession, type StudioGroup, type StudioModel } from "@workbench/services/creative-studio";

export function ConfigStudioGroups({ signal }: { signal: AbortSignal }) {
    const [groups, setGroups] = useState<StudioGroup[]>();
    const [active, setActive] = useState<string>();
    const [models, setModels] = useState<StudioModel[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [reload, setReload] = useState(0);
    useEffect(() => {
        const request = new AbortController();
        const requestSignal = AbortSignal.any([signal, request.signal]);
        void fetchStudioGroups(requestSignal).then(setGroups).catch((err) => {
            if (!requestSignal.aborted) setError(err.message);
        });
        return () => request.abort();
    }, [reload, signal]);

    const connect = async (group: StudioGroup) => {
        setActive(group.id);
        setModels([]);
        setError("");
        setBusy(true);
        try {
            const available = await loadStudioGroup(group, signal, true);
            await loadChannelConfig();
            if (!signal.aborted) setModels(available);
        } catch (err) {
            if (!signal.aborted) setError(err instanceof Error ? err.message : "分组连接失败");
        } finally {
            if (!signal.aborted) setBusy(false);
        }
    };
    const selected = groups?.find(({ id }) => id === active);
    return <section className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6" aria-busy={busy || (!groups && !error)}>
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">模型分组</h2>
            <a className="text-sm text-muted-foreground underline-offset-4 hover:underline" href={studioSession!.provider + "/keys"} target="_blank" rel="noreferrer">在词元互联管理</a>
        </header>
        <div className="grid gap-6 sm:grid-cols-[minmax(9rem,1fr)_2fr]">
            <div className="grid content-start gap-1.5">
                {groups?.map((group) => <Button key={group.id} variant={active === group.id ? "secondary" : "ghost"} className="h-auto min-h-10 justify-start gap-2 whitespace-normal text-left" aria-pressed={active === group.id} disabled={busy} onClick={() => void connect(group)}>
                    {group.name}
                </Button>)}
            </div>
            <div className="min-w-0 border-t border-border pt-4 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
                {error && <p role="alert" className="mb-3 text-sm text-destructive">{error} <Button variant="link" onClick={() => { if (selected) void connect(selected); else { setError(""); setReload((value) => value + 1); } }}>重试</Button></p>}
                {!groups && !error && <p role="status" className="text-sm text-muted-foreground">正在读取可用分组…</p>}
                {groups?.length === 0 && <p className="text-sm text-muted-foreground">当前账号暂无已开放的模型分组。</p>}
                {!!groups?.length && !selected && <p className="text-sm text-muted-foreground">选择分组后，创作面板就会显示该分组的可用模型。</p>}
                {selected && <>
                    <h3 className="font-medium">{selected.name}</h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {selected.subscription ? "订阅分组" : "按量计费"} · 当前分组倍率 {selected.rate}×
                        {selected.peak && ` · 高峰 ${selected.peak.start}–${selected.peak.end}，${selected.peak.rate}×`}
                    </p>
                    {busy ? <p role="status" className="mt-4 text-sm text-muted-foreground">正在确认可用模型…</p> : !models.length && !error
                        ? <p className="mt-4 text-sm text-muted-foreground">此分组暂无已开放的模型。</p>
                        : <ul className="mt-4 divide-y divide-border">
                            {models.map((model) => <li key={model.name} className="py-2 text-sm">
                                <span className="break-all font-medium">{model.name}</span>
                                <span className="ml-2 text-muted-foreground">{modelCapabilityLabels[model.capability]}</span>
                                <p className="mt-0.5 text-xs text-muted-foreground">{describePrice(model.pricing)}</p>
                            </li>)}
                        </ul>}
                    <a className="mt-4 inline-block text-xs text-muted-foreground underline" href={studioSession!.provider + "/usage"} target="_blank" rel="noreferrer">查看词元互联实际用量和扣费</a>
                </>}
            </div>
        </div>
    </section>;
}

function describePrice(price: StudioModel["pricing"]) {
    if (!price || price.intervals?.length) return "价格与计费条件详见词元互联";
    if (price.billing_mode === "per_request" && price.per_request_price != null) return `基础价 USD ${price.per_request_price} / 次`;
    if (price.billing_mode === "token" && price.input_price != null && price.output_price != null) {
        return `基础价 USD ${+(price.input_price * 1_000_000).toFixed(6)} 输入 / ${+(price.output_price * 1_000_000).toFixed(6)} 输出，每百万词元`;
    }
    return "按词元互联当前价卡计费";
}
