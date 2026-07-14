# ChatGPT、豆包与元宝对话归档

运行：

```powershell
cd D:\myKBase
.\update_archive.ps1
```

脚本默认扫描当前目录中的以下导出文件和目录：

- `chatgpt-export*.zip`
- `doubao-export*.zip`
- `doubao-incremental*.zip`
- `yuanbao-export*.zip`
- `yuanbao-incremental*.zip`
- 对应的已解压目录

结果写入 `D:\myKBase\archive`：

- `conversations/chatgpt/`：统一后的 ChatGPT 对话
- `conversations/doubao/`：统一后的豆包对话
- `conversations/yuanbao/`：统一后的腾讯元宝对话
- `assets/`：按 SHA-256 去重保存的附件
- `index.json`：全部对话索引
- `all-conversations.jsonl`：便于后续导入数据库的合并数据

脚本可以重复运行。对话以 `来源 + 对话 ID` 区分，消息以消息 ID 合并；已经存档且内容未变化的消息不会重复写入。豆包和元宝增量 ZIP 可以直接放在此目录后重新运行。

如需只处理指定文件：

```powershell
.\update_archive.ps1 .\chatgpt-export.zip .\doubao-incremental-2026-06-30.zip .\yuanbao-export-2026-07-14.zip
```
