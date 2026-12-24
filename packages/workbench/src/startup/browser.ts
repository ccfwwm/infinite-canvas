import { creativeStudio, createStudioChannels, hasStudioPreferences, loadStudioPreferences, restoreStudioGroups, saveStudioConfig } from "../services/creative-studio";
import { initializePlugins } from "../services/plugins/runtime";
import { createBrowserStorage } from "../services/storage/browser";
import { prepareBrowserStorage } from "../services/storage/browser-stores";
import { initializeStorage } from "../services/storage/runtime";
import { initializeChannels } from "../services/channels/runtime";
import { initializeModels } from "../services/api/models/runtime";
import { initializeNetwork } from "../services/network/runtime";
import { initializeWorkspaceConfig } from "../services/workspace-config/runtime";
import { createBrowserWorkspaceConfig } from "../services/workspace-config/browser";
import { loadWorkspaceConfig } from "../stores/use-workspace-config-store";
import { initializeStorageInspection } from "../services/storage-inspection/runtime";
import { createBrowserStorageInspection } from "../services/storage-inspection/browser";

export async function startBrowser() {
    await prepareBrowserStorage();
    const storage = createBrowserStorage();
    initializeStorage(storage);
    initializeStorageInspection(createBrowserStorageInspection());
    initializeWorkspaceConfig(createBrowserWorkspaceConfig());
    await loadWorkspaceConfig();
    const { createBrowserNetwork } = await import("../services/network/browser");
    initializeNetwork(creativeStudio ? { kind: "browser", url: (url) => url } : createBrowserNetwork());
    // 模型脚本库在导入时读取存储，必须等存储初始化后再加载。
    const { createBrowserModels } = await import("../services/api/models/browser");
    const { createBrowserChannels } = await import("../services/channels/browser");
    initializeChannels(creativeStudio ? createStudioChannels() : createBrowserChannels());
    if (creativeStudio) {
        await loadStudioPreferences();
        await restoreStudioGroups();
    }
    const { applyStudioPreferences, loadChannelConfig, useConfigStore, getModelConfigIssue } = await import("../stores/use-config-store");
    if (creativeStudio) applyStudioPreferences();
    await loadChannelConfig();
    if (creativeStudio && !hasStudioPreferences()) void saveStudioConfig(useConfigStore.getState().config).catch(() => undefined);
    initializeModels(createBrowserModels());
    if (creativeStudio) {
        const { config, openConfigDialog } = useConfigStore.getState();
        const configured = [config.imageModel, config.textModel, config.videoModel, config.audioModel].some((model) => model && !getModelConfigIssue(config, model));
        if (!configured) openConfigDialog();
    }
    const { createBrowserPlugins } = await import("../services/plugins/browser");
    initializePlugins(createBrowserPlugins());
}

export async function closeBrowserWorkspace() {
    const { closeWorkspaceBinding } = await import("../lib/plugins/registry");
    await closeWorkspaceBinding();
}
