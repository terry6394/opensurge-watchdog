# OpenSurge Watchdog

面向 macOS 的本地网关监控工具。监控 OpenSurge、外网和 Codex，按需通过 Pi AI 诊断。默认只观察，不修改网关，不调用模型。即使 Codex 离线，Node.js 进程也能独立巡检。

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

每次持续故障最多发起一轮模型诊断。模型无法直接调用 Shell、读取项目或授权网络操作。模型建议只接受固定枚举，可请求复测。模型超时或缺席时基础巡检和已授权的确定性规则继续工作。首版将模型调用放在独立子进程并精简环境变量，进程仍使用相同的 macOS 用户权限。

## 有限修复与安全边界

`actions` 默认为空数组。建议先只读观察 24 至 48 小时。仅在本机可接管的维护窗口验证动作和版本兼容性后，按需加入 `start` 或 `restart_mihomo`。开启后也只在同网段旁路由、DHCP 关闭、TUN 与系统 DNS 启用、配置与健康基线一致、无维护或恢复中的操作、国内可达而两个外网探针都失败时考虑执行。

启动需要明确的异常停止证据和上次成功启动记录。仅重启引擎需要控制服务报告网关降级和内建恢复已失败。证据不足时仅记录。手动停网或升级前先暂停守护服务。每次故障最多提交一次动作，冷却 15 分钟，滚动一小时最多两次。未确认的动作会阻止下一次自动提交。超时先复查，禁止盲目重试。未实现备用出口自动切换、全网关重载、系统网络设置修改或下游设备探针。

## 开发

`src/core.ts` 和 `src/clock.ts` 包含可单独测试的规则与调度。平台依赖集中在 `src/probes.ts`、`src/system.ts` 和安装脚本。支持其他平台需要替换进程锁、控制服务身份验证、通知与启动适配器。测试使用临时目录、模拟时钟和合成结果，不停止实际网关。使用合成数据提交问题，避免粘贴订阅、原始控制接口响应或本机日志。
