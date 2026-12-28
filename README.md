# CCCC Extensions & Magpie Plugins

一套面向 **[CCCC](https://github.com/ChesterRa/cccc)** 多 Agent 协作工作台与 **Magpie** 本地模型网关的增强扩展集，涵盖**统一 Magpie 选模与思考强度调度、成员用量与订阅额度监控、群聊可见性与权限审批、智能任务板与交接员、跨平台成员自动排号、独立离线任务交接（CLI + MCP）**，以及 3 个可独立安装的 Magpie 网关插件。

> 所有模型配置（成员实时选模、全局 Runtime 选模、智能调档与核心审计临时模型）统一通过本地 **Magpie 网关**（默认 `http://127.0.0.1:3425`，支持 `MAGPIE_URL` / `MAGPIE_PORT` 覆盖）管理，避免多套配置分散维护。

---

## 模块总览

### 一、CCCC 核心扩展层（`cccc/`，基准 `ChesterRa/cccc v0.4.91`）

采用 **15 层可审计源码补丁 + 运行时扩展中心** 架构，编译后可在 **设置 → 全局 → 扩展中心** 随时热开关、导入导出声明式 JSON 插件或组合模板，无需重新编译。

| 功能分组 | 扩展 ID | 能力说明 |
| --- | --- | --- |
| **模型与思考强度**<br>*(Magpie 网关统一管理)* | `01-live-models`<br>`03-magpie-catalog`<br>`08-magpie-global`<br>`09-team-effort`<br>`10-model-ownership`<br>`12-codex-modes` | • 成员运行中无感切换线路/模型与思考强度，不改 Magpie 全局配置<br>• 分组目录、跨线路搜索、全局 Runtime（Chet / 语音秘书）统一走 Magpie 目录<br>• 总工程师按任务难度自动调档（`low`→`max`）、失败 `blocked`/`retry` 自动升档<br>• 手动选模持久化保护 + 临时换模/切回人工审批（60 秒超时保守回退）<br>• 支持在扩展中心直接从 Magpie 目录配置成员模型、核心审计临时模型（`review_model`）并管理已有分工<br>• Codex 原生档位、`∞ Persistent` 持续模式、以及 `Ultra` 并行调度组内 Pi 子代理 |
| **成员用量与额度** | `02-member-insights`<br>`quota-rules` | • 成员面板实时展示当前会话上下文 Token 占用、缓存命中率、单次请求体大小<br>• Antigravity 官方 CLI 订阅额度卡片（只读，支持声明式 `quota-rules` 自定义排序与告警阈值） |
| **消息与权限管理** | `04-group-chat-visibility`<br>`05-codex-chat-replies`<br>`06-private-chat-records`<br>`07-codex-chat-permissions` | • 群聊「组内公开 / 私聊」可见性隔离与按收件人投递/检索<br>• 托管 Codex 发消息/回复内联确认卡与「终端答复 · 仅你可见」对照视图<br>• 一对一私聊记录多选、正文截取与脱链合并转发<br>• Codex 成员发消息 / 回复消息的分级权限（跟随 / 本次运行允许 / 始终允许） |
| **任务板 · 交接员与会话管理** | `11-project-board`<br>`11-runtime-extensions` (v1.3.0)<br>`14-token-budget-and-rollover` | • 按需项目板（单命中按字数上限附加参考上下文，未命中/歧义 0 字节注入）<br>• AI 交接员（`keeper`）语义归类与需求改写（支持纯 JSON / 代码块容错），离线自动降级为程序规则执行<br>• 按任务/项目自动切分并复用高缓存命中、低成本历史会话（含 65% 复用滞回），支持组级「会话省 Token」开关<br>• **上下文水位自动换新**：单任务长对话达到窗口 70%（可调）时自动切新会话，并仅采集公开群聊与脱敏记录生成 ≤1,400 字公共交接摘要，避免长前缀滚雪球与冷缓存惩罚<br>• 空闲交接员上下文超阈（默认 40K）自动清理；`cccc_actor` MCP 开放 `new_session` 以便交接员无 `bash` 最小权限运行；派工与成员提示词内置精简输出与工具日志裁剪约束 |
| **反重力发送前预览** | `15-agy-preview` | 可选的草稿字节估算、请求体实测和按轮确认，支持在 Magpie 额度面板查看 |
| **成员序号自动排号** | `member-numbering` | • 按群组顺序自动为普通成员显示 `1号 · 2号 · …` 前缀（跨平台、无轮询、非破坏性投影，停用立即恢复原名，默认关闭可一键启用） |

### 二、Magpie 网关插件（`magpie/`）

3 个完全脱敏、跨平台便携的独立 Magpie 插件，均可按需单独安装：

| 目录名 | 插件类型 | 核心能力 |
| --- | --- | --- |
| [`magpie/magpie-cccc-usage`](magpie/magpie-cccc-usage/README.md) | 页面 + 用量面板 | 按 CCCC 小组/成员/模型/日期聚合统计 Token、缓存命中率、请求体大小与美元费用；兼容 Python 3.10–3.14+，不含任何对话正文 |
| [`magpie/magpie-antigravity-usage`](magpie/magpie-antigravity-usage/README.md) | 页面 + 用量面板 | 展示官方 `agy` CLI 的订阅余量、重置时间和已连接 CCCC 成员的请求体大小 |
| [`magpie/magpie-context-guard`](magpie/magpie-context-guard/README.md) | 网关请求中间件 | 多规则可配置上下文窗口守卫（内置 `o200k` BPE 精确分词 + Base64 图片 Patch 估算 + `dryRun` 模式），防止超窗请求打爆上游 |

### 三、声明式扩展包与任务交接插件（`plugins/`）

| 路径 | 形式 | 说明 |
| --- | --- | --- |
| [`plugins/agy-preview`](plugins/README.md#agy-preview) | 可选的 Node.js 组件 | 通过 CCCC 确认反重力成员本轮请求，在 Magpie 查看大小与发送状态 |
| [`plugins/review-replies.json`](plugins/review-replies.json) | 声明式 JSON 插件 | 扩展中心一键导入的快捷回复示例包（`user-review`） |
| [`plugins/quota-rules.example.json`](plugins/quota-rules.example.json) | 声明式 JSON 插件 | 额度窗口排序与低余额告警阈值规则示例（`quota-rules` v1.0.1） |
| [`plugins/profile-recommended.json`](plugins/profile-recommended.json) | `cccc-profile-v1` 组合包 | 一键导入推荐的完整扩展组合 |
| [`plugins/cccc-task-handoff`](plugins/cccc-task-handoff/README.md) | **零依赖 CLI + MCP 插件** | 会话外按任务压缩交接与原子检查点恢复工具；支持默认拒绝私聊/凭据脱敏，既可命令行调用也可直接作为 **MCP stdio Server** 挂载给任意 Agent 或 Magpie MCP Hub |

### 四、可选桌面伴侣与跨平台构建工具（`desktop/`、`scripts/`）

- [`scripts/kit.py`](scripts/kit.py)：跨平台（Windows / macOS / Linux）统一管理器，自动拉取上游 `ChesterRa/cccc v0.4.91`、校验全部 15 层补丁 SHA-256 与基线哈希、编译测试并一键注册 Magpie 插件。
- [`desktop/windows-tray`](desktop/windows-tray/README.md)：可选的 Windows `.NET Framework 4.8` 系统托盘启动器，提供端口冲突检测、HMAC 身份握手、安全停服回执校验与快捷方式创建。

---

## 快速开始

### 1. 应用补丁并构建 CCCC 增强版

前置要求：Git、Python 3.10+、Node.js 20+、Rust 1.91+（Windows 另需 MSVC Build Tools / Visual Studio）。

```bash
# 查看 15 层补丁完整性与状态
python3 scripts/kit.py status

# 仅拉取上游 v0.4.91 并应用全部补丁到指定目录（不编译）
python3 scripts/kit.py apply 0.4.91 ./build-cccc-src

# 完整跑通前端 + Rust 测试并编译独立发行版
python3 scripts/kit.py build 0.4.91
```

Windows 用户也可直接双击 `scripts/Manage.cmd` 或 `scripts/Check.cmd`。

### 2. 安装 Magpie 网关插件

```bash
# 检查已注册、停用和加载失败的插件
python3 scripts/kit.py magpie-status

# 方式 A：使用脚本一次性自动注册 3 个 Magpie 插件 + 可选的 cccc-task-handoff MCP 服务
python3 scripts/kit.py magpie-install

# 方式 B：手动按需单独注册
magpie plugin add ./magpie/magpie-cccc-usage
magpie plugin add ./magpie/magpie-antigravity-usage
magpie plugin add ./magpie/magpie-context-guard/magpie-context-guard.middleware.js
```

### 3. 统一环境变量参考

所有模块均无硬编码盘符或个人路径，按需通过以下环境变量自定义：

| 环境变量 | 默认值 | 作用范围 |
| --- | --- | --- |
| `MAGPIE_URL` / `MAGPIE_PORT` | `http://127.0.0.1:3425` | CCCC 统一 Magpie 网关地址（严格限制 loopback 安全边界） |
| `MAGPIE_CONFIG_DIR` | `~/.config/magpie` | Magpie `usage.jsonl` 所在目录（CCCC 成员用量 & `magpie-cccc-usage`） |
| `MAGPIE_EXE` | 自动探测 `PATH` | `scripts/kit.py` 与 `magpie-cccc-usage` 调用的 Magpie CLI |
| `CCCC_HOME` | `~/.cccc`（或同级 `CCCC/data`） | CCCC 工作数据目录 |
| `CCCC_WEB_URL` / `CCCC_WEB_PORT` | `http://127.0.0.1:8848` | `magpie-cccc-usage` 与 `cccc-task-handoff` 查询的本地 CCCC Web 地址 |
| `CCCC_ACCESS_TOKEN` | *(空)* | 启用鉴权时的可选 Bearer Token |
| `CCCC_CONTEXT_CAP_TOKENS` | *(不限，默认按模型窗口)* | 任务板会话水位与复用时的可选全局上下文上限 |
| `CCCC_SESSION_ROLLOVER_RATIO` | `0.70`（`0.40`–`0.90`） | 单任务上下文自动换新水位比例（历史复用自动按 92% 滞回拦截，防反复换新） |
| `CCCC_SESSION_ROLLOVER_TOKENS` | *(空，按比例计算)* | 绝对 Token 换新阈值覆盖（最低 `16000`；设为 `0` 或 `off` 可关闭自动换新） |
| `CCCC_KEEPER_RESET_TOKENS` | `40000` | 无状态交接员（`keeper`）完全空闲且上下文超该阈值时自动换新会话（`0`/`off` 关闭） |
| `AGY_EXE` | 自动探测 `PATH` 中的 `agy` | CCCC 额度接口与 `magpie-antigravity-usage` 调用的官方 CLI |
| `CCCC_PYTHON` / `CCCC_NODE_EXE` | 自动探测 `PATH` | 跨平台脚本与插件子进程解释器路径 |

---

## 运行全部自动化测试

```bash
# 3 个 Magpie 插件单元测试
node --test magpie/magpie-context-guard/test/guard.test.mjs
node --test magpie/magpie-antigravity-usage/test/usage.test.mjs
node magpie/magpie-cccc-usage/test/run-tests.mjs

# 反重力发送前预览
node --test plugins/agy-preview/bridge.test.cjs

# cccc-task-handoff CLI + MCP 集成测试
node --test plugins/cccc-task-handoff/tests/task-handoff.test.mjs plugins/cccc-task-handoff/tests/mcp-server.test.mjs
```

---

## 安全与隐私边界

- **本地回环限定**：CCCC 的 Magpie 代理、选模接口和上下文用量读取严格限定本机回环地址（`127.0.0.1` / `localhost` / `[::1]`），禁止重定向至外部服务器。
- **零正文采集**：`magpie-cccc-usage` 与 CCCC 成员上下文卡片仅统计聚合指标与 SHA-256 归属哈希，不保存任何聊天正文、提示词或账户邮箱；`magpie-context-guard` 每次请求结束后不保留任何上下文缓存。
- **默认拒绝与凭据脱敏**：`cccc-task-handoff` 仅采纳显式 `visibility: "group"` 消息，自动剥离私聊/个人状态并对常见 API Key / Bearer Token / 私钥脱敏。
- **声明式包安全沙箱**：扩展中心导入的 JSON 扩展包仅允许声明式数据（快捷回复与额度阈值），采用 SHA-256 校验，绝不执行上传脚本或二进制 DLL。

---

## 开源协议

本项目采用 **[Apache License 2.0](LICENSE)** 开源，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
