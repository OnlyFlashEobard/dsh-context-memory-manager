# Memory manager · 记忆管理

DeepSeek Harness 的上下文记忆插件：左侧栏的 **记忆管理** 页面管理全局记忆和会话记忆，Agent 通过 `memory_save`、`memory_search`、`memory_delete` 工具读写记忆。启用中的记忆会在每一步作为运行时上下文注入模型请求。

仓库：https://github.com/OnlyFlashEobard/dsh-context-memory-manager

## 功能

- **全局 / 会话记忆**：全局记忆跨会话共享，保存用户画像、偏好和项目知识；会话记忆只属于当前会话。
- **自动注入与预算**：启用中的记忆按预算进入模型请求；放不下的条目会被跳过并在提示里说明，还可以通过 `memory_search` 取回。
- **侧栏管理页面**：新增、编辑、暂停、恢复、移入回收站、还原、永久删除，以及搜索和筛选。
- **来源与变化时间线**：Agent 保存的记录带来源会话与工具调用；记录新增、更新、暂停、恢复、预算变化等事件。旧数据来源显示为未知，不伪造历史。
- **只读预演 API**：`injectionPreview` 与 `simulateInjection` 让配套的 Memory strata 页面预览下一次注入、对照最近实际快照并模拟暂停，不修改记录。
- **变更订阅**：进程内 `revision` 与 `waitForMemoryChange` 供界面长轮询；实际快照写入、失效和预算事件也会推进 revision。

## 配套页面

推荐同时安装 [dsh-memory-strata-view](https://github.com/OnlyFlashEobard/dsh-memory-strata-view)（**记忆剖面 / Memory strata**）：它在独立侧栏页面中只读展示注入预演、实际对照、预算、时间线和健康提示。没有它，记忆管理本身仍可独立工作。

## 安装

在 DSH 插件商店搜索 **Memory manager / 记忆管理** 并安装（商店从 GitHub 仓库每日构建），或在支持插件安装的 DSH 中执行：

```sh
dsh plugin add https://github.com/OnlyFlashEobard/dsh-context-memory-manager
```

安装后重启/重新加载 profile，左侧栏出现 **记忆管理**。

## 主要接口

- `memory_save` / `memory_search` / `memory_delete`：给 Agent 的记忆工具。
- `memory` 服务：`activeFor`、`injectionPreview`、`simulateInjection`、`waitForMemoryChange`、记录生命周期方法。
- 数据保存在 DSH `memory` 存储域；时间线事件与预算计划在同一域中，不写会话日志。

更细的注入规则、快照来源、时间线和兼容说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 开发

```sh
npm run check   # 端点、资源、UI 文案等静态契约
npm test        # 行为与时间线测试；需要桌面 DSH 运行时读取 app.asar
```

Node ESM；测试环境可通过 `DSH_INSTALL_DIR` 指向 DSH 安装目录。
