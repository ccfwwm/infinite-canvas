# 词元创意坊部署

创意坊使用浏览器保存画布，通过 Sub2API 登录和调用模型。Sub2API 后端须提供 `/api/v1/creative-studio`，侧栏入口只在集成配置有效时显示。

## 配置

在 Sub2API 设置 `CREATIVE_STUDIO_ORIGIN`、`CREATIVE_STUDIO_SECRET`、`CREATIVE_STUDIO_KEY_SECRET`。两把服务端密钥分别生成并独立保管。后者用于稳定识别各账号分组的专用 Key，更换会改变这些 Key 的标识。源地址填写完整的 HTTPS origin。

在画布服务器设置 `CREATIVE_STUDIO_ORIGIN`、`SUB2API_ORIGIN`、同一份 `CREATIVE_STUDIO_SECRET`，以及 `CREATIVE_STUDIO_CATALOG_FILE`。用 `docker compose -f docker-compose.studio.yml up -d --build` 启动。通过现有 Nginx 代理到 `127.0.0.1:3107`，并为 `/api/studio/` 保留流式响应。部署时将 `STUDIO_CLIENT_MAX_BODY_SIZE` 和 `STUDIO_PROXY_READ_TIMEOUT` 设置为现有 Sub2API 公网网关使用的上传上限和上游读取超时，同步配置外层反代，避免外层默认配置提前拒绝或中断模型请求。只有创意坊服务需要读取服务间密钥。

模型目录按 Sub2API 分组 ID 配置。先以空对象启动，使用两个普通账号联调后逐项录入对应分组、模型、能力、内置调用脚本和协议端点。下面是目录格式示意，示例中的 ID 需要用联调结果替换。

```json
{
  "123": [
    {
      "name": "gpt-image-2.5",
      "capability": "image",
      "scriptId": "openai-image",
      "endpoints": ["v1/images/generations", "v1/images/edits"]
    }
  ]
}
```

[词元互联首发目录](./code.aicodeme.xyz.models.json) 收录真实网关已验证的文本流、生图与编辑、视频提交与下载。音频任务进入人工复核，暂不加入目录。

目录中未列出的分组和模型不会开放。目录中的模型也须存在于对应专用 Key 的实际 `/v1/models` 列表。模型和用途必须通过当前部署联调，实际用量和扣费到词元互联查看。

## 上线

- 先部署隔离环境，验证从词元互联跳转、直接访问登录、退出、账号切换和旧画布导入。
- 用两个普通账号验证分组边界、并发建 Key、停用和额度状态、已开放模型的真实调用与用量扣费。
- 切换生产前保留当前静态站容器和 Nginx 配置，确认旧用户可先导出作品。回滚时恢复原 Nginx 指向，并撤下创意坊侧栏入口。
