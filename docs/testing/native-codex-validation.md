# Native Codex validation — 2026-11-03

## Native manual compaction and local latency diagnostics

The Codex 0.170.0 isolated loopback probe resumed the same thread in a fresh
process and verified that `thread/compact/start` returns an empty ACK. A
matching `contextCompaction` item completed before the successful turn
terminal. This probe used synthetic responses, not paid inference or a live
user profile.

Native timings extend the opt-in local TTFT diagnostics. They distinguish
local dispatch and ACK from provider latency (which the stdio protocol does
not expose here), and distinguish the first parent text, first real parent
tool, and the client's first matching frame. Missing stages are not zero-
duration stages. The diagnostics contain timing and status, not prompt or
tool output content. Full desktop measurements and controlled real-provider
comparisons are still needed to attribute the reported slowdown.

## Long-session latency: direct offline control

An isolated Codex 0.170.0 app-server rerun used fixed synthetic SSE on
loopback and generated 4 or 32 seed turns. Each arm had 10 samples. Median
measurements in milliseconds (request sizes in bytes):

| Seed turns | Process | Sample start → first text | `turn/start` → first text | Request bytes |
| --- | --- | ---: | ---: | ---: |
| 4 | Warm | 39.19 | 39.19 | 38,324 |
| 4 | Fresh + resume | 206.58 | 38.84 | 38,333 |
| 32 | Warm | 34.23 | 34.23 | 100,394 |
| 32 | Fresh + resume | 207.40 | 35.06 | 100,403 |

Fresh samples start before spawn; warm samples start before dispatch. The
fresh path cost in this fixture did not grow materially with the tested
history lengths, even though the outgoing request body grew by about 2.6×.
This is a direct stdio control, not a desktop TTFT or a provider cache test.
Do not use it to rule out larger histories, real inference, provider queuing,
automatic compaction, or the UI path. No paid inference or personal histories
were used. Local evidence: `evidence/codex-stdio-PvMpPV/result.json` outside Git.

## Local prompt/video build and activation — 2026-11-14

Production CLI and desktop builds from `f88ad3c0` completed and were staged as
`versions/codex-prompt-video-f88ad3c0`. The archive matches the new Host/renderer
build, includes the prompt field and native-video file path, strips sourcemaps,
and preserves 12 unpacked native dependencies and the existing native EXE launcher.

Packaged Electron/CLI plus official Codex passed the five-turn prompt fixture:
missing → formatted Unicode A → B → whitespace → empty, on one mapped thread.
Native base instructions retained the same SHA256; project/developer/skill and
delegation instructions stayed present, desktop/Web projections agreed and cold
reads caused no inference. Caller-stack observation confirmed five native prompt
resolver calls; two separate existing Shell initializations also occurred across
startup and cold restoration. The initial fixture's scope-count failure and
old/new controls are documented below. Evidence:
`packaged-codex-prompt-1113-Y3s363/report.json` outside Git.

The packaged video fixture uploaded 190137 bytes in three V4 chunks, then drove
three same-thread turns, including a cold CLI restart. Native tools read the same
generated original file each time with exact byte count and SHA256. Desktop/Web
user rows retained the original artifact reference, filename, MIME and byte count;
native path instructions did not replace user text or appear as new attachments.
The provider received no video base64, cold reads caused no inference, and only
one managed original file remained. Evidence:
`packaged-codex-video-1114-aBOGFQ/report.json`. These synthetic fixtures establish
transport and tool access, not playable-video perception, a physical upload UI,
public relay behavior or paid inference.

Local activation and post-activation hash checks passed. Installation metadata
selects `f88ad3c0` for both desktop and CLI on the next complete exit and relaunch.
The data root and native launcher are unchanged; the previous version is retained.
All 45 previously observed installation processes were still running immediately
after activation. No user session was restarted, lock cleared or input replayed.
CLI SHA256: `8748fb2739b243c6556e166bf690862077e1a6b1dd1b71597726735d3c68f710`.
Archive SHA256: `05efe26a75ed3639a7efb437c754d82cf1fed3c3ae568d7414f060d66409c178`.
External evidence: `codex-prompt-video-install-f88ad3c0` including stage,
aggregated runtime acceptance, activation, backup and post-activation reports.
GitHub installers and the official hosted frontend were not updated.

## Original video file attachment transport — 2026-11-14

An isolated official Codex 0.166.0 probe rejected `video`, `localVideo`, `file`
and `input_video` with RPC -32600 and zero model requests. An image containing
a video data URL became a fixed omitted-image notice; a bare mention omitted
the path. Explicit text preserved the original file path. A synthetic native
tool round-trip read a temporary 24-byte header fixture and returned its exact
SHA256. That read case used an explicit permissive sandbox; ordinary native
approvals were not bypassed in the integration. This verifies file access,
not video visual understanding or the Codex desktop client's upload pipeline.
Evidence: `codex-video-probe-1114-dbIOTf/report.json` outside Git.

The adapter now materializes original video bytes with bounded writes under the
session lock and supplies a clearly labeled local-file text reference. Regression
checks passed 222/222 for adapter, notification budgets and video storage, including
mixed image/text/video ordering, local/Web source independence, same-thread resume,
strict media validation, multi-chunk byte preservation, cancellation cleanup and
refusing a redirected attachments directory. Existing V4 attachment checks passed
30/30. Root and CLI typechecks passed; root lint has 83 existing warnings and no
errors. Full CLI lint retains the same one unchanged line-count error and 75
warnings documented below. Architecture reported zero violations.

Packaged prompt/video acceptance and local installation are recorded above;
these source checks alone do not establish an installed update.

The first packaged prompt fixture failed because it asserted one total
`user-execution` read on the first turn. A read-only external stdout observer
classified the real caller stacks: existing Shell initialization reads once,
and the native turn resolver reads once. Three-turn old `42563e27` and candidate
`f88ad3c0` controls both yielded `[2, 1, 1]`, with the old collaboration resolver
replaced at the same call site by the combined prompt/collaboration resolver.
There is no new Host read. The fixture now distinguishes caller roles rather
than accepting arbitrary extra requests. Reports outside Git:
`packaged-preference-reads-1114-2CsXr9/report.json`,
`packaged-preference-reads-1114-vNy6oC/report.json`; the initial failed fixture
`packaged-codex-prompt-1113-CWq5G1` is preserved.

## Supplemental Codex prompt — 2026-11-14

Settings, Host runtime-preference transport and the native executor share one
bounded `codexPrompt` definition. Each admitted turn reads preferences once and
freezes the value before resource discovery. Five isolated official Codex 0.166.0
turns on one thread verified default, formatted Unicode text, next-turn update,
whitespace clearing and empty clearing. Native base instruction hashes stayed
identical; developer, AGENTS, skills, delegation and MCP warning instructions
remained present. Invalid length/NUL were rejected before execution. The fixture
used localhost synthetic Responses with dummy credentials, without paid inference.
Evidence: `codex-prompt-runtime-1113-a7qkxB/report.json` outside Git.

Shared browser acceptance passed 13/13 cases covering desktop/mobile widths,
English/Chinese, light/dark themes, save/reload/clear, failed-save draft retention,
unrelated broadcasts, prompt boundaries and existing resource-list behavior.
Two additional representative screenshots verified the prompt field itself.
The settings privacy fixture also checked that save and corrupt-JSON diagnostics
omit prompt text. Adapter and notification-budget checks passed 211/211;
protocol/runtime-configuration checks passed 177/177. Root typecheck and all 34
CLI typecheck tasks passed. Root lint
reported 83 existing warnings and no errors; full CLI lint still fails on the
unchanged 809-line `cold-event-merge.ts` (one error, 75 warnings and five admitted
upstream line-count diagnostics). Architecture reports zero violations.

Packaged installation and video attachment compatibility are separately recorded
above; these source checks alone do not establish either result.

## Child command-output notification bursts — 2026-11-12

Two inspected incidents reported `NATIVE_CODEX_EVENT_BACKLOG_LIMIT` with reason
`count`, 1024 pending notifications and only 263764 / 305939 serialized bytes.
The corresponding official process logs recorded hundreds of child command-output
notifications per second. This is evidence of local queue-count exhaustion;
neither the 32 MiB byte limit nor a process heap crash was observed for those
failures. No original conversation was replayed.

An isolated official Codex process with local deterministic Responses reproduced
the failure on `97e89627`: a real child command emitted 2600 lines (31200 bytes)
behind a deliberately blocked consumer, exhausting 1024 entries / 238291 bytes.
The fixture used dummy credentials, a separate Codex home/workspace and three
local HTTP requests, without paid inference or changes to the running client.
The fixed adapter received all 2600 real command-output deltas, retained exact
4096-character running tails and byte/line totals, and produced final output with
the expected SHA256. A separate official-binary run cancelled after more than
1024 output deltas with `AbortError`, without a backlog failure or input replay.
Wire counting instrumentation was confined to the temporary fixture bundle;
official TRACE history can be pruned and is not a complete event counter.
External evidence: `child-burst-1112-5jEw57/report.json`,
`child-burst-1112-BJrmOa/report.json` and
`child-burst-1112-aHNvnw/report.json` in the local validation directory.

Focused adapter regressions passed **205/205**, covering exact UTF-8 JSON and
surrogate accounting, 16 KiB batch limits, immutable active entries, startup and
blocked child output, lifecycle/request/filtered-notification barriers,
question/periodic-observation ordering, cancellation and genuine count/byte
overflow. Core executor and isolated 384 MiB heap regressions passed **109/109**.
Root and CLI typechecks passed (34/34 CLI tasks). Root lint passed with 83 warnings
and no errors. Full CLI lint reported one existing `max-lines` error in unchanged
`bootstrap/src/zcode-protocol-v4/cold-event-merge.ts` (809 lines), 75 warnings and
five admitted upstream diagnostics. Its working-tree blob equals `97e89627`;
this check is reported as failed, without changing unrelated code or policy.
The final architecture check reported zero violations. Focused adapter lint
reported no errors and five existing warnings in the pre-existing test file.

The staged production CLI from `42563e27` passed official-binary loopback checks
through the packaged Electron runtime. The burst check observed more than 1024
native output deltas, live child output before completion, equal desktop/Web tool
rows, exact ordered 54600-byte final output, and duplicate-free cold restoration
without inference. Cold comparison excludes reconstructed timestamps and
lifecycle-only input metadata; stable tool identity, name, state, command/code
and full output are verified. Separate tool-only child completion/cancellation
checks and the 1600-reasoning-delta regression passed with the same CLI hash.
These checks do not cover a physical GUI, public relay or paid provider.

An initial tool-only child check timed out once; its first executed tool was
already persisted within about one second. The old-version control and subsequent
candidate completion and concurrent cancellation checks passed. No production
code changed between those candidate runs. The initial live-display timeout
remains unexplained and is not claimed fixed by this queue change. The failed
fixture and diagnostic records are preserved alongside the successful reports.

Local activation now selects `versions/child-burst-1112-42563e27` on the next
complete desktop exit and relaunch. The current desktop and shared CLI were not
restarted, no original input was replayed and the previous version is preserved.
CLI SHA256: `c6731d1867761d9004a35731246469aa780566799fad76e9333b0c7694bf9b49`.
The desktop archive and native EXE launcher retain their prior hashes and the
existing data path. Evidence outside Git: `child-burst-1112-install-42563e27`,
`packaged-child-burst-1112-vs8EAg`, `child-tool-live-runtime-o9Dajd`,
`child-tool-live-runtime-tLVsEZ`, `event-admission-runtime-62ksMS` and the failed
`child-tool-live-runtime-N7IMgK`. GitHub installers were not replaced.

## Preview 4 package publication — 2026-11-05

Release `v3.17.1-codex.4` packages immutable source `51592364927bae80336110458523a984820df2b7`. Windows x64 was freshly rebuilt through the complete standard `pnpm bundle:desktop -- --os win --arch x64` entry with production backend and Preview identity. The final invocation exited 0, including runtime dependencies, native resources and installer-size gates. A prior foreground invocation was interrupted before NSIS completion and is not counted as a successful package. The complete published NSIS EXE is 198,651,284 bytes; SHA256 is `587624ee92dc5f5c12951460c88265902c2f04dc63f69645102060174ff03aee`, matching the GitHub Release asset digest and `SHA256SUMS-win-x64.txt`.

Archive inspection matched embedded commit `51592364`, the new resource/settings/warning/stability features, all seven 16–256 px 32-bit icon frames and the executable icon resources. Compiled MCP sync, skill sync and automatic delegation defaults remain false. No private launcher or MCSM skill directory is included. CLI SHA256 is `6b8942ef7ff292996f8a4fb688d6abb553f364e188e99154924e16eff1dc1bfe`; archive SHA256 is `6cca4a8399ad7655143ca0eea7824cac15258f7742af6cf1116342e8acee9088`.

An isolated runtime check used the freshly packaged Electron executable and CLI with an isolated standard HOME/USERPROFILE and without ZCode-specific storage/data/home overrides, to verify original user `.zcode/cli/config.json`, `.zcode/skills` and `.agents/skills` discovery. It also passed selected/excluded skill behavior, incompatible MCP filtering, non-blocking package warnings, refresh, sync-off behavior, unchanged ordinary ZCode catalogs and unbound drafts, metadata-only output and byte-identical source files. No installed application, live session lock or real user configuration was changed. This checks the packaged CLI and resource paths, not a clean-machine installation or full packaged GUI run.

The same-source Actions run [41965823678](https://github.com/e0gd/ZCode-Codex/actions/runs/41965823678) successfully built macOS arm64, macOS x64 and Linux x64. Their three publication jobs verified source-tag identity and artifact checksums before uploading to this Release. The Windows Actions job failed while GNU tar interpreted the npm archive's `D:` path as a remote host; the Release Windows asset instead uses the successful local standard build above. The workflow's aggregate failure therefore does not describe the uploaded Windows installer result. All nine installers/archives and four per-platform manifests are published. Anonymous downloads of all four public manifests matched all nine Release asset digests and filenames. During upload, one early manifest check observed an incomplete concurrent macOS upload; the final completed-set check passed. Transient local download-domain resets/timeouts were observed and are separate from build results.

An optional full anonymous Windows re-download was not completed on the slow local download connection, and its validation helpers were stopped. It is not counted as a full download verification. The completed package-integrity evidence consists of the full local EXE checksum, the matching uploaded GitHub asset digest and all four anonymously downloaded public manifests.

The source push passed root lint (0 errors / 83 existing warnings), schema/stale-document gates, architecture (zero violations), architecture-tool regressions and 233 affected engineering tests with one platform skip. Root typecheck and the native/CLI/browser results and four original-directory bootstrap failures are recorded below. macOS/Linux desktop runtime, physical-phone/public-relay use, real ChatGPT authorization/inference and clean-machine installation remain unverified. External evidence: preview4-source-push-final.log, preview4-windows-bundle-final.log and status JSON, preview4-windows-audit.log, preview4-packaged-runtime.log, preview4-public-manifests-final.log and release4-windows build/runtime/public-manifests reports. Machine-specific evidence is not packaged or committed.

## Preview 4 pre-publication checks — 2026-11-05

The final resource/settings/package-warning working tree passed root typecheck, 211/211 native adapter/resource/account/process-lock regressions, and the previously recorded Core and browser acceptance. A fresh six-file bootstrap run passed 187/191; its four failures were the same prompt-completion, goal and two fork cases described below. A byte-identical copy of the current bootstrap source, tests and helpers, using the same installed dependencies and Vitest 4.1.7, passed the full protocol suite 124/124 in a new isolated directory. This does not turn the four original-directory failures into passes or establish their root cause. No timeout or production behavior was changed for this comparison. Evidence: preview4-bootstrap-tests.log and preview4-protocol-isolated-same-runner.log in the external validation directory.

The public package must preserve the original system home and project resource paths, a separate managed Codex home, and initially disabled MCP/skill synchronization and automatic delegation. It must not incorporate the validation machine's portable launcher, private skill files or independent Data directory. Build/upload and package inspection results are recorded separately after completion; this section does not claim an installer has already been published.

## Named MCP synchronization errors — 2026-11-05

The generic native MCP conversion failure hid the rejected server and grouped unrelated causes. Host preflight and adapter conversion now identify a bounded, escaped configuration/plugin server name and a specific static field reason, without serializing configuration values. Seven new adapter regressions failed before the fix and passed after it; the combined native/resources/account/process-lock suite passed 204/204. Four isolated invocations extracted from the actual Host callback verified authentication, OAuth, unsupported transport and invalid conversion errors, escaped names and absent secret sentinels. Root and adapter typechecks passed; root lint reported 0 errors / 83 existing warnings; architecture reported zero violations. Evidence is stored outside Git under mcp-named-error-\* logs in the validation machine's CodexGitSetup directory.

## Follow-up source fixes and authentication limits — 2026-11-04

The development branch includes `c40d750a` (native session title summaries, detailed below), `12d30272` (encoded child task display) and `01a569d0` (desktop browser OAuth). These commits are newer than the public `v3.17.1-codex.2` attachments. The locally updated portable application does not update public installers.

For `12d30272`, adapter regressions passed 174 cases and Core native-turn regressions passed 90. An isolated real Codex/packaged CLI run used the exact `c2a-msg-v1:OTErNzg95aSa5bCR` spawn input and verified readable `91+78=多少` labels/input, live tool progress, equivalent desktop-continuous and web-remote-replayable snapshots, refresh, completion and duplicate-free cold recovery. Invalid envelopes and ordinary outputs remain unchanged; existing Core history is not bulk rewritten.

For `01a569d0`, 207 affected adapter cases, 18 account/catalog bootstrap cases and 43 browser cases passed. Browser coverage includes desktop/mobile widths, Chinese/English, both themes, browser/device methods, cancellation, remote-owner gating and rejected URLs. Two representative screenshots were visually inspected. Root and CLI typechecks passed; root lint had 0 errors / 83 existing warnings, CLI lint 0 errors / 73 warnings and 7 admitted upstream line-count diagnostics; architecture checks reported zero violations. The normal pre-push hook passed, including 233 affected engineering tests with one platform skip.

The installed Codex executable was discovered successfully, and official account/read returned signed-out. An isolated real-binary device login request returned HTTP 403. The rebuilt packaged runtime successfully started browser OAuth, polled its pending state, cancelled it, classified the device failure and retried browser login; it never opened the URL or authorized an account. A subsequent user screenshot of the actual official browser page returned `unsupported_country_region_territory`. Thus real account authorization and subscription inference remain unverified; the observed access-region rejection is an official service restriction that this integration cannot remove.

A separate local icon audit found the custom portable launcher's icon had only one 32×32 low-color frame. Standard Windows package resources and the original ZCode executable have matching seven 16–256 px, 32-bit frames. Two local shortcuts were pointed to that full-resolution icon. The launcher/shortcut files are outside Git; this is not a source or public Release change.

The upstream failure comparison and earlier controlled source-desktop acceptance below are retained as baseline evidence. The current project-level dual-engine implementation has separate checks and controlled desktop results described first, including recovery of both engine types after a full process restart. These results do not establish release readiness, live-provider inference, or phone behavior.

## Native session title summaries — 2026-11-04

Root cause: the native branch returned from `executeTurn` before the ordinary title sidecar was scheduled. The protocol host already enabled title generation; no new frontend setting was needed. Codex now samples the first completed native turn through optional `thread/sample`, preserving its admitted provider/model/authentication and original source turn. Existing Core normalization, custom-title/first-input-edit protection, persistence and `SessionTitleUpdated` projection handle the result. Short inputs, child sessions, disabled settings, later turns, failed/empty samples and unsupported official versions keep their existing title. Older conversations are not bulk-renamed. The feature is newer than the published `v3.17.1-codex.2` packages.

Controlled regression evidence: Core native execution/persistence/model-context/off-peak title suites passed **174 tests**; adapter suite passed **141 tests** including subscription/API source preservation, exact-source validation, no new task turn/receipt, cancellation and title-lock preemption by a new foreground input. Existing bootstrap title metadata projection and hidden title-model events each passed their targeted case. Root typecheck/lint and CLI typecheck/lint passed (root 83 warnings; CLI 73 warnings plus 7 admitted unchanged upstream size diagnostics). Final architecture check reported zero violations.

An isolated official Codex **0.166.0** process against a local dummy Responses server passed normal title sampling, a malicious tool-call response returning null without execution, mismatched-source rejection before a model request, and cancellation of a held request. The rollout contained exactly one task turn, with no replay or additional task input receipt. `thread/sample` inherited the completed thread context (8 → 11 input items in the fixture); this is not a context containing only the first user input. The fixture's request omitted `tools` rather than sending `tools: []`; the demonstrated guarantee is that sampling does not execute the attempted tool. No real subscription account or paid-provider inference was used. Final evidence after lock changes remains outside Git in `CodexGitSetup/native-title-sample-final.log` and the isolated `native-title-sample-oisl8o` fixture report.

## Revisions and environment

- Upstream: `a60ba6a7e5a06742270ca605f5d2cc2766afa7e1`.
- Migrated executor baseline: `native-codex`, `50a0510ff360ef946c03809b2cf0952738ca7302`; the project-engine changes validated here are recorded in the subsequent feature commit.
- Windows x64, Node.js 24.14.0, pnpm 10.33.2.
- Desktop: source build, Electron 44.7.0, official Codex CLI 0.166.0.

## Project-level dual-engine validation

The current user flow is **Create project → Execution engine → ZCode / Codex**, with ZCode selected by default. The saved engine is fixed and read-only in the project editor. Existing projects without the field and conversations without project ownership use ZCode. Every session in a Codex project must use official Codex, including cold recovery; project membership, rather than cwd or process environment, determines routing. Same-directory projects may select different engines. Restoring a project preserves its choice, and cross-engine task moves are rejected.

Users install Codex separately. Codex uses the provider/model configured in ZCode, currently OpenAI Responses with an API key. The owning Host locates the executable when needed and uses independent Codex storage. Ordinary use does not require workspace environment variables; explicit executable/home overrides remain available for deployment and isolated tests. Missing Codex and unsupported API configuration must fail explicitly without switching engines.

The new PE01 desktop E2E case in `conversation-session-virtual-project.test.ts` covers the default selector, two engines saved for the same directory, read-only editing, persistence after renderer refresh, and a subsequent new project's ZCode default. It does not by itself prove executor routing or full-process restart recovery.

Current root typecheck, lint, schema, and architecture checks passed. Targeted CLI tests passed 197 cases, and core executor tests passed 46. The full CLI run reported 37 successful package tasks out of 45, with eight test packages failing. Some adapter failures have the upstream comparison recorded below; the other failures have not been attributed to upstream or this change. The full CLI suite is not reported as passing.

An external ten-scenario runtime validation passed migration, old-task ownership, restore, and move cases. Review identified that legacy directory-based ownership could associate an imported ZCode task with a Codex project. The fix restricts those legacy candidates to ZCode projects; current session routing still reads the reserved task's actual project membership. Host commands rejected engine mutation and cross-engine task moves.

The current desktop run used the source renderer, Host/CLI, official Codex, and a local Responses fixture with dummy credentials. It observed:

| Scenario            | Observed result                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Project creation    | Real UI created a default ZCode project and a selected Codex project with the same cwd                                                      |
| Directory selection | Native picker results were substituted through the renderer's React platform context; the real browse/save/folder-trust flow then completed |
| Editing             | Both saved project engines appeared read-only                                                                                               |
| ZCode routing       | A real ZCode conversation completed through the ZCode engine                                                                                |
| Codex routing       | Two separate sessions in the Codex project completed through official Codex                                                                 |
| Routing evidence    | Official rollouts and thread maps contained exactly two Codex sessions, both belonging to the Codex project; the ZCode prompt was absent    |
| API configuration   | Both used the ZCode-selected `gpt-5.4` model, `low` reasoning, and a dummy API key                                                          |
| Storage             | Default Codex home was `<Host base>/.zcode/codex-home`; the original `CODEX_HOME` was unchanged                                             |

The native operating-system picker itself was not exercised. These controlled actions provide evidence for the current flow; they do not mean the checked-in PE01 WebdriverIO case was run end to end.

The standard `pnpm dev:desktop:test` command completed its full build. Three isolated startup attempts then stalled in the existing ARMS `getPath(userData)` initialization. The successful checks above used that same build, Vite, and an actual `electron.exe . --user-data-dir=<isolated profile>` launch without an Electron wrapper. This round therefore does **not** establish successful standard-command startup. The earlier standard-entry smoke result below remains historical evidence for its original revision and setup.

Full-process restart recovery for the current project routing **passed**. After restarting the complete desktop, Host, and CLI process tree, the real UI opened the original Codex session and original ZCode session and submitted `ACCEPT_RESUME` to each. Both returned `RESUME_OK`. Fixture requests six and seven recovered the respective original nonce from the actual current assistant history; the fixture recorded zero errors. Both original Codex thread-map IDs remained unchanged, with no new threads and no ZCode rollouts. Project editing remained read-only with the saved engine, and a subsequent new-project form still defaulted to ZCode.

Test processes have been cleaned up. All 18 original ZCode/Codex processes remained alive with their original creation times; all three protocol/Explorer registrations matched their pre-run snapshots, and the test listeners on ports 5174 and 9229 were gone. Current desktop missing-executable failure, live-provider behavior, phone/remote recovery, and installation/packaging are not claimed as passed. The earlier completed workspace-selection runs below remain baseline evidence for their original scope.

## Original adapter failures

Both checkouts used the same toolchain, `--maxWorkers=2`, and separate isolated homes and application data directories. The 16 originally failing test files are unchanged by the feature migration.

| Comparison                                   | Upstream                            | Feature branch                      |
| -------------------------------------------- | ----------------------------------- | ----------------------------------- |
| All 448 cases in the 16 files                | 363 passed / 30 failed / 55 skipped | 363 passed / 30 failed / 55 skipped |
| Exact-name rerun of the original 27 failures | 5 passed / 22 failed                | 5 passed / 22 failed                |

The failed case sets matched. There was no branch-only reproduction among the original 27 cases in this environment. This establishes upstream presence of the reproduced failures, not their complete root causes.

Of the original 27 cases, 21 failed in both rounds. A concurrent Node-fallback rename case passed in the broad round and failed with `EPERM` in the exact-case round in both checkouts. The following five original failures passed in both rounds in both checkouts and remain classified as **unreproduced**, not fixed:

- Completion/timeout/abort race.
- Slow command preparation timeout budget.
- Cross-process OAuth incident replay.
- Runtime process telemetry.
- Concurrent session database migration.

Evidence includes POSIX path and permission-bit assumptions on Windows, environment-key casing differences, shell behavior, and SQLite cleanup reporting `EBUSY`. Some shell and symlink cases need further diagnosis before assigning a root cause. The broad round also exposed nine additional OAuth failures identically in both checkouts; their mechanisms were not investigated and they are excluded from the exact-27 conclusion.

The original full-suite invocation used different concurrency and conditions. This comparison does not prove that intermittent failures are resolved or that the entire adapter suite passes.

## Source-desktop acceptance

The actual execution chain was:

```text
source Electron UI → source Host/CLI → official Codex CLI → loopback Responses fixture
```

Playwright operated the real desktop window. The local fixture supplied deterministic responses and tool requests; the official Codex process executed the tool. No live provider credentials or paid inference were used.

| Scenario               | Observed result                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat                   | UI displayed the fixture reply with a random marker; captured HTTP request selected `gpt-5.4` and `low` reasoning                           |
| Model/reasoning switch | Actual UI selector changed the same session to `gpt-5.3-codex` / `high`; HTTP capture confirmed both fields                                 |
| Tool approval          | Official Codex requested approval for a read-only `Get-Content`; desktop showed the approval UI and accepted **Allow once**                 |
| Tool execution         | Official Codex rollout recorded the isolated file marker and exit code 0; the fixture received the matching function output                 |
| Stop                   | Clicking Stop closed the held streaming response before completion; UI showed Stopped and retained partial text                             |
| Full restart           | Desktop and Host were restarted; the original sidebar task restored history and stopped partial text                                        |
| Continue after restart | Same ZCode session and official Codex thread resumed; fixture recovered the original random marker from the new request's assistant history |

The evidence verifier passed all eight assertions. Six HTTP requests used dummy credentials, the fixture recorded no errors, and one official Codex rollout covered the session before and after restart. Chat, approval, stop, and restart screenshots were also visually inspected.

## Initial acceptance isolation

Test homes, Electron storage, ZCode storage, workspace, and `CODEX_HOME` were isolated. A temporary wrapper outside the repository set Electron paths before importing source main, disabled the application's fixed debugging port, and intercepted protocol/context-menu registration. Test provider configuration used the repository's E2E helper with dummy credentials.

The first launch temporarily rewrote Explorer folder/drive menu registration before that interception was added. Both menu definitions were restored to the inspected installed ZCode definitions. There was no pre-run snapshot of those menus, so exact original menu preservation cannot be claimed. The `zcode://` association matched its pre-run snapshot, all 16 original ZCode processes remained alive with unchanged creation times, and the test desktop and local fixture were stopped after acceptance.

The wrapper was used for that acceptance. The separate standard-entry run below establishes startup without it. Installation/packaging, approval denial, live-provider behavior, and phone/remote reconnection remain unverified. No test wrapper or machine configuration is shipped in this branch.

## Standard development entry follow-up

A second isolated run invoked the published root command, `pnpm dev:desktop:test`, through the local Node/pnpm toolchain. It used a fresh test home, application storage, workspace, and Codex home, with the same dummy provider fixture. The normal script prepared missing native search tools, built the Agent and plugins, ran tsup and Vite, then launched `electron.exe .` from `packages/desktop`. There was no Electron wrapper, injected module, registration interception, or altered debugging-port behavior. Playwright attached to the existing default debugging port after launch.

The source renderer loaded from `http://localhost:5174/`. After completing the real onboarding Skip controls, the desktop opened the isolated workspace and:

- Sent chat through the real Host/CLI and official Codex, receiving a random fixture marker. HTTP capture confirmed `gpt-5.4` / `low` and dummy authentication.
- Displayed the actual read-only tool approval, accepted **Allow only this time**, and received `TOOL_DONE`.
- Recorded `NATIVE_DESKTOP_TOOL_MARKER` and exit code 0 in the official Codex rollout. The fixture received the corresponding tool output, recorded three requests, and reported no errors.

These startup/chat/tool checks passed, with observations that prevent describing the development UI as issue-free:

- The default React Scan performance toolbar overlapped Send and blocked its mouse click. Pressing Enter in the composer submitted successfully. Vite configuration supports disabling that development tool with `ZCODE_REACT_SCAN=0`; that disabled configuration was not separately launched in this run.
- Built-in provider refresh failed and retained local configuration. The explicitly configured local provider remained usable; live built-in provider behavior was not verified.
- A task-index `meta_json` validation warning appeared. Its root cause and effect on task indexing were not investigated by this startup smoke test.

No product source was changed. After closing the desktop, all test processes and listeners on 5174/9229 were gone. The standard launch temporarily changed the protocol and Explorer menus; all three registrations were restored and matched their exact pre-run snapshots. All 18 pre-existing ZCode/Codex processes remained alive with matching creation times.

## Local evidence

### Image upload follow-up

The native path previously rejected all attachments after Core had already resolved and persisted them. Core now forwards resolved content blocks through the native port; the adapter maps image data URLs to Codex image inputs, and rejects failed resolution or unsupported media before dispatch. Existing admission, file-part persistence and thread ownership are unchanged.

Focused regression results: adapter **78/78**, Core native-turn executor **51/51**. Coverage includes image-only turns, ordered multiple images, uploaded artifact resolution, local-file resolution, persisted user file parts, rejection before spawn and same-thread resume. Root and CLI typecheck passed; root lint reported 0 errors / 83 warnings, CLI lint 0 errors / 73 warnings plus its admitted upstream line-count diagnostics. An additional prompt-attachment suite run exposed two Windows path expectation failures in the unchanged `prompt-attachments.test.ts`; that broader suite is not reported as passing.

Two isolated runtime checks used official Codex 0.166.0 and a loopback Responses fixture with dummy credentials. Direct adapter execution delivered the exact image data in text-plus-image and image-only requests on the same thread. The packaged Windows CLI was then run using its packaged Electron Node runtime and trusted Host preference selecting Codex: `v4/attachment/begin` → `chunk` → `commit` → `sendText` delivered uploaded bytes to the actual Codex Responses request. After stopping and restarting the CLI, another image-only upload completed on the same mapped thread, with a `web-remote-replayable` snapshot showing success. Both captured image payloads matched the original PNG bytes. This validates packaged upload/runtime/replay integration; it does not establish live-provider inference, external relay connectivity or physical phone acceptance.

Local follow-up evidence is retained under `%LOCALAPPDATA%/CodexGitSetup/`: `native-attachment-*.log`, `native-image-runtime.log`, `image-runtime-*/report.json`, `packaged-image-upload.log`, `packaged-image-upload-*/report.json`, `native-image-desktop-build.log` and `native-image-package.log`. Test homes and Codex threads are isolated from the live installation.

### Web project-engine follow-up

The shared production `ProjectEditor` already exposes the engine selector during creation and deliberately keeps it read-only for existing projects. A browser fixture now exercises that component with only the service boundary controlled: 390 px touch and 1200 px mouse, light/dark themes, Chinese/English. All **8/8** cases passed: default ZCode, select Codex, folder confirmation, save request with the Codex engine and chosen root, and read-only Codex when editing. Evidence: `mobile-engine-browser.log` and the ignored `packages/desktop/.e2e-artifacts/project-device-baseline/engine-*.png` screenshots.

The production Web frontend build passed independently. A desktop package cannot replace static assets hosted at the official remote-control website; deployment of the branch frontend and its access URL still require separate verification. These browser tests do not establish which frontend a user's phone is currently loading, nor do they change the immutable project-engine contract.

### Official remote new-task follow-up

The project-navigation service returns `executionEngine` with its prepared directory. The desktop's strict `project-workspace-prepared` response schema omitted that optional field, rejecting valid navigation results before the mobile workspace bridge could open. The red regression reproduced `Unrecognized key: "executionEngine"`. The schema now accepts only the optional `zcode` / `codex` values; legacy responses still parse, unknown values and extra fields still fail, and navigation requests cannot override the project engine.

The existing remote-task browser acceptance now runs actual navigation output through that Host response schema. Both the official `https://zcode.z.ai/remote/v4?app_version=3.17.1` assets and the source frontend passed **4/4** configurations each: Chinese/English and light/dark at 390 px. Project New task and the top New task button entered a draft with an editable composer. The top button retained the current project's Codex engine under the existing inheritance contract. Existing-task open, failed remote bridge without showing stale local history, successful retry, correct workspace identity, and bridge reuse also passed. Browser authentication, relay and service responses were isolated fixtures; no real user session received a message and no model request was sent. This establishes compatibility with official frontend assets, not physical-phone or live-relay acceptance.

Root typecheck passed, root lint reported 0 errors / 83 existing warnings, and the production desktop build passed. Evidence is retained outside Git as `remote-new-task-*.log`, with browser screenshots, navigation traffic and results under the ignored `.tmp/remote-task-open-e2e/{official,source}/` directories.

### Native question-button follow-up

Native questions previously had two missing paths: the adapter rejected `item/tool/requestUserInput` and ignored completed `agentMessage.questions`. Codex 0.166.0 also advertises `request_user_input` but rejects it internally in Default mode unless `features.default_mode_request_user_input=true`. An isolated official-binary run reproduced that rejection before the flag and completed after it. The adapter now normalizes both question forms into Core's existing AskUserQuestion broker, with explicit answers returned to the native question IDs. Async message questions continue on the same thread after the preceding native turn completes. Native questions have no automatic-continue timer, including Plan and full-access modes.

Adapter/Core regressions passed **139/139**; broker/projection regressions passed **360/360**. Coverage includes explicit waiting, choice/custom answers, multiple question IDs, cancellation/disconnection, async continuation, duplicated message completions, pending/resolved persistence, and suppression of the ordinary optional-question timer. The real official-binary check used a loopback Responses fixture and dummy credentials, advertised the question tool, received the supplied answer and returned `QUESTION_BUTTON_ANSWER_OK`. This binary check covers the RPC question path; async message questions were verified with controlled app-server notifications.

The checked-in browser acceptance runs real Core, broker and product projection through the production ElicitationDialog and submits its answer back into the broker. All **8/8** browser configurations passed, with **24** choice/custom/free-text flows across 390/1200 px, Chinese/English and light/dark themes. Pending screenshots were inspected. Each flow verifies that showing the card sends no answer, explicit user action returns the expected answer, and both live projection and event replay remove the pending interaction. An intermediate run under concurrent build load hit the browser's initial 30-second navigation limit; the final harness allows 90 seconds for initial Vite loading and passed all cases.

The Windows portable package also passed an isolated runtime check through its actual Electron Node executable, packaged CLI, v4 protocol and official Codex 0.166.0. A full-access session stayed pending until an explicit `resolveInteraction` command. Desktop-continuous and Web-remote-replayable subscriptions exposed the same question identity and choices without an automatic-resolution timer. The answer reached the next actual Responses request, which returned `PACKAGED_QUESTION_OK`; restarting the CLI restored the completed conversation with no stale pending interaction. This complements the browser click test without claiming a live relay or physical-device run. The packaged CLI SHA256 was `64794e960861bee3bfc250d57ec1904f17cf2c719bd66c98814936f83c747113`.

Root and CLI typechecks passed; root lint reported 0 errors / 83 existing warnings, CLI lint 0 errors / 73 warnings plus 7 admitted upstream line-count diagnostics. Architecture check passed with zero violations; the legacy CLI module is outside the managed dependency coverage. The desktop production build passed. These isolated checks do not establish paid-provider inference, external relay connectivity, or physical phone acceptance.

Local evidence: `native-question-focused.log`, `native-question-projection-tests.log`, `native-question-browser-final.log`, `native-question-final-*.log`, `question-runtime-*/report.json`, `native-question-desktop-build.log`, `native-question-package.log`, `packaged-question-runtime.log`, and `packaged-question-6eCzWT/report.json`. Browser screenshots are in the machine's temporary `zcode-native-question-browser` directory. The packaged runtime reuses the previous complete plugin/npm assets, whose source is unchanged, and replaces the CLI with the newly built bundle.

### Free-text question Host validation correction (2026-11-03)

Two failed native turns persisted an AskUserQuestion input with `metadata.source=native-codex` and an empty option list. Core and the existing free-text UI accepted that shape, but the desktop Host's shared reverse-RPC schema required at least one option and returned `Invalid user input request params`. Earlier browser and packaged question checks left that reverse request pending without validating it; their free-text coverage therefore missed the actual Host rejection. The shared transport now accepts an empty option array, while the ordinary AskUserQuestion tool retains its separate choice limits. Broker and browser fixtures now validate the actual Host schema before V4 resolution can win the race.

The existing mixed/free-text broker regression failed before the schema correction; afterward all **120/120** broker cases and **8/8** browser configurations (**24** choice/custom/free-text flows) passed. Root and CLI typechecks passed. Root lint reported 0 errors / 83 existing warnings; CLI lint reported 0 errors / 73 warnings and 7 admitted upstream line-count diagnostics. Architecture check reported zero violations.

A complete Windows desktop was rebuilt and packaged, including the Host. Package inspection confirmed that its Host matches the new build after the standard sourcemap-comment cleanup and differs from the previous installed Host. Its CLI SHA256 is `66cbf7a94496f7fb703e3e37c96b8f8dc830ee1af04f6b9f9dfe312510b78ae9`. Two isolated packaged-runtime checks used official Codex 0.166.0, model identifier `gpt-6.1-sol`, dummy credentials and a local Responses fixture: a pure-text question and a choice/text mixture emitted by the actual `request_user_input_async` tool. Both validated the production shared Host schema on reverse RPC, stayed pending until an explicit V4 answer, delivered all answers to the subsequent native model request, exposed matching desktop-continuous and Web-remote-replayable pending identities, and restored completed history without pending interactions after a CLI restart. This harness controls the Host-facing RPC endpoint; it does not launch the full desktop shell or establish live-provider, relay or physical-phone acceptance. Initial fixture attempts using the older `gpt-5.4` blocking tool did not support optionless questions; the final passing fixture matches the reported asynchronous question path and model family.

Evidence outside Git: `free-text-host-before.log`, `free-text-host-broker.log`, `free-text-host-browser.log`, `free-text-host-{types,lint,cli-types,cli-lint,architecture,package}.log`, `free-text-host-package-verification.json`, `free-text-host-runtime{,-mixed}.log`, and the referenced isolated `packaged-question-*/report.json` files. Activation requires a full desktop restart because replacing only the CLI leaves the old Host contract loaded. Previously failed questions are not automatically replayed or answered.

### Codex automatic delegation setting

Settings → Agent capabilities → Subagents now contains **Codex collaboration / Automatically delegate to subagents**. The executing Host's existing setting service owns `codexAutoSubagentsEnabled`, default false. Native executions pull it through `session/requestRuntimePreferences` before every execution, so existing desktop and Web/mobile sessions use the next-turn value without changing their engine or recreating the project. Off retains explicit delegation; on permits useful proactive delegation. This release adds the global preference only. The official hosted frontend does not acquire the new control from the desktop package.

Adapter regressions passed **85/85** and protocol/engine assembly regressions **125/125**. They cover absent-value compatibility, on/off refresh without materializing a second runtime, same-thread start/resume, unchanged user input and permission behavior, and failure before dispatch when Host lookup fails. The browser acceptance passed **8/8** configurations (390/1200 px, Chinese/English, light/dark), using the production control and real setting service in an isolated home. It covers default off, saved on after reload, failed-save feedback retaining the last saved value, successful retry, disk persistence and no horizontal overflow. A local data-state style makes the new Radix switch's checked thumb position visible; the browser checks the actual thumb movement. Narrow layouts use the existing stacked SettingsRow variant.

Official Codex 0.166.0 runtime capture verified **off → on → off on one thread**, preserving configured developer instructions, selected model, reasoning and advertised explicit `spawn_agent` capability. An initial implementation using `thread/resume.developerInstructions` left the original policy in the next model request. The final implementation uses keyed application `additionalContext` at each `turn/start`; real request capture verifies the latest policy in all three turns. This is a model behavior preference, not a deterministic guarantee that every task creates a child.

The packaged CLI/Electron runtime also passed off/on/off through actual v4 commands, trusted Host preference reverse RPCs, desktop-continuous and Web-remote-replayable subscriptions, and a full CLI restart before the final turn. All three turns completed on the same mapped Codex thread with model `gpt-5.4` / reasoning `low`. Package CLI SHA256: `242c9dd0382c9b51cea8a0337aa4fc16efc467db9d55699c4d6d50133b2e1f77`. The Responses fixture used dummy credentials and deterministic replies; it verifies policy delivery and capability availability, not unprompted delegation frequency, paid inference, external relay or phone hardware.

Root/CLI typechecks passed. Root lint reported 0 errors / 83 existing warnings; CLI lint reported 0 errors / 73 warnings plus 7 admitted upstream line-count diagnostics. Architecture check reported zero violations, with legacy CLI dependency coverage unchanged. Desktop production build and Windows portable packaging passed. Local evidence: `auto-subagents-*.log`, `auto-subagents-runtime-n3O6Vw/report.json`, and `packaged-auto-subagents-oeKnyx/report.json`; UI screenshots are in the isolated temporary `zcode-auto-subagents-browser-*` directories. Unchanged complete plugin/npm assets are reused from the prior installed package.

## Native Codex child visibility (2026-11-03)

Codex collaboration items previously appeared only as generic tools; their child-thread notifications were discarded. A real Codex 0.166.0 loopback capture also showed a parent finishing while its child was still generating. Closing the per-turn process at that point terminated background work. The adapter now observes trusted child identities and keeps the process until all observed work finishes. Core persists normal subagent child sessions, streams their own topics, and emits the existing parent lifecycle facts. Parent tool ACKs persist stable child references for cold restoration, including nested children. Tool usage attribution follows the event's child identity.

Before-fix regression logs reproduce the missing child UI events, orphan native children incorrectly staying running after restart, successful native child turns with tools being classified as lost, and child tool usage being attributed to the parent. CLI regression suites passed **88 adapter + 63 Core/usage + 141 bootstrap cases**. They cover parent-first completion, trusted versus foreign notifications, parallel/nested relations, follow-up reuse, old-turn exclusion, failed spawn, cancellation/failure settlement, persisted child tools/text, cold native outcome interpretation, and unchanged standard subagent/query behavior.

The browser acceptance uses real Core child events and the production ProductProjection, robot button and status panel. All **8 configurations** passed (390/1200 px, Chinese/English, light/dark). It clicks the robot and the selected running-child entry and verifies that the callback resolves the matching child topic's output. The fixture renders that output for inspection; it does not instantiate the full Electron side-pane shell. Screenshots are under the isolated temporary `zcode-native-child-browser` directory.

Two real Codex 0.166.0 runs through the bundled CLI and Electron-as-Node passed normal completion and main-turn stop. Each spawned two real native agents with deterministic local Responses streams, verified live child text, parent-first completion, desktop-continuous and Web-remote-replayable snapshots, standard ended-directory statuses and child transcript recovery without duplication after a full CLI restart. Build CLI SHA256: `a1dfa2164b6328efc2092470b3e0ed65a226edb2ad44b68b401cf108022b5a1b`. Evidence: `native-subagent-ui-4bLp0r/report.json`, `native-subagent-ui-NVfOVz/report.json`, and `subagent-ui-*.log` under the external evidence directory. These tests use dummy credentials and do not establish paid-provider, external-relay or physical-phone acceptance.

Child-only permission requests/questions currently decline or return no answers. The native child list offers observation; it does not advertise the ordinary ZCode per-background-task stop control. Stopping the parent stops its observed children. The updated installation reuses the prior desktop renderer/runtime assets because this change only updates the bundled CLI; a full desktop restart activates it without changing user data or restarting the current conversation.

Raw evidence stays outside Git under the validation machine's `%LOCALAPPDATA%/CodexGitSetup/` directory:

- `adapter-baseline-audit/REPORT.md`: case-by-case findings.
- `adapter-baseline-audit/original27-comparison.json`: mapping of each original failure across both revisions and rounds.
- `adapter-baseline-audit/comparison.json`, Vitest JSON reports, and `*-invocation.json`: complete results and exact argument arrays.
- `desktop-acceptance-20261103-123947/acceptance-result.json`: desktop assertions and scope.
- `desktop-acceptance-20261103-123947/preservation-result.json`: process and registration checks.
- The same desktop directory retains screenshots, isolated official Codex rollout, and external orchestration/verifier scripts.
- `desktop-standard-20261103-131453/acceptance-result.json`: standard-entry smoke assertions and observations.
- `desktop-standard-20261103-131453/preservation-result.json`: exact registration restoration and original-process checks.
- The standard-entry directory also retains `launch.json`, development logs, fixture capture, official rollout, UI snapshots, and screenshots.
- `desktop-standard-20261103-135827/`: current project-engine UI/state captures, project/task metadata, `engine-verification-before-restart.json`, `engine-ui-resume.json`, `engine-verification-after-restart.json`, screenshots, startup logs, fixture captures, isolated official rollouts, and thread maps. The after-restart files retain both engines' continuation evidence and stable Codex thread IDs.
- `cli-engine-validation/`: `REPORT.md`, targeted and full-suite logs, `suite-summary.json`, failure cases, and CLI typecheck/lint output. The coordinating agent also retained the external ten-scenario runtime validation evidence outside Git.

These local artifacts are machine-specific and are not a portable test harness. This report records the observed results; reproduction requires rebuilding the isolated fixture and launch setup. Credentials, user databases, and machine diagnostics are excluded from the repository.

## Response stream failure diagnostics (2026-11-03)

An inspected local incident had two consecutive failed turns: Codex received HTTP 200 / `text/event-stream`, but the stream closed before `response.completed`; each turn exhausted five native retries. This establishes an incomplete response stream, not whether the originating fault was the provider, gateway or network. A later minimal direct Responses request and an isolated official Codex 0.166.0 turn using the same configured provider both completed. No original user conversation was replayed; these smoke checks do not prove that conversation has recovered.

The adapter now classifies known structured stream failures without exposing raw provider messages. Real 0.166.0 fixture execution revealed classified `responseStreamDisconnected` retry notifications followed by a terminal `other`; the adapter retains only the active turn's most recent safe retry classification for that exact terminal case. New turns clear it, nonstream retries replace it, and explicit other terminal categories retain their own generic handling. Core logs the stable `NATIVE_CODEX_RESPONSE_STREAM_FAILED` category and optional validated HTTP status. Existing cancellation, partial output, no-replay and no-provider-fallback rules remain in force.

Focused regressions passed: adapter **117/117**, Core native executor **71/71**. Root and CLI typechecks passed. Root lint reported 0 errors / 83 warnings; CLI lint reported 0 errors / 73 warnings plus 7 admitted upstream line-count diagnostics. The real official-binary loopback fixture sent six HTTP requests (initial attempt plus five retries) and returned the safe stream failure category without treating the missing completion as success. Its dummy credential and isolated workspace did not access user conversations. Evidence outside Git: `turn-stream-fixture-IxeKBr/report.json`, `turn-stream-probe-Ztcxfa/report.json`, and `turn-stream-fix-*.log` under the external evidence directory.

The desktop-agent CLI was rebuilt and copied, with a checksum-verified backup, to the existing local modified desktop's `resources/glm/zcode.cjs`. SHA256: `8b5fa22a02e59cdf923b4d2fb17f09197efd5e0ffafe4aa9a75bc1dce22535a8`. Existing running processes and user data were left intact; a full desktop restart is required to load the update. This is a local runtime update, not a replacement of the already published installers or acceptance of the original conversation.

## ChatGPT subscription account and model selection (2026-11-04)

Management now exposes official Codex device login and a protected subscription model directory. The management CLI owns account operations; official Codex owns credentials in its isolated home. Generic provider edits cannot replace subscription authentication, endpoint, model identities or capabilities. Only confirmed Codex projects expose subscription choices. Desktop and rebuilt Web clients use the same Host; the existing official website does not acquire the new login card from a desktop update.

Eight affected CLI suites passed **260/260** cases. Browser acceptance passed **28/28** cases, including desktop/mobile layouts, localization/themes, login lifecycle, unsafe authorization URLs, stale owner responses, working-directory retry and engine selection by Host/project identity. Root and CLI typechecks passed. Root lint reported 0 errors / 83 warnings; CLI lint reported 0 errors / 73 warnings plus 7 admitted upstream line-count diagnostics. Architecture check reported zero violations, and the desktop production build passed.

Isolated official Codex 0.166.0 checks confirmed signed-out account discovery, live model catalog parsing (including dynamic reasoning-effort slugs), and saved-thread provider mismatch behavior. API-to-subscription changes require a new task; existing history is retained without replay. Model changes within a subscription apply to subsequent turns. Catalog discovery does not establish account entitlement or remaining quota. Real account authorization and subscription inference remain pending user login; no real account was logged in or out during these checks.

Local evidence stays outside Git: `account-controller-smoke-VwLREx/report.json`, `subscription-catalog-smoke-91quFX/report.json`, `subscription-protocol-tUilEk/report.json`, and `subscription-*-lint.log` under the machine's external evidence directory. Browser screenshots are in the temporary `zcode-codex-subscription-ui` directory. Local installation uses a separate version directory and activates after a complete desktop exit and relaunch; published installers are not updated by this source change.

## Native collaboration activity display correction (2026-11-04)

Official Codex 0.166.0 with model `gpt-6.1-sol` and Responses namespace `collaboration` emits `subAgentActivity` for `spawn_agent`. Earlier acceptance used `multi_agent_v1` and `gpt-5.4`, which emit the supported legacy `collabAgentToolCall` shape. The production bridge ignored the new item, so real child work could finish without Agent rows or running-subagent counts. An isolated full CLI/Electron run reproduced this before the fix: the parent completed while both child streams were still pending and the projection contained no running children. This establishes a transport compatibility defect, rather than a new field required by the official website.

The adapter now maps only started activity to the existing Agent launch ACK and trusted child observer. Child-turn terminals remain authoritative; the separate completed activity is not treated as proof of success. Duplicate activity does not reopen a completed child. Nested registration also applies the observer's current-turn guard, excluding retired child turns.

Adapter regressions first failed **6** new cases with **126** passing legacy cases, then passed **132/132**. Four affected Core/bootstrap suites passed **116/116**. Root and CLI typechecks passed; root lint reported 0 errors / 83 warnings and CLI lint 0 errors / 73 warnings plus 7 admitted upstream line-count diagnostics.

Enhanced browser acceptance passed **8/8** desktop/mobile, Chinese/English and light/dark configurations. It renders production paired Agent rows from real Core events and the production projection, opens a live child through the robot panel, then verifies that completion hides the robot while both spawn rows remain clickable, including after a page reload. This component harness complements the real adapter/RPC checks; it does not launch the complete desktop shell or connect to the public relay. The unchanged desktop resources are reused from the previously validated production build; only the CLI and build metadata need updating for local activation.

Two official-binary runs through the rebuilt bundled CLI and installed Electron Node runtime passed normal completion and cancellation with the reported model family and namespace. They verified two live children, parent-first completion without prematurely terminating children, live child text, identical desktop-continuous/mobile-replayable state, partial completion, persisted spawn rows, ended-directory status and cold child transcript restoration without duplication. CLI SHA256: `495c479534342e07782437356eda29c6207f2bd043470900197558499e5a7e49`. Evidence outside Git: `c2a-child-events-MaIoy8/report.json`, `c2a-child-adapter-{before,after}.log`, `collaboration-child-runtime-{before,after,cancel}.log`, and `native-subagent-ui-{aqrxS2,QDmxbO}/report.json`. These checks use local deterministic Responses fixtures and dummy credentials; they do not establish paid inference, an external relay or a physical phone session. Previously omitted spawn history is not backfilled.

## Running native child tool transcripts (2026-11-04)

The previous fixture deliberately streamed child prose, missing the reported tool-only child. Official Codex 0.166.0 with `gpt-6.1-sol` can execute `functions.exec` without emitting corresponding live tool items; running thread/read and thread/items/list also omitted them. Its official rollout already contained the executed calls/results. The child observer additionally did not publish turn/started, and Core dropped running Bash output observations instead of emitting progress. Together these gaps left the pane empty until the final assistant message.

The adapter now publishes child turn start, resolves the explicit parent spawn message by exact call ID and observes whitelisted function/custom calls/results incrementally from official child rollout paths. Managed-home path and thread/parent identities are validated; instructions, reasoning and encrypted content remain excluded. Only the existing observer owns accepted child facts, and Core remains the sole persistence owner. Polling waits for the native child turn identity before consuming records, serializes with native notifications, drains before terminal and stops on cancellation/disposal. Core publishes bounded running Bash output through existing ToolCallProgress.

Final regressions passed **138 adapter + 76 Core + 42 bootstrap cases**. Browser acceptance passed **8/8** configurations with production ConversationRowView: actual task input and completed tool input/output are visible before any assistant prose, long Bash previews are visible while running, and completed records remain after reload. Root/CLI typechecks and lint passed, with existing root 83 warnings and CLI 73 warnings plus 7 admitted upstream line-count diagnostics. Architecture check reported zero violations.

Real official-binary execution through the rebuilt CLI and installed Electron Node runtime passed normal completion and cancellation. Both runs held the final child response pending while verifying the actual task, two sequential executed tools and their results, existing desktop/mobile subscriptions, refresh during work and duplicate-free cold recovery. Final CLI SHA256: `dadf84970b784d0e080e9e23f3a45defcff03c621cfdf8d17b4e20d6f23263d1`. An earlier bundle exposed a poll-before-turn race; the final bundle includes the guard and passed both paths. Evidence outside Git: `child-live-tool-events-*`, `child-tool-live-{before,final,cancel-final}.log`, `child-live-final-tests.log`, `native-child-live-pane-browser.log` and the referenced isolated runtime report files. Fixtures use dummy credentials and local Responses, without paid inference, public relay or physical-device acceptance. The installed update reuses unchanged desktop resources and preserves the native EXE launcher and existing data; a complete desktop exit and relaunch activates it.

## Codex MCP and skill source settings (2026-11-04, source only)

Settings → Agent capabilities → Codex integration adds separate MCP and skill synchronization preferences, an absolute Codex TOML MCP file path and additional skill directories. Blank independent settings retain managed Codex discovery and existing deployment injection. Sync projects enabled/trusted external ZCode MCP and enabled skill paths at the next native turn, without copying or overwriting source files. The Host's existing MCP/skills owners supply paths and disabled state; an explicit native-resource scope prevents ordinary ZCode execution or delegation-preference reads from scanning resources. Disabled MCP tombstones suppress same-name plugins. Internal built-in node_repl broker tools are excluded by provenance; unsupported managed authentication, SSE and fixed protocol mappings fail explicitly.

Validation passed 184 adapter cases across native-codex/resources/account and 167 bootstrap cases across runtime-config/zcode-protocol/execution-engine. Browser acceptance used the real isolated settings service: 8/8 desktop/mobile, Chinese/English, Zai light/dark configurations passed persistence, independent switches, retained custom values, reload and save failure behavior. A targeted additional browser run passed directory-count, length and relative-path rejection cases. Shared schema/default/path/scope checks passed. An isolated invocation of the actual Host callback also verified scope isolation, trusted workspace sourcing, unknown transport and incomplete OAuth rejection, disabled-server tombstones, enabled-skill filtering and sync-off behavior. Root and full CLI typechecks passed (34/34 CLI tasks). Root lint had 0 errors / 83 existing warnings; the repository CLI lint entry had 0 errors / 73 warnings and 7 admitted pristine upstream line-count diagnostics. Direct standalone adapter lint does not apply those admissions and reported the two unchanged fs/plugins line-count errors; this is not reported as a standalone lint pass.

Official Codex 0.166 with an isolated home and a dummy local Responses fixture passed three turns on the same executor and thread: ZCode sync → independent custom skills → native defaults. Current skill declarations changed accordingly; earlier declarations remained in official conversation history. initialize/config/read did not launch the original MCP; sync with an empty selected MCP set suppressed it, and disabling sync restored it. The source config remained byte-for-byte unchanged. A separate real local stdio MCP connected and exposed fixture_tool through official mcpServerStatus/list while the original server remained disabled. MCP settings travel through thread-local JSON rather than new process arguments. External evidence: native-resources-FC0tXk/report.json, native-resources-gyhKlc/mcp-status.json and the codex-resources browser evidence directories. No paid inference, real account authorization, installed-client replacement or restart occurred.

This feature is newer than the public Preview 3 installer. Public downloads are unchanged. Controlled official-binary tests do not establish live-provider inference, physical-phone relay behavior or real macOS/Linux runtime acceptance. A synchronized skill can require tools that native Codex does not provide; synchronization does not implement those tools.

## Native notification memory guard (2026-11-04)

Installed Agent PID 9336 exited with code 134 at 21:49:18 local time. Its captured stderr reports CALL_AND_RETRY_LAST / JavaScript heap out of memory, with final GC retaining about 2580 MiB. The last normal sample at 21:46:56 used about 163 MiB heap, 1185 event rows and 380 transient rows. This establishes a real local heap crash separately from provider response-stream failures, but does not establish the allocation's exact cause.

Review found the native adapter's notification Promise chain and pre-start buffer had no aggregate admission bound despite the existing per-frame cap. Both now share a 1024-pending / 32 MiB UTF-8 JSON budget that includes the in-flight handler. Overflow fails explicitly, closes the native connection and preserves receipts without automatic execution replay. Five regressions cover pre-start count/bytes, a blocked live consumer, budget release after delivery and stopping parsing within the same stdout chunk. The first three reproduced failures before the fix; all five pass after it. The affected native/resources/account suite passed 189/189 and adapter typecheck passed. External evidence: native-backlog-before.log, native-backlog-after.log, native-backlog-suite.log and native-backlog-typecheck.log under the validation machine's external evidence directory. This guard addresses the verified unbounded queue defect; it is not evidence that the reported crash can no longer occur through every other allocation path.

## Local resource-settings installation and crash recovery checks (2026-11-04)

The combined native/resources/account/process-lock regression run passed 197/197. Root typecheck passed; root lint reported 0 errors / 83 warnings; architecture reported zero violations after extracting the notification budget into the existing connection module. New process locks record the owner and spawned native children and only recover when all recorded processes are demonstrably absent. Legacy empty locks and uncertain spawn windows remain protected. The currently running session's live lock was inspected and preserved.

The desktop and CLI production builds were verified and staged under a separate local version directory. An isolated real packaged desktop test opened Codex integration, saved custom paths and independent sync choices, checked the settings file and reloaded the UI. It also started the packaged CLI and requested runtime capabilities. The existing native EXE launcher, previous version and real user data are preserved; loading the new Host/renderer/CLI requires a complete desktop exit and relaunch. This is a local working-tree build based on 249e7d6e, not a new GitHub release. Raw installation, runtime and regression evidence stays in the external codex-resources-install and codex-resources-installed directories/logs.

## Selectable compatible Codex MCP synchronization (2026-11-05)

Turning on MCP synchronization now reveals the effective MCP catalog. Compatible enabled/trusted entries default on; incompatible entries are off with a static reason and cannot be selected. Manual exclusions persist separately from ZCode's original enabled/trust configuration. A shared classifier drives both listing and native-turn filtering, including legacy environment/header aliases. Incompatible services such as the managed-authentication image-search plugin are omitted without blocking the whole Codex turn. Disabled tombstones preserve user-over-workspace/plugin precedence.

Resource adapter regressions passed 20/20, and the combined native/resources/account/process-lock suite passed 208/208; runtime-config and MCP catalog regressions passed 50/50. Browser acceptance passed 9/9 cases, covering desktop/mobile, Chinese/English, light/dark, manual selection persistence, load failure/retry, empty lists and stale-workspace results. The browser fixture uses synthetic catalog data and an isolated real settings service. Root and full CLI typechecks passed (34 CLI tasks); root lint had 0 errors / 83 existing warnings, CLI lint had 0 errors / 73 existing warnings with admitted upstream diagnostics, and architecture had zero violations.

The complete protocol suite passed 124/124 in a clean isolated directory with byte-identical bootstrap source, current protocol test and helpers, the same installed dependencies and Vitest 4.1.7. In the working directory, four prompt-completion/goal/fork cases still failed; crossing HEAD/current source and tests also passed. These failures are sensitive to the local directory/environment; their precise local trigger remains unconfirmed and they are not reported as passing in place or as an established upstream baseline. No production change or increased timeout was used to obtain the isolated pass. Raw comparison logs remain in `.tmp/mcp-sync-evidence` on the validation machine.

The final desktop and CLI production builds were staged in a separate version directory. Isolated acceptance ran the staged CLI using the packaged Electron runtime, verified status-only catalog compatibility/trust results, and exercised the actual Host catalog service and preference callback against that CLI. Managed authentication and manual exclusions produced disabled tombstones; catalog output contained no secret sentinels and source configuration remained byte-for-byte unchanged. Archive verification matched the built Host and checked renderer selection controls and native dependency unpacking. This pass did not open the full packaged desktop UI, connect to real MCP services or perform paid inference; source-browser acceptance covers the controls. External evidence is in `mcp-selection-final-install-249e7d6e`, `mcp-selection-host-packaged-*` and `mcp-selection-packaged-*` under the local validation evidence directory. Public installers remain unchanged.

Local activation now points the unchanged native launcher to `versions/mcp-selection-final-249e7d6e`. Post-activation checks matched the installed archive/CLI hashes, preserved the previous executable, verified the desktop shortcut still targets the native EXE, and confirmed the real settings file's hash is unchanged (MCP synchronization off, skill synchronization on). The running client was not restarted; a complete desktop exit and relaunch loads the update. This is an uncommitted working-tree build based on 249e7d6e, not a GitHub release.

## Selectable skills and Codex session resource pickers (2026-11-05)

Skill synchronization now exposes metadata-only selection rows with names, sources and paths. Enabled skills default on; ZCode-disabled entries stay off and unselectable. Persisted manual exclusions use absolute SKILL.md paths, distinguishing same-name resources and normalizing Windows case/separators without changing POSIX case. Host, CLI snapshot and direct adapter callers filter exclusions before reading files, so an excluded missing skill cannot break the turn. The existing settings owner retains choices while synchronization is off; no source files or original ZCode enabled state are changed.

Existing Codex sessions now filter plugin and skill reference catalogs through the current next-turn resource snapshot. Incompatible, disabled, untrusted and manually excluded MCP or skills are hidden. Mixed plugins retain selected skills when their MCP is excluded, and ZCode-only subagents are not advertised as Codex capabilities. Native picker discovery uses pure skill discovery instead of Core context initialization. Standard ZCode session catalogs remain unchanged. Unbound new-task drafts lack engine identity and retain workspace discovery; neither draft nor session pickers enumerate independent native Codex resources. Existing official Web/mobile clients receive the filtered session response from the executing CLI, without gaining the new settings controls.

Validation passed 211/211 adapter/resource/account/process-lock cases, 51/51 runtime-config and MCP catalog cases, and 14/14 plugin/skill/real-assembly cases. The assembly test waits for an explicit port-call barrier before measuring additional connections, separating existing asynchronous startup prewarming from picker effects without changing production startup or extending timeouts. Settings browser acceptance passed 11/11, with two additional narrow Chinese/light and wide English/dark skill screenshots reviewed. An isolated real Host service/callback check passed metadata-only output, preserved disabled state, manual path exclusions, next-turn refresh, sync-off and ordinary-scope non-discovery, and unchanged source files. Root and full CLI typechecks passed (34/34 CLI tasks); root lint had 0 errors / 83 existing warnings, CLI lint had 0 errors / 73 warnings with 7 admitted pristine upstream line-count diagnostics, and architecture reported zero violations. The preceding section's locally sensitive full-protocol failures remain separately documented; these targeted passes do not supersede them.

Desktop and CLI production builds were staged under `versions/skill-selection-249e7d6e`. Isolated acceptance ran the actual staged CLI using the packaged Electron runtime and queried real Codex and ZCode sessions. It verified selected skills, manual Windows-path exclusion, incompatible SSE and excluded MCP filtering, mixed-plugin skill retention, selection refresh, synchronization-off empty lists, unchanged ordinary ZCode lists and unchanged unbound drafts. Fixture configuration, plugin manifests and skills remained byte-for-byte unchanged, and catalog responses contained no skill bodies. This did not open the full packaged desktop UI, connect real MCP servers, call a paid provider or exercise a physical phone relay. Source-browser acceptance covers the new controls.

Local activation points the existing native EXE launcher and desktop shortcut to the new version on the next complete exit and relaunch. Post-activation hashes match the staged archive and CLI, the previous version is preserved, real settings are unchanged and the running client was not restarted. CLI SHA256: `88cd1ce69ba9f28f6870ea3daa181a932b53f33adfba93f01ab309378195da0a`. Archive SHA256: `b53c4ee35ed769cd2e95e03c4fa82ea96d370ee481818a3bc758970edc37af44`. External evidence resides in `skill-selection-install-249e7d6e`, `skill-selection-packaged-red8uu`, `skill-selection-host-jf6ZWK` and the `skill-selection-*.log` files. This is an uncommitted local working-tree build based on 249e7d6e; GitHub installers have not been replaced.

## Collapsible Codex resource lists (2026-11-05)

MCP and skill synchronization lists now use the existing accessible disclosure component, initially collapsed and independent. The headers show counts when discovery is ready. Expanding reveals status and selection controls, with candidate rows limited to an internally scrolling, keyboard-focusable region. Folding or reopening leaves synchronization and unsaved choices unchanged. Presentation state is local and does not add settings or alter the native resource protocol.

Source-browser acceptance passed 13/13: the existing eight width/language/theme combinations and three catalog/identity scenarios, plus two 80-MCP/80-skill scenarios at 390 and 1200 px. These exercise default collapse, independent controls, keyboard expansion, bounded scrolling, selection retention and successful Save while both catalogs are expanded. Chinese/light mobile and English/dark desktop collapsed screenshots were reviewed. Tests ran in an isolated settings directory using installed Microsoft Edge; the default Playwright browser was unavailable. The earlier attempted default-browser run is not counted as regression evidence. Root typecheck and lint passed (0 lint errors / 83 existing warnings); architecture reported zero violations.

The desktop production build was staged and activated under `versions/resource-collapse-249e7d6e`. Archive checks verify the built Host, both disclosure triggers and both scroll-region selectors, and preserve native dependency unpacking. Isolated packaged CLI acceptance passed the existing resource picker and ordinary-ZCode isolation checks with the unchanged CLI hash. CLI SHA256 remains `88cd1ce69ba9f28f6870ea3daa181a932b53f33adfba93f01ab309378195da0a`; archive SHA256 is `c2697b3a7358b531939b9604aa01442701e7314487a5de05506550010528fd02`. Evidence: `resource-collapse-*.log` and `resource-collapse-install-249e7d6e` in the external validation directory. This acceptance did not open the full packaged desktop UI or use a physical phone relay. The running client is preserved; a complete exit and relaunch loads the new renderer. This remains a local uncommitted build, with no GitHub installer update.

## Non-blocking package MCP warnings (2026-11-05)

Enabled packages with unsynchronized or incompatible MCP dependencies remain selectable. Existing localized description fields start with a warning naming unavailable MCP servers, including the trusted official browser/computer-use node_repl dependency. Available MCP and skill arrays remain filtered; plugin conflicts, disabled state and trust rules are unchanged. Canonical references pass separately from expanded model text, and model-only continuations pass an empty canonical input. The same admitted snapshot supplies per-turn model-only missing-MCP guidance, with no automatic MCP enablement or extra permission.

Before implementation, the updated CLI regression failed three cases (missing packages and the absent warning builder). The final targeted checks passed 58/58 bootstrap catalog/resource/assembly cases, 170/170 native adapter/resource cases and 91/91 native Core cases, including canonical input and continuation boundaries. Source-browser acceptance passed 14/14 with installed Microsoft Edge: existing picker behavior plus four English/Chinese, wide/narrow, light/dark @/+ warning scenarios. Screenshots confirm the warning prefix and node_repl remain visible at 390 px. The first two browser runs each had one infrastructure navigation timeout during initial Vite compilation; the first scenario now budgets 60 seconds for navigation while interaction waits remain 10 seconds, without retries. Root and full CLI typechecks passed (34/34 CLI tasks). Root lint reported 0 errors / 83 existing warnings, CLI lint 0 errors / 73 warnings with 7 admitted pristine upstream line-count diagnostics. The final architecture gate reported zero violations after the native adapter stayed within its existing file-size boundary.

The CLI production build was staged with the previously validated, unchanged desktop archive as `versions/plugin-mcp-warning-249e7d6e`. Isolated acceptance used the real packaged Electron runtime and staged CLI to verify mixed/all-MCP-unavailable packages, manual opt-outs, sync-off warnings, next-query selection changes, ordinary ZCode and unbound-draft behavior, and unchanged fixture sources. It did not call a provider, connect real MCP servers, execute the full packaged desktop UI or exercise a physical phone relay. Existing description fields preserve old strict protocol compatibility; live hosted-site delivery was not separately exercised.

Local activation preserves the running client and previous version; the native launcher loads the update after complete exit and relaunch. CLI SHA256: `6b8942ef7ff292996f8a4fb688d6abb553f364e188e99154924e16eff1dc1bfe`. Archive SHA256 remains `c2697b3a7358b531939b9604aa01442701e7314487a5de05506550010528fd02`. Evidence: external `plugin-mcp-warning-*.log`, `plugin-mcp-warning-install-249e7d6e` and `plugin-mcp-warning-packaged-CdEByu`. This is a local uncommitted build; GitHub downloads are unchanged.
