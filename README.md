# OpenSurge Watchdog

面向 macOS 的本地网关监控工具。监控 OpenSurge、外网和 Codex，按需通过 Pi AI 诊断。默认只观察，不修改网关，不调用模型。即使 Codex 离线，Node.js 进程也能独立巡检。

## Quick start on macOS

Use macOS with OpenSurge for Mac 0.3.6, Node.js 22.19+ and npm. Install Apple Command Line Tools for native notifications and Python 3.9+ for the terminal dashboard. From a stable folder in your home directory, run `bash scripts/install.sh`. This builds and tests the service, installs a login-only LaunchAgent and creates `~/.local/bin/osg-watch`. Optionally run `bash scripts/install-pi.sh` for model support. Existing settings are preserved. The default configuration is read-only with no inference budget.

Open `Watchdog-Live.command` or run `./Watchdog-Live.command --once --lang en`. Press **L** to toggle English and Chinese. The dashboard saves this setting for the CLI. Use `osg-watch status --lang zh` for a one-time override. **F** cycles events, probes, AI and tools. **P** shows the supervisor PID separately. **K/J** scroll and **G** returns to live view. **T** offers a single optional billed test, **Y** fast or **D** deep. During a recovery prompt **Y** requests an immediate recheck, **N** pauses automatic actions for 30 minutes, **U** resumes. **Q** closes the panel. The interactive panel can restart a signal-terminated Watchdog after a 30-second prompt while it remains open. It respects normal stops. No scheduled launchd jobs are added.

## 双语控制台

双击 `Watchdog-Live.command`。按 L 切换并记住中英文界面，F 筛选，K/J 回看，G 回到实时，P 显示守护进程 PID，T 进入单次付费测试，Y 快速或 D 深度。恢复提示中按 Y 立即复核，N 暂停 30 分钟，U 提前恢复。设置 `"autoTriage": true` 开启自动分级。常规巡检 L0，本机恢复 L1，持续异常 L2，两轮复查未恢复、基线变化或一小时内第三次复发时 L3。恢复需要连续两次正常。自动诊断共用每小时 12 次模型请求额度。面板只显示诊断依据、工具与结果。

## Automatic escalation · 0.3.0

Set `autoTriage: true` in the JSON configuration to enable automatic escalation. Keep the existing provider, recovery permissions and Codex budget. This feature is off by default for other installations. The in-process scheduler handles all checks. A healthy system makes no automatic model calls.

| Tier | Trigger | Behavior |
| --- | --- | --- |
| L0 | Healthy or two consecutive positive checks after an incident | Monitor only |
| L1 | Confirmed local fault | Existing confirmation timer and recovery rules, independent of the model |
| L2 | Three failed network checks, two optional live failures or unsuccessful local repair | Fast assessment, up to two model calls per round and two rounds |
| L3 | Changed baseline, third distinct occurrence within an hour or two unresolved L2 rounds | Review history and compare the last healthy configuration. Request high effort for DeepSeek, up to three model calls. If still unresolved, flag for manual review. |

One fresh check after each completed round must still show the fault before escalation. A pending repair must finish verification first. Automatic assessments share a rolling limit of 12 model requests per hour. Manual diagnostics are separate. A DeepSeek fast call requests thinking off and up to 400 output tokens. A deep call requests high effort and up to 3072 tokens. Provider billing applies. A local provider does not receive DeepSeek parameters.

The model selects read-only tools by name, with no arbitrary arguments. The tools can inspect local processes, compare configuration, review incident counters, or recheck network and OpenAI endpoints. Only selected status values and timings are shared. Recovery still uses the original allowlist, backup verification and throttling. L3 cannot overwrite system files or run arbitrary commands. No raw reasoning is stored. The CLI supports `osg-watch status --json`, `osg-watch audit` and explicit single-call tests with `osg-watch diagnose --dry-run` or `osg-watch diagnose --dry-run --deep`.

## 快速开始

需要 macOS、Node.js 22.19+、npm 和已安装的 OpenSurge。可选安装 Codex CLI 并完成登录。首版基于 OpenSurge for Mac 0.3.6，使用其本地接口，其他版本需要验证兼容性。

在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm test
node dist/cli.js check --json
node dist/cli.js serve
```

手动运行时保持终端打开。首次检查不使用推理额度。`check` 退出码 0 表示通过，2 表示存在异常或未验证项，1 表示命令失败。运行 `serve` 后可在另一终端执行 `node dist/cli.js status`。停止前台实例后再安装登录自启。

```sh
bash scripts/install.sh
~/.local/bin/osg-watch status
```

安装脚本会编译、测试，创建用户级登录启动项和 CLI 包装器，尝试编译本机通知组件并请求通知权限。编译通知组件需要 Apple Command Line Tools。脚本使用当前项目和 Node 的绝对路径，移动目录或替换 Node 后需重新安装。不会修改 Shell 配置。下文命令假设 `~/.local/bin` 已在 PATH 中。

## 运行方式

内置调度器独立计时，不需要系统定时任务。登录启动项 `local.opensurge.watchdog` 仅设置 RunAtLoad，不设置周期或 KeepAlive。手动执行 `osg-watch serve` 具有同样的巡检能力。使用 macOS 文件锁保证单实例。服务崩溃后要手动重启或重新登录。电脑休眠期间不会巡检，恢复后跳过积压检查，给网络 120 秒宽限期。

| 命令 | 功能 |
| --- | --- |
| `osg-watch status [--json]` | 服务状态、结果时间、下次执行和历史数据是否过期 |
| `osg-watch check [--json]` | 单次只读探测，不触发修复 |
| `osg-watch check --codex-live` | 显式申请一次真实推理，受额度配置限制 |
| `osg-watch diagnose --dry-run` | 获取模型建议，不执行修复 |
| `osg-watch pause 30m` 或 `osg-watch pause 1h` | 暂停新修复和自动诊断，保留基础观测 |
| `osg-watch resume` | 解除暂停，重新进入观察宽限期 |
| `osg-watch history` | 最近的服务、故障、建议与恢复事件 |
| `osg-watch stop` | 停止当前实例，保留登录启动设置 |
| `osg-watch disable` | 停止实例并移除登录启动项，保留用户数据和网关状态 |

配置保存在 `~/Library/Application Support/OSGWatch/config.json`。参考 [配置模板](config.example.json)。修改后重新启动服务。已安装启动项时可执行 `launchctl kickstart -k "gui/$(id -u)/local.opensurge.watchdog"`，请先用 `osg-watch stop` 正常停止旧实例。用户数据目录权限为 0700，事件历史最多保留 14 天和 500 条。卸载前先执行 `disable`，再自行决定是否保留命令包装器、用户数据与源码。

## 如何解读状态

- 每 60 秒检查本机接口、默认路由、后台服务、网关、mihomo、DNS 接管、TUN 和配置摘要。自动识别用户主目录与控制端口，校验本机监听进程和系统安装的控制程序。权限缺失、接口变化或验证失败会阻止修复。
- 默认外网探针为 GitHub 首页和 Google generate_204，国内对照为百度首页。使用系统网络路径，异常时尝试通过本机显式代理交叉检查 GitHub。实际策略和出口可能不同。Mac 检查成功不代表下游设备都能上网。
- 每 5 分钟检查 ChatGPT 首页、OpenAI API 与 Codex CLI 登录。API 未携带密钥时的 401 只说明目标可达。网页反自动化策略可能返回 403。可替换配置中的 HTTPS 目标，`google` 应返回 204，`api` 应对无认证探测返回 401，其他应返回 200。
- 真实推理默认关闭。设置 `liveDailyLimit` 为 1 至 24 后启用，默认周期 3600 秒，使用滚动 24 小时共享预算。用独立空目录、临时只读会话和默认 OpenAI 登录执行固定请求。该探测使用 `--ignore-user-config`，不代表所有自定义供应商、桌面会话或特定模型可用。
- 正常巡检与耗时模型任务互不阻塞。基础故障加速至约 10 秒复测，连续 3 次异常才通知，连续 2 次正常才确认恢复。真实推理连续失败 2 次才立案。只有单站或 Codex 故障时不会重启网关。

## 可选的 Pi AI 诊断

运行 `bash scripts/install-pi.sh` 在项目的 pi 子目录安装精确版本的 Pi AI 依赖。无需 Pi CLI。使用本机 OpenAI 兼容服务时，将配置中的 `ai` 替换为以下对象并填入已在本机准备好的模型名。推理地址为回环地址的 `/v1`。

```json
{"provider":"local","model":"your-local-model","localPort":11434,"allowRemote":false}
```

使用 DeepSeek 需要网络和可用的 DNS。仅在同意发送脱敏的检查状态和耗时后使用以下设置。把 API 密钥单独保存在用户数据目录中的 `deepseek.key`，权限设为 0600。不要将密钥放进配置、命令行或仓库。不会自动切换到其他供应商。

```json
{"provider":"deepseek","model":"deepseek-flash","localPort":11434,"allowRemote":true}
```

关闭 autoTriage 时，默认每次持续故障发起一轮模型诊断。启用常驻恢复时，基础故障持续存在会在第 5、10、15 次连续异常时尝试再次诊断。模型无法直接调用 Shell、读取项目或授权网络操作。模型只可请求预定义的复测和恢复动作。模型超时或缺席时基础巡检和已授权的确定性规则继续工作。首版将模型调用放在独立子进程并精简环境变量，进程仍使用相同的 macOS 用户权限。

## 保持网关在线

默认 `actions` 为空。需要主动拉起网关时，将下面三个字段合并进配置，保留其他字段，然后重启 Watchdog。只需要网关保活时，可单独选择 `["start"]`。

```json
{
  "maintainGateway": true,
  "stopDelaySeconds": 30,
  "actions": ["start", "open_app", "start_control", "start_helper", "restart_mihomo", "restore_route"]
}
```

在网关、国内探针和两个外网目标均正常时建立首次健康备份。用 `osg-watch status` 确认备份已建立。**维护或升级前先执行 `osg-watch pause 30m`**，需要提前结束维护可执行 `osg-watch resume`。启用保活后，手动停止网关或退出应用都会触发守护。

- 内部每 10 秒检查本机。连续确认 30 秒并复查后，通过 OpenSurge 控制接口启动停止的网关。无需模型、外网或 Codex。仅支持同网段、DHCP 关闭、TUN 和系统 DNS 启用的配置。服务忙、恢复中、配置或策略与基线不符时暂停相应动作。启动后检查网关、引擎、TUN 和 DNS，另行探测外网与 OpenAI。
- 桌面进程缺失时检查应用签名并后台打开。对已注册但不运行的控制服务或 helper 仅尝试 kickstart。不会强制杀进程、重装服务或要求 sudo。权限不足需人工介入。仅在明确引擎故障且 OpenSurge 没有正在恢复时请求重启 mihomo。
- 仅在模型请求、国内正常、两个外网探针持续失败、网关正常、本机出口选择已变、健康配置与策略摘要匹配且 120 秒宽限期结束时，才考虑恢复上一次健康的规则模式或全局选择。操作前备份并复查，恢复后检测，45 秒后仍未恢复则尝试回到动作前的选择并回读。期间若有人改动、服务不可用、暂停或超时则需人工核对。不会根据模型文本改写系统文件、订阅、DNS、设备策略或任意执行命令。
- 启动网关、打开应用分别冷却 60 秒，其余分别冷却 15 分钟。每小时每类最多 3 次，合计最多 6 次。提交后未确认时先等待复查。观察模式以外的旧配置若保留 `maintainGateway: false`，则沿用原本仅针对意外停机或引擎故障的有限恢复条件，手动停机会被尊重。

### 同时退出应用和网关

v0.2.1 允许在用户退出应用、控制服务随之卸载时，先用本机校验过的应用恢复控制服务。桌面退出与网关停止共用一个确认窗口。应用拉起后，在 60 秒内重新发现停止的网关时，仍需校验控制服务、网关状态、策略和备份，随后可以直接申请启动。单独的退出事件重新计时。即使没有打开面板，也由后台服务计时。

面板可读取 `status --json` 返回的 `guardian.prompt`，在截止前以 `osg-watch recover-now <id>` 请求立即复核当前事件。使用 `osg-watch pause 30m` 进入维护，使用 `osg-watch resume` 提前结束。过期请求不会用于其他事件。模型诊断可返回一项预定义的公开依据，审计中记录模型调用时间、工具请求和复核结果，不保存原始回复。

## 备份与审计

数据目录中的 `snapshots/` 按内容去重，包含主配置、已导入配置、设备策略、来源与偏好及可读的出口选择。可能含敏感信息，目录 0700、文件 0600，不上传。请自行按需归档，保留 `guardian.json` 引用的快照。健康基线变化时先核对变更，避免把损坏配置当作新基线。
`osg-watch audit` 显示最近 30 条检查、模型请求、动作和验证事件。完整记录在 `audit/YYYY-MM-DD.jsonl`，按 UTC 分日保留 90 天。短事件列表用 `osg-watch history`。审计不含密钥、出口名称或原始响应，属于本机记录，未提供防篡改保证。

## 开发

`src/core.ts` 和 `src/clock.ts` 包含可单独测试的规则与调度。平台依赖集中在 `src/probes.ts`、`src/system.ts` 和安装脚本。支持其他平台需要替换进程锁、控制服务身份验证、通知与启动适配器。测试使用临时目录、模拟时钟和合成结果，不停止实际网关。使用合成数据提交问题，避免粘贴订阅、原始控制接口响应或本机日志。
