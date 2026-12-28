# Magpie 网关插件集（`magpie/`）

本目录包含 3 个独立的 Magpie 网关插件，均无硬编码盘符和本机私有数据，可跨平台（Windows / macOS / Linux）安装使用：

1. **[`magpie-cccc-usage`](magpie-cccc-usage/README.md)**：CCCC 小组与成员用量统计面板（Token / 缓存命中 / 请求体大小 / 费用估算）。
2. **[`magpie-antigravity-usage`](magpie-antigravity-usage/README.md)**：Antigravity 官方 CLI 订阅剩余额度只读面板，支持动态额度分组和可选的 CCCC 请求体预览。
3. **[`magpie-context-guard`](magpie-context-guard/README.md)**：多规则可配置上下文窗口保护中间件（内置 `o200k` 精确分词与图片 Patch 估算）。

## 快速安装

```bash
# 一键注册全部 3 个插件
python3 scripts/kit.py magpie-install

# 或按需单独注册
magpie plugin add ./magpie/magpie-cccc-usage
magpie plugin add ./magpie/magpie-antigravity-usage
magpie plugin add ./magpie/magpie-context-guard/magpie-context-guard.middleware.js
```
