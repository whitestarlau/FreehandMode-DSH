# Freehand 模式

Freehand 的核心主张是：**只给模型一句运行描述、一把 shell、一个度量行，其余全由模型决定**。这个包把它落成 DSH 里的一对东西——一个可选的 agent 预设 `freehand`，和一个很小的配套 Host 插件。Host 插件负责三件事，都是按会话自我门控的：

1. **工具收窄**：Freehand 会话里全局工具（MCP、computer-use、team、remote、working_directory……）连 schema 都不出现，工具列表只剩预设自己的 `bash`（Windows 上是 `pwsh`）。
2. **首步 `<context>` 块**：会话第一次进入 step 时，追加一段文本说明环境、项目说明、以及有哪些 skill 文件可以自己用 shell 去读。
3. **每步度量行**：之后每一步追加一行 `[harness] turn …`，模型据此自己管理上下文。

安装后它不会改动任何现有预设：三者都按会话门控，只有选中 `freehand-mode` 预设的会话才会被收窄、才会出现那两条上下文消息；别的预设照旧运行。

## 四件事的映射

| 决定 | 主流 harness | Freehand 模式 |
| ---- | ------------ | ------------- |
| 策略 | 长系统提示里的规则、流程、提醒 | 约 200 字的纯描述性运行说明，没有规则。`persona` 配置 `complete: true`，使这段成为**唯一**系统提示，别的插件再也加不进文字；`includeRuntimeContext: false` 让可选运行时上下文也不进提示 |
| 工具 | 十几个预置工具 | 只有 `bash` 一个（Windows 上 `pwsh`）。没有 fs 工具、web 工具、todo、plan mode、subagent、skill 工具；全局注册的工具在 Freehand 会话里被整层过滤掉 |
| 超时 | 固定超时 + 轮询 | 每次调用由模型给 `timeoutMs`。长任务由模型自己 `nohup CMD > LOG 2>&1 &` 起后台进程，再读日志；工具的 `enableRunInBackground` 与 `promoteOnTimeout` 都关掉，所以没有"后台任务"这类第二套机制可依赖 |
| 记忆 | 到阈值自动压缩 | 不挂压缩。首步一段环境说明，之后每步一行度量，模型据此自己决定何时收束、何时读日志而不是把输出全塞进上下文 |

## 只留一个工具

做法是在该 agent 自己的 scope 上调 `ctx.tools.restrict()`：

```js
agent.ctx.tools.restrict({ allow: ['bash'] })   // Windows: ['pwsh']
```

几点必须说清楚，否则很容易写错：

- **必须调在有 scope 的 ctx 上。** Host 行插件自己的 `ctx` 没有 scope，`restrict()` 会抛 `requires a scoped context (agent.ctx)`。按 agent 注册的行为属于 `agent.ctx`，这也是 `practices` 里要求的落点。
- **通过 `agent.ctx.get('tools')` 取服务，不要写 `agent.ctx.tools`。** Cordis 的属性访问会强制该上下文的 `inject` 列表，而 agent 的 scope ctx 不归本插件声明，直接取属性会抛 `cannot get property "tools" without inject`；`get()` 不需要 inject，且返回的服务仍绑定在调用方上下文中——这正是限制只作用于该 agent 的原因。
- **`allow` 是允许列表，不是名字快照。** 过滤在每个视图（view）里以集合求交，所以之后才连上的 MCP 工具同样被挡住，不需要监听 `tools/change` 重建。
- **`allow: []` 不能用。** 空过滤器（`allow` 和 `deny` 都不传）才会抛错；`allow: []` 是一个合法的空允许集合，但它的效果是**连预设自己的 `bash` 一起屏蔽**——见下一条。
- **预设注册的 shell 属于"祖先 scope"，会被过滤。** `ToolsService.view()` 把"全局 + 作用域链上除自己以外的层"合并成 `inherited`，只有 agent **自己那一层**的注册是豁免的；预设的 `bash` 在预设层，落在 `inherited` 里，所以 `allow: []` 会把它一起删掉，会话就变成零工具。用真实的 `cordis` + `dsh-scope` + `dsh-tools` 跑一个最小组合可以复现：

  ```
  baseline agent view        : [ 'bash', 'glob', 'todo_write' ]
  restrict({ allow: [] })    : []
  restrict({ allow: ['bash'] }) : [ 'bash' ]
  restrict({ allow: ['glob'] }): [ 'glob' ]        ← 预设的 bash 确实被过滤
  ```

  同时 `allow: ['bash']` 的名字校验是**通过**的：`restrictableNames` 取的就是 `inherited` 的名字，祖先 scope 的 `bash` 在其中，不会抛 `names unknown global tool`。
- **不用 `guard`。** guard 只拦执行，工具仍在 schema 里，模型会看到并尝试调用——那是"给了再拒绝"，不是 Freehand。
- **失败不阻断会话。** 名字对不上（比如 Windows 上没有 `bash`）时先换另一个 shell 名重试；仍然失败就记一次 warn，会话照旧可用，只是工具没被收窄。

落点：`agent/created` 里挂一次，`agent/pre-step` 开头（`next()` 之前）再补一次。后者的必要性在于：新建会话时"预设选择"可能还没落进投影，`presetForSession()` 会返回 `null`；而工具集是在 pre-step 之后才解析的，所以这一次补挂对同一个 step 也生效。限制按 agent 幂等，`agent/disposed` 与插件卸载都会把 disposer 收掉。

补充：restrict 只作用于**全局与祖先 scope**。agent 自己 scope 注册的工具（本例中预设没有）按设计仍然可见。

## 首步的 `<context>` 块

只在会话第一次进入 step 时追加一次，形状：

```
<context>
<environment>
cwd: /Users/me/project
os: macOS 15.3.0 (arm64)
shell: zsh (commands run in bash -c)
date: 2026-12-08
git repository: /Users/me
</environment>
<project_instructions path="/Users/me/AGENTS.md">
…文件正文…
</project_instructions>
<skills>
Instructions the person keeps for particular kinds of task, one file each. Read a file when your task matches its description.
- pdf: Fill and read PDF forms (/Users/me/project/.dsh/skills/pdf/SKILL.md)
</skills>
</context>
```

- **`<environment>`**：`cwd` 取 `workingDirectory.get(session)`；`os` 优先用 Electron 的产品版本（`process.getSystemVersion()`），退回 `node:os` 的 `release()`；`shell` 是登录 shell 名加"命令按 `bash -c` 跑"的说明；`date` 是本地 `YYYY-MM-DD`；`git repository` 只在 cwd 位于某个仓库里时出现——从 cwd 逐级向上找 `.git`，找不到就不写，不猜路径。
- **`<project_instructions>`**：`git` 根与 cwd 下的 `AGENTS.md`（去重），按此顺序输出；单文件超过 40000 字符截断并注明 `…[truncated; full file: <path>]`；读失败或文件为空就整段略过。没有用户级 `AGENTS.md`（DSH 没有这个概念），所以没有对应的元素。
- **`<skills>`**：优先问 `ctx.skills.list()`——它已经合并了各 provider 并按每个 skill 的 invocation 策略过滤，只取带绝对路径、且 `modelInvocable` 的条目。拿不到（没挂文件系统 provider）就直接扫目录，后出现的目录覆盖同名项：`~/.dsh/skills`、`~/.agents/skills`、`<git根>/.dsh/skills`、`<git根>/.agents/skills`、`<git根>/.freehand/skills`、`<cwd>/.dsh/skills`、`<cwd>/.agents/skills`、`<cwd>/.freehand/skills`。目录包取 `<name>/SKILL.md`，扁平文件取 `<name>.md`，front-matter 要求有 `name`，`description` 压成一行、截 500 字符，`disable-model-invocation` 为真则跳过。**只列清单**，不给模型 skill 工具——它自己用 `bash` 打开那个文件。
- **没有 `<mcp_servers>`。** Freehand 写这一段是因为它有一个能从 shell 调的 CLI；DSH 没有等价命令行，而工具又已经被收窄，列出来只会诱导模型去试一个不存在的入口。
- **大小与失败**：单块截到约 40000 字符（超出注明并补上 `</context>`）；每一段独立降级——某个文件读不了、git 找不到、skill 服务抛错，都只丢那一段；最坏情况下整块为空就不发这条消息，绝不会因为上下文块让 step 失败。

`<context>` 与度量行用的是不同的事件来源 `kind`：`freehand-context` 与 `freehand-mode`。前者被折进投影的 `contextSent` 布尔值，所以"发过没有"来自会话日志本身——重启、resume、fork 都不会重发；后者只是每步一行，不影响幂等。

这条消息在 Chat 里显示为一条上下文行（user 角色、非 `user` 来源），也写进会话日志，重放时一模一样。

## 度量行

第一次模型结算之前不会有度量行（那时没有任何可报的数字，只有零）。从第二次结算起，每一步之前会多出一行：

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

- `turn` 是当前轮次；每个选中的步骤都会有一行。
- `context` 是提供方报告的最近一次请求的 prompt 大小（未缓存输入 + 缓存读 + 缓存写），` / ` 后面是最新路由的上下文窗口。没有报告时写 `unknown`，而且**不会**猜一个窗口给你。
- `total in` 是整个会话累计的输入（三项之和），括号里的 `cached` 只是缓存读部分；`out` 是累计输出。
- `min elapsed` 从会话创建算起，保留一位小数；时钟倒退时钳到 `0.0`。

## 怎么用

1. 新建会话，在预设下拉里选 **Freehand 模式**（`id` 是 `freehand-mode`，排序 20）。
2. 工具列表里只有一个 `bash`。会话工作目录、沙箱、审批策略都沿用当前会话设置。
3. 让它"列出你现在可以调用的工具名"——答案应当只有 `bash`；让它调 `todo_write` 或某个 MCP 工具，它应当根本看不到这些工具。
4. 第一条上下文里会出现 `<context>` 块；之后每步一行 `[harness]`，不会重复 `<context>`。

## 已知差异

- **不做可编辑 transcript。** DSH 的会话日志是唯一事实来源，没有给插件改写历史的正规口子；插件能做的只是追加带来源的消息。
- **不加载 AGENTS.md 作为提示。** 它只是 `<project_instructions>` 里的一段文本，模型要不要遵守由它自己决定；预设里也没有 `agent-instructions` 插件，`persona.complete` 把别的提示文字挡在外面。
- **不把 skills 变成工具。** `<skills>` 只是一份可读文件清单，加载与否是模型自己的选择。
- **不写 MCP 段。** 见上。
- **沙箱与审批仍归 Harness。** 这个包不关沙箱、不改审批策略、不绕过权限。要更接近"只有一把裸 shell"的手感，把会话权限调到 Full access 是用户自己的决定，插件不代劳。
- **没有自动压缩，也没有 `compact` 命令。** 上下文压力上去了模型必须自己决定收束策略。
- **`os:` 那一行在非 Electron 宿主上显示的是 Darwin 内核版本**（如 `macOS 24.6.0`），因为 Node 拿不到 macOS 产品版本；Desktop 应用里显示的是真实产品版本（如 `15.3.0`）。

## 为什么预设里只能挂安装目录里的包

预设声明里的 `plugins[].name` 只从 **dsh 安装目录**解析，不从当前 profile 的 `node_modules` 解析。也就是说，预设里写 `@local/...` 或任何你 profile 里装的包，会在 mount 时 `ERR_MODULE_NOT_FOUND`，整个预设直接坏掉——而坏掉的预设不会出现在新建会话的下拉里，只会在 设置 → Agent 预设 里显示一行 broken。

所以这个包的补丁把两种角色分得很干净：

- 预设（`preset-freehand-mode`）里只出现随安装分发的 `@deepseek-ai/*`：`dsh-persona`、`dsh-tool-bash`、`dsh-tool-pwsh`。
- 本包自己的 Host 行（`freehand-mode`）在 profile 里运行，负责限制工具、写上下文块、写度量行；它不 import 任何 `@deepseek-ai/*`，外部依赖只有 `zod`（profile 里 hoist 着，能解析）。需要的两个数据操作（造一条带标识的用户消息、从流里倒找最后一个 chunk）都是几行数据处理，直接内联。

这条约束也解释了安装方式：用目录安装会变成 `link:`，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`；正确做法是 `npm pack` 出 tgz 再安装，让包装真实拷贝进 profile 的 `node_modules`。

## 关闭与卸载

停用 `freehand-mode` 行：预设还在，但不再收窄工具、不再写上下文块与度量行，模型仍按 Freehand 的说明工作（它会一直以为有一个环境块和每步度量，实际没有）。

停用 `preset-freehand-mode` 行：下拉里不再出现该预设，其他预设完全不受影响。

卸载整个 bundle：两行一起消失，profile 的 `package.json` 与 `cordis.patch.yml` 由 `plugin_manager` 回滚，不要手改。
