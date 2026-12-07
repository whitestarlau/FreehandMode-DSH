# FreehandMode-DSH

A DeepSeek Harness bundle that makes DSH behave like Microsoft's FreeHand harness: **one running description, one shell, one meter line** — everything else is the model's decision.

The bundle lives in [`dsh-freehand-mode/`](dsh-freehand-mode/): package `@local/dsh-freehand-mode`, two rows inserted by its patch.

| 行 | 是什么 |
| -- | ------ |
| `freehand-mode` | Host 插件。每一步追加一行度量（轮次 / 上下文压力 / 累计 token / 已用时间），按会话的预设自我门控 |
| `preset-freehand` | agent 预设 `freehand`：约 200 字运行说明 + 一个 `bash`（Windows 上 `pwsh`），没有规则、没有工具套件、没有自动压缩 |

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
node --test test/render.test.js   # 4/4
```

装好后新建会话，在预设下拉里选「Freehand 模式」：工具只有 `bash`，从第二轮起每一步出现

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

## 文档

- [`dsh-freehand-mode/README.md`](dsh-freehand-mode/README.md) —— 文件清单、安装、验证、五个坑
- [`dsh-freehand-mode/docs/DETAIL.md`](dsh-freehand-mode/docs/DETAIL.md) —— 四件事的映射、怎么用、已知差异、预设为什么只能挂安装目录里的包
