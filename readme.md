

# myKBase

一组将网页端大模型对话导出到本地，并合并为统一个人档案的脚本。

## 支持的平台

- ChatGPT：`gpt.js`
- Google Gemini：`gemini-exporter.js`
- 豆包：`doubao-exporter.js`，支持当前对话、全部历史和增量导出
- 腾讯元宝：`yuanbao-exporter.js`，支持当前对话、全部历史和增量导出

导出结果包含结构化 JSON、Markdown、HTML 以及对话中的可下载附件。脚本基于当前登录页面运行，不会将数据上传到第三方。

## 导出对话

1. 登录对应模型的网页版。
2. 打开浏览器开发者工具的 Console。
3. 复制对应的 JavaScript 文件全文并执行。
4. 在弹出的导出窗口中选择导出方式。

请仅在确认代码来源可信后向开发者工具粘贴脚本。

## 合并 ChatGPT、豆包与元宝存档

将下载的 ZIP 直接放在项目目录，无需解压，然后在 PowerShell 中运行：

```powershell
cd D:\myKBase
.\update_archive.ps1
```

归档器会：

- 将 ChatGPT、豆包和元宝转换为统一对话格式
- 按来源、对话 ID 和消息 ID 增量合并
- 重复运行时跳过未变化消息
- 按 SHA-256 去重保存图片和附件
- 生成 `archive/index.json` 和 `archive/all-conversations.jsonl`

详细说明见 [ARCHIVE_README.md](ARCHIVE_README.md)。

## 本地个人对话搜索

运行下面命令会先生成本地搜索索引，再打开浏览器界面：

```powershell
cd D:\myKBase
.\start_search.ps1
```

搜索界面位于 `search/index.html`，支持关键词/BM25、本地向量语义、时间过滤、项目/主题过滤和二次重排。生成的 `search/search-index.json` 包含私人对话内容，已被 `.gitignore` 排除，不要上传到公开仓库。
