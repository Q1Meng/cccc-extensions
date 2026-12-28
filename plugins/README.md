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

## agy-preview

这是第 15 层配套的反重力发送前预览组件。它随 CCCC 的 Antigravity 成员启动，默认关闭。

1. 使用仓库的 `scripts/kit.py build 0.4.91` 构建，在 `cccc/releases/<版本>/` 中启动增强版，保留仓库内的 `plugins/agy-preview/` 目录。
2. 安装 Node.js 24.5 或更高版本。CCCC 从后台进程的 `PATH` 寻找 Node.js，也可通过 `CCCC_NODE_EXE` 指定绝对路径。
3. 在 CCCC 数据目录 `CCCC_HOME` 下创建空文件 `extensions/agy-preview.enabled`，重新启动对应的 Antigravity 成员。删除标记文件并重启该成员即可关闭。
4. 要在 Magpie 中查看预览，注册同一仓库中的 [反重力额度面板](../magpie/magpie-antigravity-usage/README.md)。

人工消息先显示草稿的 UTF-8 字节数。成员组装完首个主请求后，CCCC 显示请求体大小和编码后的大小，组管理员可在本轮开始后 90 秒内确认或取消。确认后，本轮主请求、辅助请求及工具续调才会转给 Google。超时会取消本轮。成员之间的自动派工直接转发。若同一会话曾取消过请求，下次发送需要再次确认可能包含的历史内容。

Magpie 页面从本机 `ui/preview-state.js` 读取小组和成员标识、模型、字节数、时间及状态。该文件由组件自动生成，包含在 Git 忽略规则中。确认操作在 CCCC 工作台完成。
