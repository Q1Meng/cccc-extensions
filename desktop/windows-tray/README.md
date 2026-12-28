# CCCC Windows 桌面托盘伴侣（`desktop/windows-tray/`）

轻量的 Windows `.NET Framework 4.8` 系统托盘启动器（零第三方依赖，仅依赖 Windows 内置 `csc.exe` 即可一键编译）。

## 功能

- 后台静默启动选中的 CCCC 发行版，服务就绪后自动打开浏览器工作台。
- 通过本地 HMAC 挑战握手识别属于当前数据目录的 CCCC 实例，避免端口冲突误操作。
- 托盘状态图标实时反映「运行中 / 已停止 / 正在处理 / 端口冲突或未响应」，右键支持打开工作台、查看日志、安全重启、只隐藏托盘与安全全部退出（核对停服回执）。
- 自动探测 `node.exe`（支持 `CCCC_NODE_HOME` / `NODE_HOME` / `PATH` / 同级 `nodejs` 目录）与 Codex 资源目录。

> 说明：成员自动排号（`1号 · 2号 · …`）已迁移为 CCCC 内置跨平台插件 **`member-numbering`**，可在工作台「设置 → 全局 → 扩展中心」一键启停，托盘不再通过轮询改写成员标题。

## 编译与使用

```powershell
# 在本目录编译生成 CCCC-Tray.exe 与图标
.\Build-CCCC-Tray.ps1

# 可选：在桌面创建「CCCC」和「CCCC 全部退出」快捷方式
.\Create-Desktop-Shortcuts.ps1
```

## 可选环境变量

- `CCCC_EXE`：显式指定 `cccc.exe` 路径（未设置时读取仓库 `cccc/selection.json` 指向的发行版）
- `CCCC_HOME`：CCCC 工作数据目录（默认同级 `CCCC\data` 或 `%USERPROFILE%\.cccc`）
- `CCCC_PORT`：Web 监听端口（默认 `8848`）
- `CCCC_NODE_HOME` / `NODE_HOME`：自定义 Node.js 所在目录
