# magpie-context-guard

零外部依赖的 **Magpie 网关上下文窗口保护中间件**，在请求发往上游前使用精确 `o200k` BPE 分词与本地图片头解析估算输入 Token，超限时直接返回标准 HTTP `400 context_length_exceeded`，避免超窗请求浪费额度或触发上游异常。

## 核心能力

- **多规则灵活配置**：支持按模型前缀（`prefix`）、精确匹配（`exact`）或正则（`regex`）为不同中转站/供应商分别配置 `window` 与 `reserve`，也支持 `dryRun: true` 仅记录日志不拦截。
- **高性能快路径**：极短纯文本请求按 UTF-8 字节上界直接放行，免加载 `o200k` 词表；单次请求内局部缓存分词结果，请求结束即释放，**不保留任何提示词或上下文**。
- **多模态与推理字段感知**：本地解析 PNG / GIF / JPEG / WebP Base64 图片头尺寸并按 32×32 Patch 估算 Token（绝不发起网络请求）；自动跳过 `reasoning` 加密块，并对 `compaction` 压缩块按比例估算。

## 安装

```bash
magpie plugin add /path/to/cccc-extensions/magpie/magpie-context-guard/magpie-context-guard.middleware.js
```

## 配置规则

编辑同目录的 [`rules.js`](rules.js)（参考 [`rules.example.js`](rules.example.js)）：

```js
export const rules = [
  {
    name: "relay-272k",
    prefix: ["gpt/"],
    exact: ["my-custom-272k-model"],
    window: 272_000,
    reserve: 8_000,
    dryRun: false,
  },
];
```

也支持通过 Magpie 进程环境变量覆盖（无需改动代码）：
- `MAGPIE_CONTEXT_GUARD_RULES`：JSON 数组格式的规则列表
- `MAGPIE_CONTEXT_GUARD_PREFIX`：逗号分隔的模型前缀列表（配合 `MAGPIE_CONTEXT_GUARD_WINDOW`、`MAGPIE_CONTEXT_GUARD_RESERVE`、`MAGPIE_CONTEXT_GUARD_DRY_RUN=1`）

## 测试

```bash
npm test
```

## 第三方许可说明

`o200k.js` 词表源自 OpenAI `tiktoken`（MIT License），详见 [`LICENSE-tiktoken.txt`](LICENSE-tiktoken.txt)。
