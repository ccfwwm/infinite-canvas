import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url));
if (process.env.VITE_CREATIVE_STUDIO === "1") {
    config.plugins?.push({
        name: "creative-studio-brand",
        transformIndexHtml: (html: string) => html.replaceAll("/logo.svg", "/creative-studio.png").replaceAll("无限画布", "词元创意坊"),
    });
}
export default config;
