# Native Codex adapter

Responses API model configuration carries the existing Registry contextWindow as an
optional positive safe integer. When present, the adapter uses `codex debug models
--bundled` offline against the installed binary to preserve model metadata, and
materializes a private session catalog under the existing process lock. It replaces
the selected model's nominal and maximum window (copies matching metadata for an
alias, or adds a conservative generic entry for an unknown model). The selected
capacity and catalog path apply at process launch and thread start/resume. The
catalog is scoped to one turn, reused for legacy provider-alias reconnects, and
removed after execution. The source is a bounded in-memory cache for one installed
binary identity. Failures are reported before sending input. Missing capacity and
managed ChatGPT subscription do not write overrides. Native usable percentages,
compaction policy, TOML, thread identity and actual request model ID are preserved.
Only exact current-parent thread/turn tokenUsage updates cross the native port as
validated bounded scalar snapshots. Last usage is context occupancy; cumulative
total usage is not. Core owns persistence, cold restoration and desktop/Web usage
projection; usage observations never imply text/turn or compaction completion.

Resolved video blocks use an explicit local-file text reference, not an invented
native video/image input. The adapter validates MIME/base64/30 MiB before native
execution, then writes original bytes in bounded chunks inside the canonical
session-state attachments directory under its process lock. Core retains upload
and transcript ownership; native tools retain their existing approval policy.
Completed files survive continuation, and partial writes are removed on failure.
Source/browser paths are never filesystem destinations. This transport does not
establish direct model video understanding or desktop-client feature parity.

`NativeCodexTurnPreferences` supplies optional `codexAutoSubagentsEnabled` and
`codexPrompt` from one executing-Host read per turn. `resolveTurnPreferences`
replaces the boolean-only collaboration resolver. Prompt text is bounded by the
shared schema, frozen for the turn and supplemental to native instructions.
Per-turn `zcode-codex-prompt` context also withdraws a prior value when cleared;
it does not modify base instructions, user input, permission or title sampling.

Native dispatch/retry observations expose only `executionStatus=waiting/retrying`
for the active parent, without inferred retry counts or hidden reasoning. Core owns
the persisted event; ProductProjection owns derived desktop/Web loading state.

An at-most-8192-byte fully parsed JSON message with exact error.code
`encrypted_context_invalid` and error.type `invalid_request_error` may retain that
allowlisted nativeProviderErrorCode and a shared fixed message. It precedes generic
stream-error inheritance while preserving official kind/source. Raw provider bodies
are never exposed and execution/replay policies remain unchanged.

Official turn errors retain only a shared-contract-allowlisted `nativeErrorKind`,
fixed `nativeErrorSource` (`error` / `turn/completed`), retry-inheritance boolean
and valid HTTP status. Known protocol string variants and the four HTTP object
variants use fixed display messages; extensible unknown values, raw messages,
additional details and misalignment data never enter diagnostics or persistence.
Core revalidates the metadata and owns the single desktop/Web terminal fact.

Running child command observations keep a bounded 4096-character output tail and
incremental total bytes/lines. Final official tool output is unchanged. Published
items are immutable observations; Core may retain their references until a later
item replaces them instead of cloning the entire transcript on every delta.

Native command input projection excludes output-only `aggregatedOutput` for both
parent and child items. Official item data and complete tool results remain intact;
Core remains the sole persistence and product-projection owner.

Native question waits are detached from the serialized notification queue. Core
owns interactions and persisted answers; this adapter owns their native delivery
tasks until settled. Explicit async answers use turn/steer with expectedTurnId
while active, or a same-thread continuation after completion. Only a structured
invalid-request rejection and observed completion of the exact expected turn
permit a race continuation. Other failures never replay an answer or input.
Pending questions and delivery hold completion; cancellation/disconnection abort
and settle every wait. Blocking questions retain their original RPC response.

The trusted resource resolver receives canonical turn input and may return a bounded
`pluginReferenceWarning` derived from that turn's selected resources and valid package
references. It is model-only per-turn application context, never a tool declaration,
permission grant or message rewrite. An empty string explicitly clears previous package
warnings; unavailable MCP dependencies do not block the turn or usable package skills.
Core supplies canonicalInput separately from expanded model text and clears it for
model-only continuations; direct callers may omit it to use their input text.

MCP synchronization admits only shared-classifier-compatible enabled definitions
not in the Host's `codexMcpDisabledServers` opt-out list. Incompatible definitions
remain visible in the settings catalog with static reasons but do not prevent
the turn or other MCP servers from starting. This check also covers direct calls.

MCP synchronization failures identify a bounded, escaped server name and a static
field-specific reason; configuration values and credentials are never formatted
into diagnostics. Host preflight follows the same error-display contract.

Native notification admission shares a 1024-pending / 32 MiB UTF-8 JSON budget
across startup buffering, serial live delivery, continuation and provider-alias
reconnection. The active handler counts until settled. Overflow reports
`NATIVE_CODEX_EVENT_BACKLOG_LIMIT`, closes the native process connection and keeps
dispatch receipts; no input is replayed and no queued fact is silently discarded.

Only contiguous, unstarted tail deltas (agent text or child command/file output)
with exact matching method/thread/turn/item identity and four string fields may
combine into a maximum 16 KiB UTF-8 JSON notification. Exact bytes, including
escaping and surrogate joins, remain charged. Every intervening notification or
serialized question/child-observation operation seals the tail; the active entry
is immutable. RPC acknowledgements remain independent and all lifecycle, reverse
requests and terminal facts keep their existing order and count/byte protection.

Admission filters unconsumed reasoning, legacy mirrors, telemetry and parent command
output deltas before queue reservation. All server RPC requests and supported
parent/child facts retain the existing delivery path and ownership checks. Child
membership is not decided before queued spawn facts can establish it. Overflow
diagnostics contain only a count/byte reason and numeric sizes, never payload data.
Unconsumed non-parent item lifecycle notifications keep only thread/turn/item
identity, since that may be the first available child turn signal after its spawn.
Their reasoning/encrypted bodies are removed; they cannot establish child membership.

`resolveResources` returns one turn's Host-owned resource preferences and trusted
effective ZCode MCP/skill snapshot. The adapter reads only an explicitly selected
Codex TOML file's MCP table, expands explicit skill directories to concrete skill
roots, and applies invocation-local overrides. Native MCPs remain available by
default; codexUseNativeMcp=false suppresses them, while selected-source known names
shadow same-name native entries. Skill sync suppresses unselected non-system skills
before admitting a thread/turn, while preserving ZCode's
enabled/trust decisions. MCP credentials travel over local stdio JSON config,
never new command-line arguments. No configuration, credential or skill source is
rewritten or copied. Relative/unreadable paths fail before input dispatch;
incompatible ZCode definitions are excluded by the shared classifier. Blank independent settings preserve native discovery and
legacy deployment injection. See `docs/specs/codex-resources.md`.

The public index provides binary discovery, independent ZCode home resolution, the
official-turn executor and a lazy managed ChatGPT account controller. Core owns turn
admission, input identity, permissions and projections. The account controller alone
owns its serial command queue, official process and pending device login. Credentials
are held by the official Codex file credential store in ZCode's independent home.

`command` accepts read, refresh, login, cancel and logout. Returned state contains only
the safe shared account/catalog schema. Repeated read observes pending authorization;
it never begins another login. Catalog publication goes through the injected existing
provider write owner. Protocol failures invalidate the visible catalog and expose a
fixed error. Pending login completion is correlated with login ID/generation; timeout,
cancel and disposal retire stale callbacks. Official device URLs are allowlisted.

Login accepts an explicit browser or device-code method; omission preserves device
authorization. Both use the same official account owner and correlated lifecycle.
Only the shared validated official browser OAuth URL and its local loopback redirect
cross the boundary, without rewriting parameters. Device-code acquisition failure
uses the fixed `device-auth-unavailable` category, never a raw server error. Browser
login does not automatically fall back, open a browser, execute a task or switch auth.

Each turn resolves and snapshots its exact API or subscription configuration. The
subscription process removes inherited API credentials, uses the official OpenAI
provider, checks the managed account and discovered model/effort before dispatch.
Known cross-authentication thread resumes fail before dispatch with a new-task hint;
existing thread mappings and history are preserved, and no input is replayed or forked.

The optional `generateTitle` port samples an exact completed native thread/turn using
the frozen original model selection and authentication source. It accepts a correlated
trace context and abort signal. It validates the trusted mapping, resumes that same
thread and calls official `thread/sample` with MCP disabled; it never creates a new
thread, turn, input receipt, user message or tool execution. Empty or attempted-tool
samples return null. Source mismatch, unsupported sampling, authentication failure,
timeout and cancellation reject safely without provider fallback or input replay.
The sampling connection holds the same session `active.lock` as foreground execution.
New locks record owner/child PIDs and an uncertain-spawn marker. Recovery requires
all recorded processes to be proven absent; old empty/corrupt locks, live children
and uncertain spawns remain blocked for inspection. Recovery never replays input.
A new foreground execute on this executor cancels its pending title and awaits
connection/lock cleanup first; external active locks cause title sampling to skip.
Only one title operation can exist per executor, with a 60-second maximum lifetime.

Both desktop continuous and mobile replayable clients use the same account owner and
existing Host/CLI command boundary. No browser credential store is introduced. See
`docs/specs/codex-chatgpt-subscription.md` for product behavior and acceptance.

Native child execution stays in official Codex. The same transport observer accepts
legacy spawn tool items and official `subAgentActivity` started items, whose item ID
anchors the existing Agent row and whose thread ID establishes the child relation.
Only active trusted parent items establish children. Other activity kinds are not
turn outcomes; child turn terminals remain authoritative. Core alone persists child
sessions and emits existing product facts for desktop continuous and mobile replay.

Child turn start publishes immediately. For official versions that omit custom tool
items from live notifications, the adapter incrementally reads only an already
trusted child's official rollout path, bound through thread/read and constrained
to the managed sessions directory. Explicit parent spawn message arguments provide
the task input; function/custom call IDs pair visible inputs and results. Instructions,
reasoning and encrypted content are excluded. Reads serialize with native messages,
wait for the child's turn identity, drain before its terminal and stop on disposal.
Core's existing child writer persists these facts and exposes bounded running Bash
output through the existing ToolCallProgress contract.

The observer decodes one valid `c2a-msg-v1:` UTF-8 Base64 layer at its display
publication boundary: child prompts, individual user text blocks and Agent card
prompts/descriptions. Invalid, unknown and unmarked text stays unchanged. Original
native relations and execution arguments remain untouched; restoration republishes
through the same boundary without recursive decoding. Core persists the resulting
display values for both desktop continuous and mobile replayable clients. Existing
Core history is not rewritten. See the native executor spec for bounds and evidence.

## Persistent effort capability

The installed Codex executable, not a provider string or a version comparison,
owns Persistent support. Use the existing bounded offline bundled catalog and
its binary-identity cache. Only exact model IDs declaring the effort qualify;
context-window template matching never grants the capability. Account turns
also require the live subscription model/list check. Check at dispatch even
without a context-window override; fail before sending any input, never downshift.

    Host runtime/capabilities (opt-in) -> installed CLI -> model IDs only
    desktop / Web draft -> intersect with provider levels and project engine
    frozen selection -> CLI recheck -> account check if needed -> turn/start

The probe must not sign in, contact a model, or return paths or prompts. Old
Hosts and failed probes expose no Persistent level. Only a current Host's
selection read may update the composer. Keep the saved intent; a previously
selected unsupported level requires explicit reselection. No new session
events, persistence or stream/replay semantics are introduced.
