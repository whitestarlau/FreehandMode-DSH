# FreehandMode-DSH

A DeepSeek Harness bundle that makes DSH behave like Microsoft's FreeHand harness: **one running description, one shell, one meter line** — everything else is the model's decision.

The bundle lives in [`dsh-freehand-mode/`](dsh-freehand-mode/): package `@local/dsh-freehand-mode`, two rows inserted by its patch.

| 行 | 是什么 |
| -- | ------ |
| `freehand-mode` | Host 插件。把 Freehand 会话收窄到只剩一个 shell 工具、在首步写入一段 `<context>`、之后每步写一行度量；按会话的预设自我门控 |
| `preset-freehand` | agent 预设 `freehand`：约 200 字运行说明 + 一个 `bash`（Windows 上 `pwsh`），没有规则、没有工具套件、没有自动压缩 |

## 装了之后

新建会话 → 预设下拉 → 「Freehand 模式」。三件事同时生效：

1. **工具只有 shell。** 全局注册的工具（MCP、computer-use、team、remote、`working_directory`……）在这个会话里连 schema 都不出现。
2. **首步一段 `<context>`。** `cwd` / `os` / `shell` / `date` / `git repository`、`AGENTS.md`、以及可读的 skill 文件清单——只列清单，模型自己用 shell 打开。
3. **每步一行度量。**

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

`<context>` 恰好一次（由会话日志本身决定，resume / fork 都不重发），别的预设完全不受影响。

## 安装

目录安装会变成 `link:`，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`。先打包再装包：

```sh
cd dsh-freehand-mode
npm pack --pack-destination /tmp
# → /tmp/local-dsh-freehand-mode-0.1.0.tgz
```

然后 `plugin_manager` → `action: install_bundle`，`target` 为 `file:/tmp/local-dsh-freehand-mode-0.1.0.tgz`。换包后重启 DeepSeek Harness。

## 验证

```sh
cd dsh-freehand-mode
node --test        # 10/10（render 4 + context 6）
```

装好后，在 Freehand 会话里让它「列出你现在可以调用的工具名」——答案应当只有 `bash`；接着应当能看到 `<context>`（只一次）和每步的 `[harness]` 行。

## 文档

- [`dsh-freehand-mode/README.md`](dsh-freehand-mode/README.md) —— 文件清单、安装、验证、五个坑
- [`dsh-freehand-mode/docs/DETAIL.md`](dsh-freehand-mode/docs/DETAIL.md) —— 四件事的映射、工具收窄与上下文块的机制与证据、已知差异、预设为什么只能挂安装目录里的包
