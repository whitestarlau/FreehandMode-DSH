# @local/dsh-freehand-mode

Make DeepSeek Harness behave like Microsoft's FreeHand harness: **one running description, one shell, one meter line** — everything else is the model's decision.

The bundle ships two things:

| 行 | 是什么 |
| -- | ------ |
| `freehand-mode` | Host 插件。把每一步的度量行折叠出来，按会话的预设自我门控 |
| `preset-freehand` | agent 预设 `freehand`：`persona`（约 200 字、`complete: true`、无运行时上下文）+ 一个 shell 工具，没有别的 |

## 装了之后

新建会话 → 预设下拉 → **Freehand 模式**。工具列表只有一个 `bash`（Windows 上是 `pwsh`），每一步之前多出一行：

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

这一行以 `user` 角色、`snapshot` 来源追加进当前步骤，因此在 Chat 里是一条上下文行，也随会话日志一起重放。第一次结算之前没有度量行。

别的预设完全不受影响：度量行的监听器先取 `agentPresets.presetForSession()`，不是 `freehand` 就原样返回。

## 文件

```
package.json          name/@local, dsh.bundle.patch, exports, files
cordis.patch.yml      两行 insert：Host 行 + 预设声明
index.js              度量行的 projector 与 agent/pre-step 监听器
message.js            内联的两个数据操作（createUserMessage / lastStreamChunk）
render.js             纯函数 meterLine，零 import，可单独测
test/render.test.js   node:test，4 个用例断言完整字符串
locale/en.json        meta.title / meta.description / meta.detail
locale/zh.json        同上，中文
docs/DETAIL.md        四件事映射、怎么用、已知差异、预设的包解析约束
icon.svg              36×36，三条手绘感上升刻度
```

## 安装

不要用目录安装：目录安装会变成 `link:`，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`。先打包，再装包：

```sh
npm pack --pack-destination /tmp
# → /tmp/local-dsh-freehand-mode-0.1.0.tgz
```

然后 `plugin_manager` → `action: install_bundle`，`target` 为 `file:/tmp/local-dsh-freehand-mode-0.1.0.tgz`。

换包/换路由后必须重启 DeepSeek Harness：已缓存的模块解析路由不会热替换。

## 验证

1. `node --test test/render.test.js` → 4/4 通过。
2. 安装返回的 `application` 是 `applied`，diagnostic 里没有 `did not activate` / `failed to import` / `ERR_MODULE_NOT_FOUND`。
3. 重启后 `plugin_manager` → `list_plugins`：`include:freehand-mode` 与 `include:preset-freehand` 都是 `enabled: true, fiberPhase: "active"`。
4. 新建会话，预设下拉出现「Freehand 模式」；选中后工具只有 `bash`，从第二步起能看到 `[harness] turn …`。

下拉里没有该预设 → 设置 → Agent 预设 看 broken 原因，九成是预设里挂了解析不到的包。

## 五个坑（本包实际踩过）

1. **预设的子插件只从 dsh 安装目录解析。** 预设里引用自己 profile 装的 `@local/...` 会 `ERR_MODULE_NOT_FOUND`，整个预设 mount 失败。
2. **broken 的预设不会出现在新建会话的下拉里。** 客户端会过滤掉 `broken !== undefined` 的预设，所以"装好了却看不到"通常就是它坏了。
3. **用目录安装会变成 `link:`**，被 link 的包解析不到 `@deepseek-ai/*` 和 `zod`。走 `npm pack` + `install_bundle file:…tgz`。
4. **换包/换路由后必须重启 App**，已缓存的模块解析路由不会热替换。
5. **不要在插件里 import `@deepseek-ai/*`。** 需要的 `createUserMessage` / `lastAssistantStreamChunk` 都是几行数据操作，内联即可；外部依赖只留 `zod`。

## 不做

plan mode、todo、subagent、skill 加载、AGENTS.md 注入、自动压缩、web 工具、fs 工具；也不提供可编辑 transcript、不自动关沙箱或审批。理由与取舍见 [docs/DETAIL.md](docs/DETAIL.md)。

## 开发

```sh
node --test test/render.test.js
```

`render.js` 不 import 任何东西，`message.js` 只用 `node:crypto`，`index.js` 只用 `zod` 和这两个本地模块——所以整个包能在没有 Harness 运行时的地方单独跑测试。
