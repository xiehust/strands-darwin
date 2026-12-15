# Darwin 单候选进化实验

[设计研究](../../docs/research/research_2026-12-14.md) · [只读 Harbor 对照器](../README.md) · [Harbor Instances 部署说明](https://github.com/xiehust/harbor/tree/853b93d444e8d06aacbfd6d488f13abe743bc880/examples/agentcore/instances)

控制器固定任务、模型配置和判分条件，每轮从当前亲本的开发记录中选择一项修改，独立运行两个版本，最后写入晋级、拒绝或暂缓结论。只有晋级才会改变下一轮实际加载的组件。实验目录单独保存历史，产品分支、已安装的 Darwin 和用户会话不随实验更新。

## 先在本地跑三轮

在可信 Linux 或 macOS 源码检出中使用 Python 3.11+、Node 22+、Git 和项目已安装依赖。下例不需要模型、Docker、Harbor、AWS 或网络。所有脚本从仓库根目录执行，实验目录必须新建在可信、私有、持久的本地文件系统中，避免放进 Git、任务目录或容器挂载点。

```bash
experiment="$(mktemp -d)/retry"
python3 bench/rsi/evolve.py init "$experiment"
python3 bench/rsi/evolve.py aa "$experiment"
python3 bench/rsi/evolve.py round "$experiment" --rounds 3
python3 bench/rsi/evolve.py status "$experiment"
python3 bench/rsi/evolve.py report "$experiment"
python3 bench/rsi/evolve.py export "$experiment" > "$experiment/accepted.patch"
git apply --check "$experiment/accepted.patch"
```

`init` 固定已提交 HEAD，不带入工作区未提交的内容。默认实验直接把两次错误送入该版本的真实 `RepeatedFailureGuard`，在隔离目录中以新 Node 进程加载候选，外部比较第二次干预是否正确。控制器按开发失败选择尚未尝试的规则。这里只检查一个干预机制，无模型调用，也不代表真实编程任务得分。

| 轮次 | 观测 | 预期决策 |
|---|---|---|
| A/A | 相同版本跑两次，确认没有方向性漂移 | calibrated |
| 1 | 请求 ID 变化导致同类失败未被识别 | promote |
| 2 | 继承请求 ID 规则，再处理毫秒时长变化 | promote |
| 3 | 合并 target 能改善验证题，却会把不同目标的错误误认为重复 | reject，继续保留第二代 |

固定校准集的验证分依次为 1/4、2/4、3/4。第三个候选虽为 4/4，却损失一个保护用例。这个小实验故意保留一个错误方向，便于发现“始终选择最新改动”的实现错误。离线固定任务只验证协议，不做显著性推断。

## 状态与故障恢复

- `plan.json` 固定控制器摘要、Darwin 提交、组件和任务清单。`state.json` 原子替换，含当前谱系、每轮假设、配对结果、组件内容摘要和决策。每个操作使用独立 UUID 目录。控制器以文件锁串行操作，同一实验禁止多个写入者。输入目录必须可信，摘要用于发现漂移，不能防御可改写控制器或本地账本的攻击者。
- `status` 查看当代、历次决策和中断状态。`export` 输出从起始提交到当前实验版本的累计 diff。每轮的 `candidate.patch` 也是相对起始提交的完整候选，不能依次叠加。正式合入前由维护者审查，并按产品门重新测试。
- `rollback DIR` 将实验指针退回上一代，保留历史和已用预算。不会执行 git reset。`report DIR` 固定对比最初版本与当前亲本，首次访问即封存该实验的搜索和报告权限，即便失败也不能重选最佳轮次。需要继续探索时用新的独立报告题建立新实验。
- 异常、身份不符、证据不完整都阻止晋级。进程被中断时检查 `pending` 对应的任务、日志和云资源，确认已停止并回收后执行 `abandon DIR`。已开始的挑战计入预算。控制器不自动重发付费任务。私有原始日志可能包含任务、答案和敏感信息，请限制访问，不要直接提交或上传。

## 可选的真实 Harbor 运行

当前仓库的旧 Harbor gitlink 保持不变。另取支持 Instances 的固定版本，使用其 Python 虚拟环境。下面只安装工具并做本地预检，不分配云资源。

```bash
lab="$(mktemp -d)"
git clone https://github.com/xiehust/harbor.git "$lab/harbor"
git -C "$lab/harbor" checkout 853b93d444e8d06aacbfd6d488f13abe743bc880
(cd "$lab/harbor" && uv sync --frozen --extra agentcore --no-dev)
python3 bench/rsi/calibration.py "$lab/tasks" "$lab/harbor" --backend docker
python3 bench/rsi/evolve.py init "$lab/run" --config "$lab/tasks/config.json"
python3 bench/rsi/evolve.py preflight "$lab/run"
```

使用 AgentCore 时，在生成任务时指定 `--backend agentcore`，按上述固定版本的 Instances 指南预先部署同版本的专用 worker。把现有 Runtime ARN 设置为 `HARBOR_AGENTCORE_RUNTIME_ARN`，在 **init 前**就设置并保持不变。无 ARN 也可预检，结果会写 `runtimePinned: false`，付费运行前须用有效 ARN 新建实验。预检会通过 Harbor 工厂构造插件、解析全部任务和网络策略，不校验实际云权限、运行时可用性或模型访问。

**隔离边界**　Harbor 在控制端运行，每个任务与独立 verifier 都有自己的环境。使用通用 `-e agentcore` 后端，外层为 PRIVILEGED Instances。只接受经审查的镜像、Dockerfile、Compose 和任务清单。不要放行 host 网络、宿主设备和 Docker socket。构建与安装需要访问依赖源。执行阶段只允许模型域名，验证阶段禁网。使用独立 VPC、最小角色和有预算限制的模型凭证，关闭敏感 payload 日志。控制器不部署 stack，也不转发自身的 AWS 角色凭证给 Darwin。插件通过专用变量 `RSI_MODEL_TOKEN` 向任务传递 Bedrock bearer token，令牌必须匹配模型区域和运行期限。模型工具在任务容器内使用 yolo，仍需把容器内任何凭证视为对任务可见。

**任务与预算**　`calibration.py` 生成 6 道开发题和验证、保护、报告各 1 题，覆盖大文件正常生成、保护人工内容、普通小文件。内容公开且相互关联，仅用于冒烟。校准集无法通过真实晋级门，预检会明确写 `promotionPossible: false`。可先运行标准解和空操作检查评分器，不调用模型。

```bash
(cd "$lab/harbor" && .venv/bin/harbor run -e docker -p "$lab/tasks/generated-catalog" -a oracle --jobs-dir "$lab/control" --job-name positive)
(cd "$lab/harbor" && .venv/bin/harbor run -e docker -p "$lab/tasks/generated-catalog" -a nop --jobs-dir "$lab/control" --job-name negative)
```

真实实验先编写独立配置，再 init。以生成的 config.json 为模板，路径相对配置文件，替换 `paths.dev/valid/guard/report` 为按仓库和任务族隔离的 Harbor 任务目录列表。要求单步、独立验证、二元奖励。预检拒绝重复任务名或 checksum，近似重复和数据污染仍需人工审查。固定跨区 Bedrock Claude profile、区域、effort、单次调用 token 上限、父调用上限和尝试数。每轮消耗一组新验证题，按索引对 `maxRounds` 取模分组，要求等长。保护集检查已有能力，独立报告集只用于最终比较。更换模型、任务或控制器应新建实验。

下列命令**会调用付费模型**，AgentCore 后端还会分配 Instances。把 `RSI_MODEL_TOKEN` 从受控凭证源注入进程环境。按预检的试验次数设置外部限额，先核对任务再运行。

```bash
python3 bench/rsi/evolve.py aa "$lab/run" --live
# 可选的历史消融，仅开发集，在第一次挑战前最多一次
python3 bench/rsi/evolve.py ablate "$lab/run" --live
python3 bench/rsi/evolve.py round "$lab/run" --live
python3 bench/rsi/evolve.py report "$lab/run" --live
```

示例配置的 A/A 和消融各 24 个 trial，单轮最多 14 个 trial 和一次提案调用，最终比较 4 个 trial。每个 trial 还需独立 verifier。Harbor 默认删除会话，若中断需按固定版本指南核对每个 trial 的 `agentcore-*.json` 并删除未回收的 capacity provider session。只 stop 会保留计费卷。运行时、镜像、日志与 stack 由部署者单独管理。

## 真实 SWE 开发题与基础提示消融

**仅用于诊断。** [swe.py](swe.py) 固定六个不同仓库的修复提交。只向执行环境提供父提交的包、测试和许可证。`sources.json` 记录父提交和修复提交，`solution/` 保存上游修复，独立断网的验证环境只接收包目录作为判分输入，在非特权子进程中跑[行为检查](swe_checks.py)。这些检查不要求复刻上游补丁，也不代表跑过上游全套测试；不能抵御蓄意伪造测试输出。题目公开，可能有训练污染，不得用作独立报告集。

沿用上文的 `$lab/harbor`。首次加 `--fetch` 从 GitHub 按 SHA 拉取缺失的仓库；之后可从可信缓存离线生成到新目录。运行前审查来源、任务和镜像。以下命令不调用模型：

```bash
python3 -B bench/rsi/swe.py "$lab/swe" "$lab/harbor" "$lab/upstreams" --fetch
(cd "$lab/harbor" && .venv/bin/harbor run -e docker -p "$lab/swe" -a oracle -r 0 -n 2 --jobs-dir "$lab/control" --job-name swe-positive)
(cd "$lab/harbor" && .venv/bin/harbor run -e docker -p "$lab/swe" -a nop -r 0 -n 2 --jobs-dir "$lab/control" --job-name swe-negative)
python3 bench/rsi/evolve.py init "$lab/pilot" --config "$lab/swe/config.json"
python3 bench/rsi/evolve.py preflight "$lab/pilot"
```

2026-12-15 本地 Docker 验收：以 Harbor `853b93d` 逐题核对下表的 12 份回执，全部使用 separate verifier，校验和与 AgentCore 预检清单一致，零运行异常。两份不同深度的 Git 缓存生成了逐字节相同的任务。此处没有 Sonnet 得分。

| 任务 | 上游修复 | 验证重点 | oracle / nop |
|---|---|---|---|
| dotenv-roundtrip | [python-dotenv](https://github.com/theskumar/python-dotenv/commit/f7b18d9c72d1abcc2ad4023424b84f5bee30d266) | 跨文件读写、转义及后续绑定 | 1 / 0 |
| click-collisions | [Click](https://github.com/pallets/click/commit/7e2545f4d99bf0233020e6e1c04d2f4e2f46b259) | 自定义归一化、布尔选项与别名兼容 | 1 / 0 |
| markdown-backticks | [Python-Markdown](https://github.com/Python-Markdown/markdown/commit/11a4dd55951362e6a359827805853e6920fc0b80) | 不配对定界符、段落隔离、长输入 | 1 / 0 |
| packaging-specifiers | [packaging](https://github.com/pypa/packaging/commit/5a7d3386d2777180a381eb947f21293124ce8df5) | 版本约束、标记及非法语法 | 1 / 0 |
| numeric-range | [more-itertools](https://github.com/more-itertools/more-itertools/commit/c629214760c78c0a2235e896d335cccfb3a64466) | 超大范围、等价性及哈希 | 1 / 0 |
| cron-lists | [validators](https://github.com/kvesteri/validators/commit/b3cf3e8745a134e4e723d88edcefe7a587229206) | 步长组合与字段边界 | 1 / 0 |

`maxRounds: 0` 必须只配置 `paths.dev`。这会禁用提案、晋级和报告。B0 是当前完整版本；[四个独立变体](components.py) 分别压缩并行读取说明（B1）、删除重复开场（B2）、压缩工具概述（B3）、精简回复风格（B4）。每次只对照 B0，不叠加，不改 SRF-040、权限、验证要求或提示组装顺序。控制器检查实际构建的 `system-prompt.js` 摘要，不代表直接观测到了模型请求中的提示。不要在任务里覆盖默认提示。

**付费阶段分批授权。** 新生成的 SWE 配置默认 `us-east-1` / `global.anthropic.claude-opus-5-5`，两侧均为 `medium`、`promptCache: true`。旧配置未指定该字段时仍关闭缓存。缓存是否命中看 `cacheRead`，不能由开关推断。每次最多 4096 输出 token、每题最多 32 次父调用。先确认预算、专用令牌和 Runtime；若预检 `runtimePinned: false`，配置 ARN 后重新 init 到新目录。先执行 `python3 bench/rsi/evolve.py aa "$lab/pilot" --live`，共 24 个 trial。A/A 两侧合并通过率不在 40%–85% 内则 HOLD，先换题。区间只用于筛查难度，不能证明可区分版本。通过后按需执行 `python3 bench/rsi/evolve.py ablate "$lab/pilot" --layer B1 --live`，每层最多启动一次，各 24 个 trial。包括 A/A 最多 120 个 trial，每个另有验证会话。中断或证据不全不自动重跑。

比较时看任务级双向翻转、通过数和两侧全部用量。`deltaByCallCount` 按调用次数相同或不同汇总候选减基线的差额，不能把子组差额解释成固定提示成本。`reached` 仍是编辑器使用记录，不是提示遵循率。每成功任务成本应包含失败试验的费用，零通过时不报告比值。若需要组合实验或产品修改，另选未用于筛题的独立任务确认。

## 判分与扩展

- 真实路径在当前亲本上运行开发任务，通过 Darwin 的模型工厂进行一次无工具提案。输入仅含审核过的选项、历史选择、开发集成败和文件编辑工具的有限操作序列及计数。模型可以放弃。输出只接受目录中一个未试过的提示片段，替换实验附加提示，原有 SDK 描述与安全限制保留。消融仅临时移除 SRF-040 说明，不可晋级。
- `pack.py` 从固定 Git 提交提取构建输入，不发送 Git 历史、评测器和未提交工作。每项制品有独立 bundle，容器安装后检查实际 Git SHA 与编译后模块 SHA-256。验证每个 trial 的模型、有效 effort、版本、配额、任务身份和完整 stream-json。两臂使用同一 project deny 规则禁止 subagent/workflow，遇到实际委派则拒绝比较，避免父级调用上限被绕过。记录总量时不把 usage 与 totalUsage 相加。缓存计数缺失记 null。模型重试、托管模型漂移、外部计费和基础设施费用仍需独立核定。
- 每个重复独立建 job，交替交换两侧顺序，用 [compare.mjs](../compare.mjs) 复核。保留双向翻转、每题重复结果、调用量和文件编辑失败数。fileEditor 实际被调用只证明走到工具路径，不能证明模型遵循了某句提示。
- 真实晋级要求保护题全通过、无验证题净退化、收益超过 A/A 观察到的绝对漂移、至少一个转胜样本调用了该组件，并通过任务级单侧配对符号检验，门槛为 `0.05 / maxRounds`。例如两轮计划每轮至少需 6 个独立净胜任务且无净负。同题重复不增加有效任务数。该门用于实验选择，不能替代独立报告或证明因果。
- `components.py` 给组件分配稳定 ID、渲染版本、变体和内容摘要。候选清单目前限制为单组件，谱系和拒绝原因保存在外部。未来方案 B 可以按组件索引实验记录，再对组合重新评测。当前没有组合晋级、自动发布或任意源码修改能力。

免费检查为 `pnpm tsx spike/verify-rsi.ts`、`pnpm typecheck`、`pnpm test`。快速套件不安装 Harbor，也不启动 Docker。

## 2026-12-14 首次验收记录

源码基线 `b44eafc`，外部 Harbor `853b93d`。离线控制器经独立进程完成 A/A、两次晋级、一次保护集拒绝、无更多候选、报告封存、累计补丁检查和两次回滚。独立报告的 4 个固定干预用例有两个从失败转为通过，无逆向翻转。该结果仅为机制校准。

用上述生成器的全部 9 个任务运行本地 Docker，逐个复核 18 份 trial 的 `verifier_environment_mode=separate`、reward 和异常。oracle 9/9，nop 0/9，无异常。另在 generated-catalog 上运行自定义适配器 install-only，未推送的 refresh 变体从 bundle 安装后得到 Git 版本 `1ea8ab4386b35a951af3391c6fa1cea31edfb259`，编译模块 SHA-256 为 `c5e9735d884312ae0ca9314228e2d14764462d50636d594c9186a781aab99cf7`，容器内 deny 规则加载检查通过。这个 SHA 是独立打包仓库的提交。

AgentCore 仅完成固定版本后端、网络策略、插件构造和任务清单预检。本次未创建 AWS 会话，也未调用付费模型。云端资源生命周期、模型提案和真实任务上的进化收益仍待实测。

## 首批真实模型实验

[Sonnet 5.5 的 A/A 与 SRF-040 消融结果](results/2026-12-14-sonnet55.md)记录了 AgentCore Privileged Instances 上的测量、补跑和成本口径，附 [48 份有效回执的逐次数据](results/2026-12-14-sonnet55.csv)。其中 Sonnet 5.5 的推理配置与并发调整仅应用于实验副本。

[Opus 5.5 在真实 SWE 题上的 A/A 校准](results/2026-12-15-opus55-aa.md)：medium、开启缓存，严格通过率 23/24，高于筛题区间，结论为 HOLD。另记录了 SDK `drop_block` 回退后 `tool_use`/`tool_result` 不匹配导致的失败，附[逐次数据](results/2026-12-15-opus55-aa.csv)。
