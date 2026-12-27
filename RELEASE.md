## OpenSurge Watchdog 0.3.0

- Local gateway recovery continues when AI or the internet is offline. Full app quits share one confirmation window with a stopped gateway.
- Opt in to automatic L0–L3 triage with `"autoTriage": true`. DeepSeek fast and high-effort diagnostics use bounded read-only tool rounds, verified backups and a shared limit of 12 automatic model requests per hour.
- Open `Watchdog-Live.command` on macOS. Press **L** for English or Chinese, **F** for event filters, **T** for an optional billed diagnostic. The desktop PID is shown separately from Watchdog.
- The source ZIP includes the dashboard, TypeScript service, tests and install scripts. See README for Node.js, macOS and optional Pi AI prerequisites. Check `SHA256SUMS` before installing. No model credentials are included.

## 中文

- 本机网关保活可离线运行，联合停机共用一次确认窗口。
- 设置 `"autoTriage": true` 启用 L0–L3 自动分级。支持 DeepSeek 快速诊断、深度推理和多轮只读检查。自动请求每小时最多 12 次。
- 双击 `Watchdog-Live.command`，按 **L** 切换并记住语言，按 **F** 筛选事件，按 **T** 可选付费诊断。顶部单独标明桌面进程 PID。
- 下载源码 ZIP 和校验文件后，参照 README 安装。默认关闭自动恢复、远程模型与真实 Codex 推理。维护前请先暂停守护。
