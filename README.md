# dsh-preset-permissions

为使用某个 Agent 预设创建的会话，指定**初始审批策略**和**权限预设**（含 Auto review）。本插件挂在 Agent 预设的 `plugins` 列表里，不是 Host 全局开关。

兼容 DSH `^0.2.3-alpha.4 || ^0.3.0-rc.1`；开发和集成测试使用 `0.3.0-rc.1`。

源码与问题反馈：<https://github.com/Allenyou1126/dsh-preset-permissions>

## 名称对照

| 位置 | 名字 |
| --- | --- |
| 插件包（profile 依赖） | `dsh-preset-permissions` |
| 组件 id（Host 行 / preset 子行） | `preset-permissions` |
| 显示标题（中文 / English） | 预设权限 / Preset permissions |

Preset 子行从 **profile** 解析包名，不会从 preset bundle 自己的 `node_modules` 解析；所以插件包必须安装在同一个 profile。

## 安装

仓库已提交构建产物 `lib/`，克隆后可直接安装。只有修改源码后，才需要重新构建：

```sh
pnpm install
pnpm run build
```

安装方式：

1. 打开 **插件 / Plugins → 添加插件 / Add plugin**：
   - 如果界面支持 GitHub 源，填 `github:Allenyou1126/dsh-preset-permissions`；
   - 或先 `git clone`，再粘贴克隆目录的**绝对路径**；
   - 或粘贴本目录的绝对路径（本地开发时）。
2. 确认安装。
3. 安装成功页可能出现 **立即启用 / Enable now**。它启用的是**插件包（package）**，不是里面的组件。
   - 插件包开关只控制 Host 是否挂载该包的组件；只要包已经安装（出现在 profile 依赖里），preset 子行就能解析它。
   - 打开插件包开关便于看到组件行；关着也不影响 preset 使用。
4. 打开插件卡，在 **包含的组件 / Included components** 中找到 `preset-permissions`（显示名「预设权限 / Preset permissions」）。
   - 该组件必须保持**关闭**。它是给 preset 子行用的模块；在 Host scope 中启用会报错：
     `dsh-preset-permissions: mount this row inside an agent preset's plugins list, not the Host composition`
   - 如果插件包开关是关的，组件行可能没有可 toggle 的开关；这不影响 preset 使用。
5. 继续下一节，把它挂到一个 Agent 预设里。

> 不同版本的界面文案可能略有差异。

## 挂到 Agent 预设

Agent 预设页只支持**查看配置**和**设为新任务默认**，不能编辑插件的 `plugins` 列表；运行版没有 Web preset 编辑器。请按下面任一种方式修改 preset bundle，然后重新安装/更新该 bundle。

### A. 已有 preset bundle（推荐）

在你现有的 preset bundle 的 `cordis.patch.yml` 里，找到 `name: '@deepseek-ai/dsh-agent-preset'` 的行，把下面这段加进它的 `config.plugins` 列表：

```yaml
- id: preset-permissions
  name: dsh-preset-permissions
  config:
    permissionPreset: danger-full-access
    approvalPolicy: never
```

保存后重新安装/更新该 bundle。预设出现在 Agent 预设页后，可以「查看配置」确认组成，或「设为新任务默认」。

### B. 没有 preset bundle：创建一个最小 bundle

先建目录：

```text
my-preset/
  package.json
  cordis.patch.yml
```

`my-preset/package.json`：

```json
{
  "name": "@local/my-preset",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`my-preset/cordis.patch.yml`：

```yaml
- insert:
    - id: preset-my
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: my
        name: My preset
        description: My agent preset with fixed permission defaults.
        order: 10
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: You are a coding agent.
          - id: preset-permissions
            name: dsh-preset-permissions
            config:
              permissionPreset: danger-full-access
              approvalPolicy: never
```

上面只是最小骨架：真实 Agent 还需要按需加入工具、指令、技能等插件。完整的 shipped 参考是 `packages/bundle/web-app/presets/standard.patch.yml`（安装目录里的 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml`）；也可以复制你正在用的 preset 的完整 `plugins` 列表，再加入本行。

用 **插件 → 添加插件** 安装 `my-preset` 目录，然后在 Agent 预设页设为默认，或在新建任务时选择 `my`。

### C. 覆盖内置 preset（不推荐）

覆盖 `preset-standard` 等行会**替换整个 config**，必须完整重述 `id`、`order` 和全部 `plugins`，并且未来 shipped preset 的更新不会自动合并：

```yaml
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    order: 1
    plugins:
      # 完整重述 shipped 列表，并加入 preset-permissions 行
```

如果只是想让某个新 preset 使用本插件，优先用 A 或 B。

## 选择并使用该预设

1. 在 **Agent 预设** 页把目标预设设为**新任务默认**，或新建任务时在 composer 的预设选择器里选它。
2. 新建会话，在首轮开始前打开权限选择器，确认显示预期标签；也可以在会话里运行 `/permission` 查看当前值。
3. 已记录预设且开始过首轮的会话不能再换预设。DSH `0.3.0-rc.1` 允许尚无预设记录的导入会话在 Web 续聊前选择预设；本插件不会因此重设已有轮次的权限。
4. resume、subagent、fork、side conversation 不会重新应用本插件的默认值，保留各自已有的权限。

## Config

| 字段 | 必填 | 值 | 说明 |
| --- | --- | --- | --- |
| `approvalPolicy` | 至少一个，可同时配置 | `ask` / `never` | 新会话的初始审批策略。`ask` 在没有可用 answerer 时仍然 fail closed。 |
| `permissionPreset` | 至少一个，可同时配置 | 权限表名字或 `auto` | 新会话的初始权限预设。名字必须能在当前进程解析；`auto` 需要 Auto review 集成已加载。 |

`custom` 是派生状态，不是可切换目标，会被拒绝。

### 权限选择器里看到的名字

权限选择器显示本地化标签，不是 machine name：

| config 值 | 中文 UI | English UI |
| --- | --- | --- |
| `read-only` | 仅可查看 | Read Only |
| `workspace-write` | 工作区内修改 | Workspace Write |
| `danger-full-access` | 完全权限 | Full access |
| `auto` | 自动审查（EXP） | Auto review (EXP) |
| 冲突组合 | 自定义 | Custom |

当前 profile 的权限表由部署配置决定；上面的名字是 shipped profile 的三项，另外 Auto review 在集成加载时出现。

### 优先级与结果

- 先应用 `permissionPreset`（它自带 sandbox 和 approval），再用 `approvalPolicy` 覆盖 approval。
- 两者一致：选择器保留命名预设。
- 两者不一致：选择器显示 **自定义 / Custom**。
- 只配 `approvalPolicy` 时：如果它的值与 Host 默认预设（通常是 `workspace-write` + `ask`）一致，选择器保留该命名预设；否则显示 Custom。例如 `approvalPolicy: ask` 保留 Workspace Write，`approvalPolicy: never` 显示 Custom。
- `permissionPreset: auto` + `approvalPolicy: never` 是既有特例：选择器仍显示 **Auto review**，但该会话的所有审批请求都按 `never` 处理（拒绝即终局），不只是 reviewer 拒绝。

## 行为

- 只作用于**新创建**的顶层会话：`agent/created` 来源为 `startup`、header 没有 `origin`、`inheritedEventCount` 为 0。
- `resume`、subagent、side conversation、fork/seeded 会话都跳过，保留它们自己的权限事实。
- 空白会话在首轮开始前切换到该预设时也会应用；策略在 `agentPresets.select` 返回前写入。
- 用户之后手动切换权限，以用户选择为准；从该预设切走不会自动回滚已写入的权限。
- 写入使用会话自己的持久事件（`permission/preset`、`sandbox/mode`、`approval/policy`），不改变 Host 默认。

### 空白切换为什么要延后一个微任务

Preset Registry 在 Session append 的派发过程中 emit `agent-preset/selected`。此时直接 `session.append()` 会被 Session 拒绝（"session append cannot reenter while another append is being published"）。本插件在监听器里调度一个 `queueMicrotask`，并在微任务中重新校验 agent、scope parent、空白状态后再写入。`agentPresets.select` 的调用方 continuation 排在微任务之后，所以策略在 select 返回前已经落盘。

## Auto review

`permissionPreset: auto` 需要安装并加载 Auto review 集成：

- bundle：`@deepseek-ai/dsh-experimental-auto-review`
- 权限选择器里显示为 **自动审查（EXP）/ Auto review (EXP)** 即表示集成已注册。

Auto review 是实验特性：

- 不使用沙箱；每次原生工具调用和 PTC 内层调用前，由与当前 agent 相同的模型审查。
- 可能误放行、误拒绝，并消耗额外 token。
- Preset 配置本身就是显式 opt-in；它会**绕过** Web 中选择 Auto 时的 current-session 风险弹窗。
- 集成被卸载时，集成自身会把现存 auto 会话迁移到 `danger-full-access`。

**时序与失败语义：**

- Auto review 通过 `permissionPresets.registerAuto()` 动态注册，注册时机可能晚于 preset 子行挂载。因此本插件**不在激活期**检查 `auto` 是否已注册，避免顺序误判；其它 preset 名字仍在激活期校验。
- 创建会话时如果 `auto` 尚不可用，会得到可操作错误：
  `dsh-preset-permissions: permissionPreset "auto" requires the Auto review integration; enable @deepseek-ai/dsh-experimental-auto-review or remove permissionPreset: auto`
  会话创建会失败并回滚。
- 空白切换时如果 `auto` 不可用，选择事件已经落盘，select 仍会成功返回；本插件只能记录 warning，会话保留原权限。切换后请务必在权限选择器里确认已经显示 Auto review；没有就说明集成未加载。

## 失败态

| 情况 | 发生时机 | 用户看到什么 / 怎么办 |
| --- | --- | --- |
| 空 config、`permissionPreset` 未知、`custom`、空白名字 | preset 激活期 | 该 Agent 预设显示**加载失败**并带错误；修正 preset bundle 后重新安装。 |
| `auto` 但集成未加载 | 会话创建期（激活期故意不校验） | preset 看起来正常，但新会话创建失败并带上面的 auto 错误；启用 Auto review 或移除 `auto`。 |
| `auto` 但空白切换时集成未加载 | 空白切换期 | select 成功，只有 warning；权限选择器不会显示 Auto review。 |
| 缺少 `permissionPresets` / `approval` / `agents` 服务 | 组件或 preset 激活期 | 组件显示**等待依赖 / Waiting for dependencies**；preset roster 给出缺服务诊断。 |
| 在 Host 启用 `preset-permissions` 组件 | 组件激活期 | 组件报错，提示必须挂在 agent preset 的 plugins 列表；不会改动任何权限。 |
| 在已记录预设且已开始首轮的会话切换预设 | select 期 | Host 拒绝；请新建会话。 |

注意：配置错误会让**整个 preset 不可用**，而不只是新会话失败；`auto` 的延迟校验是唯一例外。

## 开发

```sh
pnpm install
pnpm run check
```

`pnpm run check` 依次运行 typecheck、源码测试、build、以及**针对构建产物**的同一套测试。集成测试使用真实的 `@deepseek-ai/dsh-permission-presets`、`@deepseek-ai/dsh-user-approval`、`@deepseek-ai/dsh-session-store` 与纯内存 Session data，覆盖：

- 固定 preset、仅 approval、一致保留命名预设、冲突、scope 隔离；
- auto 在注册前激活、注册后应用、`auto + never`、未注册时创建失败；
- resume / subagent / side conversation / fork 跳过；
- 空白切换的微任务、切换离开时丢弃、已开始会话与 subagent 跳过；
- Host 挂载（含空 config）与配置校验。

`test/fixtures/preset-permissions-smoke/` 是一个临时 preset bundle：安装到 profile 后可在 Web GUI 选择两个 smoke preset（固定 preset 与 auto），验证会话权限与日志，验证完应移除。

## 限制

- 不支持把 Host 组件启用成全局策略；必须在 preset 的 scope 内挂载。
- 需要 composition 中同时存在 `permissionPresets`、`approval` 与 `agents` 服务；缺失时组件等待依赖。
- `auto` 需要 Auto review 集成；不是所有 profile 都加载它。
- 空白切换的写入失败只记录 warning，不会回滚已经完成的选择。
- 从该预设切走不会恢复之前的权限。
- 仓库已提交 `lib/`；修改源码后要重新运行 `pnpm run build` 再安装，否则运行的是旧产物。

## License

MIT © 2026 Allen You。见 [LICENSE](LICENSE)。
