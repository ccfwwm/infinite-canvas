import { creativeStudioIcon, creativeStudioName } from "@infinite-canvas/workbench/services/creative-studio";

export function renderStudioLogin(failed = false) {
    const root = document.getElementById("root")!;
    const current = new URL(location.href);
    const embedded = window.parent !== window;
    const reason = current.searchParams.get("login");
    const message = failed ? "词元互联暂时无法连接，点击登录重试。"
        : reason === "expired" ? "登录已过期，请重新登录。"
        : reason === "logout" ? "你已退出词元创意坊。" : "登录词元互联，打开你的创作工作台。";
    root.innerHTML = `<main class="studio-login">
        <div class="studio-login-card">
            <img src="${creativeStudioIcon}" width="68" height="68" alt="">
            <h1>${creativeStudioName}</h1>
            <p>${message}</p>
            <a id="studio-login-link">${embedded ? "使用词元互联当前账号登录" : reason === "logout" ? "继续使用原账号" : "使用词元互联账号登录"}</a>
            ${embedded ? "" : '<a id="studio-switch-link" class="studio-switch">切换账号</a>'}
        </div>
    </main>`;
    const link = document.getElementById("studio-login-link") as HTMLAnchorElement;
    current.searchParams.delete("login");
    link.href = (embedded ? "/api/studio/embed" : "/api/studio/login") + "?return=" + encodeURIComponent(current.pathname + current.search);
    const switchLink = document.getElementById("studio-switch-link") as HTMLAnchorElement | null;
    if (switchLink) switchLink.href = link.href + "&switch=1";
}
