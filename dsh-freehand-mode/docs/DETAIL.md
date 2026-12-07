# Freehand 模式

Freehand 的核心主张是：**只给模型一句运行描述、一把 shell、一个度量行，其余全由模型决定**。这个包把该主张落成 DSH 里的一对东西——一个可选的 agent 预设 `freehand`，和一个很小的配套 Host 插件，后者负责每一步那一行度量。

安装后它不会改动任何现有预设：度量行按会话自我门控，只有选中 `freehand` 预设的会话才会多出这一行；别的预设照旧运行。

## 四件事的映射

| 决定 | 主流 harness | Freehand 模式 |
| ---- | ------------ | ------------- |
| 策略 | 长系统提示里的规则、流程、提醒 | 约 200 字的纯描述性运行说明，没有规则。`persona` 配置 `complete: true`，使这段成为**唯一**系统提示，别的插件再也加不进文字；`includeRuntimeContext: false` 让可选运行时上下文也不进提示 |
| 工具 | 十几个预置工具 | 只有 `bash` 一个（Windows 上按平台换成 `pwsh`）。没有 fs 工具、web 工具、todo、plan mode、subagent、skill 加载 |
| 超时 | 固定超时 + 轮询 | 每次调用由模型给 `timeoutMs`。长任务由模型自己 `nohup CMD > LOG 2>&1 &` 起后台进程，再读日志；工具的 `enableRunInBackground` 与 `promoteOnTimeout` 都关掉，所以没有"后台任务"这类第二套机制可依赖 |
| 记忆 | 到阈值自动压缩 | 不挂压缩。每一步在用户消息流里追加一行度量，模型据此自己决定何时收束、何时读日志而不是把输出全塞进上下文 |

## 怎么用

1. 新建会话，在预设下拉里选 **Freehand 模式**（`id` 是 `freehand`，排序 20）。
2. 工具列表里只有一个 `bash`。会话工作目录、沙箱、审批策略都沿用当前会话设置。
3. 第一次模型结算之前不会有度量行（那时没有任何可报的数字，只有零）。从第二次结算起，每一步之前会多出一行，形如：

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

怎么读这一行：

- `turn` 是当前轮次；每个选中的步骤都会有一行。
- `context` 是提供方报告的最近一次请求的 prompt 大小（未缓存输入 + 缓存读 + 缓存写），` / ` 后面是最新路由的上下文窗口。没有报告时写 `unknown`，而且**不会**猜一个窗口给你。
- `total in` 是整个会话累计的输入（三项之和），括号里的 `cached` 只是缓存读部分；`out` 是累计输出。
- `min elapsed` 从会话创建算起，保留一位小数；时钟倒退时钳到 `0.0`。

这一行以 `user` 角色消息、`snapshot` 形式的来源追加进当前步骤的消息批次，因此在 Chat 里显示为一条上下文行，而不是你自己发的话。它同时写进会话日志，重放、恢复、分支都按日志重建，没有体外状态。

## 已知差异

- **不做可编辑 transcript。** DSH 的会话日志是唯一事实来源，没有给插件改写历史的正规口子；插件能做的只是追加一条带来源的消息，所以"改模型看到的整段历史"这一层没有实现，也不打算实现。
- **不加载 AGENTS.md。** 预设里没有 `agent-instructions` 行，`persona.complete` 也把别的提示文字挡在外面。想让它读到工作区里的规则，需要模型自己用 `bash` 去读。
- **沙箱与审批仍归 Harness。** 这个包不关沙箱、不改审批策略、不绕过权限。要更接近"只有一把裸 shell"的手感，把会话权限调到 Full access 是用户自己的决定，插件不代劳。
- **没有自动压缩，也没有 `compact` 命令。** 上下文压力上去了模型必须自己决定收束策略（读日志、少留输出、分步做事）。
- **不启用后台任务工具。** 后台是模型自己的 `nohup … &` 加日志文件，失败也要模型自己看。

## 为什么预设里只能挂安装目录里的包

预设声明里的 `plugins[].name` 只从 **dsh 安装目录**解析，不从当前 profile 的 `node_modules` 解析。也就是说，预设里写 `@local/...` 或任何你 profile 里装的包，会在 mount 时 `ERR_MODULE_NOT_FOUND`，整个预设直接坏掉——而坏掉的预设不会出现在新建会话的下拉里，只会在 设置 → Agent 预设 里显示一行 broken。

所以这个包的补丁把两种角色分得很干净：

- 预设（`preset-freehand`）里只出现随安装分发的 `@deepseek-ai/*`：`dsh-persona`、`dsh-tool-bash`、`dsh-tool-pwsh`。
- 本包自己的 Host 行（`freehand-mode`）在 profile 里运行，负责度量行；它不 imports 任何 `@deepseek-ai/*`，外部依赖只有 `zod`（profile 里 hoist 着，能解析）。需要的两个数据操作（造一条带标识的用户消息、从流里倒找最后一个 chunk）都是几行数据处理，直接内联。

这条约束也解释了安装方式：用目录安装会变成 `link:`，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`；正确做法是 `npm pack` 出 tgz 再安装，让包装真实拷贝进 profile 的 `node_modules`。

## 关闭与卸载

停用 `freehand-mode` 行：预设还在，但不再有度量行，模型仍按 Freehand 的说明工作（它会一直以为每次调用之后有一行，实际没有）。

停用 `preset-freehand` 行：下拉里不再出现该预设，已开着的 Freehand 会话也无法再新建，其他预设完全不受影响。

卸载整个 bundle：两行一起消失，profile 的 `package.json` 与 `cordis.patch.yml` 由 `plugin_manager` 回滚，不要手改。
