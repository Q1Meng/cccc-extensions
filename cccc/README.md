# CCCC 源码补丁层（`cccc/`）

本目录包含面向官方 **[ChesterRa/cccc](https://github.com/ChesterRa/cccc) `v0.4.91`** 的 15 层有序源码补丁与完整性基线：

- `layers.json`：定义补丁应用顺序。
- `baseline.json`：全部 170 个被改动/新增文件的 SHA-256 校验基线。
- `extensions/<id>/`：每层包含 `manifest.json`（元数据、依赖关系、补丁 SHA-256）与 `extension.patch`。

## 补丁分层列表

| 序号 | 目录 ID | 内容摘要 |
| --- | --- | --- |
| 01 | `01-live-models` | Magpie 独立选模、Codex 会话恢复与原生 ACP 选模 |
| 02 | `02-member-insights` | 成员模型悬停提示与 Antigravity 订阅额度卡片 |
| 03 | `03-magpie-catalog` | Magpie 分层目录、跨线路搜索与成员思考强度 |
| 04 | `04-group-chat-visibility` | 组内公开与私聊、按收件人投递及历史检索 |
| 05 | `05-codex-chat-replies` | Codex 群聊发送确认卡与终端答复视图 |
| 06 | `06-private-chat-records` | 一对一私聊记录多选、正文截取与脱链合并转发 |
| 07 | `07-codex-chat-permissions` | Codex 成员发消息与回复消息分级权限管理 |
| 08 | `08-magpie-global` | 全局 Runtime（Chet / 语音秘书）Magpie 网关选模 |
| 09 | `09-team-effort` | 总工程师团队分工与按任务难度自动调档 / 失败升档 |
| 10 | `10-model-ownership` | 手动选模持久化保护与临时换模 / 切回人工审批 |
| 12 | `12-codex-modes` | Codex 原生档位、`∞ Persistent` 持续模式与 `Ultra` 调度 Pi |
| 11 | `11-runtime-extensions` | 扩展中心运行时热开关、项目板、交接员、会话复用与成员上下文用量 |
| 13 | `13-community-enhancements` | 统一 Magpie 模型配置入口（含 `review_model` 与分工列表管理）、`MAGPIE_URL`/`MAGPIE_CONFIG_DIR`/`AGY_EXE`/`CCCC_CONTEXT_CAP_TOKENS` 便携化、以及跨平台内置插件 `member-numbering`（成员序号自动排号） |
| 14 | `14-token-budget-and-rollover` | 单任务上下文水位自动换新（默认 70% 触发 + 92% 复用滞回）、防私聊/防凭据泄露的自动公共交接摘要、空闲交接员上下文自动清理、`cccc_actor` MCP 开放 `new_session`（去 `bash` 最小权限）、以及团队派工/交接员精简输出与工具日志裁剪约束 |
| 15 | `15-agy-preview` | 反重力草稿估算、按轮确认、Magpie 额度页预览。详见[启用说明](../plugins/README.md#agy-preview) |

## 应用与构建

```bash
# 仅下载上游 v0.4.91 并应用 15 层补丁 + 核对 baseline.json
python3 scripts/kit.py apply 0.4.91 ./cccc-patched

# 完整跑测试并构建独立可执行文件
python3 scripts/kit.py build 0.4.91
```
