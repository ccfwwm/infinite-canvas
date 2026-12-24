import { creativeStudio, setStudioSession, studioAccountChanged, studioSessionChanges, studioSessionExpired, studioSignedOut, studioSigningOut } from "@infinite-canvas/workbench/services/creative-studio";

const loadingStatus = document.getElementById("app-loading-status");
if (loadingStatus) loadingStatus.textContent = creativeStudio ? "正在连接词元互联" : "正在打开创作工作台";

async function start() {
    if (creativeStudio) {
        const { renderStudioLogin } = await import("./studio-login");
        const readSession = () => fetch("/api/studio/session", { cache: "no-store" });
        const response = await readSession().catch(() => null);
        if (!response?.ok) return renderStudioLogin(response?.status !== 401);
        const session = await response.json();
        setStudioSession(session);
        const { setBrowserWorkspace } = await import("@infinite-canvas/workbench/startup/browser-workspace");
        setBrowserWorkspace(session.user_id);
        const changes = new BroadcastChannel(studioSessionChanges);
        changes.postMessage("session-changed");
        const { startBrowser, closeBrowserWorkspace } = await import("@infinite-canvas/workbench/startup/browser");
        await startBrowser();
        const checked = await readSession().catch(() => null);
        if (checked?.status === 401 || (checked?.ok && (await checked.json()).user_id !== session.user_id)) {
            changes.close();
            await closeBrowserWorkspace();
            location.replace(location.href);
            return;
        }
        const { unmountWorkbench } = await import("./bootstrap");
        let leaving = false;
        const leave = (url: string) => {
            if (leaving) return;
            leaving = true;
            changes.close();
            // Release the current action and unmount before cancelling its workspace scope.
            setTimeout(() => {
                unmountWorkbench();
                void closeBrowserWorkspace().catch(console.error).finally(() => location.replace(url));
            }, 0);
        };
        window.addEventListener(studioSignedOut, () => leave(exitUrl("logout")), { once: true });
        window.addEventListener(studioSessionExpired, () => leave(exitUrl("expired")), { once: true });
        window.addEventListener(studioAccountChanged, () => leave(location.href), { once: true });
        changes.addEventListener("message", ({ data }) => void verifySession(data === "signed-out"));
        window.addEventListener("focus", () => void verifySession());
        window.addEventListener("pageshow", (event) => { if (event.persisted) void verifySession(); });
        function exitUrl(reason: string) {
            const next = new URL(location.href);
            next.searchParams.set("login", reason);
            return next.href;
        }
        async function verifySession(signedOut = false) {
            if (studioSigningOut) return;
            const fresh = await readSession().catch(() => null);
            if (studioSigningOut) return;
            if (fresh?.status !== 401 && (!fresh?.ok || (await fresh.json()).user_id === session.user_id)) return;
            leave(fresh?.status === 401 ? exitUrl(signedOut ? "logout" : "expired") : location.href);
        }
        return;
    }
    const { startBrowser } = await import("@infinite-canvas/workbench/startup/browser");
    await startBrowser();
    await import("./bootstrap");
}

void start().catch((error) => {
    console.error("[web] startup failed", error);
    const root = document.getElementById("root")!;
    root.textContent = "暂时无法打开画布。请确认浏览器允许保存网站数据，然后重试。";
    const button = document.createElement("button");
    button.textContent = "重试";
    button.onclick = () => location.reload();
    root.append(button);
});
