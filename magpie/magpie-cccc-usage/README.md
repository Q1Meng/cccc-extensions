# magpie-cccc-usage

为 **Magpie** 网关提供本地、纯聚合的 **CCCC 小组与成员用量统计**页面与用量面板（`usage` slot）。

## 功能特点

- 按 CCCC 工作组、成员、模型、来源（网关 / 原生日志）和日期汇总。时间范围支持今天、7 天、30 天、全部及自定义起止日期，按本机自然日计算，包含首尾两天。
- 每轮同步都会核对成员名称与序号。成员同名时附加 ID，CCCC 暂时离线时沿用该小组上次同步的名称。
- 统计请求数、会话数、输入/缓存读/缓存写/输出/推理 Token、缓存命中率、单次输入峰值、单份请求体大小、HTTP 状态码分布及 Magpie 美元费用估算。
- **隐私安全**：仅提取会话 ID 与响应 ID 的 SHA-256 归属哈希，绝不读取或保存任何聊天正文、提示词或凭据。
- **跨平台与 Python 3.10–3.14+ 兼容**：不写死任何路径；对 DeepSeek `.jsonl.zstd` 会话自动依次尝试 Python 3.14 标准库 `compression.zstd`、可选第三方 `zstandard`，缺省时平滑跳过而不崩溃。

## 安装

```bash
magpie plugin add /path/to/cccc-extensions/magpie/magpie-cccc-usage
```

重启或重载 Magpie 后，在「用量 → 概览」底部或左侧导航「CCCC 小组用量」即可查看。

### 从 1.1.0 恢复

Magpie 会把入口导出的每个函数当作插件调用。1.1.0 误导出了两个采集辅助函数，可能在启动时出现 `Spread syntax requires ...iterable`。1.1.1 已将辅助函数移到 `collector.js`。

在仓库根目录运行 `python scripts/kit.py magpie-status`，核对当前注册路径。将该目录的 `index.js`、`collector.js`、`refresh.js` 和版本信息一起更新，保留 `state/` 和 `ui/snapshot.js`。若显示「已停用」，在 Magpie 的插件列表中开启「CCCC 小组用量」。刷新后可在面板顶部核对同步时间。

## 手动刷新与环境变量

插件运行时每 60 秒后台同步一次（不阻塞请求路径）。如需立即强制刷新：

```bash
cd magpie/magpie-cccc-usage
npm run refresh
```

可选环境变量：
- `CCCC_HOME`：CCCC 数据目录（默认自动探测同级 `CCCC/data` 或 `~/.cccc`）
- `CCCC_WEB_URL` / `CCCC_WEB_PORT`：本地 CCCC Web 地址（默认 `http://127.0.0.1:8848`，用于补全零用量成员名称）
- `CCCC_ACCESS_TOKEN`：可选 CCCC Bearer Token
- `MAGPIE_EXE`：Magpie 可执行文件路径（默认自动从 `PATH` 查找）
- `MAGPIE_CONFIG_DIR`：Magpie 配置目录（默认 `$XDG_CONFIG_HOME/magpie` 或 `~/.config/magpie`）
- `CCCC_PYTHON` / `PYTHON`：指定 Python 3 解释器路径

## 测试

```bash
npm test
```
