# cccc-task-handoff（按任务离线交接与全新会话恢复插件）

零外部依赖的 CCCC 会话外任务交接与检查点恢复插件，同时提供 **命令行 CLI** 与 **MCP stdio Server** 两种接入方式。优先复用本地 CCCC 的上下文、任务板与账本历史接口，将交接摘要与原子检查点持久化在会话之外，不打断或重启正在运行的成员会话。

## 核心特性

- **单一原子提交点**：`checkpoint.json` 通过原子重命名同时提交元数据与规范交接快照，`handoff.json` / `handoff.md` / `history.jsonl` 为派生视图，随时可无损重建。
- **默认拒绝与凭据脱敏**：仅采纳显式声明 `visibility: "group"` 的群消息，自动剔除私聊、未标记共享的成员个人笔记，并对常见 API Key / Bearer Token / 私钥脱敏。
- **跨组/跨任务严格隔离**：按 `<store>/<group_id>/<task_id>/` 隔离存储，拦截路径穿越，拒绝旧 `task_rev` 回退覆盖。
- **增量接续与防自触发**：保留多行 `decision:` / `next:` / `evidence:` 结构，增量交接自动继承历史决策与证据，并通过自标记避免循环触发。

## 用法一：命令行 CLI

```bash
# 1. 按需整理并保存交接检查点（默认连接 http://127.0.0.1:8848）
node scripts/task-handoff.mjs handoff --group g_demo --task T004 --next-step "请独立复核边界测试"

# 也支持离线 JSON 快照文件
node scripts/task-handoff.mjs handoff --group g_alpha --task T101 --source-file fixtures/synthetic-handoff-scenarios.json

# 2. 在全新会话中恢复精简交接摘要（Markdown 或 JSON）
node scripts/task-handoff.mjs resume --group g_demo --task T004
node scripts/task-handoff.mjs resume --group g_demo --task T004 --format json

# 3. 检查完整性 / 重建派生文件
node scripts/task-handoff.mjs status --group g_demo --task T004
node scripts/task-handoff.mjs rebuild --group g_demo --task T004
```

Windows 用户也可直接运行 `task-handoff.cmd`（支持通过 `CCCC_NODE_EXE` 指定 Node.js）。

## 用法二：作为 MCP 插件接入（Magpie MCP Hub / Codex / Pi / Antigravity）

内置零依赖 JSON-RPC 2.0 MCP stdio 服务 `scripts/mcp-server.mjs`，提供 4 个工具：
- `cccc_task_handoff`
- `cccc_task_resume`
- `cccc_task_handoff_status`
- `cccc_task_handoff_rebuild`

### 注册到 Magpie MCP Hub

```bash
magpie library mcp add cccc-task-handoff node /path/to/plugins/cccc-task-handoff/scripts/mcp-server.mjs agents=none --local
```

### 通用 MCP 客户端配置示例

```json
{
  "mcpServers": {
    "cccc-task-handoff": {
      "command": "node",
      "args": ["/path/to/plugins/cccc-task-handoff/scripts/mcp-server.mjs"],
      "env": {
        "CCCC_URL": "http://127.0.0.1:8848",
        "CCCC_HANDOFF_STORE": "/path/to/.cccc-handoffs"
      }
    }
  }
}
```

可选环境变量：`CCCC_URL`、`CCCC_ACCESS_TOKEN`、`CCCC_GROUP_ID`、`CCCC_HANDOFF_STORE`。

## 运行测试

```bash
npm test
```
