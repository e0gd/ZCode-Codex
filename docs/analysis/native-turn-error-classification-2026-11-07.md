# 原生轮次通用错误的分类缺失（2026-11-07）

北京时间 13:52:35–13:58:05 的失败轮已经使用 `051f74af` 安装。主进程及共享
CLI 均从 13:48 重启后持续运行；该窗口共享 CLI 堆采样约 170–266 MiB，失败后
仍继续采样，未发现事件预算错误或共享进程 OOM 的证据。

Core 只持久化 `NATIVE_CODEX_TURN_FAILED`；官方对应轮仍记录 `inProgress`，没有
错误 JSON 或原生终态。官方异步日志最后写入时间早于 ZCode 错误，不能从缺失
终态推断进程崩溃、加密失败、服务商断流或其它具体原因。本轮不能追认已经
丢失的原生错误分类，也没有更换服务商、清锁或重放失败输入。

## 已确认的代码缺陷

原 `nativeTurnError` 只识别三种 response-stream 对象分类，所有合法字符串
分类（例如 `contextWindowExceeded`、`badRequest`、`unauthorized`、`other`）都
变成不带分类的通用 Error；Core 随后只保存固定通用错误码和文案。

本机官方 Codex 0.166.0 离线生成的 `CodexErrorInfo` 绑定还包括四种 HTTP
对象、`activeTurnNotSteerable` 对象及 17 种固定字符串；类型同时允许任意
字符串和对象扩展，故不能把原始分类值直接视为可安全展示的数据。

隔离官方 binary + loopback Responses 验收中，本地 HTTP 400 的合成错误码
和标准 `bad_request` 码均只生成 `codexErrorInfo: "other"`、`willRetry:false`
和 failed 完成，每次一次本地请求。这证明 HTTP 400 不能被自行转换成官方
`badRequest`，也不能把 `other` 自动解释为网络或服务商问题。

## 修复与边界

共享 native-turn contract 统一拥有显式错误种类白名单与固定文案；adapter
按官方 string/object 形状检查后保留 `nativeErrorKind`、固定的通知来源和
是否继承本轮重试分类。四种 HTTP 对象只接受 100–599 的整数状态。

```text
official active parent error
  → adapter shape check + shared allowlist
  → safe Error → close native connection
  → Core revalidation + fixed message
  → same persisted terminal → desktop live / Web replay / cold hydration
```

Core 再次验证并持久化安全元数据，避免原生进程关闭前最后几条异步日志未落盘
时失去分类。未知扩展值和畸形分类仍保持通用文案；原始 message、additional
details、misalignment 指令、凭据和任意对象扩展字段均不展示、不写入诊断。

已有流错误码和重试继承规则保持不变：只有同一父轮最后一次明确流错误能被
精确 terminal `other` 继承；新的非流重试、新轮、旧轮及外部线程不得污染它。
本补丁修复分类缺失，不自动恢复、重放输入或证明实际失败已经根治。

源码验收：adapter 三文件 200 项、Core 两文件 105 项通过；根与 CLI 类型检查
通过。Lint 零错误，根 83 个、CLI 75 个既有告警，CLI 另有 6 条既有行数诊断。
独立只读审查核对了全部 22 个已知分类与官方生成绑定，确认白名单一致。

## 本机安装验收

2026-11-07 北京时间 14:14，已将下次启动入口切换到 `native-error-996525d2`，
CLI 代码提交为 `996525d2`。CLI SHA-256 为
`d7cb18c8d29a954ae812c4d31d2f05f9d2f995a96e51135ecc2cdf49e8479583`，
app.asar 仍为
`c6ebabcf771395e4bab02a04c971f9728e7543d0190408d14564c7427ad15b19`。

最终目录真实 EXE + CLI + 官方 binary 通过本地合成错误验收：`other` 在桌面
实时流、Web 快照、持久化元数据及冷恢复中均保留；原始 provider 错误未进入
产品事实，没有将本地 HTTP 400 猜测成官方 HTTP 元数据，且仅一次模型请求。
同一包还通过 1600 条推理通知、子任务运行中两次工具输入输出、正常完成、
取消和冷恢复去重验收。未验证付费服务商、外部 relay 或物理浏览器界面。

安装只替换新版本目录内的 CLI；原生启动器、桌面 UI、旧版本及用户数据路径
保留。激活后再次核对元数据，原共享 CLI 的 PID 与启动时间未改变。完整退出
托盘后再次启动才会加载新包。本机证据位于
`%LOCALAPPDATA%/CodexGitSetup/native-error-install-996525d2/`，包括
`runtime-report.accepted.json` 和 `activation-report.json`。
