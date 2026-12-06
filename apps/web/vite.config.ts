import { workbenchViteConfig } from "../../packages/workbench/vite";

const config = workbenchViteConfig(new URL("./", import.meta.url));
if (process.env.VITE_CREATIVE_STUDIO === "1") {
    config.plugins?.push({
        name: "creative-studio-brand",
        transformIndexHtml: (html: string) => html.replaceAll("/logo.svg", "/creative-studio.png").replace("<title>无限画布</title>", "<title>词元创意坊</title>").replace("一个无限画布创作工具", "使用词元互联模型的画布创作工作台"),
    });
}
export default config;
