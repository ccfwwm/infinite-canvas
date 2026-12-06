import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { BookOpen, Bot, Keyboard, LogOut, Settings2, UserRound } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { applicationActions } from "@infinite-canvas/plugin-sdk/builtin";
import { AnimatedThemeToggler } from "@workbench/components/ui/animated-theme-toggler";
import { DOCS_URL } from "@workbench/constant/env";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import { builtinPlugin } from "@workbench/lib/plugins/registry";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { creativeStudio, fetchStudioAccount, setStudioSigningOut, studioRequest, studioSession, studioSessionChanges, studioSignedOut, studioSigningOut } from "@workbench/services/creative-studio";
import { toast } from "sonner";
import { GitHubLink } from "./github-link";
import { VersionReleaseModal } from "./version-release-modal";

export const applicationActionClassName = "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-600 transition-colors hover:bg-black/5 hover:text-stone-950 disabled:cursor-not-allowed disabled:opacity-40 dark:text-stone-300 dark:hover:bg-white/10 dark:hover:text-white [&_svg]:size-4";

let registered = false;
export function registerBuiltinApplicationActions() {
    if (registered) return;
    registered = true;
    builtinPlugin.extensions.contribute(applicationActions, {
        id: "builtin:application-actions",
        value: {
            transform: ({ ctx, target, items }) => {
                if (target.region !== "status") return [...items];
                const theme = useThemeStore.getState().theme;
                const style = target.variant === "canvas" ? { color: canvasThemes[theme].node.text } : undefined;
                const themeTitle = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
                const canvasScope = target.canvasScope;
                return [
                    { id: "builtin:docs", type: "external", title: "文档", icon: <BookOpen className="size-4" />, href: DOCS_URL, hidden: creativeStudio },
                    { id: "builtin:config", type: "action", title: "配置", icon: <Settings2 className="size-4" />, hidden: !target.showConfig || creativeStudio, run: () => {
                        ctx.scope.signal.throwIfAborted();
                        useConfigStore.getState().openConfigDialog(false);
                    } },
                    { id: "builtin:theme", type: "content", title: themeTitle, content: <AnimatedThemeToggler theme={theme} signal={ctx.scope.signal} onThemeChange={(next) => {
                        ctx.scope.signal.throwIfAborted();
                        useThemeStore.getState().setTheme(next);
                    }} className={creativeStudio ? applicationActionClassName + " hidden md:inline-flex" : applicationActionClassName} style={style} aria-label={themeTitle} title={themeTitle} /> },
                    { id: "builtin:version", type: "content", title: "查看版本更新", content: <VersionReleaseModal className={creativeStudio ? "hidden shrink-0 cursor-pointer text-xs text-muted-foreground hover:text-foreground md:inline-flex" : undefined} style={style} /> },
                    ...(creativeStudio ? [
                        { id: "studio:account", type: "content" as const, title: "账号", content: <StudioAccountActions /> },
                    ] : [
                        { id: "builtin:github", type: "content" as const, title: "GitHub", content: <GitHubLink className="size-7 bg-transparent text-base hover:bg-transparent dark:hover:bg-transparent" style={style} /> },
                    ]),
                    ...items,
                    ...(canvasScope ? [
                        { id: "builtin:shortcuts", type: "action" as const, title: "快捷键", icon: <Keyboard className="size-4" />, run: () => hostActions.canvasOpenShortcuts(undefined, ctx.signal) },
                        { id: "builtin:agent", type: "content" as const, title: "Agent", content: <CanvasAgentAction /> },
                    ] : []),
                ];
            },
        },
    });
}

function StudioAccountActions() {
    const [busy, setBusy] = useState(false);
    const account = useQuery({
        queryKey: ["studio-account", studioSession!.user_id],
        queryFn: ({ signal }) => fetchStudioAccount(signal),
        refetchOnWindowFocus: "always",
    });
    const username = account.data?.username.trim() || studioSession!.email;
    const balance = account.data?.balance;
    const amount = typeof balance === "number" && Number.isFinite(balance) ? `$${balance.toFixed(2)}` : "—";
    const signOut = async () => {
        setBusy(true);
        try { await logout(); }
        finally { setBusy(false); }
    };
    return <div className="flex items-center gap-1 border-l border-border pl-1.5 text-xs sm:gap-2 sm:pl-3">
        <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-1.5" onClick={() => useConfigStore.getState().openConfigDialog()}>
            <Settings2 aria-hidden className="size-4" />设置
        </Button>
        <div className="flex min-w-0 flex-col px-0.5 sm:flex-row sm:items-center sm:gap-2">
            <span className="flex min-w-0 items-center gap-1 font-medium" title={username}>
                <UserRound aria-hidden className="hidden size-3.5 text-muted-foreground sm:block" />
                <span className="max-w-16 truncate sm:max-w-40">{username}</span>
            </span>
            <button type="button" className="cursor-pointer whitespace-nowrap text-left text-muted-foreground tabular-nums hover:text-foreground" title="刷新可用余额" onClick={() => void account.refetch()}>
                余额 {amount}
            </button>
        </div>
        <Button variant="ghost" size="sm" className="h-8 gap-1 px-1.5" aria-label="退出登录" disabled={busy} onClick={() => void signOut()}>
            <LogOut aria-hidden className="hidden size-3.5 sm:block" />退出
        </Button>
    </div>;
}

async function logout() {
    if (studioSigningOut) return;
    setStudioSigningOut(true);
    try {
        await studioRequest("/logout", { method: "POST" });
    } catch (error) {
        if ((error as { status?: number }).status !== 401) {
            setStudioSigningOut(false);
            toast.error(error instanceof Error ? error.message : "退出失败，请重试");
            return;
        }
    }
    const changes = new BroadcastChannel(studioSessionChanges);
    changes.postMessage("signed-out");
    changes.close();
    window.dispatchEvent(new Event(studioSignedOut));
}

function CanvasAgentAction() {
    const open = useAgentStore((state) => state.panelOpen);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return <div className="flex items-center gap-1.5 pl-0.5">
        <span className="h-6 w-px" style={{ background: theme.toolbar.border }} />
        <Button
            variant="ghost"
            className="h-10 rounded-xl px-3 font-medium"
            style={{ background: open ? theme.toolbar.activeBg : theme.toolbar.panel, color: theme.node.text, boxShadow: "0 10px 30px rgba(28,25,23,.10)" }}
            onClick={() => {
                const panel = useAgentStore.getState();
                if (panel.panelOpen) panel.closePanel();
                else panel.openPanel();
            }}
        >
            <Bot className="size-4" />Agent
        </Button>
    </div>;
}
