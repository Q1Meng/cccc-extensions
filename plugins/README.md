# 声明式扩展包与任务交接插件（`plugins/`）

## 1. CCCC 扩展中心声明式 JSON 插件（Schema v1）

在 CCCC 工作台进入 **设置 → 全局 → 扩展中心 → 导入扩展或组合**，直接选择下列 `.json` 文件即可安装或套用组合：

| 文件 | 用途 |
| --- | --- |
| [`review-replies.json`](review-replies.json) | 快捷回复扩展示例（`id` 以 `user-` 开头，向聊天操作栏追加常用复核指令） |
| [`quota-rules.example.json`](quota-rules.example.json) | 额度排序与低余量告警阈值规则示例（`quota-rules` v1.0.1，可自定义 `low`/`warn`/`order`） |
| [`profile-recommended.json`](profile-recommended.json) | `cccc-profile-v1` 推荐组合包，一键启用模型统一管理、成员用量、消息权限、任务板与成员自动排号 |

### 声明式插件安全边界
- 扩展接口 v1 仅接收纯数据 JSON（最大 64 KiB），按 SHA-256 校验，绝不执行上传代码。
- 自定义快捷回复插件必须使用 `user-` 前缀；升级现有插件时递增 `version`（如 `1.0.0` → `1.0.1`）即可热更新。

## 2. `cccc-task-handoff` 离线任务交接与恢复插件（CLI + MCP）

详见 [`plugins/cccc-task-handoff/README.md`](cccc-task-handoff/README.md)。支持命令行直接使用，也可作为零依赖 **MCP stdio Server** 接入 Magpie MCP Hub 或任意支持 MCP 的 Agent 客户端。
