export const studioTaskArtifacts = String.raw`
function taskPath(id) {
    if (typeof id !== "string" || !/^mt_[\w-]+$/.test(id)) {
        throw new Error("词元互联未返回有效的任务 ID");
    }
    return "/tasks/" + id;
}

function readArtifacts(task, kind) {
    if (["failed", "unknown", "cancelled"].includes(task.status)) {
        throw new Error(task.diagnostic || task.error?.message || "媒体任务失败，请检查词元互联用量记录");
    }
    if (task.status !== "completed") {
        return false;
    }
    const prefix = "/v1" + taskPath(task.id) + "/artifacts/";
    const paths = (task.data ?? []).filter((artifact) =>
        artifact.type === kind && artifact.available &&
        typeof artifact.content_url === "string" &&
        artifact.content_url.startsWith(prefix) &&
        /^[\w-]+\/content$/.test(artifact.content_url.slice(prefix.length))
    ).map(({ content_url }) => content_url.slice(3));
    if (!paths.length) {
        throw new Error(task.diagnostic || "媒体任务已完成，但没有可下载的生成结果");
    }
    return paths;
}

async function waitForArtifacts(created, kind) {
    if (created.error?.message) throw new Error(created.error.message);
    const path = taskPath(created.id);
    return await utils.poll(
        async () => utils.http.get(path),
        (task) => readArtifacts(task, kind),
    );
}`;
