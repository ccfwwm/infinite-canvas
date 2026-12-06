import { creativeStudioIcon, creativeStudioName } from "@infinite-canvas/workbench/services/creative-studio";

export function renderStudioLogin(failed = false) {
    const root = document.getElementById("root")!;
    root.innerHTML = `<main class="studio-login">
        <div class="studio-login-card">
            <img src="${creativeStudioIcon}" width="68" height="68" alt="">
            <h1>${creativeStudioName}</h1>
            <p>${failed ? "词元互联暂时无法连接，请重试。" : "登录词元互联，打开你的创作工作台。"} </p>
            <a id="studio-login-link">使用词元互联账号登录</a>
        </div>
    </main>`;
    const link = document.getElementById("studio-login-link") as HTMLAnchorElement;
    const current = new URL(location.href);
    current.searchParams.delete("login");
    link.href = "/api/studio/login?return=" + encodeURIComponent(current.pathname + current.search);
}
