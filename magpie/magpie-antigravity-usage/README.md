# magpie-antigravity-usage

为 **Magpie** 网关提供只读的 **Antigravity 订阅额度**页面与用量面板（`usage` slot）。

## 功能特点

- 仅调用官方 `agy usage --json` 查询当前登录账号的订阅余量，不注册任何代理、登录、账户切换或推理钩子。
- 支持动态渲染官方返回的全部额度分组与窗口（兼容旧版 `gemini-5h` / `gemini-weekly` / `3p-5h` / `3p-weekly` 快照格式），严格白名单过滤，不保留账户邮箱或会话 ID。
- 插件后台每分钟检查快照，默认满 15 分钟向 CLI 请求一次刷新；手动刷新带 1 分钟冷却，具备文件锁防并发与陈旧锁自动清理。

## 安装

```bash
magpie plugin add /path/to/cccc-extensions/magpie/magpie-antigravity-usage
```

打开 Magpie「用量 → 概览」滚动到底部查看「反重力 · 原生订阅」，或从导航栏进入「反重力额度」。

## 发送前预览

启用 [CCCC 反重力预览组件](../../plugins/README.md#agy-preview) 后，面板可显示成员的草稿字节数、请求体大小与发送状态。确认和取消在 CCCC 工作台操作。试算框使用本页输入和上一次主请求大小进行估算。

## 手动刷新与环境变量

```bash
cd magpie/magpie-antigravity-usage
npm run refresh
# Windows 也可直接运行 refresh.cmd
```

可选环境变量：
- `AGY_EXE`：显式指定官方 `agy` / `agy.exe` 路径（默认自动探测同级 `CCCC/` 目录或 `PATH`）
- `CCCC_NODE_EXE`：`refresh.cmd` 使用的 `node` 路径（默认 `node`）
- `MAGPIE_ANTIGRAVITY_CACHE_MS`：自动刷新间隔（毫秒，默认 `900000` 即 15 分钟）
- `MAGPIE_ANTIGRAVITY_COOLDOWN_MS`：手动刷新冷却时间（毫秒，默认 `60000` 即 1 分钟）

## 测试

```bash
npm test
```
