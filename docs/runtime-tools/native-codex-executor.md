# Native Codex execution

A project's immutable execution-engine setting selects ZCode (default) or the official Codex app-server for its sessions. The Host derives it from authoritative task/project membership through the existing runtime preferences request; same-directory projects remain independent. See [project engine selection](../specs/project-execution-engine.md). The exact-workspace environment opt-in remains a standalone compatibility path only. This is an execution backend, not a model provider: Codex turns must never enter ZCode model creation, model loops, title generation or memory-model requests.

ChatGPT subscription login is available through the dedicated Manage Models entry; credentials remain in the existing isolated Codex home, and the protected catalog contains metadata only. See [subscription authentication and legacy Web editing rules](../specs/codex-chatgpt-subscription.md). An API thread and a subscription thread cannot exchange authentication sources in Codex 0.166; explicitly create a new task to change the source. Within one source, model changes apply to subsequent turns.

The existing ZCode runtime remains the sole owner of accepted inputs, queue admission, foreground execution cancellation, event persistence and v4 projections. The Codex adapter owns its child process, JSON-RPC request correlation and durable mapping from ZCode session ID to Codex thread ID. A resumed session reuses its mapped thread; failures must not silently fork a new thread. Configuration selects an exact canonical workspace path, never a directory basename.

The runtime injects a typed NativeTurnExecutor port. The adapter emits ordered assistant/tool observations through the awaited callback and requests approval through an awaited runtime callback. No adapter may automatically grant approval. Cancellation propagates through AbortSignal to Codex turn interrupt; stale notifications from another thread/turn cannot mutate the active ZCode turn. Thread mappings contain no credentials.

Admission precedes TurnStarted and persisted user input; native events precede TurnComplete or the existing failure/cancellation outcome. Existing inputId = commandId idempotency, Host owner/lease checks, workspaceIdentity binding and stale runtime generation checks remain authoritative. Desktop continuous and mobile replayable delivery both consume the same existing projection. No second mobile Agent or relay state store is created.

Supported input includes text, images and original video files from desktop and Web/mobile uploads. Core resolves attachments and persists user file parts through its existing attachment path; the adapter sends resolved image data URLs as Codex `turn/start` image inputs. Resolved videos become original private local files referenced explicitly in text, for native tools to inspect with existing permissions; this is not inline model video input. MIME/base64/30 MiB validation occurs before native dispatch, writes use bounded chunks under the session lock, and completed files remain for continuation. It rejects unreadable images and unsupported generic file blocks. Streamed assistant output, explicit approval, cancellation and same-thread resume retain their existing behavior. Unsupported operations fail explicitly. Native guide input must queue until an explicit steer implementation exists.

Acceptance: exact selected workspace uses Codex; similarly named and unrelated workspaces do not; modelFactory is never called for a native turn; two turns reuse one mapped thread; denied approval is denied remotely; cancel interrupts current remote turn; stream and persisted assistant text agree; mobile replay produces one user input and one final assistant result; original engine remains unchanged without an injected executor.

The adapter starts an official app-server per admitted turn and resumes its persisted thread. Its exclusive session lock fails closed after an unreconciled process crash; an operator must inspect the mapped thread before clearing a stale lock. Input receipts prevent automatically replaying uncertain dispatches. Tool user-input requests are not part of the initial port and fail visibly; unsupported interaction must never be treated as permission.

Optional reviewed skills roots are registered at each app-server initialization. Existing ZCode-hosted skills and MCP are not imported wholesale: portable skill discovery and standalone documents MCP handshake have been verified separately, but host-only viewers and workflows require additional integration.

This branch applies the executor directly to the pinned upstream source tree. Its migration and verification status is documented in [NATIVE_CODEX.md](../../NATIVE_CODEX.md); protocol tests do not replace desktop and mobile acceptance.

## Optional reviewed MCP overrides

`ZCODE_CODEX_MCP_OVERRIDES_JSON` optionally supplies a JSON array of alternating `"-c"` and `"mcp_servers.<server>.<setting>=<value>"` strings. Supply only reviewed, independently configured MCP settings; this branch does not ship the external experiment's documents preset helper or discover default plugins. The parsed array maps to `NativeCodexOptions.configOverrides` and is passed directly as app-server arguments with `shell: false`. Neither live Codex configuration nor installed plugins are edited.

Both the environment factory and direct executor validate override shape: complete pairs only, exact `-c` flags, string values, and the `mcp_servers\.[A-Za-z0-9_-]+\.` namespace with an explicit setting assignment. Provider, sandbox, approval-policy, and other top-level settings are rejected before process launch. Omission leaves startup unchanged. Acceptance tests cover documents arguments reaching spawn unchanged, empty/omitted configuration, malformed/non-string pairs, and rejection of provider/sandbox overrides. This transport addition uses local mock/type/lint checks; it does not repeat paid model calls.

## Provider thread compatibility

Thread provider identity is a separate compatibility invariant from the selected model provider. Existing v1 saved thread maps omit provider metadata, and existing Codex threads may have either `zcode_api` or `zcode_selected` identity. Read only the mapped thread's Codex metadata and validate its ID, canonical workspace and safe `modelProvider`; fail closed if any are missing or inconsistent. Codex 0.166 requires the app-server's startup provider to match the resumed thread, so if it differs, close the metadata-only process and initialize one with the exact saved alias before resuming. Each process configures both aliases to the current turn's resolved endpoint and credential. New threads use stable `zcode_api`. The metadata-only restart happens before input receipt or turn dispatch; never fork or replay a turn after an unknown error. RPC failures expose only the method and integer error code, never upstream message/data; malformed responses are distinct.


## Scheduled tasks from Codex chat

On both native Codex variants, a local, user-submitted root turn can create and list the current workspace's ZCode scheduled tasks. Plan turns, background and scheduled turns, and separate Team child sessions do not receive this tool surface. A create request follows the existing `CronCreate` approval, validation, workspace routing and quota checks. Relative delays use the Host clock. A successful create binds the schedule to the current ZCode conversation, so the scheduler resumes its existing execution engine. The ZCode scheduled-task page remains the management surface for edits and deletion.

```mermaid
sequenceDiagram
    participant C as Codex root turn
    participant R as ZCode runtime tool executor
    participant H as ZCode Host scheduler
    C->>R: CronCreate through authenticated turn-local MCP
    R->>R: Validate input and apply existing permission policy
    R->>H: automation/create with current workspace and session
    H-->>R: Persisted schedule and next run
    R-->>C: Tool result
    H->>R: On due time resume bound session with automation ID
```

The Host continues to own schedule records, creation limits and dispatch. The loopback tool endpoint exists only for the active turn and is reinstalled for both new and resumed Codex threads. Desktop and remote replay use the existing ZCode tool events. A concurrent create in the same turn cannot enter the scheduler while a create is in flight. An interrupted turn does not retry an already submitted request or cancel a committed schedule.

Acceptance covers creating a one-shot or recurring task, listing it in the same workspace, reusing an existing Codex thread, and excluding scheduled, plan and child turns. Invalid or denied requests must not create a schedule.

ZCode-managed Codex API providers enable Responses WebSocket by default for turns and title sampling, including the existing zcode_api and zcode_selected aliases. Codex owns incremental continuation and HTTP fallback. Each user turn starts its own app-server, so WebSocket response IDs are only available within that process. Verify that both managed aliases pass supports_websockets=true to the child process.

Every app-server -c option must be followed by its key=value argument. Verify the full managed provider argument list in adapter tests and run a packaged app-server turn to exercise the native argument parser.

An administrator can set `ZCODE_RESPONSES_RELAY_HOST` in the local runtime environment to the exact hostname of an HTTPS Responses endpoint that needs continuation checks. Turn execution and title sampling start a private loopback relay for that hostname. With the setting unset, requests go directly to the configured provider. The relay checks that a continuation references the last completed response on the same connection. It buffers incremental replies until completion and rejects explicit lookup errors or an abrupt drop in reported input usage. Codex reconnects and resends the model request with existing tool results. The relay forwards HTTP fallback and compaction to the configured endpoint.

For HTTP Responses and compaction, the relay gzips unencoded JSON bodies of at least 256 KiB
when compression reduces their size. The receiver must see the same JSON bytes
as it would with the existing image size guard. Preserve incoming content
encodings and small requests. On a compression failure forward the original
representation, with no second upstream request. The relay owns this encoding
step. Session history, transport selection and retry policy stay with the native
engine. Verification covers both first-turn and continued payloads, declared
content length and encoding, and header and completion timing.

### Official Persistent mode

Use the official Codex CLI on the **executing Host**, not necessarily the client.
Run `codex debug models --bundled` with the same executable selected by ZCode
(`ZCODE_CODEX_BINARY` if set). The exact model must list `persistent` in
`supported_reasoning_levels[].effort`. Upgrade the CLI and reopen the project if
needed. A missing executable, an old CLI, a prefix alias or a provider option
alone is not evidence of support.

- **ChatGPT subscription:** refresh the official model list. The account must
  also offer the level on that model.
- **Responses API:** in Settings → Manage Models, add `persistent` to that
  model's ordered reasoning levels if absent, preserving the order of all existing levels.
  Model selection still defaults to the last ordinary level; Persistent requires
  an explicit choice and is not selected merely because it was appended.
  Its option mapping must produce only `{"reasoning":{"effort":"persistent"}}`
  for this selection (for example `{"reasoning":{"effort":reasoningLevel}}`).
  ZCode never rewrites personal provider settings.
- Choose **persistent** in a Codex project. The CLI implements the mode; this
  is not a prompt template, a provider-side effort guarantee or a scheduled job.

Acceptance: on desktop and Web, verify a supported CLI and configured model
offer Persistent and retain it on refresh. Switch to a non-Codex project or
an unsupported Host: the level disappears from the picker and cycle shortcut,
and a stale selection cannot be submitted until reselected. Replacing the CLI
after selection must still prevent dispatch. Ordinary efforts must keep working.
