# @whitestarlau/dsh-freehand-mode

Make DeepSeek Harness behave like Microsoft's FreeHand harness: **one running description, one shell, one meter line** — everything else is the model's decision.

Not affiliated with Microsoft. "FreeHand" names the harness whose model experience this bundle imitates.

The bundle ships two things:

| 行 | 是什么 |
| -- | ------ |
| `freehand-mode` | Host 插件。把 Freehand 会话收窄到只剩一个 shell 工具、在首步写入一段 `<context>`、之后每步写一行度量。三者都按会话的预设自我门控 |
| `preset-freehand-mode` | agent 预设 `freehand-mode`：`persona`（约 200 字、`complete: true`、无运行时上下文）+ 一个 shell 工具，没有别的 |

## 装了之后

新建会话 → 预设下拉 → **Freehand 模式**。三件事同时生效：

1. **工具只有 shell。** 全局注册的工具（MCP、computer-use、team、remote、`working_directory`……）在这个会话里连 schema 都不出现；`ctx.tools.restrict({ allow: ['bash'] })`（Windows 上 `pwsh`）作用在该 agent 自己的 scope 上，是允许列表，所以之后才连上的 MCP 工具同样被挡住。
2. **首步一段 `<context>`。** `cwd` / `os` / `shell` / `date` / `git repository`、`AGENTS.md`、以及可读的 skill 文件清单（只列清单，不给 skill 工具——模型自己用 shell 打开）。
3. **每步一行度量。**

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

`<context>` 恰好出现一次，由会话日志里那条消息本身决定（投影里的 `contextSent`），所以 resume、fork、重放都不会重发。别的预设完全不受影响（门控是 `agentPresets.presetForSession()`，回退 `composedPreset(agent.ctx)`）。

## 安装

**按包名安装**（推荐，插件页的“更新”可用）：

```
plugin_manager → action: install_bundle → target: "@whitestarlau/dsh-freehand-mode"
# 或锁定版本：@whitestarlau/dsh-freehand-mode@0.2.0
```

也可以在 **Plugins** 页里 Add plugin 输入包名，或让 Discover 里的插件索引收录后一键安装（索引条目写法见下）。

**从源码安装**（开发时）：目录安装会变成 `link:`，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`，所以要先打包：

```sh
npm pack --pack-destination /tmp
# → /tmp/dsh-freehand-mode-0.2.0.tgz
```

然后 target 用 `file:/tmp/dsh-freehand-mode-0.2.0.tgz`。换包后重启 DeepSeek Harness（同版本替换需要重启才会加载新的模块代际）。

要求：DSH `>=0.2.2-rc.5 <0.3.0`（写在 `engines.dsh` 里，安装与激活都会检查），Node `>=22`。

## 插件索引条目

想让它在 Discover 里出现，把下面这段放进格式 1 的 index JSON（托管在任意 https 静态站）：

```json
{
  "format": 1,
  "title": { "en": "Freehand plugins", "zh": "Freehand 插件" },
  "plugins": [{
    "name": "@whitestarlau/dsh-freehand-mode",
    "title": { "en": "Freehand mode", "zh": "Freehand 模式" },
    "icon": "icons/freehand.svg",
    "author": "whitestarlau",
    "repository": { "url": "https://github.com/whitestarlau/FreehandMode-DSH", "directory": "dsh-freehand-mode" },
    "versions": [{
      "version": "0.2.0",
      "publishTimestamp": 1796659200,
      "source": { "type": "npm" },
      "engines": { "dsh": ">=0.2.2-rc.5 <0.3.0" }
    }]
  }]
}
```

`engines.dsh` 要与包里的一致（安装时会再查一次）；`publishTimestamp` 是 Unix 秒。

## 文件

```
package.json           name/version/engines/license/repository, dsh.bundle.patch, exports, files
cordis.patch.yml       两行 insert：Host 行 + 预设声明
index.js               工具收窄、首步上下文、度量行；一个 session projection
context.js             纯函数 contextBlock(...)，零 import，可单独测
message.js             内联的两个数据操作（createUserMessage / lastStreamChunk）
render.js              纯函数 meterLine(...)，零 import，可单独测
test/context.test.js   6 个用例：完整块、最小块、超长截断、空段省略、整块上限、全空
test/render.test.js    4 个用例断言完整字符串
locale/en.json         meta.title / meta.description / meta.detail
locale/zh.json         同上，中文
docs/DETAIL.en.md      英文详细说明（映射表、机制与证据、已知差异、包解析约束）
docs/DETAIL.zh.md      中文同上
icon.svg               36×36，三条手绘感上升刻度
LICENSE                MIT
```

## 验证

```sh
node --test        # 10/10（render 4 + context 6）
```

> `node --test test/` 在 Node 22.23 上会把目录当入口而失败；用不带参数的 `node --test`（或 `node --test test/*.test.js`）。

装好之后，新建会话选「Freehand 模式」，检查：

1. 让它「列出你现在可以调用的工具名」→ 只有 `bash`；调 `todo_write` 或任何 MCP 工具应当根本看不到。
2. 首条上下文里有 `<context>` 块，含 `cwd` / `os` / `date`，仓库有 `AGENTS.md` 与 skill 目录时也有对应段落。
3. 第二步起每步一行 `[harness] turn …`，`<context>` 不再出现。
4. 关掉重开这个会话（resume）→ `<context>` 仍然只有一条。

## 五个坑（本包实际踩过）

1. **预设的子插件只从 dsh 安装目录解析。** 预设里引用自己 profile 装的包（`@local/...`、`link:` 路径）会 `ERR_MODULE_NOT_FOUND`，整个预设 mount 失败。
2. **broken 的预设不会出现在新建会话的下拉里。** 客户端会过滤掉 `broken !== undefined` 的预设，所以"装好了却看不到"通常就是它坏了。
3. **用目录安装会变成 `link:`**，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`。按包名安装，或 `npm pack` 后装 `file:…tgz`。
4. **换包/换路由后必须重启 App**，已缓存的模块解析路由不会热替换。
5. **不要在插件里 import `@deepseek-ai/*`。** 需要的 `createUserMessage` / `lastAssistantStreamChunk` 都是几行数据操作，内联即可；外部依赖只留 `zod`。

另外两个与 `tools.restrict()` 有关、容易写错的事实（细节与复现见 [docs/DETAIL.zh.md](docs/DETAIL.zh.md)）：

- `allow: []` **不是**"只屏蔽全局工具"——它会把预设自己注册的 `bash` 一起删掉，会话变成零工具。
- 预设注册的工具在**祖先 scope**里，会被 `admits()` 过滤；agent 自己 scope 的注册才豁免。

## 不做

plan mode、todo、subagent、skill 工具、AGENTS.md 提示注入、自动压缩、web 工具、fs 工具；也不提供可编辑 transcript、不自动关沙箱或审批，不给模型第二个工具。

## 开发

`context.js` 与 `render.js` 不 import 任何东西，`message.js` 只用 `node:crypto`，`index.js` 只用 `zod` 和这三个本地模块——所以整个包能在没有 Harness 运行时的地方单独跑测试。

发布：包里 `private` 已去掉、`engines`/`license`/`repository` 齐备，`npm publish` 即可（首次 `--access public` 仅对 scope 包需要）。
