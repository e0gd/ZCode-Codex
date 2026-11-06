# 共享 CLI 子 Agent 输出内存修复（2026-11-07）

北京时间 01:02:20，共享 CLI 因 `CALL_AND_RETRY_LAST Allocation failed -
JavaScript heap out of memory` 退出，退出码 `134`。最后的完整 GC 后仍约
2857.6 MB。Desktop Main 与 Local Host 仍存活，Host 随后重启共享 CLI；同一
workspace 的任务共用该进程，因此同时中断。

本次安装内 CLI SHA-256 为
`3f22aa7683a6f3a3a21599f6857b7edea9cf4a4c3b44f1a638650801eaa99997`，
已包含前一轮回放字节限制。不能将此次故障解释为旧防护尚未安装，也不能归因于
模型服务商。01:01:45.202 的最后采样中，JS heap 约 367 MiB，V4 replay
约 9.8 MiB；之后约 35 秒内突增，尚无原进程的 heap snapshot。

## 可复现的持有路径

原生子 Agent 的命令输出增量在 adapter 中持续拼接完整正文，Core 对每次
observation 进行整段 JSON 序列化和深拷贝，再生成 4096 字符尾部预览。
V8 的短 substring 可能仍引用完整源字符串；被事件历史保留的各个短预览因此
间接保留各个旧的完整累计输出。累计输出线性增长时，驻留量可接近平方增长。
原有通知队列和回放缓存的字节上限不覆盖这条持有路径。

```text
official output delta
  → adapter: bounded independent tail + incremental totals
  → Core: immutable item map + independent preview
  → session events → desktop continuous / mobile replayable
official completed item → full final tool result → persisted part
```

adapter 是运行态尾部和累计字节、行数的唯一所有者，Core 仍是子会话持久化
所有者。没有新增执行器、消息队列或前端状态副本。运行态尾部限制为 4096 个
UTF-16 码元，通过有界 UTF-16 复制切断大源字符串引用；跨增量 surrogate pair
正确统计 UTF-8 字节。最终工具结果仍使用官方完整正文，不以预览替换。

Core 通过已有 item map 保存不可变观察，比较 metadata 和 item 字段，移除每次
增量对完整观察的 JSON 序列化和深拷贝。尾部相同但累计字节或行数变化时仍发
进度；重复观察不重复终态。取消或失败通过既有收口路径处理。

## 隔离验证

真实 Core 和 adapter 组成的隔离场景同时观察 4 个子 Agent，每个输入 256 次
128 KiB 命令输出增量，总计 128 MiB。使用独立 Node 进程，最大旧生代堆
384 MiB，不调用模型、不修改用户数据库、不影响当前客户端。

| 相同输入与堆限制 | 结果 |
| --- | --- |
| 修复前的 HEAD 源码 | `exit 134`，`Reached heap limit` |
| 修复后的源码 | 1024 次进度全部完成，`exit 0` |
| 修复后每 64 批 GC 后堆 | 138、140、142、144 MiB |

新增的独立低堆回归测试要求累计流量保持不变，预览不超过 4096 码元，GC 后
堆增长小于 32 MiB。它可发现长度断言无法发现的 substring 源字符串驻留。
另验证大输出累计计数、Unicode 分块、相同尾部的进度、完整最终工具结果及去重。

最终源码检查：

- adapter 原生子 Agent 与主适配器 3 个文件，193 项通过。
- Core 原生执行与低堆测试 2 个文件，93 项通过。
- 根项目及 CLI 类型检查通过。
- 根 Lint 零错误、83 个告警；CLI Lint 零错误、75 个告警及 6 条既有行数诊断。
- 架构检查零违规。

只读导出已有会话，在独立 384 MiB 进程完成解码、冷恢复及两种订阅。
其中较长会话包含约 1.2 万个合成事件，最高堆约 230 MiB，GC 后约 197 MiB，
没有单独复现此次突增。这不是历史损坏或其他内存路径已全部排除的证明。

压力测试确认本轮修复能消除上述持有机制；原事故没有分配快照，不能声称它是
事故唯一的分配来源。前一轮回放保护继续保留。本轮未删除会话锁，未强制停止
当前桌面或共享 CLI，未在活跃进程采集可能引发停顿的堆快照。

## 安装方式

本轮只变更 CLI；桌面 UI 与原生依赖不变。构建独立的新版本目录，在隔离用户
目录验证真实 EXE、CLI 及桌面/网页订阅后，才更新原生启动器读取的安装元数据。
保留旧版本和回滚证据。当前会话不会被安装动作重启；完整退出桌面及托盘后
再次启动，才会加载新 CLI。安装哈希与验收报告以本机安装记录为准。

北京时间 01:43:49，修复提交 `bfd73060` 已安装到独立版本
`child-output-oom-bfd73060`，原生 EXE 启动器与兼容启动脚本均已切换到该目录。
CLI SHA-256 为
`36ea749236b132f9617051d8b97f29689857f74e8b3b7c44481b23094529bf91`。
桌面归档 SHA-256 仍为
`c6ebabcf771395e4bab02a04c971f9728e7543d0190408d14564c7427ad15b19`，
原生启动器和旧版本目录保留。

新安装目录的真实 EXE 与 CLI 使用隔离 HOME、数据库和本地 Responses fixture，
通过子 Agent 实际输入、最终回答前的工具结果、已有订阅收到后续工具、桌面及
网页两种订阅、运行中刷新、冷恢复去重、完成和取消。未调用真实付费模型，
未测试外部 relay 或物理浏览器界面。

同一 EXE 内的 Electron Node 引擎还运行了源码 Core/adapter 的 384 MiB
隔离压力回归：1024 次进度、128 MiB 累计输出全部完成，GC 后堆从约 83.7 MiB
到最高约 92.7 MiB，增长约 9 MiB。该项验证的是同一引擎下的源码链路，不能
表述为整个打包 CLI 的输出洪泛验收；真实打包 CLI 另以上述实时链路验收覆盖。

激活记录明确 `currentSessionRestarted: false`。当前进程仍加载旧 CLI；新防护
在用户完整退出（包括托盘）并从桌面原生 EXE 重新打开后生效。
