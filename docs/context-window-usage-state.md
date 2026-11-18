# Context Window Usage State（当前事实）

Context usage 的 conversation 事实源是 V4 `ConversationSnapshot.usage`，不是 renderer 的 legacy `taskRuntime`。

```text
CLI usage events -> ProductProjection.usage -> snapshot/delta
  -> SessionDataLayer -> composer toolbar / status UI
```

`V4ComposerToolbar` 读取 `snapshot.usage.contextWindow` 展示使用量。UI 不本地累加 token，也不从旧 task stream 拼 usage；恢复后以 snapshot 覆盖。

## Native Codex

Codex 项目沿用模型管理的 `properties.contextWindow`。API Key 的 Responses
模型容量随轮冻结；Native Codex adapter 使用官方二进制离线导出的目录，
把所选模型的 `context_window` 和 `max_context_window` 替换为该容量。
目录在 session 进程锁内生成，随进程启动和 thread/start、thread/resume 生效，
并在该轮结束时清理。导出的目录用于保留模板、能力、可用比例和压缩策略。
未知 API model ID 使用通用模型说明，不借用其他模型的专有工具或能力。
加载失败在发送输入前报错；未配置容量或使用受管 ChatGPT 订阅时不生成目录。

模型设置展示配置容量。会话占用展示原生 Codex 报回的有效窗口，例如
1,000,000 × 95% = 950,000。原生保留可用比例与压缩策略，服务商仍可拒绝超过其实际容量的请求。

原生当前父线程、当前轮的 `thread/tokenUsage/updated` 经严格数字验证后，
由 Core 发布并持久化 `NativeTokenUsageUpdated`。context used 来自
`last.totalTokens`，max 来自原生 `modelContextWindow`；未知容量显示 null。
`total` 是原生线程的累计用量，按绝对值投影，不能反复相加或当成当前上下文。
相同原始配置的重复 ModelSelected 不覆盖已观测的原生有效窗口。

最新有界快照随 assistant metadata 保存，冷恢复通过原有 hydration 重建同一事实。
usage 不表示正文、轮次或压缩完成，不改变 running/retry 状态。桌面持续推送与
手机网页快照恢复沿同一 usage 投影，无需客户端新增设置或本地估算。

```text
Registry contextWindow -> turn-local model catalog + native launch/start/resume
  -> current-turn tokenUsage
  -> Core observation + assistant metadata -> ProductProjection.usage
  -> desktop continuous / web-remote-replayable
```

## compact 后冷恢复

Todo123：冷恢复按 `runtime.getSessionModelSelection() ?? record.restoredModelSelection`
的明确身份只读查询 Registry，不要求思考档位完整、不创建执行 Model，也不写回选择。
同一次历史加载取得一次容量，并把匹配的 usage seed 随加载结果交付投影；不另设缓存。
未知容量在内部 seed 的 maxTokens 中为 null，协议仍使用整个 contextWindow=null。
已用 token 保留；容量恢复后可以重新展示，不能回退 200,000。真实使用量事件和恢复期间
的新事件优先于旧种子；同模型 ModelSelected 可以更新上限但不重算用量。

```text
恢复身份 -> Registry 元数据（一次） -> 历史事件 + usage seed
                                           |
                                      补回 live 事件
                                           |
                      continuous / replayable 各自原有投递路径
```

冷恢复时 runtime projection 可能还没有 usage，首帧必须从 active-branch 持久消息恢复
最近一次水位，不能越过 compact summary 回退到压缩前的 assistant：

```text
active branch tail
  ├─ assistant       -> provider total / input + output
  └─ compact summary -> truePostCompactTokenCount ?? postCompactTokenCount
                                              |
                                              v
                                      cold snapshot usage
```

runtime `contextUsed > 0` 时仍优先使用 runtime；只有冷恢复 fallback 才倒序选择上述水位。
只有持久化 user compact summary 上带有效 token 的 boundary 才作为新水位；旧 assistant
boundary 或不完整历史继续沿用既有 assistant tokens fallback。boundary 水位不携带压缩前
请求的 cache，与热态 `CompactCompleted` 一致。

## Provider registry 热更新

设置页修改当前模型的 `contextWindow` 后，provider registry 应将新容量同时应用到已有
session 的 runtime 和 V4 conversation 投影。投影更新只替换
`snapshot.usage.contextWindow.maxTokens`，保留已有 `usedTokens`；不得等待下一次
`ModelComplete` 再校准。

当 registry 清除当前模型的显式 `contextWindow` 时，runtime 使用 `undefined` 表达未知容量，
`ModelSelected.contextWindow` 使用 `null` 表达“显式清除”。V4 conversation 投影收到
`null` 后必须将 `snapshot.usage.contextWindow` 清为 `null`；字段缺失只用于兼容旧事件，
不得解释为清除。容量未知期间，后续 `ModelComplete` 继续累计 token，但不得用
`maxTokens: 0` 重建窗口对象；投影内部保留最新 context 用量，以便容量恢复时重新发布。

```text
provider registry(contextWindow changed)
  -> active session runtime.updateConfig
  -> ModelSelected(same model + new contextWindow | null)
  -> ProductProjection.usage.contextWindow.maxTokens | null
  -> desktop-continuous / web-remote-replayable 各按原投递边界发布
```

这是同一模型的能力元数据热更新，不产生模型切换 marker，也不重算已使用 token。
