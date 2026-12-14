# 配置与上下文

[English](configuration.md) · **简体中文** · [指南首页](README.zh-CN.md)

`agentCoreMemory` 是根级配置对象（或 `false`），默认关闭，与本地 `memory` 和模型供应商独立。字段、命名空间和 SDK 要求见[可选 AgentCore Memory](agentcore-memory.zh-CN.md)。上传默认关闭，用户可在 TUI 手动预览、发送，或输入 `/cloud-memory auto` 仅授权当前项目自动上传；独立 CLI 只读。`upload: "manual"` 要求启用 trajectory，只采集未来回合的有界原始工具文本，不按工具名、敏感词或路径过滤。每个配对操作不超过 8 KiB，新序列化 CreateEvent 请求体不超过 96 KiB，每个事件独占一个确定性的 Memory session 分片；这是字节预算而非 token 保证。历史请求体仍按 256 KiB 上限读取与发送，但需明确手动预览、发送，不再自动重试。内容可能含秘密，手动发送必须逐次预览，auto 则是项目级持续授权；两者都不是保密保证。已有不可变 outbox 不会重新生成。显式 `projectId` 必须小写且为 1–64 字符；偏好每个 runtime 只检索一次，后续重查本地撤销。


## 文件形式与优先级

`~/.darwin/config.json` 是唯一生效的配置。单模型可把字段直接放在根级；多模型则使用 `models`。数组形式必须且只能有一个条目设置 `"enable": true`。模型字段放在各条目中，会话字段仍放在根级。名称不区分大小写且不可重复。自定义条目会替换内置目录。

```json
{
  "models": [
    {
      "enable": true,
      "name": "claude-opus-5",
      "provider": "bedrock",
      "model": "global.anthropic.claude-opus-5",
      "maxTokens": 64000,
      "promptCache": true,
      "thinkingEffort": "high"
    },
    {
      "enable": false,
      "name": "gpt-5.6-sol",
      "provider": "openai",
      "model": "openai.gpt-5.6-sol",
      "region": "us-east-1",
      "bedrockMantle": true,
      "openaiApi": "responses",
      "maxTokens": 64000,
      "thinkingEffort": "high"
    }
  ],
  "permissionMode": "default",
  "summaryRatio": 0.8,
  "preserveRecentMessages": 10,
  "contextWarnRatio": 0.8,
  "trajectory": true,
  "memory": true
}
```

根级单模型配置只向 `/model` 暴露这一个模型。`/model` 会持久化数组中启用的条目；`/effort` 会把 `thinkingEffort` 写回该条目。

## 模型字段

| 字段 | 默认值 | 约定 |
|---|---|---|
| `models` | 配置文件不存在时使用内置目录 | 可选模型数组；必须且只能有一个 `enable: true` |
| `enable` | — | 仅数组形式可用 |
| `name` | 模型 ID | `/model` 使用的简短唯一名称 |
| `provider` | `bedrock` | `bedrock`、`anthropic` 或 `openai` |
| `model` | `global.anthropic.claude-opus-5` | 供应商对应的模型 ID |
| `region` | AWS 环境变量，其次 `us-west-2` | Bedrock/Mantle 区域 |
| `apiKeyEnv` | 供应商惯例 | 保存直连 API key 的环境变量名 |
| `baseUrl` | provider 的 base-URL 环境变量，其次客户端默认地址 | 直连 Anthropic 或 OpenAI 的 `http(s)` 端点；不可与 `bedrockMantle`、`bedrockRuntime` 同时使用 |
| `headersCommand` | — | 仅 OpenAI；有界认证头 helper，必须明确配置安全的 `baseUrl`；见[网关认证](getting-started.zh-CN.md#通过登录-helper-接入-openai-网关) |
| `bedrockMantle` | `false` | OpenAI provider 通过 AWS Mantle 端点调用（`openai.*` 目录 ID）；不可与 `apiKeyEnv`、`bedrockRuntime` 同时使用 |
| `bedrockRuntime` | `false` | OpenAI provider 通过 Bedrock runtime 端点的 `/openai/v1` 接口调用（`us.openai.*` / `global.openai.*` 推理配置）；不可与 `apiKeyEnv`、`bedrockMantle` 同时使用 |
| `openaiApi` | `chat` | `chat` 或 `responses` |
| `maxTokens` | `64000` | 最大输出 token 数 |
| `contextWindowLimit` | SDK 内置模型表，否则未知 | 整数 token 数；覆盖内置表，用于 `/context`、`/status` 和上下文压力提示 |
| `promptCache` | `true` | 仅 Claude 生效 |
| `promptCacheTtl` | `1h` | 每个 cache point 使用 `1h` 或 `5m`（供应商默认值）；Bedrock 与 Anthropic 均生效 |
| `thinkingEffort` | `high` | `low`、`medium`、`high`、`xhigh`、`max` |
| `classifierModel` | 各供应商的低成本模型 | `auto` 权限模式使用的分类模型 |
| `requestTimeoutMs` | `600000` | Bedrock 流式请求空闲超时；收到字节后重新计时 |

## 会话字段

| 字段 | 默认值 | 约定 |
|---|---|---|
| `permissionMode` | `default` | `default`、`auto`、`plan`、`yolo` |
| `summaryRatio` | `0.8` | 上下文溢出时被摘要的旧消息比例 |
| `preserveRecentMessages` | `10` | 摘要时原样保留的消息数 |
| `contextWarnRatio` | `0.8` | 回合结束后建议 `/compact` 的阈值；`0` 关闭提醒 |
| `streamIdleTimeoutSeconds` | `600` | 主代理模型流空闲秒数，有限数值 `0–2147483`（允许小数）；`0` 关闭。每个 SDK 模型流事件（包括思考）重新计时；详见[模型流空闲检测](#模型流空闲检测) |
| `contextOffload` | `true` | 把超大工具结果存到会话目录，上下文只留预览和引用；`false` 显式退出 |
| `maxResultTokens` | `5000` | 卸载阈值；默认或显式 `true` 时有效，与 `contextOffload: false` 冲突，且必须大于 `1000` |
| `trajectory` | `true` | 把每轮追加到轨迹 |
| `diagnostics` | `false` | 每会话 SDK/darwin 调试日志 |
| `memory` | 轨迹可用时开启 | 项目记忆；未设置时跟随 `trajectory: false` |
| `memoryHorizonDays` | `28` | 生成记忆的有效天数，整数 `0–365`；`0` 只关闭过期检查 |
| `agentCoreMemory` | 关闭 | 根级云身份与配置对象或 `false`；[ID、命名空间、偏好、上传和 SDK 要求](agentcore-memory.zh-CN.md) |
| `projectOverrides` | — | 以规范化工作目录 SHA256 为键的严格映射；仅支持已注册的 `agentCoreMemory.upload`、`autoDailyEvents`、`autoDailyBytes` 和命令生成的 `authorization`；见下文 |
| `maxConcurrentSubagents` | `8` | 同时运行的子代理派发上限（`subagent` 调用加 `workflow` 节点）；正整数；超出的调用会在创建任何模型或子代理之前被拒绝 |
| `terminalBell` | `false` | 在权限提示和回合结束时响一次终端铃（仅交互式 TUI） |
| `terminalNotify` | `false` | 在同样两个时刻请终端弹出一条桌面通知——一条 OSC 9 序列（`ESC ] 9 ; darwin · <项目目录名> · waiting for approval\|turn complete ESC \`）直接写到 stdout，仅在 stdout 是 TTY 时写入（仅交互式 TUI；`-p` 和子代理从不写）。是否显示由终端决定：iTerm2（需开启 Settings → Profiles → Terminal → "Notification Center Alerts" → Filter Alerts → "Send escape sequence-generated alerts"）、kitty、Ghostty、WezTerm 和 foot 会弹出通知，其他终端会静默吞掉该序列。在 tmux 内，序列会包在 tmux 的 passthrough DCS 中，需要在 `~/.tmux.conf` 里设置 `set -g allow-passthrough on`。SSH 下同样有效——通知出现在运行终端的那台机器上。`false` 完全不写 |
| `terminalTitle` | `true` | 把终端窗口/标签页标题设为 `darwin · <项目目录名> · <状态>`（状态为 `idle`/`working`/`waiting for approval`，有提示词排队时再加 ` · N queued`），仅在标题变化且 stdout 是 TTY 时写入；退出时恢复为项目目录名（仅交互式 TUI）；`false` 完全不写 |
| `sessionRecap` | `true` | 独立的离开／返回自动回顾：三轮已完成用户问答、真实失焦、结束后满三分钟，才用当前模型请求一次，返回时显示；`false` 不创建自动请求／计时器／焦点跟踪，手动 `/recap` 仍可用；辅助用量单独报告 |
| `promptSuggestions` | `true` | 符合条件的交互用户回合后，使用当前模型进行一次有界的下一轮输入预测；普通右方向键仅把完整可见的建议填入草稿；`false` 不创建建议请求或计时器；辅助开销单独报告 |
| `backgroundTaskWake` | `true` | `bash start` 后台任务结束时，把一条 `<task-notification>` 提示排入队列，作为独立回合唤醒代理（仅交互式 TUI）；`false` 只保留转录通知 |
| `updateCheck` | `true` | 交互式 TUI 启动时向 npm 查询是否发布了更新的 `strands-darwin`（每 24 小时最多一次，结果缓存在 `~/.darwin/update-check.json`，超时 1.5 秒，失败时不提示）；有新版本时显示一条 info 提示和 `npm install -g strands-darwin@latest`，不会自动安装。`-p`、CLI 只读命令和开发检出目录从不检查。设为 `false` 或在环境中设置 `DARWIN_NO_UPDATE_CHECK=1` 时不发出任何请求 |
| `trustPeers` | `false` | 本地权限拒绝后不再暂停 `peer_send`。Peer 请求的 shell 操作始终走普通的模式/规则/分类器/确认流程，不受此设置影响。Peer 的记忆保存、策略/config/AGENTS/`.darwin`/`.agents` 写入、协作凭证以及 plan 发送者的只读限制仍受保护。仅适用于只有你自己拥有的机器，见[权限](permissions.zh-CN.md#本地协作不转交权限) |
| `shellEnv` | — | `{ "passthrough": [...] }`：允许模型启动的 shell 继承的变量名（`NPM_TOKEN`）或带一个结尾 `*` 的前缀（`STRIPE_*`，大小写敏感），即使名字形似凭据——见 [Shell 环境变量](#shell-环境变量)。其他子键、非字符串条目、或 `*` 不在末尾都会导致启动失败，错误信息会指出 `shellEnv`。过滤本身没有关闭开关 |
| `systemPrompt` | 内置值 | 替换基础 prompt，并优先于项目文件 |
| `maxInstructionsBytes` | `65536`（64 KiB） | 预加载 `AGENTS.md` 或回退 `CLAUDE.md` 的字节上限，必须是正的安全整数；放在根级，不放进模型条目；拒绝 `0`、小数及非数字 |
| `hooks` | — | 旧版内嵌后备配置；建议使用分层 `hooks/*.json` |

`memory: true` 与 `trajectory: false` 不能同时使用。权限放行与拒绝规则不属于该配置，它们按项目存于 `~/.darwin/projects/<project-key>/permission-rules.json`。在配置文件中写入 `permissionRules` 会导致启动失败。

上面两张表就是全部字段。其他任何键——无论在顶层还是 `models` 条目内，包括 `$schema` 或注释风格的键——都是未知字段，会导致启动失败，而不会被静默忽略：错误信息会指出文件、每个未知字段及其位置，并在拼写接近时给出最近的已知字段（`"thinkingEfort" at the top level (did you mean "thinkingEffort"?)`）。请修正拼写或删除该字段。`darwin doctor` 会在不启动会话的情况下以 `!` 行报告同样的问题（并以退出码 1 结束），因此改完配置可以先检查再启动。

## 会话回顾

`sessionRecap` 是根层／会话布尔配置，默认 `true`，与 `promptSuggestions` 独立。在 `~/.darwin/config.json` 根层（不是模型条目内）设置 `"sessionRecap": false` 可关闭自动回顾，手动 `/recap` 仍可用。darwin 不会替你修改配置。只有实际焦点事件才能证明离开／返回；不支持焦点的终端仍可手动请求。两条路径都是有界的额外当前模型调用，辅助开销单独报告。详见[证据、取消及上限](using-darwin.zh-CN.md#离开后的会话回顾)。

## 输入建议

`promptSuggestions` 是根层／会话布尔配置，默认 `true`，与后台任务唤醒等辅助功能互不依赖。在 `~/.darwin/config.json` 设置 `"promptSuggestions": false` 即可关闭自动生成下一轮输入建议；不要放进 `models` 条目。darwin 不会替你修改该设置。开启后，符合条件的交互式用户回合可额外调用一次当前模型和供应商，请求有界。辅助计数单独报告，未知用量与费用不能当作零。关闭、无头和子代理路径不自动创建建议请求或计时器。详见[交互、取消与暂停规则](using-darwin.zh-CN.md#下一轮输入建议)。

## 模型流空闲检测

`streamIdleTimeoutSeconds` 是根级会话设置，切换模型后仍然生效，默认 `600`；`0` 关闭此检测，但不关闭供应商传输层超时。它只计算**主代理模型流**等待下一项的时间，包括首个事件和流结束。每个 SDK 流事件（包括思考）都会重新计时；持续有事件的长流没有总时长上限。hook、界面消费、token 计数、权限提示、工具、后台完成等待、限流退避、子代理和 `/compact` 不在计时范围内。它不同于 Bedrock 按字节计时的 `requestTimeoutMs`，适用的超时中先到期者终止请求。

模型流无响应时先中止并等待读取清理，再以 `StreamIdleError: stream idle for Ns` 结束回合，不自动重试或续接。清理期间用户取消优先，仍按取消处理。TUI 沿用普通回合失败提示；text、JSON、JSONL 无头模式各在 stderr 输出一行 `stream: stream idle for Ns`，保留原有失败输出和退出码 1。再次发送提示前请检查已完成的部分工作。受支持的传输实现会响应中止；自定义模型若忽略取消，Darwin 会等待其当前读取结束，不会留下仍在运行的迭代器。

## 项目覆盖设置

优先级为 **默认值 < 全局配置 < 当前项目覆盖**，单模型和 `models` 数组格式一致。本地覆盖键始终是 Darwin 规范化 `projectKey(root)` 的小写 SHA256。符号链接别名共享键，不同工作目录（包括 git worktree）互不授权。`agentCoreMemory.projectId` 只选择云命名空间和共享配额账本，不决定授权。`/cloud-memory`、`/status` 和 doctor 分别显示 `local key` 与 `cloud namespace`。覆盖层不能修改自己的匹配 ID、区域、资源、actor、策略、模型供应商或权限。旧小写云 ID 形式的映射键仅保留读取兼容，不作为授权匹配键。未知字段、递归覆盖、原型键和错误类型均拒绝；最多 1024 个项目，配置文件最多 1 MiB。

可先在文件中设置预算，不启用 auto：

```json
{ "projectOverrides": { "<local-key-sha256>": { "agentCoreMemory": {
  "autoDailyEvents": 500, "autoDailyBytes": 104857600
} } } }
```

限制均为正整数：events 最大 100000，bytes 最大 107374182400。根级限制作为默认值，项目设置优先。用户输入 `/cloud-memory auto` 后，命令保存模式及严格的 `authorization: {version: 2, epoch, at, scope, project}`：UUID epoch、ISO 时间、原有云范围哈希（区域、资源、actor、云命名空间及两项策略），以及 `project` 中的本地覆盖键。版本 1 证明及旧云 ID 键条目可读取但不生效，必须由用户重新确认，不迁移也不追溯授权；手动 v1/v2 请求体字节、范围哈希和预览证明均不改变。仅在根级写 `upload: "auto"` 不会授权任何项目；绑定缺失或改变时退回 manual 并提示重新确认。`/cloud-memory manual` 立即持久化、取消尚未发送的自动任务，不重建会话。配置写入采用私有跨进程锁、重新读取后合并及同步原子发布，保留其他项目和无关字段；崩溃遗留锁需要人工检查所有者，不自动抢锁。

auto 策略是持续授权，不是完成保证：每个候选还须通过持久化结算、驱动自然完成和有界语义完整性检查。`/clear`/`/rewind` 通过后台委派检查后，在第一次 await 前同步停止旧控制器自动工作，并持久化按来源会话保存的停止标记；即使检查点过期或构造失败，该会话仍须手动处理（对话和工具可用，cloud status 有提示）。这不撤销项目授权，未来后继会话的新回合仍继承它。HTTP 403 后重新授权会重置绑定旧 epoch 的停止锁存，但不清除较早的 held 条目；先明确 discard 该条目，后续同会话自动工作才可继续排空。每日预算不会提高 4096 个请求体/512 个 pending 的上限。满额拒绝的新发布仍可触发有限的已授权到期清理/发送，但被省略的候选不重试、不回填；仅超过七天的自动接受请求体可到期清理，手动请求体不删除。不新增配置字段或常驻任务。详见[自动上传约定](agentcore-memory.zh-CN.md#项目自动上传)。

## System prompt 组成

每次请求都按固定顺序组装，末尾再放最终 cache point：

```text
<base prompt>                                  内置值或你的替换内容
<project-instructions source="AGENTS.md">…    仓库规则（source 标明实际文件：AGENTS.md，不存在时为 CLAUDE.md）
<available_skills>…                            官方 AgentSkills 目录
<working-context>…                             当前运行事实
<cache point>
```

只有基础 prompt 可以替换。`AGENTS.md`、skills 和工作上下文仍会追加。项目记忆由父 agent 按需调用 `memory_recall` 检索，不再把完整归档常驻注入 prompt。
内置基础 prompt 会说明始终可用的 `fileEditor` 和 `bash` 工具，并固定其他功能依赖的行为规则：编辑前先读文件、控制改动范围、运行合适的检查验证结果，以及不得绕过权限拒绝。替换基础 prompt 会把这些文字全部替掉，需要保留的规则应自行写入新版本。

基础 prompt 的优先顺序如下：

1. `~/.darwin/config.json` 中的 `systemPrompt`。
2. `.darwin/system-prompt.md`。
3. 内置基础 prompt。

配置里的空白 `systemPrompt` 会导致启动错误。项目文件为空或无法读取时，darwin 会退回内置 prompt，并在标题区说明原因。

## `AGENTS.md`（或 `CLAUDE.md`）

darwin 只读取启动目录中自己的指令文件，不会向父目录查找，也不会合并多份文件。先读 `AGENTS.md`；只有在 `AGENTS.md` 完全不存在时，才改读 `CLAUDE.md`。`AGENTS.md` 存在但无法读取时会如实报告，绝不会退回到 `CLAUDE.md`；两份文件都存在时，`CLAUDE.md` 根本不会被打开。标题区那一行、`darwin doctor` 以及片段的 `source="…"` 属性都会标明实际加载的文件。Claude Code 的 `@path` 导入行不会被展开——它们保持为字面文本，`CLAUDE.md` 片段也会向模型说明这一点。文件不存在、为空或只有空白时直接忽略；读取失败会显示在标题区。超过 `maxInstructionsBytes`（默认 64 KiB）的内容会在上限前最后一个完整行处截断，并同时向用户和模型标明；两份文件遵循同样的规则。在 `~/.darwin/config.json` 根级添加 `"maxInstructionsBytes": 131072` 可提高到 128 KiB；省略时使用 65536 字节。它不是 token 上限，也没有无限制模式；实际加载的内容越长，占用的上下文越多。启动时的值在 `/model` 和 `/clear` 后保留；修改后须重新启动并开启新会话。恢复会话或 `/rewind` 仍沿用快照保存的系统提示词，此设置不改写已保存的提示词。`/init`、标题区和 `darwin doctor` 使用配置的预加载上限。`/init` 用于创建或改进它：一条普通 prompt 请模型检查仓库，并通过普通文件编辑器写入 `AGENTS.md`（已加载的 `CLAUDE.md` 会被迁入新的 `AGENTS.md`，自身保持不动），因此这次写入和其他编辑一样经过权限审批。

## 工作上下文

`<working-context>` 包含工作目录、操作系统与内核、shell、Node 版本、当前 UTC 日期/时区，以及当前目录第一层内容。目录排在前面，符号链接标记为 `@`。列表最多 200 项，其余数量会写明。目录无法列出不会阻止启动，但会显示原因。
如果有[形似凭据的变量被扣下](#shell-环境变量)，该块还会多出一行：写明数量和最多三个变量名（绝不包含值），说明这些变量在模型的 `bash` 中不存在，并说明只有你能通过 `shellEnv.passthrough` 恢复其中某个变量。

每次新建或恢复运行都会重新生成该块。恢复会话时，只有工作上下文刷新；基础 prompt、`AGENTS.md` 和 skill 目录仍沿用会话创建时捕获的版本。该块明确说明自己只是快照，并要求模型重新检查可能变化的事实。

## Shell 环境变量

由*模型*启动的 shell——持久的 `bash` 工具 shell 和 `bash start` 后台任务，父代理和每个子代理都一样——永远不会继承形似凭据的环境变量：名字中含有 `KEY`、`SECRET`、`TOKEN`、`PASSWORD` 或 `CREDENTIAL`（不区分大小写：`ANTHROPIC_API_KEY`、`AWS_SECRET_ACCESS_KEY`、`NPM_TOKEN`、`DB_PASSWORD`、`GOOGLE_APPLICATION_CREDENTIALS`、`my_api_key`）的变量在 shell 启动前就被扣下，因此 `echo $ANTHROPIC_API_KEY` 只会输出空行，而不会把 darwin 自己的密钥写进工具结果、轨迹和 `/export`。`PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`TERM`、`LANG`、`LC_*`、`TMPDIR`、`TZ` 以及 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY`（大小写两种写法）始终保留；git 的 `GIT_CONFIG_KEY_<n>`（`GIT_CONFIG_KEY_0`、`GIT_CONFIG_KEY_12`……）同样始终保留：它承载的是配置项的*名字*，与之配对的 `GIT_CONFIG_VALUE_<n>` 和 `GIT_CONFIG_COUNT` 本来就不会被扣下，因此 IDE 或 CI 注入了 `GIT_CONFIG_COUNT` 时，`git` 照常可用，不会再报 `fatal: unable to parse command-line config`；其余变量（`DATABASE_URL`、`NODE_ENV`……）原样传递。判定在每个会话开始时依据 darwin 自身的环境做一次，没有关闭开关。若确实需要让任务看到某个被模式命中的变量，把它列入 `shellEnv.passthrough`——精确名字，或带一个结尾 `*` 的 `PREFIX_*` 模式，大小写敏感（`STRIPE_*` 会恢复 `STRIPE_SECRET_KEY`，但不会恢复 `stripe_key`）。有变量被扣下时，TUI 启动时打印一行 `shell env: N credential-shaped variables withheld from model shells (…) — see /status`，`/status` 新增一行 `shell env`（只列名字，绝不显示值）；文本模式的 `-p` 运行在 stderr 上按同样规则打印一行 `shell-env:`。你自己的 `!` 命令、hook 和 MCP 服务器不受影响——它们按你的环境和配置运行。后台任务是登录 shell，所以你自己的 `~/.profile` 仍会导出它本来导出的内容。

## Prompt 缓存

Claude 默认启用缓存。darwin 会给稳定的工具 schema、system prompt 和会话前缀设置 cache point，使后续回合可按缓存读取计费。覆盖范围如下：

| 部分 | Bedrock Claude | Anthropic API | OpenAI |
|---|---|---|---|
| 工具 schema | 缓存 | 缓存 | — |
| system prompt | 缓存 | 缓存 | — |
| 会话 | 缓存 | 缓存 | — |

设置 `promptCache: false` 可关闭。cache point 默认保留 `1h`：编码会话两轮之间常常停顿超过五分钟，`5m` 缓存每遇到这样的间隔就要重写整个前缀；短而密集的会话可设 `promptCacheTtl: "5m"` 回到供应商默认值，写入成本更低。非 Claude 模型会明确显示不支持。摘要会重写历史，修改 `AGENTS.md`、system prompt 或工具集合也会造成缓存未命中。darwin 把 AgentSkills 目录放在工作上下文和最终 cache point 之前，避免新建/恢复请求重复注入。

当缓存已热却出现未命中时，`/usage` 与 `/status` 会用 darwin 已掌握的事实注明可能原因——`model switched`、`effort changed`、`compacted`、`idle past cache TTL (5m|1h)`（TTL 即此键）、`first request of a resumed session`，否则 `unknown`——`/model`/`/effort` 在缓存尚热时切换前会先打印一条通知。仅作提示；详见参考手册的报告约定。

## 思考强度

Claude 4.6+ 使用 adaptive thinking：

| 级别 | 含义 |
|---|---|
| `low` | 尽量少思考，简单任务可能跳过 |
| `medium` | 中等强度，极简单任务可能跳过 |
| `high` | 总是思考；默认值 |
| `xhigh` | 更深的思考；Opus 和 Sonnet 5.5 支持 |
| `max` | 不限制深度 |

Bedrock 和 Anthropic API 下的 Sonnet 5.5 均会被识别，并原样接受全部五档强度。不受支持的级别会降级，而不会让每次请求都失败。例如 Sonnet 4.6 的 `xhigh` 会降为 `high`。较旧 Claude 模型会显示不支持 adaptive thinking。OpenAI 原样接收请求的级别，包括 `xhigh` 和 `max`：Chat Completions 使用 `reasoning_effort`，Responses 使用 `reasoning.effort`。支持范围取决于模型；模型可能拒绝不支持的级别或推理字段本身。降级一定会被报告，不会静默发生：交互模式头部和 `/status` 会显示，`darwin doctor` 会注明，无头运行则在 stderr 写一行 `thinking:`（text），或在 `run.started` 上携带 `thinking.requested`/`effective`/`problem` 并附一条 `thinking` warning（json/stream-json）。

使用 OpenAI Responses API（`openaiApi: "responses"`）时，模型的推理会留在对话历史里，并在后续轮次以无状态方式回传给**同一个模型**：GPT 的不透明 `encrypted_content` 原样回传，Kimi K3 的明文推理以 `reasoning_text` 回传。推理永远不会发给别的模型。执行 `/model` 之后，其他模型留下的推理会被丢弃（每丢弃一个块出现一条 `sdk warn` 提示）；Converse、Anthropic 和 Chat Completions 也不会收到 Responses 产生的推理。Kimi K3 推荐走 Bedrock runtime 端点的 Responses 接口，而不是 `bedrock`（Converse）provider：它的模型卡建议使用 OpenAI 兼容接口，而且走 Responses 时 darwin 能显示并回传它的推理：

```json
{ "name": "kimi-k3", "provider": "openai", "model": "global.moonshotai.kimi-k3", "bedrockRuntime": true, "openaiApi": "responses", "maxTokens": 64000, "thinkingEffort": "high" }
```

走 Converse 时，Kimi 的推理没有签名。之后若用 `/model` 切到 Claude，darwin 会先丢弃这些推理，否则 Claude 会拒绝请求；Claude 自己带签名的推理照常发送。

```text
/effort
/effort max
/model
/model claude-opus-5
```

两种切换都从下一次模型调用生效，并保留当前会话。
