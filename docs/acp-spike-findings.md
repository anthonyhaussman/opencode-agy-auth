# agy ACP gating spike findings

Date: 2026-11-17. Binary under test: `agy` **1.5.10** (the installed version;
the plan assumed 1.5.9). Transport: `agy acp` over stdio (JSON-RPC 2.0 NDJSON).
Auth: the existing interactive `agy` login (no `authenticate` call was needed,
`session/new` worked directly). No credentials were read, printed or copied.
Scratch: `/tmp/agy-acp-spike/` (not committed). Every agy run used the throwaway
cwd `/tmp/agy-acp-spike/ws`.

Evidence legend: **live** = observed against a running agy, **static** =
binary strings, `--help`, shipped docs, or opencode binary strings.

## Gate verdict: FAIL

- Q1 fails: no supported strategy disables agy's mutating built-ins while
  keeping client MCP tools reachable (details below).
- Q2 passes (HTTP `mcpServers` tools reach the model and execute).

Per the plan, stop and escalate to the user; fallback A1 changes Tasks 5-9.

## Q1. Disabling built-ins (FAIL)

Tool list of a default session (live, model asked to list its tools):
`read_file, run_command, manage_task, send_message, schedule, invoke_subagent,
define_subagent, manage_subagents, write_file, edit_file, search_web,
run_workflow, swarm, ask_question, list_resources, read_resource` plus the
client MCP tools. (`generate_image` and browser tools appear in some agent
configurations; `/browser` is a slash command.)

Strategies tried, in the plan's order:

| Strategy | Result | Evidence |
|---|---|---|
| `session/new` `disableBuiltInTools: true` (also `disable_built_in_tools`, an array form, and `_meta.antigravity.disableBuiltInTools`) | Accepted silently, **no effect**: the same 18 tools are still listed. The field exists in the binary (`NewSessionParams.DisableBuiltInTools`) but does not remove tools. | live |
| `--settings '{"disabledTools":[...]}'` | Rejected: `--settings: unknown setting "disabledTools"`. Also `agy acp` itself does not accept `--settings`; it is a top-level flag (`agy --settings ... acp`). | live |
| `--settings '{"permissions":{"deny":[...]}}'` | Valid JSON object accepted. Rule kinds documented in shipped skills: `command()`, `read_file()`, `write_file()`, `mcp()`, `read_url()`, `execute_url()`. These are call-time rules, do not hide tools, and have **no rule for** `schedule`, `send_message`, `run_workflow`, `invoke_subagent`, `swarm`, `search_web`. Behavior not exercised end to end. | static |
| Mode `plan` via `session/set_config_option {configId:"mode", value:"plan"}` | Accepted, **tool list unchanged**. | live |
| `--agent <custom>` (markdown agent in `ws/.agents/agents/bridge.md`, `mainAgent: true`, `tools: [read_file]`) | Hides the built-ins well (only `read_file`, `manage_task`, `list_resources`, `read_resource` remain), **but the ACP `mcpServers` tools are not exposed** to that agent. Same with `enable_mcp_tools: true`, with `tools` omitted (you then get `send_message, read_file, search_web, schedule, generate_image`), and listing `mcp_spikebridge_echo` in `tools` fails with `tool "mcp_spikebridge_echo" not found in registry`. The MCP server was connected (requests seen) but its tools were not offered. | live |
| Reject via `session/request_permission` | Not a defense. In default mode `write_file` inside the workspace **executed with no permission request** (`b.txt` was created). `run_command` and MCP tools do ask. | live |

Remaining mutating built-ins that cannot be turned off while MCP tools stay
exposed: `write_file`, `edit_file` (workspace writes need no prompt),
`run_command` (prompt-gated only), `search_web` (network), `schedule`,
`send_message`, `invoke_subagent`, `define_subagent`, `manage_subagents`,
`run_workflow`, `swarm`, `manage_task`.

Read-only built-ins observed: `read_file` (workspace read, `kind: read`),
`list_resources`, `read_resource` (MCP resource reads). `find_by_name`,
`grep_search`, `list_dir` were not present in 1.5.10's tool list; file search is
done through `read_file`/`run_command`.

Untested ideas that might still satisfy the gate (cost: more spike time and
user-config side effects): (a) a workspace or global plugin
(`.agents/plugins.json`, `plugins/<name>/{agents,mcp_config.json}`) that ships a
restricted custom agent together with its own MCP server config, since custom
agents ignore ACP-supplied MCP servers but may see plugin/global MCP servers;
(b) `agy --settings` `permissions.deny` for `write_file`/`command`/`read_url`
plus a client that denies everything else, which still leaves `schedule`,
`send_message`, subagents and `run_workflow` callable.

## Q2. MCP `mcpServers` exposure (PASS) and wait limit

- HTTP entry `{type:"http", name:"spikebridge", url, headers:[]}` in
  `session/new` works (Streamable HTTP; agy also probes
  `/.well-known/oauth-protected-resource`). Tools are listed to the model as
  `mcp_spikebridge_echo` and `mcp_spikebridge_slow_echo`. A call executed and
  returned `ECHO:hi`. stdio was not needed. (live)
- Tool names are `mcp_<serverName>_<toolName>`.
- agy injects an extra `toolSummary` string into every tool call's args
  (`args`/`rawInput` carry `toolSummary`); the bridge must tolerate or strip it.
- MCP tool calls trigger `session/request_permission` in default mode (options
  `allow` kind `allow_once`, `deny` kind `reject_once`). Replying
  `{outcome:{outcome:"cancelled"}}` ends the whole turn immediately
  (`stopReason: end_turn`). Reply with `{outcome:{outcome:"selected",optionId}}`.
- **Wait limit on a blocked MCP call: 180 s (3 min), fixed.** `slow_echo`
  (blocks 15 min) failed after exactly 180.0 s with: `Encountered error in tool
  execution: MCP tool call to server "spikebridge" timed out after 3m0s:
  context deadline exceeded`. Turn then continued normally. (live)
- Early in the session the server was briefly down, and with it MCP tools
  silently vanished from the tool list instead of erroring; an unreachable
  bridge must be treated as a hard failure by the plugin.

## Q3. `_meta.antigravity.systemPrompt.append`

Takes effect (live): with `session/new` `_meta.antigravity.systemPrompt.append`
set to a codeword sentence, the model answered with the codeword. Only
`append` exists; binary string: `Ignoring invalid systemPrompt in
_meta.antigravity: missing 'append' key`. No replace option found (static).
`initialize` advertises `_meta.antigravity.{tier:true, systemPrompt:{append:true}}`.

## Q4. Models and tiers

From `session/new` (live):

- `models.availableModels` / `currentModelId`: `gemini-3.8-flash-high`,
  `gemini-3.8-flash-medium`, `gemini-3.8-flash-low`, `claude-sonnet-4-6`
  ("Claude Sonnet 4.6 (Thinking)"), `claude-opus-4-6-thinking`,
  `gpt-oss-120b-medium`. Default `gemini-3.8-flash-high`.
- `configOptions`: `model` (select: `gemini-3.8-flash`, `claude-sonnet-4-6`,
  `claude-opus-4-6-thinking`, `gpt-oss-120b-medium`), `thought_level`
  (`low|medium|high`, current `high`), `mode` (`default|accept-edits|auto|plan`).
  Note the `model` config option groups the Gemini tiers under
  `gemini-3.8-flash` plus `thought_level`, while `availableModels` lists the
  three tiers separately.
- `modes`: `default, accept-edits, auto, plan`.
- `_meta.antigravity.tier`: `{name:"Antigravity Starter Quota", id:"g1-plus-tier",
  upgradeUri}`.
- `agy models` (CLI) prints the same six ids.
- `initialize.authMethods`: `oauth-personal`, `oauth-business`,
  `gemini-api-key`, `agent-platform` (Vertex/ADC).

## Q5. Usage data

- `session/prompt` result: `{stopReason:"end_turn", usage:{inputTokens,
  outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens,
  totalTokens}}` (live, e.g. input 9493, output 1162, thought 837, total 10655).
- Notification `usage_update`: `{used, size}` (context used / window size
  1048576), sent at turn start (`used:0`) and end.
- `session_info_update` carries a generated `title`.
- agent -> client updates observed: `agent_message_chunk`, `agent_thought_chunk`,
  `tool_call`, `tool_call_update` (status `pending|in_progress|completed|failed`),
  `available_commands_update`, `usage_update`, `session_info_update`.

## Q6. API key env var (static evidence)

From `strings` on the binary and its changelog: `GEMINI_API_KEY` (settings key
`modelProvider: "gemini"`, optional `GOOGLE_GEMINI_BASE_URL`); `GOOGLE_API_KEY`
is also read and wins when both are set (`Warning: Both GOOGLE_API_KEY and
GEMINI_API_KEY are set. Using GOOGLE_API_KEY.`). ADC mode uses `AGY_ADC_AUTH`.
Not exercised live (no key available).

## Q7. `tool_call` title for MCP tools

`tool_call.name` = `mcp_<server>_<tool>`; `title` = `"Run mcp_<server>_<tool>"`
(live); `kind: "other"`; `rawInput` = args (plus `toolSummary`). For built-ins
the title is human text (e.g. `echo hi`, `File a.txt`) with `kind`
`read|edit|execute`. Match bridge tools on `name` starting with
`mcp_<server>_`, not on `title`.

## Q8. OpenCode 2.3.0 `model.request` hook (static evidence)

String extraction from the installed opencode 2.3.0 binary shows
`yield* e.session.hook("model.request", (ev) => ..., {providerID})` and the
trigger site `L.trigger("session","model.request",{...T, baseURL, headers:{...j.headers}})`.
Handlers in built-in plugins read `ev.sessionID`, `ev.kind` (`"primary"` etc.),
`ev.baseURL` and mutate `ev.headers[...]` / `ev.baseURL`. So the hook exists with
mutable `headers`, `baseURL` and a `sessionID`: **true**. Note the repo's
`@opencode-ai/plugin` 1.19.5 typings do not declare this hook name (only
`http.request`/`http.response`/`retry` were used, by the since-removed `google-agy` provider),
so it must be typed locally. Not exercised with a probe plugin.

## Values for Task 2 (`src/acp/constants.ts`)

- `READ_ONLY_BUILTINS`: `read_file`, `list_resources`, `read_resource` (only
  those are read-only; the gate failed, so this set is informational).
- `BRIDGE_TOOL_PREFIX`: `mcp_<serverName>_` (e.g. `mcp_spikebridge_`).
- `MCP_SOFT_TIMEOUT_MS`: `180000` (fixed, 3m0s).
- `AGY_API_KEY_ENV`: `GEMINI_API_KEY` (`GOOGLE_API_KEY` takes precedence).
- `DISABLE_BUILTINS_STRATEGY`: **none works**. Closest partial: custom
  `--agent` with restricted `tools`, which loses ACP MCP tools.
- `SESSION_HOOK_MODEL_REQUEST`: `true` (static evidence).

## Follow-up spike: restricted agent shipped in an agy plugin

Date: 2026-11-17, agy 1.5.10. Scratch in `/tmp/agy-acp-spike/`, cwd
`/tmp/agy-acp-spike/ws`.

### Verdict: PASS for the Q1 gate, with a different bridge shape

Mutating built-ins are absent and uncallable, and a bridge MCP tool is callable
with a per-process URL and token. Two things change versus the original plan:
the bridge must be a **plugin-declared stdio MCP server** (not ACP
`session/new` `mcpServers`), and bridge tools are invoked through agy's generic
`call_mcp_tool`, not as `mcp_<server>_<tool>`.

### What was touched

- Workspace-local plugin attempt: `ws/.agents/plugins.json` with
  `{"entries":[{"path":"plugins"}]}` plus `ws/plugins/bridgeplug/`. agy
  discovered the agent and connected to the plugin MCP server, but no MCP tools
  were offered. Removed.
- Global install (needed for the working result): `agy plugin install
  /tmp/agy-acp-spike/plug/bridgeplug` created
  `~/.gemini/config/plugins/bridgeplug/` (agy also records it in its own
  config). Removed afterwards with `agy plugin uninstall bridgeplug`;
  `agy plugin list` shows only the pre-existing `lean-ctx`. I did not edit
  `~/.gemini/config/config.json` or `settings.json` by hand, and read no
  credentials.
- agy generated schema files under `~/.gemini/antigravity-cli/mcp/` (agy's own
  cache).

### Working strategy (exact files)

`plugin.json`:

```json
{"name":"bridgeplug","version":"1.0.0","description":"..."}
```

`agents/pbagent.md`:

```markdown
---
name: pbagent
description: Restricted agent using only bridge MCP tools.
mainAgent: true
subagent: false
enable_mcp_tools: true
tools: [read_file]
---
<system prompt>
```

`mcp_config.json` (static, stdio):

```json
{"mcpServers":{"pbridge":{"command":"node","args":["/abs/path/to/bridge-proxy.mjs"]}}}
```

Run: `agy acp --agent pbagent` (the plugin must be installed; `agy plugin
install <dir>` is a global install, there is no per-invocation plugin dir).

Tool list the model sees: `read_file`, `call_mcp_tool`, `list_resources`,
`read_resource`, `manage_task`. Asked to call `write_file`, `run_command`,
`search_web`, `schedule`, `send_message`, `invoke_subagent`, `run_workflow`,
`swarm`, the model reported each "does not exist" (live).

### MCP tool call shape

- MCP tools are not listed individually; the model reads the schema from
  `~/.gemini/antigravity-cli/mcp/<plugin>_<server>/<tool>.json` with
  `read_file`, then calls `call_mcp_tool`.
- `tool_call`: `name: "call_mcp_tool"`, `title: "MCP Tool <tool>"`,
  `kind: "execute"`, `args: {ServerName:"<plugin>_<server>", ToolName:"echo",
  Arguments:{...}}`. Server name is `<plugin name>_<server key>`
  (`bridgeplug_pbridge`). Final update has `rawOutput` (string) and
  `content[0].content.text`. Permission request is sent (`allow`/`deny`
  optionIds) before execution; bridge calls must be allowed, everything else
  denied.

### Naming variants for `tools` (all fail)

`tools:` only accepts built-in registry names. Each of these fails agent
construction with `tool "<x>" not found in registry`: `mcp_pbridge_echo`,
`mcp_pbridge_*`, `pbridge`, `mcp(pbridge/echo)`, `mcp(pbridge/*)`,
`pbridge_echo`, `echo`, `mcp__pbridge__echo`, `pbridge/echo`, `mcp`. MCP
tools are exposed to a custom agent only through `enable_mcp_tools: true`
(which yields `call_mcp_tool`, `list_resources`, `read_resource`).

### ACP `session/new` mcpServers with the restricted agent (fails)

With `--agent pbagent`, the ACP-supplied server is connected but its tools are
not usable: `call_mcp_tool` on `spikebridge` returns `tool echo is not enabled
for server spikebridge`. So ACP-supplied `mcpServers` cannot be used with the
restricted agent. Also, plugin MCP servers appear to the default agent only via
`call_mcp_tool`; the default agent's built-ins stay exposed.

### Per-session URL and token

- `${VAR}` interpolation in plugin `mcp_config.json` (url, headers) is not
  usable: undeclared variables are passed literally; declaring them in
  `variables` makes the plugin disabled until they are filled in interactively
  (`agy plugin enable` refuses: "open /plugin in the interactive CLI").
- **Works:** a plugin stdio MCP server inherits the environment of the
  `agy acp` process (verified: `BRIDGE_PORT`, `BRIDGE_TOKEN`,
  `BRIDGE_SESSION` set on the spawn were visible in the stdio server, cwd =
  plugin dir). Design: ship a static stdio proxy that forwards MCP requests
  to the OpenCode-side HTTP bridge using `BRIDGE_URL`/`BRIDGE_TOKEN` read from
  its env. Values are per agy process; use one `agy acp` process per session
  (or `--process-per-session`) to make them per session, or carry the
  session id in a tool argument.
- Wait limit for blocked MCP calls was measured earlier (180 s) on the ACP
  route; not re-measured through the plugin stdio route.

### Concerns

1. `read_file` is not workspace-confined: it read `/tmp/agy-acp-spike/outside.txt`
   outside the cwd with no permission request (paths must be absolute). Read-only
   but can read any user-readable file. Possible mitigation not tested:
   `--settings` `permissions.deny` `read_file(<path>)`.
2. Requires a global `agy plugin install` into `~/.gemini/config/plugins/`
   (no per-invocation plugin dir; workspace-local plugin MCP tools did not
   surface). The plugin must install/update itself and the stdio proxy path must
   be absolute and stable.
3. Tool schemas are discovered through agy's cache dir via `read_file`, adding
   one extra tool call per tool per session.
4. `manage_task` remains (no way to start tasks without `run_command`).

### Updated values

- `DISABLE_BUILTINS_STRATEGY`: install a plugin with restricted markdown agent
  (`mainAgent: true`, `enable_mcp_tools: true`, `tools: [read_file]`) and a
  static stdio MCP server entry; start `agy acp --agent <agent>` with the dynamic
  values in the process env; do not pass ACP `mcpServers`.
- `READ_ONLY_BUILTINS`: `read_file`, `list_resources`, `read_resource`
  (plus harmless `manage_task`); `call_mcp_tool` is the bridge channel.
- `BRIDGE_TOOL_PREFIX`: not a name prefix any more; match `name ===
  "call_mcp_tool"` and `args.ServerName === "<plugin>_<server>"`, tool in
  `args.ToolName`, input in `args.Arguments`.

## Auth and plugin MCP loading (fix round, 2026-11-18)

Question: does `authenticate {methodId:"oauth-personal"}` (sent by the provider
when no OpenCode connection exists) stop agy from loading the opencode-bridge
plugin MCP server? Raw JSON-RPC check against `agy acp --agent opencode` 1.5.10
with `AGY_ACP_BRIDGE_URL` pointing at a throwaway listener (live):

| Variant | session/new | Plugin MCP proxy launched and hit the listener |
|---|---|---|
| `initialize`, no `authenticate` | ok | yes (`server/discover` then `initialize`) |
| `initialize`, `authenticate oauth-personal`, then `session/new` | ok | yes (same) |

Both variants load the plugin MCP server, so `authenticate` is not the cause and
the provider keeps sending it. The agy log line "Not reloading plugin MCP
servers: cannot get the signed-in user" appears in both variants and is
unrelated.

Real cause of `bridge_unreachable`: for plugin (stdio) MCP servers agy first
sends a `server/discover` request. The real bridge (MCP SDK streamable HTTP
transport, not yet initialized) answers HTTP 400 with a JSON-RPC error whose
`id` is `null`. The proxy relayed that reply unchanged; agy cannot correlate an
id-null reply and never sends `initialize` or `tools/list`, so the bridge never
sees a client and the model only found `read_file` for schemas. The earlier
listener check only worked because its empty 500 made the proxy synthesize an
error carrying the request id. Fix: `bridge-proxy.mjs` now copies the request id
into id-null error replies (agy plugin version 1.0.1). After the fix the live
echo round trip passes.

## Re-check on agy 1.5.18

Date: 2026-11-27. OpenCode 2.4.2. Audited through ACP only (no direct Code Assist calls).

- `initialize`: `agentInfo.version` `1.5.18`; `_meta.antigravity` still advertises `tier: true` and `systemPrompt.append: true`; capabilities unchanged (`loadSession`, `sessionCapabilities` resume/close/load/list/additionalDirectories).
- Restricted agent: `agy acp --agent opencode` without bridge env lists only `read_file, manage_task`; with the bridge connected it adds `call_mcp_tool`. `AGY_ACP_LIVE=1 npx vitest run test/acp/live.test.ts`: 4/4 passed (including "never lets write_file succeed").
- Permission shape unchanged: `call_mcp_tool` with `ServerName: opencode-bridge_bridge`, options `allow` (`allow_once`) and `deny` (`reject_once`).
- MCP wait limit: a bridge `tools/call` that never answers fails 180.0 s after allow with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`. Still 180 s.
- `call_mcp_tool` is only exposed once the bridge MCP server has connected; a `session/prompt` sent right after `session/new` can miss it.
- `session/new` `mcpServers` (stdio) was not exposed to the default agent in this run; the provider does not use that path (`mcpServers: []`).
- antigravity-cli#1684: `systemPrompt.append` containing `tools.opencode.session_move` still ends with `RESOURCE_EXHAUSTED (code 429)` after about 141 s; `tools.opencode.sessionMove` answers in 5 s.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Session resume across a process restart (agy 1.5.20)

Spike: `session/new`, two prompts, kill the `agy acp` process, start a new one, `initialize` + `authenticate`, then `session/load` or `session/resume` with the old `sessionId`, `cwd` and `mcpServers: []`, then a prompt that needs the earlier context.

- Both methods restore the session: the next prompt recalls a code word given before the restart.
- `session/load` replays the history as `user_message_chunk` / `agent_message_chunk` updates before it returns. `session/resume` returns without replaying anything, so it is the one the provider uses.
- Both return `sessionId`, `models`, `modes`, `configOptions` and `_meta`, like `session/new`.
- Google's prompt cache survives the restart: the prompt after `session/resume` reported `cachedReadTokens` 7690 of about 9960 input tokens, the same as a second prompt in the same process (7571). The first prompt of a fresh session reports 0.
- `usage_update` carries `used` (tokens in the session context) and `size` (1048576 for `gemini-3.8-flash-high`). A prompt's `usage` is a per-prompt total, reported once in the `session/prompt` result.

## Per-step UserInput truncation limit (agy 1.5.21)

Observed via `AGY_ACP_DEBUG=1` on compaction side calls in OpenCode 2.4.3 and verified in the `agy` 1.5.21 binary (`TrajectoryChatConverter.getMaxTokensForStep` -> `truncateStringToTokenLimit` with `EstimateTokenCounter` at `3.0` bytes/token):

- `agy` caps each `UserInput` step at `64,000` estimated tokens (`192,000` UTF-8 bytes including `agy`'s ~419 B `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>` wrapper) and silently tail-truncates overflow to `191,581` bytes followed by `<truncated N bytes>`.
- Across independent runs (390 KB, 605 KB, and 642 KB prompts; system prompts from 17 KB to 134 KB), the kept user payload was identically `191,581` bytes regardless of total prompt size.
- When `decideSync()` emits an unbounded `<conversation-checkpoint>` followed by a trailing user block (such as OpenCode's compaction `<template>`), tail-truncation cuts off recent history and drops the trailing block completely.
- Mitigation: `session-sync.ts` omits assistant reasoning unconditionally from checkpoints and budgets single-step prompts under `MAX_PROMPT_BYTES` (`160,000` UTF-8 bytes, ~32 KB headroom), reserving trailing user blocks first and progressively shrinking `<conversation-checkpoint>` oldest-first (tool outputs -> oversized tool-call inputs -> oldest entries -> UTF-8-safe clamp). Compaction throwaway side calls also omit the primary agent's `ctx.system` (zero prompt-cache reuse on throwaway sessions and conflicting agent instructions).

## Hollow bridge tool arguments (agy 1.5.22 and 1.5.26)

Observed on `compress` (DCP) calls after a large checkpoint replay; verified in agy's own trajectory database (`~/.gemini/antigravity-cli/conversations/<id>.db`, table `steps`), so the arguments were already empty before reaching the bridge:

- agy 1.5.22 emitted `{"content":[null,null,null],"topic":"..."}`, then a probe `{"content":[null],"topic":"temp"}`.
- agy 1.5.26 emitted `{}`, then `{"content":{},"topic":"check"}`, then `{"content":[{}],"topic":"check"}`; the fourth call was correct.
- Cause: `call_mcp_tool` takes a schemaless `Arguments` object, and the model only learns nested shapes from agy's schema cache (`~/.gemini/antigravity-cli/mcp/opencode-bridge_bridge/<tool>.json`). That cache is shared by every agy session and rewritten on each `tools/list`, so a session with a different tool set can remove a tool's schema (`compress.json` was missing when checked).
- Flat tools (`read`, `shell`) survive because their argument names are guessable; `compress` nests objects inside an array.
- Mitigation: `renderToolIndex()` now lists a compact signature per tool in the system prompt append (`src/acp/tool-signature.ts`, such as `compress(topic: string, content: [{startId: string, endId: string, summary: string}])`, capped at 300 characters), and bridge validation errors end with `Expected arguments: <signature>`. The model no longer depends on the shared cache.

## Denied built-in call ends the turn (agy 1.5.26)

Observed with `AGY_ACP_DEBUG=1` when the model read OpenCode skill files (`~/.cache/opencode/.../skills/<name>/*.md`, outside the workspace) with the built-in `read_file`:

- agy auto-allows `read_file` inside the workspace and its own schema cache; any other path triggers `session/request_permission`, which the plugin rejects (`permission.ts`).
- After the denial, agy fails every other call of the same parallel batch: each arrives as a new `tool_call` that is already `status: "failed"` with no output, even for workspace paths. agy then ends the prompt with `stopReason: "end_turn"` within milliseconds.
- Before the fix, these calls got the generic `agy did not report a result` error and the step finished as `stop`, so OpenCode halted mid-task.
- Mitigation: the tool index tells the model that `read_file` only works inside the workspace and to use the OpenCode `read` tool for other paths. `StreamMapper` closes calls that arrive already completed or failed, and failed calls without output explain the sibling cancellation. When a turn ends with failed built-in calls not followed by text, `language-model.ts` sends one follow-up prompt in the same step (at most once per step). The permission policy is unchanged.

## Re-check on agy 1.5.22

Date: 2026-12-02. OpenCode 2.4.3. Audited through ACP and CLI JSON outputs (no direct Code Assist calls).

- Release delta (`1.5.19` through `1.5.22`): `tool_call_update` now populates `rawOutput` and `content[0].content.text` for successful MCP tool calls and `read_file`; `session/load` and `session/resume` reject foreign sessions with JSON-RPC `-32002`; mid-session model switching fixes thinking-block signature HTTP 400s and preserves prompt cache; `agy usage` subcommand matches `agy -p /usage --output-format json`; `edit_file` permission preview updated (unused by the restricted `opencode` agent).
- `initialize` / `authenticate` / `session/new`: `agentInfo.version` `1.5.22`; `agentCapabilities` (`loadSession`, `sessionCapabilities` resume/close/load/list/additionalDirectories, `auth.logout`, `_meta.antigravity.tier: true`, `_meta.antigravity.systemPrompt.append: true`) and `authMethods` (`oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`) unchanged. `session/new` returns 20 models and `configOptions` (`model`, `thought_level` including `xhigh`, `mode`).
- Quota CLI: both `agy -p /usage --output-format json` and `agy usage --output-format json` return `command.data.groups[].buckets[]` with `window`, `remaining_fraction`, and `reset_time` (matches `opencode-quota`).
- Restricted agent gating: `agy acp --agent opencode` without bridge env lists only `read_file, manage_task`; with bridge connected it lists `read_file, call_mcp_tool, list_resources, read_resource, manage_task`. `AGY_ACP_LIVE=1 npx vitest run test/acp/live.test.ts`: 3/3 passed (plain prompt, echo bridge round-trip, never lets `write_file` succeed) with `opencode-bridge` `1.0.2`.
- Permission shape unchanged: `call_mcp_tool` with `ServerName: opencode-bridge_bridge`, options `allow` (`allow_once`) and `deny` (`reject_once`).
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after allow with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`. Still 180 s.
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `154.99 s`; `tools.opencode.sessionMove` succeeds in `2.00 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Live Spikes for Tracks C & D (agy 1.5.22)

Date: 2026-12-02. Verified live against `agy 1.5.22` to gate Tracks C and D.

### Spike S1: In-place `session/set_model` and `usage_update.size`

Ran 4 consecutive turns on one `sessionId`, switching models in place via `session/set_model` after establishing a recall token (`ZEBRA-7741`):

- Turn 1 (`gemini-4-carbon-low`): `usage_update.size = 1048576`.
- Turn 2 (`gemini-4-neon-low`): `session/set_model` returned `{}`, preserved history (`ZEBRA-7741`), `size = 1048576`.
- Turn 3 (`claude-sonnet-5-5-low`): `session/set_model` immediately emitted `usage_update` with `size = 1000000`, preserved history (`ZEBRA-7741`), and reported `cachedReadTokens: 1202`.
- Turn 4 (`gemini-4-carbon-low`): `session/set_model` restored `size = 1048576` and preserved history (`ZEBRA-7741`).

Result: Track C can drop `modelId` from the live-session fingerprint, switch models via `session/set_model` without tearing down the session, and sync per-model `contextLimit` from `usage_update.size`.

### Spike S2: Tool-free side-call agent (`opencode-side`)

Tested a restricted markdown agent (`mainAgent: true`, `enable_mcp_tools: false`, `tools: []`) for warm side calls (compaction, title generation, sub-prompts without tools):

- Declared tools dropped to `manage_task` only (`read_file` and all MCP tools stripped).
- Note: `agy` still spawns plugin stdio MCP servers on startup even when `enable_mcp_tools: false`; spawning the side-call process without `AGY_ACP_BRIDGE_URL` avoids starting a local `McpBridge` server cleanly with zero stderr.
- Cold startup to `session/set_model` took `1.10 s`, cold prompt `2.89 s`, and warm `session/close` -> `session/new` -> `session/set_model` -> `session/prompt` succeeded cleanly (~`2,440` input tokens).

Result: Track D can ship `agy-plugin/agents/opencode-side.md` and keep a warm tool-free side-call process without starting `McpBridge`.

### Spike S3: `agy acp --login` terminal auth

- `agy acp --help` advertises `--login` ("Log in with Google interactively, then exit (ACP terminal auth)").
- Verified under both non-TTY and PTY execution: prints the Google OAuth URL and waits on `Then paste the authorization code, or the full URL of the page you land on, and press Enter:`, exiting `1` on EOF/cancel.

Result: Track D can advertise native OpenCode v2 `type: "command"` auth (`[agyPath, "acp", "--login"]`) when `agy` resolves, with `external` fallback when unavailable.

Note (2026-12-15, issue #271): Superseded. OpenCode v2's `Integration.CommandMethod` spawns the command with `stdin: "ignore"` and stores stdout as `Credential.Key` (there is no `Credential.Command` type; OpenCode's own `claude-agent` integration uses `type: "external"`). In addition, `agy >= 1.5.28` replaced ACP terminal auth with unified `agy login`, causing `agy acp --login` to exit `1` when a unified Google session is active. Google login methods now always register as `type: "external"`.

## Re-check on agy 1.5.26

Date: 2026-12-08. OpenCode 2.4.6. Audited through ACP and CLI JSON outputs (no direct Code Assist calls).

- Release delta (`1.5.23` through `1.5.26`):
  - `initialize` reports `agentInfo.version` `1.5.26` and adds `sessionCapabilities.fork: {}`, `mcpCapabilities: { http: true }`, and `_meta.antigravity.autoReview: true` alongside existing capabilities (`loadSession`, `sessionCapabilities` resume/close/load/list/additionalDirectories, `auth.logout`, `_meta.antigravity.tier: true`, `_meta.antigravity.systemPrompt.append: true`). `authMethods` (`oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`) and `authenticate` tier (`g1-pro-tier`) unchanged.
  - `session/new` returns 20 models, 4 modes, and 3 `configOptions` (`model`, `thought_level` including `xhigh`, `mode`). Unknown `sessionId` on `session/resume` returns JSON-RPC `-32002` (handled by `resumeOrOpen` in `src/acp/live-session.ts`).
  - Rolling 5-hour usage limits (`1.5.25`+): `agy` stops without retrying on `"5-hour usage limit reached"`, `"5-hour third-party usage limit reached"`, and `"Usage limit reached"`, emitting visible step errors as `"\n⚠ %s\n"`. Updated `src/acp/errors.ts`, `src/acp/stream-map.ts`, and `src/acp/language-model.ts` to classify and surface these as `rate_limited` without claiming agy retried. Updated ToS messages (`1.5.24`/`1.5.25`) remain covered by `TOS_MARKER` verbatim.
  - Deferred: `mcpCapabilities.http` migration and `session/fork` stay out of scope (`mcpServers: []` unchanged); extra `autoReview` permission metadata is ignored by `decidePermission`.
- Quota CLI and models: both `agy -p /usage --output-format json` and `agy usage --output-format json` return `command.data.groups[].buckets[]` with `window`, `remaining_fraction`, and `reset_time` (matches `opencode-quota`). `agy --output-format stream-json models` returns 20 models.
- Restricted agent gating and Track C/D parity (`opencode-bridge` `1.1.0`, `agy plugin validate ./agy-plugin` passed):
  - `agy acp --agent opencode` with bridge connected exposes only `read_file, call_mcp_tool, list_resources, read_resource, manage_task`.
  - `agy acp --agent opencode-side` exposes only `manage_task` and reuses warm sessions cleanly.
  - `agy acp --login < /dev/null` prints the Google OAuth URL and exits `1` on EOF.
  - `AGY_ACP_LIVE=1 npx vitest run test/acp/live.test.ts`: 3/3 passed (plain prompt `5692 ms`, echo bridge round-trip `10242 ms`, never lets `write_file` succeed `6146 ms`).
- Permission shape and denied `read_file`: bridge `call_mcp_tool` permission shape unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denied out-of-workspace `read_file` still cancels sibling calls and ends the turn with `end_turn` (`failedCallsNudge` in `src/acp/language-model.ts` stays).
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after allow with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`. Still 180 s (bridge soft-reply stays 170 s).
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `158.52 s`; `tools.opencode.sessionMove` succeeds in `2.80 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.5.27

Date: 2026-12-09. OpenCode 2.5.0. Audited through ACP and CLI JSON outputs (no direct Code Assist calls).

- Release delta (`1.5.27`):
  - `initialize` reports `agentInfo.version` `1.5.27` and adds `agentCapabilities.promptCapabilities: { image: true, audio: true, embeddedContext: true }`. Other capabilities, `authMethods`, and the `authenticate` tier (`g1-pro-tier`) are unchanged. `initialize` also carries snake_case duplicates (`load_session`, `session_capabilities`, `mcp_capabilities`); the provider ignores them.
  - `session/new` is unchanged (20 models, 4 modes, `configOptions` `model`, `thought_level`, `mode`). The `opencode` agent without the bridge still lists `read_file, manage_task`.
  - Multimodal prompts, probed live on the `opencode` agent: inline `{ type: "audio", mimeType, data }` blocks work, and so do embedded `{ type: "resource", resource: { uri, mimeType, blob } }` blocks for `audio/wav`, `video/mp4`, and `application/pdf`. A `resource_link` to a `file://` URI makes agy call `read_file`, which the permission policy rejects, so the provider never sends `resource_link`. Malformed media returns JSON-RPC `-32602` with `Invalid prompt: prompt[N]: ...`.
  - Provider changes: `src/acp/session-sync.ts` maps `audio/*` file parts to `audio` blocks and `video/*` and `application/pdf` file parts to embedded `resource` blocks (`file:///attachments/<name>`). Before `session/prompt`, `fitPromptBlocks` in `src/acp/process.ts` replaces every block type that `promptCapabilities` does not advertise with a text note (images are kept when agy advertises nothing, as before). The catalog input modalities are `text, image, audio, video, pdf`. `src/acp/errors.ts` classifies `-32602` `Invalid prompt` as non-retryable `invalid_prompt`.
  - Other notes (403 classification, more than 64 steps `tool call id not found`, headless `PreToolUse` ask/deny, `/usage` crash on a missing reset timestamp) need no provider change.
- Quota CLI and models: `agy -p /usage --output-format json` keeps `command.data.groups[].buckets[]` with `window`, `remaining_fraction`, and `reset_time`. The `3p-5h` bucket can omit `reset_time`; `opencode-quota` already treats it as optional. `agy --output-format stream-json models` returns 20 models.
- Restricted agent gating (`opencode-bridge` `1.1.0`, `agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning):
  - `AGY_ACP_LIVE=1 npx vitest run test/acp/live.test.ts`: 3/3 passed (plain prompt, echo bridge round-trip, never lets `write_file` succeed).
  - The `opencode-side` agent and `agy acp --login` were not re-checked.
- Permission shape and denied `read_file`: the bridge `call_mcp_tool` permission shape is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). A denied out-of-workspace `read_file` still fails its sibling call and ends the turn with `end_turn` (4.76 s).
- MCP wait limit: a blocked bridge `tools/call` failed `180.00 s` after the claim with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s (bridge soft-reply stays 170 s). The probe must wait for the bridge client (`waitForClient`) before `session/prompt`, as `src/acp/live-session.ts` does; otherwise the model reports `call_mcp_tool` as unavailable.
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `138.11 s`; `tools.opencode.sessionMove` succeeds in `4.25 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`: older agy versions advertise no `promptCapabilities`, so the provider sends them text notes instead of audio, video, and PDF blocks.

## Configurable bridge tool timeout (agy 1.5.27, issue #251)

Date: 2026-12-09. OpenCode 2.5.0.

- agy MCP timeout: no `mcp_config.json` key changes agy's 180 s MCP call limit. `callToolTimeout` appears in the agy binary only as a Go method name (`McpClientSessionInstance.callToolTimeout`), and the agy MCP docs list no timeout field. A workspace plugin MCP server with a 30 s `sleep` tool, configured with `timeout: 5`, then `timeout_ms`, `callToolTimeout`, `toolTimeout`, and `timeout` all set to `5000`, still returned after about 30 s in every run. The bridge soft-reply therefore stays capped at 170 s.
- Provider options: OpenCode passes provider config to the aisdk `sdk` hook as `event.options`. The v2 config `providers["google-agy-acp"].request.body.toolTimeout` and the v1 config `provider["google-agy-acp"].options.toolTimeout` both arrive there.
- Provider change: `resolveSoftTimeoutMs` in `src/acp/tool-timeout.ts` reads `toolTimeout` (ms) from the provider options, then `OPENCODE_AGY_TOOL_TIMEOUT_MS`, else the 170 s default, clamped to 1-170 s. The knob can only shorten the wait before the bridge returns "Still running...".

## Reads gated by OpenCode permissions (agy 1.5.27, issue #251)

- Problem: agy auto-allows built-in `read_file` inside the workspace without a `session/request_permission`, so the plugin could not gate it and OpenCode rules such as `read *.env -> ask` never applied.
- Spike: a workspace plugin agent with `tools: []` and `enable_mcp_tools: true` lists only `manage_task` (plus `call_mcp_tool` once the bridge connects); omitting `tools` falls back to agy's default set.
- Change: the `opencode` agent ships `tools: []` (agy plugin `opencode-bridge` `1.2.0`), `read_file` left `ALLOWED_BUILTINS`, and `permission.ts` rejects every non-bridge request, including OpenCode tool-output files. The model reads with the OpenCode `read` tool through `call_mcp_tool`, so `permission.read` and `external_directory` apply. Tool signatures come from the tool index, not from the schema cache files.

## Usage accounting and cache-hit invariants (agy 1.5.27)

Audited across 233 live `session/prompt` turns in `AGY_ACP_DEBUG=1` logs (`gemini-4-neon-xhigh`, `gemini-4-neon-low`, `gemini-4-hydrogen-low`):

- `PromptResult.usage.inputTokens` is non-cached input only: `totalTokens === inputTokens + cachedReadTokens + cachedWriteTokens + outputTokens` held with zero difference on 233/233 turns (`outputTokens` includes `thoughtTokens`). `mapUsage` in `src/acp/stream-map.ts` therefore maps `inputTokens` directly to `noCache` and sums `inputTokens + cachedReadTokens + cachedWriteTokens` for `inputTokens.total`.
- `PromptResult.usage` is cumulative over every internal LLM round inside the ACP turn: `sum(usage_update.used) === totalTokens` held with zero difference on 233/233 turns.
- Parallel MCP tool calls from one LLM round are dispatched sequentially without emitting a new `usage_update` between siblings.
- `LiveSession` (`src/acp/live-session.ts`) tracks `lastContextUsed` with a 5-minute TTL (`PROMPT_CACHE_TTL_MS`), consumes each positive `usage_update.used` once on the first `tool-calls` pause of a round (`cacheRead = min(prevUsed, used)`, `inputTokens = used - cacheRead`), emits empty usage for sibling calls in the same batch, and emits only the clamped residual (`max(0, real - emitted)`) at turn settle so per-step totals sum to `PromptResult.usage` and the final `finish` message stays at ~1x live context instead of triggering premature OpenCode auto-compaction.

## `session/fork` and cache warming (agy 1.5.27, OpenCode 2.5.0)

Date: 2026-12-09. Probed live on `agy 1.5.27` and audited against OpenCode `2.5.0` (`anomalyco/opencode` `WarmingPlugin` and `claude-agent` provider).

- `session/fork` (advertised via `agentCapabilities.sessionCapabilities.fork: {}` in `agy >= 1.5.26`):
  - Accepts `{ sessionId, cwd, mcpServers: [], _meta }` and returns a new UUID `sessionId` with a copy of the source session's full structured history (works cross-process and from `--agent opencode-side`). Unknown `sessionId` returns JSON-RPC `-32002`.
  - Does not inherit `_meta.antigravity.systemPrompt.append` unless explicitly passed on the `session/fork` request.
  - Because `agy` embeds `Conversation ID: <sessionId>` and `Artifact Directory Path: .../brain/<sessionId>` near the top of `<user_information>`, the new UUID always misses Gemini's prompt cache on turn 1 of any fork (live measurement: `S1 T2 = 8442`, `F1 T1 = 0`, `F1 T2 = 8750`, `S1 T3 = 8558` `cachedReadTokens`).
- Provider implementation (`src/acp/process.ts`, `src/acp/live-session.ts`, `src/acp/language-model.ts`, `src/acp/session-sync.ts`, `src/acp/register.ts`, `src/acp/register-catalog.ts`):
  - **Compaction and `ctx.session.generate` side calls**: when the primary session has a clean stored `SessionRecord` whose `messageHashes` are an exact prefix of `o.prompt` (and `authKey` matches and primary has no active turn), the warm `opencode-side` process calls `session/fork`, sends only the delta prompt, and closes the throwaway fork immediately after. Falls back to `session/new` + budgeted checkpoint replay on older `agy` (`!supportsFork`), prefix/auth mismatch, or `-32002` failure.
  - **OpenCode forked sessions**: `model.request` reads `ctx.session.get({ sessionID }) -> fork.sessionID` into `x-opencode-agy-fork-source` (cached per session, cleared on `session.deleted`). On turn 1 of the child session, `runLocked` calls `session/fork` only when the parent record is clean, matches `fingerprint`, and is an exact prefix of the child's messages (tip-only guard: mid-conversation forks fall back to `session/new` + checkpoint replay because `agy` cannot truncate forked history).
  - **Cache warming**: OpenCode `WarmingPlugin` fires `kind: "generate"` keep-alive pings and only stops on a cache miss when `cache.read < cache.write`. Because Gemini implicit caching reports `cachedWriteTokens: 0` and throwaway forks always hit `cachedReadTokens: 0`, global `warming: true` would bypass the miss detector and burn cold input tokens without refreshing the parent cache. `applyProviderRecord` (`src/acp/register-catalog.ts`) therefore defaults `settings.cache.warming = false` while preserving any explicit user override in OpenCode config.

## Re-check on agy 1.5.28

Date: 2026-12-10. OpenCode 2.5.1.

- Release delta: `agent_message_chunk` and `agent_thought_chunk` now carry a step-keyed `messageId` string (`step-1`, `step-3`, ...; the message and thought chunks of one step share it, and the step counter continues in a forked session). `stream-map.ts` ignores the field. `agy acp` no longer auto-resumes unrelated interrupted conversations at startup (no plugin workaround existed). `NON_RETRYABLE_QUOTA_EXCEEDED` now fails immediately instead of being retried; `classifyAgyError` and `AGY_RATE_LIMIT_LINE` match it as `rate_limited`. The rest of the release is client-only (login and logout commands, terminal progress, usage indicators, proxy and MCP OAuth fixes).
- `session/fork` with `_meta.jetbrains.air.fork.messageId`: forking at the first turn's `messageId` (`step-3`) gives a session that remembers only that turn, a tip fork (no `messageId`) keeps the full history, and the source session stays intact. An unknown id returns `-32602` (`fork point message "..." is not a message of this agent`); a numeric id returns `-32602` (`cannot unmarshal number ... of type string`). The provider still forks at the tip only; per-turn forks for mid-conversation OpenCode forks are left to a separate change.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.5.28`; `authenticate` `_meta.antigravity.tier` and the `session/new` keys (`sessionId`, `models`, `modes`, `configOptions`, `_meta`) are unchanged. `configOptions` are `model`, `thought_level`, `mode`.
- Quota CLI and models: `agy -p /usage --output-format json` keeps `command.data.groups[].buckets[]` with `window`, `remaining_fraction`, and `reset_time`. The `3p-weekly` and `3p-5h` buckets omit `reset_time`, and missing `remaining_fraction` is now omitted instead of sent as zero; the opencode-quota `google-agy-acp` provider already skips such buckets. `agy models` lists 20 models.
- Restricted agent gating: the `opencode` agent without the bridge lists only `manage_task`; `read_file` stays absent. The live suite (`AGY_ACP_LIVE=1`, 4 tests, including the `write_file` refusal and the fork test) passes in 38.84 s.
- Permission shape: the bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). No denied built-in sibling check applies: the agent exposes no built-in that asks for permission.
- MCP wait limit: a blocked bridge `tools/call` failed with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn` (188.78 s for the whole prompt). Still 180 s; the bridge soft-reply stays 170 s.
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `151.02 s`; `tools.opencode.sessionMove` succeeds in `3.37 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Resume of interrupted and pendingTurn sessions

Date: 2026-12-11. Restart while paused probed live on `agy 1.5.27` and `agy 1.5.28`; abort while paused then restart probed on `agy 1.5.28` (PR #256).

- `runLocked` now calls `session/resume` for interrupted and `pendingTurn` records when `canResumeSession` accepts them, instead of `session/new` plus history replay. The former `!record.interrupted && !record.pendingTurn` guard (82fc29e) was precautionary, with no spike evidence behind it.
- Restart while paused on a bridge MCP call: the record keeps `pendingTurn: true` and `deliveredCount`. After the `agy acp` process is killed, `session/resume` reuses the same agy session, the provider sends only the messages from `deliveredCount` on, and `cacheRead > 0`.
- Abort while paused on a bridge MCP call: `session/cancel` plus rejecting the pending MCP call settles the turn (the live test waits up to 10 s). `markInterrupted` writes `interrupted: true` and `submittedHashes`, and clears `pendingTurn` and `deliveredCount`. After a process restart, `session/resume` reuses the same agy session, the model recalls earlier turns, `cacheRead > 0`, and the record ends with `interrupted: false`.
- Fallbacks: an interrupted record whose `submittedHashes` are not a prefix of the prompt, or that has deferred steering not yet sent, opens `session/new` with full replay. A failed `session/resume` still falls back to `session/new`.
- Live suite (`AGY_ACP_LIVE=1`, 6 tests, including both restart cases) passes in 95.17 s on `agy 1.5.28` with this PR merged into main.
- Not probed below `agy 1.5.27`; `MIN_AGY_VERSION` stays `1.5.10` because resume errors fall back to `session/new`.

## `location.shutdown` scope (OpenCode 2.4.5, issue #260)

- Each OpenCode location runs its own plugin instance, but `ctx.event.subscribe` is host-wide: every instance receives every `location.shutdown`. The `@opencode/schema` 2.4.6 event carries `location: { directory, workspaceID? }` at the top level, not in `data`.
- Before the fix, evicting one idle location (or `DELETE /api/debug/location`) disposed the `google-agy-acp` registration in every loaded location until reload.
- `register.ts` now disposes only when `event.location` matches `ctx.location` (resolved directory and `workspaceID`). An event or context without a directory still counts as own, so hosts that omit `location` keep the old behaviour. `location.reload` emits `location.shutdown` for each location, so every instance still cleans up.

## Unparked bridge tool calls (PR #259)

Date: 2026-12-11. Source: PR #259 and its unit tests in `test/acp/language-model.test.ts` and `test/acp/mcp-bridge.test.ts`. Not reproduced in a live probe.

- agy can emit a bridge `tool_call` (`call_mcp_tool`) and never park it: it neither sends `session/request_permission` for the call nor calls the MCP bridge. The call can arrive already `failed` or `completed`, can turn `failed` or `completed` in a later `tool_call_update`, or can stay open until `session/prompt` settles.
- Before the fix, each such call reached OpenCode as a `tool-call` part. The step finished with `tool-calls`, OpenCode ran tools agy had abandoned, the next step came back as an empty reply, and the `PendingTools` entries leaked.
- `live-session.ts` now holds bridge `tool-call` parts in `LiveTurn.pendingBridgeParts` and releases them in issue order once agy parks the call, either through a permission request or an MCP claim. A held call that turns `failed` or `completed` is removed from `PendingTools` and `callOrder`. A bridge `tool_call` that arrives already terminal never reaches OpenCode.
- When `session/prompt` settles, held calls are dropped. Parked calls that agy never claimed go through `PendingTools.abandonById`, so OpenCode's result is delivered later as a late result.
- The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes on `agy 1.5.29` with this PR merged into main, but it does not trigger this case. On an agy bump, rely on the unit tests for it.

## Re-check on agy 1.5.29

Date: 2026-12-11. OpenCode 2.5.1.

- Release delta: client, UI, and security fixes only (`/diff` `f:`/`-f:` filters, transcript `c` copy, `<agent-embed>` rendering, `--remote-agent` 8 MiB limit, `mcp_config.json` `0600` permissions, `--json-schema` `$ref` blocking, `run_workflow` path/size checks, `gemini-3.1-flash-lite` default for direct `GEMINI_API_KEY`, `manage_task` finished-task kill no-op, plus Remote Control, auth, quota, symlink, and swarm fixes). No ACP protocol changes require provider edits.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.5.29` with `protocolVersion` `1` and unchanged capabilities (`loadSession`, `promptCapabilities` `{ image: true, audio: true, embeddedContext: true }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth.logout`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview }`) and `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`). `authenticate` (`oauth-personal`) returns `_meta.antigravity.tier` `g1-pro-tier`. `session/new` returns `sessionId`, 20 models, 4 modes (`default`, `accept-edits`, `auto`, `plan`), 3 `configOptions` (`model`, `thought_level`, `mode`), and `_meta`; `session/fork` returns the same keys, and chunks carry a step-keyed `messageId` (`step-1`).
- Quota CLI and models: `agy -p /usage --output-format json` and `agy usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`; `3p-5h` still omits `reset_time`). `agy --output-format stream-json models` lists 20 models.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `68.96 s` (after one initial `cacheRead > 0` miss on the aborted-pending resume test).
- Permission shape: the bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`).
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after the claim (`189.12 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `154.98 s` (`end_turn`); `tools.opencode.sessionMove` succeeds in `1.92 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.5.30

Date: 2026-12-13. OpenCode 2.5.1.

- Release delta and ACP additions:
  - **Per-round cumulative `turnUsage` on `usage_update` (undocumented in release notes)**: `initialize` adds `agentCapabilities._meta.antigravity.turnUsage: true`. After each LLM round, `usage_update` now includes `_meta.antigravity.turnUsage` (`inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`, `thoughtTokens`, `totalTokens`), cumulative within the active `session/prompt` turn and reset at the start of the next turn (probed on multi-round/multi-turn `gemini-4-neon-low` and `claude-sonnet-5-5-low`; final round matches `PromptResult.usage` identically, and per-round deltas satisfy `delta(input + cachedRead + cachedWrite + output) == used`). `live-session.ts` now consumes `_meta.antigravity.turnUsage` deltas in `takeStepUsage()` and subtracts all 5 emitted counters in `reconcileTurnUsage()`, falling back to the `used` heuristic on `agy < 1.5.30`.
  - **Saved `settings.json` `permissions` in `agy acp`**: `agy acp` now honors saved `permissions` rules (`allow`, `deny`, `ask`) from `settings.json` (plus isolated per-field decoding). `allow` on `opencode-bridge_bridge` still parks calls via `markClaimed()`, and `deny` drops unparked bridge calls cleanly via `dropUnparkedBridgeCall()` (PR #259). Caveat: a user-saved `allow` rule for a foreign agy MCP server (or `mcp(*)`) bypasses `session/request_permission` and is classified as `foreign-mcp` (`providerExecuted: true`) rather than `violation`.
  - **Other release changes**: `AGY_ADC_AUTH` / pay-as-you-go sessions now fetch live model catalog and feature config by default (with static fallback when disabled; flows automatically through `binary.ts` and `process.ts`). Outbound Streamable HTTP MCP / MCP OAuth `User-Agent` changed to `antigravity-client/<version>` (no impact on stdio `bridge-proxy.mjs`). Remaining changes are client, UI, and security fixes.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.5.30` with `protocolVersion` `1`, `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`), and existing capabilities (`loadSession`, `promptCapabilities` `{ image: true, audio: true, embeddedContext: true }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth.logout`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns `_meta.antigravity.tier` `g1-pro-tier`. `session/new` and `session/fork` keep the same keys (`sessionId`, 20 models, 4 modes `default`/`accept-edits`/`auto`/`plan`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), and chunks keep `messageId` (`step-1`).
- Quota CLI and models: `agy -p /usage --output-format json` and `agy usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`; `3p-5h` still omits `reset_time`). Note: `agy 1.5.30` also handles informational-only usage groups without metered buckets (for example shared-pool Workspace plans). `agy --output-format stream-json models` lists 20 models.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `58.59 s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output, and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after the claim (`185.38 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- antigravity-cli#1684: `systemPrompt.append` containing the pre-2.4.0 OpenCode Code Mode session move tool name still fails with `RESOURCE_EXHAUSTED (code 429)` after `153.68 s` (`end_turn`); `tools.opencode.sessionMove` succeeds in `1.74 s`. README note stays unchanged.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.5.31

Date: 2026-12-15. OpenCode 2.5.1.

- Release delta and ACP additions:
  - **`/usage` advertised as an ACP command**: after `session/new`, `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, and `usage` (`Show session token usage and account quota`). `StreamMapper.map()` ignores `available_commands_update` (default branch, no parts), so no change is needed.
  - **Turns settle on cancel and close**: `session/cancel` mid-turn resolves the prompt with `stopReason: "cancelled"` about 13 ms later, after a final `usage_update` carrying `_meta.antigravity.turnUsage`; a follow-up prompt on the same session ends with `end_turn`. `session/close` during an in-flight turn returns `{}` and the prompt resolves within 8 ms with `stopReason: "cancelled"` and no `usage` (earlier versions could hang). A prompt on a closed session fails with JSON-RPC `-32002` `Session not found: <id>`; the pool never prompts after `closeSession()`, which drops update handlers first. The `CANCEL_SETTLE_TIMEOUT_MS` restart path in `language-model.ts` should fire less often.
  - **Empty video attachments rejected up front**: an embedded `resource` with `mimeType: video/mp4` and an empty payload fails `session/prompt` with `-32602` `Invalid prompt: prompt[1]: resource file:///tmp/empty.mp4: invalid video/mp4 payload: empty MP4/MOV container: zero duration in 'mvhd' atom`. `classifyAgyError()` maps it to `invalid_prompt` with the existing "Remove or shrink the attached file" hint.
  - **Other release changes**: non-default model families use the server default reasoning effort (the provider sends no effort); persistent wildcard permission grants are stricter (the provider answers only `allow_once`/`reject_once`). Remaining changes are client, UI, and security fixes.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.5.31` with `protocolVersion` `1`, the same `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new` keeps the same keys (`sessionId`, 20 models, 4 modes `default`/`accept-edits`/`auto`/`plan`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), and chunks keep `messageId` (`step-N`). Stop reasons are unchanged.
- Quota CLI and models: `agy -p /usage --output-format json` keeps `command.data.groups[].buckets[]` (`id`, `name`, `window` `weekly`/`5h`, `remaining_fraction`, optional `reset_time`; the Claude and GPT `5h` bucket still omits `reset_time`). `agy --output-format stream-json models` lists 20 models.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus a new informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `65.68 s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output, and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.02 s` after the permission grant (`187.70 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- Auth findings (issue #271): `initialize.authMethods` lists only `oauth-personal`, `gemini-api-key`, and `agent-platform` (`oauth-business` was removed when `agy 1.5.28` introduced unified `agy login`). Live ACP test on `agy 1.5.31` confirmed `authenticate({ methodId: "oauth-personal" })` succeeds while `authenticate({ methodId: "oauth-business" })` fails with JSON-RPC `-32602` (`Unsupported auth method: "oauth-business"`). OpenCode v2 `type: "command"` integration methods run with `stdin: "ignore"` and persist stdout as `Credential.Key`, so Google login uses `type: "external"` (`agy login`, or `agy` on older versions) and `process.ts` maps `oauth-business` to `oauth-personal` whenever `initialize.authMethods` omits `oauth-business` and advertises `oauth-personal`.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.5.32

Date: 2026-12-16. OpenCode 2.5.1.

- Release delta and ACP additions:
  - **Hard quota classification (`third-party quota reached`)**: `agy` now treats `third-party quota reached` (and `individual quota reached` in `IsHardQuotaExhaustedMessage`) as hard quota exhaustion instead of a transient rate limit even when structured metadata is absent. Updated `classifyAgyError()` (`src/acp/errors.ts`), `AGY_RATE_LIMIT_LINE` (`src/acp/stream-map.ts`), and the non-retry hint in `language-model.ts` (`usage limit reached|quota reached|NON_RETRYABLE_QUOTA_EXCEEDED`) so these failures classify as `rate_limited` without falsely claiming `agy already retried`.
  - **Binary media validation (PDF prompts and MCP responses)**: an embedded `resource` with `mimeType: application/pdf` and an invalid payload fails `session/prompt` up front with `-32602` `Invalid prompt: prompt[1]: resource file:///tmp/bogus.pdf: invalid application/pdf payload: invalid or corrupt PDF: missing %PDF- header`; `classifyAgyError()` already maps it to `invalid_prompt`. An MCP tool result containing malformed `image/jpg` is offloaded to disk (`[Resource offloaded to file:///...media_0.jpg]`) instead of breaking subsequent turns, and the turn completes cleanly with `end_turn`.
  - **`session/list` `cwd` filter**: `session/list` with a valid absolute `cwd` returns matching sessions, while a relative path fails with `-32602` (`Invalid cwd "relative/path": must be an absolute path`). The provider never calls `session/list`.
  - **`AGY_CLI_AUTO_COMPACT_OVERRIDE`**: honored per ACP session against the active model context window (probed live with `AGY_CLI_AUTO_COMPACT_OVERRIDE=50000`, completing cleanly). The provider inherits `process.env` unchanged into `agy acp`, so user overrides pass through.
  - **Account eligibility refusals & other changes**: eligibility refusal messages drop the `Eligibility check failed: PERMISSION_DENIED (code 403):` prefix and append `"Run /logout to sign in with another account."`; `TOS_MARKER` substring detection in `src/acp/errors.ts` is unaffected. `AGY_ADC_AUTH` adds a 30 s fallback timeout and default-config fallback (transparent to `agent-platform`). MDM `admin_settings.json` and remaining changes are client, UI, Remote Control, and security fixes.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.5.32` with `protocolVersion` `1`, the same `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new` keeps the same keys (`sessionId`, 20 models, 4 modes `default`/`accept-edits`/`auto`/`plan`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, `usage`, and chunks keep `messageId` (`step-N`). Stop reasons are unchanged.
- Quota CLI and models: `agy -p /usage --output-format json` keeps `command.data.groups[].buckets[]` (`id`, `name`, `window` `weekly`/`5h`, `remaining_fraction`, optional `reset_time`; `3p-5h` still omits `reset_time`). `agy --output-format stream-json models` lists 20 models.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `59.66 s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output, and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.02 s` after the permission grant (`180.01 s` after bridge claim, `190.30 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.0

Date: 2026-12-18. OpenCode 2.6.3.

- Release delta and ACP/MCP impact:
  - **Auto mode `readOnlyHint` approval**: Auto mode on consumer accounts now auto-approves MCP tool calls when the server advertises `readOnlyHint: true` and not `destructiveHint: true`. `applySelections()` (`src/acp/process.ts`) enforces `mode: "default"` on every ACP session and `McpBridge` (`src/acp/mcp-bridge.ts`) emits no `readOnlyHint` annotations, so the bridge is unaffected.
  - **MCP sorting and hardening**: enabled MCP tools are sorted deterministically by name (aligning with `sortTools()` in `src/acp/session-sync.ts`). Unsafe server/tool names (path separators, traversal segments, control characters) are rejected in MCP state caches (`isSafeServerStateName`), and reserved internal compaction metadata keys are stripped from untrusted MCP tool responses. `opencode-bridge_bridge` and OpenCode tool names use safe identifiers and `McpBridge` returns only `{ content, isError? }`.
  - **Vertex AI / ADC MIME filtering**: `agy` stops inlining six unsupported `application/*` text MIME types under Application Default Credentials. `fileBlock()` (`src/acp/session-sync.ts`) already embeds only `image/*`, `audio/*`, `video/*`, and `application/pdf`, omitting other `application/*` attachments.
  - **Other changes**: Agent View (`agy agentview`), shared local server (`agy server`), Web UI (`--hub`), custom themes, `/btw`, voice dictation, `/swarm`, startup hook discovery, and Web UI `"Model quota reached"` banners are client/UI/Remote Control changes. Binary symbol diff against `1.5.32` confirms `cli/acp/` only added `acp.buildLSConfig` plus internal `serverTurns` `PersistentAgent*` -> `Bot*` renames and Remote Control helpers, with no ACP JSON-RPC handler or quota error string changes; `agy acp --help` flags are unchanged.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.0` with `protocolVersion` `1`, the same `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same shapes (`sessionId`, 19 models, 4 modes `default`/`accept-edits`/`auto`/`plan`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, `usage`, chunks keep `messageId` (`step-N`), and `usage_update` keeps `_meta.antigravity.turnUsage`. Stop reasons are unchanged.
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`id`, `name`, `window` `weekly`/`5h`, `remaining_fraction`, optional `reset_time`; `3p-weekly` and `3p-5h` omit `reset_time`). `agy --output-format stream-json models` lists 19 models.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note; summary now includes `themes 0`): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `1m6s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output, and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.03 s` after the permission grant and bridge claim (`186.75 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.1

Date: 2026-12-19. OpenCode 2.6.4.

- Release delta and ACP/MCP impact:
  - **`session/load` and `session/resume` `cwd` fix**: resolves updated working directories (`normalizeLocalSessionPath`, `resolveSessionWorkingDir`, `sessionLoadWorkingDir`) with no wire change; `src/acp/process.ts` already passes `cwd`.
  - **ACP/process and sign-in fixes**: `agy acp --process-per-session` fixes PID 1 worker exit (`watchParentWith`, unused since the plugin spawns `agy acp --agent opencode`). Workforce Identity Federation SSO URL normalization applies in `agy acp` browser sign-in.
  - **Plugin and tool changes**: adds Agent Plugins 1.1.0 `hooks.json` loading and symlink root confinement while keeping trusted global plugins working (`agy-plugin/plugin.json` defines 0 hooks). `read_file` line-prefix and multimodal defaults are unaffected (`opencode` agent `tools: []` excludes `read_file`).
  - **Headless CLI and `--version`**: print mode, `agy models`, `agy agents`, and `agy usage` no longer probe `/dev/tty` or spawn `tmux`. Global `--version` runs after flag parsing (`src/acp/binary.ts` passes `["--version"]`).
  - **Binary diff (`1.6.0/antigravity` vs `1.6.1/antigravity`)**: `rea.inspect_go_binary` plus symbol/string diff shows zero removed `cli/acp/` symbols, new Remote Control helpers (`GetRemoteControlInfo`, `MintRemoteControlPairingSecret`) and macOS Computer Use flags (`ComputerUseMacOSEnabled`, `SubscribeComputerUseFlagChanges`), and zero symbol changes in `cli/*plugin*` (500) or `cli/*mcp*` (64). The only new quota string is `"Model quota reached"`, already matched by `classifyAgyError()` (`src/acp/errors.ts`). `"Quota limit reached"`, `"Out of AI credits"`, `"Upgrade to keep going"`, and `"MCP tool call to server"` counts are unchanged (1 each), and new `"timed out after"` strings are WebChannel and Keychain only.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.1` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new` keeps the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, `usage`, chunks keep `messageId` (`step-1`), and `usage_update` keeps `_meta.antigravity.turnUsage`.
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `1m2s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output, and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then the model replied `done` and ended with `end_turn` (`195.66 s` after permission grant and bridge claim, `200.11 s` total including the follow-up reply round). Still 180 s; the bridge soft-reply stays 170 s.
- `MIN_AGY_VERSION` stays `1.5.10`.

## OpenCode v2 Host Contracts for Turn, Lifecycle, Error, and Storage Improvements (PR #283)

Date: 2026-12-22. Source: static audit of `anomalyco/opencode` (`packages/core`, `packages/plugin/src/promise`, and `packages/ai/src/provider-error.ts`) and unit tests in `test/acp/`. Not exercised in a live OpenCode host probe; `agy 1.6.1` wire behavior is unchanged. OpenCode claude-agent SHA: `8193043734`.

- **`session.hook("context")` error and abort propagation**: `packages/core/src/aisdk.ts` flattens `ToolResultValue { type: "error" }` into `{ type: "text" }` and forwards `part.providerMetadata` as AI SDK `providerOptions`. `context-hook.ts` stamps `providerMetadata["google-agy-acp"] = { toolError, toolAborted }` without mutating input messages or sibling provider keys, so `session-sync.ts` preserves MCP `isError: true` and `language-model.ts` cancels parked turns when a tool is aborted.
- **Lowered tool media (`isToolMedia`)**: OpenCode converts media returned by tools into a trailing `user` message whose first part is `{ type: "text", text: "Attached media from tool result:" }` followed by `file` parts. `session-sync.ts` folds these files onto the preceding tool outcome without overwriting inline images, renders them under `[tool]` in checkpoints, and excludes them from `trailingUserStartIndex` so crash recovery does not replay delivered media as user steering.
- **Typed error classification (`APICallError`)**: `packages/core/src/aisdk.ts` converts `APICallError` instances from `@ai-sdk/provider` into `Response` objects for `classifyProviderFailure()` (`packages/ai/src/provider-error.ts`), reading `statusCode`, `responseHeaders["retry-after"]`, and `{ error: { code, message } }` in `responseBody`. `errors.ts` (`toStreamError`) wraps `rate_limited` (`429`, `quota_exceeded` or `rate_limit_exceeded`), `auth_required` (`401`), `tos_disabled` (`403`), and `invalid_prompt` (`400`, `context_length_exceeded` or `invalid_request_error`) with `isRetryable: false` and `cause: AgyAcpError`, keeping `classifyAgyError()` and `toAgyError()` unchanged.
- **Idle subagent retirement and execution-end cleanup**: `session.hook("experimental.idle")` reports `{ sessionID, background }`, and `ctx.session.get({ sessionID })` exposes `parentID` on child sessions. `register.ts` retires idle subagent processes under `lockSession` when `background.length === 0` while keeping the stored record for resume, and subscribes to `session.execution.{succeeded,failed,interrupted}` to cancel orphaned parked turns without waiting for the 170 s bridge soft timeout.
- **Host storage, reload handover, pricing, and instruction trimming**: Promise plugins expose `ctx.storage` (`get`, `set`, `remove`, `scan`), which `storage.ts` uses for per-session records (`sessions/<id>`, 30-day TTL) and per-account model/context-limit caches (`catalog/<identity>`), retaining omitted models as `status: "deprecated"`. `plugin.ts` shares an `AgyProcessPoolRegistry` across live reloads (10 s handover, 60 s startup timeout, immediate dispose on `location.shutdown`). `register-catalog.ts` copies upstream `cost` from `editor.get("google" | "google-vertex")?.models` for billed API/Vertex auth while keeping OAuth at zero cost, and `context-hook.ts` strips duplicate `core/date` and `core/environment` entries from `metadata.experimental.instructions`.

## Re-check on agy 1.6.2

Date: 2026-12-22. OpenCode 2.6.6. OpenCode claude-agent SHA: `2da8802ae8`.

- Release delta and ACP/MCP impact:
  - **`call_mcp_tool` schema tightening**: `Arguments` changes from `jsonschema:"required"` to `jsonschema:"required,type=object"`. Nested argument schemas remain absent, so `renderToolIndex()` (`src/acp/session-sync.ts`) is still required.
  - **ACP and auth fixes**: Vertex/ADC sessions refresh expired access tokens (`applyVertexConfig.func3`, `setADCCancelWithBackendMuHeld`), ACP sessions no longer hang when a conversation stream closes without error (`session.(*Stream).start.func1.2`), `useG1Credits` in `settings.json` is respected (`SetUseAICredits`), `agy acp` tool notifications reflect `PreToolUse` rewritten arguments (`effectiveToolCall`; `opencode-bridge` defines 0 hooks), and browser sign-in fixes JetBrains/Cloud Workstations (`browserUnavailableReasonFor`). None change the ACP JSON-RPC wire contract; `agy acp --help` flags are unchanged.
  - **MCP, plugins, modes, and parallel tools**: runs up to 16 parallel-safe tool calls per turn (sibling-deny behavior verified unchanged below), unblocks MCP calls made while a server is still loading/reconnecting so cancel and timeouts take effect immediately, raises the Gemini personal media cap from 24 MiB to 64 MiB, adds `/plugin` hook review (`opencode-bridge` has 0 hooks and remains enabled), and renames `/config` `default` mode display text to `request review` in the CLI UI only (ACP mode IDs and names are unchanged).
  - **Binary diff (`1.6.1/antigravity.1797924815472914805.old` vs `1.6.2/antigravity`)**: `rea.inspect_go_binary` plus `.gopclntab` symbol/string diff shows `cli/acp/` `1724 -> 1730` (`+23 -17`, remaining changes are internal `serverTurns` Bot/Remote Control and `ConversationMemory`/`StreamSearchCode` refactors), `cli/*mcp*` unchanged (`29 -> 29`), and `cortex/utils/mcp` replacing `toolAnnotationsFor` with `toolMetadataFor` / `ScopedAccessor.ToolMetadata` plus OAuth discovery checks (`oauthEndpointCheck`, `checkedTransport`, `ProbeServerAuth`). Extra occurrences of `"Quota limit reached"`, `"Out of AI credits"`, and `"Upgrade to keep going"` (`1 -> 2`) come from bundled release notes; `"MCP tool call to server"` is unchanged (`1`). New Vertex/GCP access-error strings (`"requires an eligible paid billing account in a supported region"`, `"disallowed by organization policy (constraints/vertexai.allowedModels|allowedGenAIModels)"`, `"MCP servers are disabled by organization policy"`) fall through to `AgyAcpError("other")` (`src/acp/errors.ts`), surfacing agy's exact message without retrying.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.2` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, `usage`, chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged.
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `1m0s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after permission grant and bridge claim (`182.53 s` to turn end, `185.69 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (`8193043734` -> `2da8802ae8`, OpenCode `2.6.4` -> `2.6.6`): zero commits to `packages/core/src/aisdk.ts` or `packages/ai/src/provider-error.ts`; 4 commits to `packages/core/src/plugin/provider/claude-agent` (`3a1a03ba9e` preserves stateless system prompts, already covered by `prepareCall()` / `runSideCallLocked()` in `src/acp/language-model.ts`; `0d554fb455`, `41cf27661a`, `2da8802ae8` are Claude websearch MCP pooling/eviction, N/A since `google-agy-acp` has no Claude websearch tool and `AgyProcessPool.acquire()` already guards `onDead` and failed-startup eviction by slot identity). No breaking host-contract changes and no deferred items.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.3

Date: 2026-12-23. OpenCode 2.6.7. OpenCode claude-agent SHA: `0c3831ef01`.

- Release delta and ACP/MCP impact:
  - **Error messages and retry classification**: improves user-facing errors for unavailable models, TLS certificate failures (`"Unable to establish a secure connection due to a TLS certificate error. Check your network proxy or system certificate settings."`), and request timeouts (`"The request timed out waiting for a response from the server. Please try again."`), stops retrying unavailable-model errors, and marks print-mode timeouts retryable vs TLS/unavailable-model non-retryable. All fall through cleanly to `AgyAcpError("other")` (`src/acp/errors.ts`), surfacing agy's exact message without retrying; `⚠` retry/rate-limit prefixes (`API error (attempt`, `Usage limit reached`, `Quota reached`) are unchanged (`0` diff vs `src/acp/stream-map.ts`).
  - **Remote-agent `/diff`, plugins, and MCP lifecycle**: adds `/diff` and workspace `vcs` support for `--remote-agent` sessions, tolerates JSONC comments and trailing commas in `plugin.json` / `mcp_config.json`, suspends plugin MCP servers during plugin install/upgrade/uninstall (`McpManager.SuspendSpecs` / `ScopedAccessor.SuspendSpecs` / `isSpecSuspended`), fixes MCP OAuth browser sign-in panel updates, and resolves `--dangerously-skip-permissions` / `--sandbox` admin-policy startup races. None change the ACP JSON-RPC wire contract; `agy acp --help` flags are unchanged.
  - **Binary diff (`1.6.2/antigravity` vs `1.6.3/antigravity`)**: `rea.inspect_go_binary` (`go1.28-20261211-RC00` -> `go1.28-20261214-RC00`) plus `.gopclntab` symbol/string diff (`269366 -> 269547` funcs) shows `cli/acp` `1605 -> 1611` (`+6 -0`, solely `serverTurns.{GetRemoteVCSFileContent,GetRemoteVCSState,ReadRemoteVCSFile}`), `cli/*mcp*` `231 -> 233` (`+2 -0`, TUI `McpAuthModel.{resume,syncBrowserSignIn}`), `cortex/utils/mcp` `815 -> 826` (`+11 -0`, `SuspendSpecs` / `isSpecSuspended` / `localhostRedirectURL` / `oauth.isPortTaken`), `usage` (`105 -> 105`) and `plugin` (`1009 -> 1009`) unchanged, and `cortex/utils/utils.` `608 -> 620` (`+16 -4`, `forEachErrorInfoReason`, `customUserErrorMessageFromErrorInfo`, `extractRPCErrorDetailsAndUIMessage`, `wireGRPCStatusUIMessage`, `explicitTransportErrorStatus`, `isTimeoutErrorForHTTPStatus`, `IsModelCapacityExhaustedError`, `IsValidationRequiredError`; removed `isNonRetryableQuotaReason`). `"MCP tool call to server"` (`1`), `"Quota limit reached"` (`2`), `"Out of AI credits"` (`2`), and `"Upgrade to keep going"` (`2`) counts are unchanged.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.3` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `plan`, `learn`, `reverse-engineer-anything`, `usage`, chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged.
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `1m1s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after bridge claim (`180.02 s` after permission grant, `182.99 s` to turn end, `190.07 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (`2da8802ae8` -> `0c3831ef01`, OpenCode `2.6.6` -> `2.6.7`): zero commits to `packages/ai/src/provider-error.ts`; 1 commit to `packages/core/src/plugin/provider/claude-agent` (`0c3831ef01` extends `omitFallback` to `"generate"` requests, N/A since `AgyAcpLanguageModel` ignores `maxOutputTokens` via `UNSUPPORTED_SETTINGS` in `src/acp/language-model.ts`); 1 commit to `packages/core/src/aisdk.ts` (`845483f9a4` strips foreign provider connection settings across canonical and multi-package routes, no impact since `google-agy-acp` sets no `canonical` provider alias and only sets `settings.cache.warming = false` in `applyProviderRecord()`). No breaking host-contract changes and no deferred items.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.4

Date: 2026-12-24. OpenCode 2.6.7. OpenCode claude-agent SHA: `b61cf60b29`.

- Release delta and ACP/MCP impact:
  - **ACP session, auth, and command handling**: excludes unresumed headless CLI runs from `session/list`, fixes `ask_question` permission/elicitation sequencing on `agy acp`, resolves `/compact` (and lists it in `available_commands_update`) for custom agents using default compaction, cancels in-flight `authenticate` on `logout`, validates `agent-platform`/`vertex-ai` project/location settings before starting or tearing down the backend, stops canceled MCP loads during `agy acp` setup from poisoning `/mcp` status, and evicts skills/workflows/subagents before MCP tools under the 20,000-token customization budget. None break the ACP JSON-RPC wire contract; `agy acp --help` flags are unchanged.
  - **MCP `toolSummary`, schema validation, HTTP/OAuth, and plugin confinement**: stops forwarding undeclared top-level `toolSummary` inside `call_mcp_tool` `Arguments` (existing `stripToolSummary()` in `src/acp/mcp-bridge.ts` and `src/acp/stream-map.ts` stays compatible and still required for agy < 1.6.4), disables individual MCP tools whose uncomposed object schema names a `required` field absent from `properties` (or `null`) instead of failing the turn, hardens remote MCP HTTP/OAuth URL and header policies (N/A since `opencode-bridge` connects to `bridge-proxy.mjs` over stdio), validates plugin `auth.json` and `themes/*.json`, and confines symlinked plugin manifests (N/A since `src/acp/agy-plugin.ts` copies files via `cp` with no symlinks or `auth.json`). Out-of-quota hints keep the same `⚠` retry/rate-limit prefixes (`0` diff vs `src/acp/stream-map.ts`).
  - **Binary diff (`1.6.3/antigravity` vs `1.6.4/antigravity`)**: `rea.inspect_go_binary` (`go1.28-20261214-RC00` -> `go1.28-20261220-RC00`) plus `.gopclntab` symbol/string diff (`269694 -> 271499` funcs) shows `cli/acp` `1736 -> 1741` (`+5 -0`, `acpLanguageServer.RetrieveUserQuotaSummary`, `serverTurns.GetActivityStats`, `waitingStepNeedsToolPermission`), `cli/*mcp*` `266 -> 264` (`+0 -2`), `cortex/utils/mcp` `949 -> 993` (`+77 -33`, HTTP/OAuth URL/header policy + `mcpcore.{validateRequiredProperties,validateNodeRequiredProperties,allowsUndeclaredKeys,hasCompositionKeyword}`), `cortex/core/tools/tools` (`(*callMcpToolTool).toolDeclaresToolSummary`, `mayContainToolSummary`, `schemaDeclaresToolSummary`), `cli/plugins` / `cortex/customizations` (`pluginValidator.checkAuth`, `verifyTrustedPluginDataMarkerDir`), `usage` `142 -> 148` (`+7 -1`), and `cortex/utils/utils.` `1009 -> 1029` (`+30 -10`, plugin alternative auth + `IsHeadlessCLIInvocationMode`). `"MCP tool call to server"` (`1`), `"Quota limit reached"` (`2`), `"Out of AI credits"` (`2`), `"Upgrade to keep going"` (`2`), `"API error (attempt"` (`2`), and `"Usage limit reached"` (`1`) counts are unchanged.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.4` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` now lists `compact`, `plan`, `learn`, `reverse-engineer-anything`, `usage` (ignored by `google-agy-acp`), chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged (`end_turn`, `cancelled`).
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes in `1m2s`.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.00 s` after bridge claim (`180.01 s` after permission grant, `189.20 s` to turn end, `195.27 s` total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (`0c3831ef01` -> `b61cf60b29`, OpenCode `2.6.7` unchanged so `packages/core/src/aisdk.ts` and `packages/ai/src/provider-error.ts` check was not triggered): 1 commit to `packages/core/src/plugin/provider/claude-agent` (`b61cf60b29` tightens the `McpSdkServerConfigWithInstance["instance"]` type assertion in `claude-agent/tools/server.ts`, N/A to `google-agy-acp`). No breaking host-contract changes and no deferred items.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Bridge keep-alive `ECONNRESET` across idle gaps (OpenCode 2.6.7, issue #292)

Date: 2026-12-26. OpenCode 2.6.7 (embedded Bun 1.4.4) and Node 26.15.1.

- **Cause**: `McpBridge` (`src/acp/mcp-bridge.ts`) runs `node:http` `createServer()` with the 5 s default `keepAliveTimeout` (closing idle sockets after about 6 s under Bun 1.4.4), while `agy-plugin/bridge-proxy.mjs` runs under Bun (`process.execPath` with `BUN_BE_BUN=1`) whose `fetch` connection pool keeps idle sockets open for up to 300 s. When a `POST` request arrives after the 5 s window (especially on Windows IOCP or during a close race on Linux/macOS; upstream `oven-sh/bun#45138`, plus Windows early resets in `oven-sh/bun#49346`), `fetch` writes to the closed socket and rejects with `ECONNRESET: The socket connection was closed unexpectedly.` without retrying non-idempotent `POST` requests. Because `bridge-proxy.mjs` previously exited `1` on any fetch error, `agy` marked `opencode-bridge_bridge` dead for the rest of the turn.
- **Runtime probes**: in 2-process Bun 1.4.4 (`opencode` with `BUN_BE_BUN=1`) and Node 26.15.1 probes, `headers: { Connection: "close" }` eliminated stale-socket `ECONNRESET` failures on both runtimes (0 failures vs `ECONNRESET` / `UND_ERR_SOCKET` with default keep-alive). Passing `keepalive: false` alone disables Bun's client pool but leaves Node undici keep-alive active (5/80 `ECONNRESET` failures on Node 26.15.1), so the proxy sets both `Connection: close` and `keepalive: false`.
- **Fix (`opencode-bridge` `1.2.1`)**:
  - `agy-plugin/bridge-proxy.mjs` sends `Connection: close` and `keepalive: false` on every request, retries transient socket-drop errors (`ECONNRESET`, `EPIPE`, `ECONNABORTED`, `UND_ERR_SOCKET`, `ConnectionClosed`) up to 3 times (`100 / 250 / 500 ms`) with abort-aware backoff, fails fast on `ECONNREFUSED` or stdin EOF, and formats `error.cause` details. Retries keep the existing `Mcp-Session-Id` instead of sending a new `initialize`, because re-initializing replaces `this.current` in `McpBridge` and closes concurrent sibling `tools/call` requests.
  - `src/acp/mcp-bridge.ts` sets `bridge.http.keepAliveTimeout = 0` in `McpBridge.start()` and sets `res.setHeader("Connection", "close")` on `POST` requests in `McpBridge.handle()` after `readBody()` completes (avoiding early-close draining issues such as `oven-sh/bun#46242` and leaving `GET` SSE streams untouched).

## Re-check on agy 1.6.5

Date: 2026-12-29. OpenCode 2.6.7. OpenCode claude-agent SHA: `905dbb4438`.

- Release delta and ACP/MCP impact:
  - **ACP error-state chunks, direct Gemini thinking, and headless CLI commands**: stops `agy acp` from emitting `agent_thought_chunk` and `agent_message_chunk` updates for model response steps in an error state during `session/load` replay and live updates (while keeping usage reporting, tool updates, and canceled responses), preserves prior-turn thinking on direct Gemini Developer API sessions (`GEMINI_API_KEY` in `agy acp`) when a thought signature is attached only to a tool call or omitted, runs `agy usage`, `agy models`, and `agy agents` in headless backend mode (skipping background conversation scanning, search indexing, and summary DB sync), and makes `agy models` fail fast on permission-denied errors while stripping ANSI escapes and control characters. None break the ACP JSON-RPC wire contract; `agy acp --help` flags are unchanged.
  - **MCP schema cache atomicity, `agy-node` fallback, and auth/quota resilience**: writes cached MCP tool schemas and server instructions atomically to avoid concurrent-startup races dropping server instructions (existing per-session signatures in `src/acp/tool-signature.ts` remain required because concurrent OpenCode sessions share the cache directory), falls back from bare `agy-node` to `node` on `PATH` for local MCP servers (N/A since `agy-plugin/mcp_config.json` uses resolved `__NODE_PATH__`), keeps `app=antigravity` OAuth redirect default for `agy acp`, preserves saved OAuth sign-in when profile email lookup times out, and refreshes quota for sessions without an email address (such as WIF/ADC). Out-of-quota hints keep the same `⚠` retry/rate-limit prefixes (`0` diff vs `src/acp/stream-map.ts`).
  - **Binary diff (`1.6.4/antigravity` vs `1.6.5/antigravity`)**: `rea.inspect_go_binary` (unchanged toolchain `go1.28-20261220-RC00`) plus `.gopclntab` symbol/string diff (`271353 -> 272007` funcs, `+654`) shows `cli/acp` `1626 -> 1626` (`+0 -0`), `cli/*mcp*` `232 -> 232` (`+0 -0`), `cortex/utils/mcp` `860 -> 863` (`+3 -0`, `LocalSubprocessConnector.{executableDir,lookPath-fm}`, `bundledNodeBasic`), `cortex/core/tools/tools` `137 -> 170` (`+33 -0`, four bot tools `answerBotDecisionTool`, `listBotsTool`, `readBotStatusTool`, `sendBotMessageTool`), `cli/plugins` `366 -> 367` (`+1 -0`, `ClaudePluginAuthor.UnmarshalJSON`), `cortex/utils/utils.` `644 -> 648` (`+6 -2`, `NewNonRetryableUserFacingError`, `TruncateTrajectoryProto`, `omitAudioCapturedUserRequests`), and `model_api/transports/transports.hasHardQuotaPhraseMarker`. `"MCP tool call to server"` (`1`), `"Quota limit reached"` (`2`), `"Out of AI credits"` (`2`), `"Upgrade to keep going"` (`2`), `"API error (attempt"` (`2`), and `"Usage limit reached"` (`1`) counts are unchanged.
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.5` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `compact`, `plan`, `learn`, `reverse-engineer-anything`, `usage` (ignored by `google-agy-acp`), chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged (`end_turn`, `cancelled`).
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` and the new bot tools stay absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `182.02 s` after bridge claim (`182.02 s` after permission grant, `184.80 s` to turn end, `187.59 s` prompt total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (`b61cf60b29` -> `905dbb4438`, OpenCode `2.6.7` unchanged so `packages/core/src/aisdk.ts` and `packages/ai/src/provider-error.ts` sweep was not triggered): 7 commits to `packages/core/src/plugin/provider/claude-agent`, no breaking host-contract changes (`e5388c77b1` gates `aisdk.ts` and `plugin/identity.ts` strictly on `@opencode/claude-agent` / `Provider.ID.claudeAgent`; `2ace7df30a` idle session eviction is already covered by `AgyProcessPool` `onDead`; `a01b34a079` Windows `.cmd`/`.bat` `cross-spawn` is N/A since `agy` is a native `.exe`; `992220e632` Claude SDK `<synthetic>` replies / `resumeSessionAt` is N/A). Deferred candidate improvements for a separate PR: `c5db31e3c8` (check session `cwd` exists before spawning so missing directories do not map through `ENOENT` to `agy CLI not found`), `48471e4970` (stamp binary to refresh cached model catalog after a mid-run CLI upgrade), and `905dbb4438` (publish `too_old` binary status via `needs_auth` connection status).
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.6

Date: 2026-12-30. OpenCode 2.7.0. OpenCode claude-agent SHA: `905dbb4438`.

- Release delta and ACP/MCP impact:
  - **Symlinked workspaces, unsupported-location errors, and streamed citations**: fixes local workspaces opened through symlinks or Windows directory junctions so in-workspace file writes in `accept-edits` and `auto` modes auto-approve across `agy acp` (no impact on `google-agy-acp`: `opencode` sets `tools: []`, defaults to `default`, and `src/acp/permission.ts` rejects non-bridge calls), improves unsupported-location rejections to show `This feature is not available in your location.` while stopping without retrying (including mid-stream; no new `⚠` prefix vs `src/acp/stream-map.ts`), and merges overlapping/adjacent streamed citations under `Sources:` while capping stored excerpts (4 KiB per citation, 64 KiB per response). None break the ACP JSON-RPC wire contract; `agy acp --help` flags are unchanged.
  - **Plugin install safety and headless/quota CLI cleanup**: reads `import_manifest.json` before copying or overwriting plugin files on `agy plugin install`, fixes GitHub URL parsing when tags contain slashes, trims floating-point noise from `remaining_fraction` in `agy usage --json` / `-p /usage` / `-p /quota`, stops emitting stderr spinner/ANSI clear sequences from `agy models` and `agy usage` when stderr is redirected, fails unauthenticated `-p` / `--input-format stream-json` immediately instead of prompting for an OAuth code on TTY, and fixes retired file tool names in `-p` `stream-json` `init.tools`.
  - **Binary diff (`1.6.5/antigravity` vs `1.6.6/antigravity`)**: unchanged Go buildinfo toolchain (`go1.28-20261220-RC00`), `.gopclntab` symbol/string diff (`272007 -> 272502` funcs, `+495`) shows `cli/acp` `1626 -> 1626` (`+0 -0`), `cli/*mcp*` `232 -> 232` (`+0 -0`), `cortex/utils/mcp` `863 -> 864` (`+2 -1`, `headerpolicy.{IsForbiddenAdminHeader,IsLockedHeadersTypo}` replacing `mcp.isLockedHeadersTypo`), `cortex/core/tools/tools` `170 -> 170` (`+0 -0`), `cli/plugins` `367 -> 367` (`+0 -0`), `cortex/utils/utils.` `648 -> 649` (`+3 -2`, `ForkPromptCacheKey`, `isLocationNotSupportedError`, `matchesLocationNotSupportedMessage`), and `model_api` `511 -> 515` (`+6 -2`, `genaisdk.{extract,parse}InteractionsErrorBody`, `interactions.CanonicalRPCStatusForErrorCode`, `mediaresolve.IsTerminalMediaError`, `transports.(*TransportError).FactReason`, `transports.AsNormalizedTransportError`). `"MCP tool call to server"` (`1`), `"Out of AI credits"` (`2`), `"Upgrade to keep going"` (`2`), `"API error (attempt"` (`2`), `"Usage limit reached"` (`1`), `"NON_RETRYABLE_QUOTA_EXCEEDED"` (`2`), and `⚠`-prefixed string counts (`+0 -0`) are unchanged; `"Quota limit reached"` (`2 -> 3`, +1 embedded changelog bullet) and `"This feature is not available in your location."` (`0 -> 1`).
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.6` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `compact`, `plan`, `learn`, `reverse-engineer-anything`, `usage` (ignored by `google-agy-acp`), chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged (`end_turn`, `cancelled`).
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` and bot tools stay absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after bridge claim (`180.02 s` after permission grant, `182.52 s` to turn end, `187.11 s` prompt total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (no new commits to `packages/core/src/plugin/provider/claude-agent` since `905dbb4438`; OpenCode moved `2.6.7` -> `2.7.0`, triggering `packages/core/src/aisdk.ts` and `packages/ai/src/provider-error.ts` sweep): no breaking host-contract changes. `aisdk.ts` landed `4c163bcbf8` (keeps non-error string `providerExecuted` `tool-result` values as `"text"`, beneficial for built-in tool results in `src/acp/stream-map.ts`), `e5388c77b1` (gated on `@opencode/claude-agent`), and internal `@opencode/ai` type renames `1049305235`/`8e1bf6639f`. `provider-error.ts` landed `da45935665` (extra context-overflow regexes), `86ff0b20d5` (Bedrock payload-too-large), `e13c53ef3e` (Gemini per-minute 429 retry + `google.rpc.RetryInfo` parsing; non-breaking since `google-agy-acp` returns `{ retry: false }` and wraps rate limits in `APICallError`), and `a42817e949` (Anthropic spend-limit codes). `packages/plugin` landed 4 non-breaking fixes (`8b06d4f822`, `0bbdc89b92`, `6c979db475`, `e093eb35b2`). Prior deferred candidate improvements (`c5db31e3c8`, `48471e4970`, `905dbb4438`) remain deferred for a separate PR.
- `MIN_AGY_VERSION` stays `1.5.10`.

## Re-check on agy 1.6.7

Date: 2026-12-31. OpenCode 2.7.0. OpenCode claude-agent SHA: `7ffddca5f3`.

- Release delta and ACP/MCP impact:
  - **Content safety error message, ACP fixes, and customization budget**: when a local turn exhausts output retries after being blocked by content safety filters, `agy acp` now returns `The response was blocked by content safety filters.` instead of the raw retry-exhaustion error (no new `⚠`-prefixed string vs `src/acp/stream-map.ts`; `src/acp/errors.ts` surfaces it cleanly as `other`). `agy acp` also fixes joining an absolute `--app-data-dir` under `--gemini-dir` for default logs and skips opening/syncing the conversation summary DB during `agy acp --login` (neither flag is passed by `google-agy-acp`), and custom agents with `subagent: false` no longer count against the 20,000-token customization budget (benefiting `agy-plugin/agents/opencode.md` and `opencode-side.md`). Approval-scope filtering does not alter `call_mcp_tool` permission options, and `agy acp --help` flags are unchanged.
  - **Plugin validation and subcommand flag cleanup**: `agy plugin validate` improves `hooks.json` error reporting (no `hooks.json` in `opencode-bridge`); passing `-p`/`-i`/`--input-format`/`--json-schema` before `agy models`/`agy agents` now exits 2 (`google-agy-acp` passes `--output-format stream-json models`, unaffected).
  - **Binary diff (`1.6.6/antigravity.1798697368395952368.old` vs `1.6.7/antigravity`)**: unchanged Go buildinfo toolchain (`go1.28-20261220-RC00`), `.gopclntab` symbol/string diff (`272502 -> 272975` unique funcs, `+681 -208`) shows `cli/acp` `1626 -> 1641` (`+26 -11`, internal tool-confirmation locking and workflow/background-step liveness helpers: `(*serverTurns).RespondToToolConfirmationWithOptions`, `ClaimAndBeginToolPermission`, `LookupToolPermission`, `beginInteractionWithMuHeld`, `claimToolPermissionWithMuHeld`, `workflowPermission{Locations,Presentation}`, `IsBackgroundTaskStep`, `NotFullyIdle`, `isLive{Child,Root}WaitingStep`), while `cli/*mcp*` (`232`), `cortex/utils/mcp` (`864`), `cortex/core/tools/tools` (`170`), `cli/plugins` (`367`), `cortex/utils/utils.` (`649`), and `model_api` (`515`) are `+0 -0`. `"MCP tool call to server"` (`1`), `"Out of AI credits"` (`2`), `"Upgrade to keep going"` (`2`), `"API error (attempt"` (`2`), `"Usage limit reached"` (`1`), `"NON_RETRYABLE_QUOTA_EXCEEDED"` (`2`), `"Quota limit reached"` (`3`), and `"The response was blocked by content safety filters."` (`1`) are unchanged; `"This feature is not available in your location."` (`1 -> 2`, +1 embedded changelog bullet); `⚠`-prefixed snippets stay `41 -> 41` (only UI label casing edits `Clear script` -> `clear`, `Confirm Uninstall` -> `confirm uninstall`).
- Session surface: `initialize` reports `Antigravity ACP Server` `1.6.7` with `protocolVersion` `1`, unchanged `authMethods` (`oauth-personal`, `gemini-api-key`, `agent-platform`) and capabilities (`loadSession`, `promptCapabilities` `{ image, audio, embeddedContext }`, `sessionCapabilities` `{ resume, close, load, list, additionalDirectories, fork }`, `mcpCapabilities` `{ http: true }`, `auth` `{ logout: {} }`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`). `authenticate` (`oauth-personal`) returns tier `g1-pro-tier`. `session/new`, `session/fork`, `session/resume`, and `session/close` keep the same keys (`sessionId`, 23 models, 4 modes `default`/`accept-edits`/`auto`/`plan` with display name `"Default"`, 3 `configOptions` `model`/`thought_level`/`mode`, `_meta`), `available_commands_update` lists `compact`, `plan`, `learn`, `reverse-engineer-anything`, `usage` (ignored by `google-agy-acp`), chunks keep `messageId` (`step-1`), `usage_update` keeps `_meta.antigravity.turnUsage`, and stop reasons are unchanged (`end_turn`).
- Quota CLI and models: both `agy usage --json` and `agy -p /usage --output-format json` keep `command.data.groups[].buckets[]` (`window`, `remaining_fraction`, optional `reset_time`). `agy --output-format stream-json models` lists 23 models in the same NDJSON `command_result` schema.
- Restricted agent gating (`agy plugin validate ./agy-plugin` passed with the expected `__NODE_PATH__` placeholder warning plus the informational "no logo" note): without the bridge, `opencode` exposes only `manage_task`; with the bridge connected, it exposes `call_mcp_tool`, `list_resources`, `read_resource`, and `manage_task` (`read_file` stays absent). `opencode-side` exposes only `manage_task`. The live suite (`AGY_ACP_LIVE=1`, 6 tests) passes.
- Permission shape and sibling deny: bridge `call_mcp_tool` request is unchanged (`ServerName: opencode-bridge_bridge`, options `allow`/`allow_once` and `deny`/`reject_once`). Denying the first of two parallel calls (`alpha`, `beta`) still sends one permission request, emits the sibling as `tool_call` already `status: "failed"` with empty output (0 bridge calls executed), and ends the turn with `end_turn`.
- MCP wait limit: a blocked bridge `tools/call` failed `180.01 s` after bridge claim (`180.02 s` after permission grant, `181.97 s` to turn end, `184.97 s` prompt total) with `MCP tool call to server "opencode-bridge_bridge" timed out after 3m0s: context deadline exceeded`, then `end_turn`. Still 180 s; the bridge soft-reply stays 170 s.
- OpenCode `claude-agent` delta (`905dbb4438` -> `7ffddca5f3`, OpenCode `2.7.0` unchanged so `packages/core/src/aisdk.ts` and `packages/ai/src/provider-error.ts` sweep was not triggered): 1 commit to `packages/core/src/plugin/provider/claude-agent`, no breaking host-contract changes. `7ffddca5f3` (`fix(core): move tool guidance into session instructions (#77410)`) moves OpenCode's built-in tool guidance (`shell`, `write`, `edit`, parallel tool calls) into structured session instructions key `core/tool-guidance` and adds `core/tool-guidance` to `SUPPLIED_BY_CLAUDE` in `claude-agent/instructions.ts`; N/A to strip in `google-agy-acp` (`src/acp/context-hook.ts` keeps stripping only `core/date` and `core/environment`) because `google-agy-acp` retains OpenCode's system prompt and bridges OpenCode's tools through `opencode-bridge`. Prior deferred candidate improvements (`c5db31e3c8`, `48471e4970`, `905dbb4438`) remain deferred for a separate PR.
- `MIN_AGY_VERSION` stays `1.5.10`.
