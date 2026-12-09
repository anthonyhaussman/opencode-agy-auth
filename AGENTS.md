# AGENTS.md

OpenCode v2 plugin (OpenCode >= 2.4.0, v2 only) for the Google Gemini Antigravity CLI (`agy`). It registers one provider, `google-agy-acp`, which drives the local `agy acp --agent opencode` binary (agy >= 1.5.10) over ACP. OpenCode tools are bridged to agy over MCP through an agy plugin named `opencode-bridge`.

The former direct Code Assist provider `google-agy` (OAuth, `models.json`, `agy_quota` tools) was removed; do not reintroduce it. Quota lives in the opencode-quota `google-agy-acp` provider ([anthonyhaussman/opencode-quota#2](https://github.com/anthonyhaussman/opencode-quota/pull/2)).

## Architecture

`index.ts` default-exports the v2 plugin from `src/acp/plugin.ts` (`agyPluginDefinition`, id `google-agy` kept from earlier releases; `setupAgyPlugin(ctx)` calls `registerAgyAcpProvider`). There is no `server()` v1 export. OpenCode contracts are declared locally in `src/acp/types.ts`, so the package depends on no `@opencode-ai/*` package.

`src/acp/register.ts` (`registerAgyAcpProvider`) wires catalog, auth integration, the `aisdk` hook that supplies `AgyAcpLanguageModel`, and the `model.request` / `retry` session hooks (`decision = { retry: false }`: agy retries internally). Modules in `src/acp/`:

| File | Role |
|---|---|
| `constants.ts` | ids, env keys, timeouts, allowed built-ins, `MIN_AGY_VERSION` |
| `binary.ts` | resolves `OPENCODE_AGY_PATH` or `agy` on `PATH`, probes the version, lists models |
| `rpc.ts`, `process.ts` | NDJSON JSON-RPC connection and per-session `agy acp` process pool (startup 30 s, idle kill 5 min). Plain `spawn`, no shell; `session/new` always sends `mcpServers: []` |
| `mcp-bridge.ts` + `agy-plugin/bridge-proxy.mjs` | local MCP bridge (127.0.0.1, random port, 32-byte hex bearer token passed to the child only as `AGY_ACP_BRIDGE_URL` / `AGY_ACP_BRIDGE_TOKEN`). agy hard-times MCP calls out at 180 s; the bridge soft-replies at 170 s |
| `agy-plugin.ts` | installs the shipped `agy-plugin/` as global agy plugin `opencode-bridge` via `agy plugin install` only (never edits `~/.gemini/config/*` by hand); one-time notice |
| `permission.ts` | `allow_once` only for bridge `call_mcp_tool`, `reject_once` otherwise (agy `read_file` is rejected: reads go through OpenCode `read` so OpenCode permission rules apply). Allowed provider-executed built-ins: `list_resources`, `read_resource`, `manage_task`; any other tool name (including `read_file`) cancels the turn |
| `tool-signature.ts` | compact per-tool argument signatures (<= 300 chars, e.g. `compress(topic: string, content: [{startId: string, ...}])`) for the tool index and bridge validation errors; the model cannot rely on agy's shared schema cache `~/.gemini/antigravity-cli/mcp/opencode-bridge_bridge/` |
| `stream-map.ts`, `language-model.ts`, `live-session.ts`, `session-lock.ts`, `session-sync.ts`, `errors.ts` | ACP update to AI SDK stream mapping, language model, history sync, error classification |
| `register-auth.ts`, `register-catalog.ts`, `sdk-placeholder.ts` | auth methods (Gemini API key and Vertex recommended; Google login is external, the plugin never reads agy tokens or the OS keyring), model catalog |
| `debug.ts` | opt-in `AGY_ACP_DEBUG` log |

Spike evidence behind these choices: `docs/acp-spike-findings.md`.

## agy CLI bump workflow

When a new `agy` release lands (`https://github.com/google-antigravity/antigravity-cli/releases`), run every step in order.

**Mandate**: release notes mostly cover UI changes. Always audit the ACP surface too; never assume a bump is client-only without the checks below.

1. **Install**: `agy --version` matches the target release.
2. **Read the release notes**: `https://github.com/google-antigravity/antigravity-cli/releases/tag/<VERSION>` (tag has no `v` prefix). Note protocol changes, new ACP parameters, error handling changes.
3. **Diff the ACP surface**: from an `AGY_ACP_DEBUG=1` log of one prompt, compare `initialize` / `authenticate` responses, `session/new` `_meta` keys, permission request shapes, the `opencode` agent tool list, and error and 429 reporting against the previous version.
4. **Check quota and errors**: the `authenticate` response carries the quota tier; 429 or retry messages arrive as `agent_message_chunk` updates. Check `agy -p /usage --output-format json` still matches what the opencode-quota `google-agy-acp` provider parses (`command.data.groups[].buckets[]` with `window`, `remaining_fraction`, `reset_time`).
5. **Reconcile** against the [Surface review checklist](#surface-review-checklist).
6. **Report findings** to the user: actionable protocol changes, or evidence that the changes are client-only.
7. **Implement** any adjustments from steps 2-6, with tests, before bumping.
8. **Release config**: set `.release-please-config.json` `"release-as"` to the new agy version. Do **not** touch `.release-please-manifest.json`.
9. **Dependencies**: invoke the `dependency-upgrade` skill; run `npm outdated`, upgrade, then `npm test`. `@ai-sdk/provider` is pinned to an exact version (`npm ls @ai-sdk/provider` must show one copy). Keep `package.json` ranges at the installed version (`^1.19.6`, not `^1.19.5`, when 1.19.6 is installed).
10. **Models**: none to register; the provider lists exactly what `agy --output-format stream-json models` returns at runtime.
11. **ACP gating checks**: the `opencode` agent must still expose only the allowed built-ins plus the bridge tool, and a blocked bridge call must still fail after 3 minutes (180 s MCP timeout). Check that the `opencode` agent (`tools: []`) still lists no `read_file`, and whether a denied built-in still fails its sibling calls and ends the turn with `end_turn` (`language-model.ts` sends one follow-up prompt per step to recover). Update `MIN_AGY_VERSION` in `src/acp/constants.ts` if the minimum moves, record results in `docs/acp-spike-findings.md`, and run `AGY_ACP_LIVE=1 npx vitest run test/acp/live.test.ts`.
12. **Re-check the system prompt 429 ([antigravity-cli#1684](https://github.com/google-antigravity/antigravity-cli/issues/1684))**: the pre-2.4.0 OpenCode Code Mode name of the session move tool (namespace `tools.opencode`, tool `session_move`, joined with a dot) in `session/new` `_meta.antigravity.systemPrompt.append` returns `RESOURCE_EXHAUSTED (code 429)` (OpenCode 2.2.3-2.3.2 send it; 2.4.0 renamed it). Never write the joined name literally in this file: OpenCode loads AGENTS.md into the system prompt, so the literal string makes every `google-agy-acp` prompt in this repo fail with that 429. Build the string at runtime in the repro instead. Run a minimal ACP repro with that append (`bad`) and with `tools.opencode.sessionMove` (`good`), timeout at least 240 s (the 429 arrives after about 160 s on agy 1.5.13 and later). Report the result in step 6. If `bad` now succeeds, ask the user before commenting on the issue, then relax the README note.
13. **Verify**: `npm install && npm run test:coverage && npm run typecheck && npm run build && npm run smoke:node-import`.

Prior bump commits: `git log --oneline | grep "bump agy cli"`.

## Surface review checklist

- `index.ts`, `src/acp/plugin.ts`, `src/acp/types.ts` - entry point and OpenCode v2 contracts
- `src/acp/*` - process pool, JSON-RPC, MCP bridge, permission policy, stream mapping, language model, registration, `constants.ts` (`MIN_AGY_VERSION`, bridge names, allowed built-ins)
- `agy-plugin/*` - shipped `opencode-bridge` agy plugin (agent `opencode`, MCP server key `bridge`)
- `docs/acp-spike-findings.md` - verified agy ACP behaviour (tool list, 180 s MCP limit, permission shapes)
- `README.md` - requirements (`MIN_AGY_VERSION`, OpenCode version, #1684 note), checked by `test/acp/readme.test.ts`

## Gotchas

- `.release-please-manifest.json` is auto-managed by release-please; do not edit it.
- Release track: `.release-please-config.json` `packages."."` sets `"prerelease"` (`true`: `X.Y.Z-alpha.N` on the npm `alpha` dist-tag; `false`: stable `X.Y.Z`) and `"release-as"`. To switch tracks, change only these keys.
- Debug with `AGY_ACP_DEBUG=1` (optional `AGY_ACP_DEBUG_FILE`, default `<XDG_DATA_HOME or ~/.local/share>/opencode/agy-acp/debug.log`, mode 0600): logs spawn, ACP JSON-RPC traffic, stderr and exit per agy child; the bridge token and Gemini API key are redacted, prompts are not.
- When agy is not logged in (`agy --version` works but interactive `agy` fails with "could not open TTY"), `agy models` still returns a cached or session-less list.
- `call_mcp_tool` `Arguments` has no schema: the model learns nested argument shapes only from the tool index signatures (`renderToolIndex()` in `session-sync.ts`). Without them it sends hollow args (`{}`, `[{}]`, nulls) for tools like `compress`.
- `@ai-sdk/provider` is the only AI SDK runtime dependency (types and `LanguageModelV3` contract for `language-model.ts`).

## Build verification

```bash
npm install                     # updates package-lock.json
npm test                        # unit tests
npm run test:coverage           # tests with v8 coverage thresholds
npm run typecheck               # tsc
npm run build                   # tsup bundle + tsc declarations
npm run smoke:node-import       # dist/index.js loads
pipx run plugin-scanner scan .  # security and quality score >= 80
```

To smoke test in OpenCode v2 locally, point the plugin at the build output and use the v2 binary (`opencodev2` at `~/.local/bin/opencodev2`).

## Testing & coverage

- Vitest with `@vitest/coverage-v8`; `npm test`, `npm run test:watch`, `npm run test:coverage`.
- Thresholds in `vitest.config.ts`: lines >= 95%, functions >= 95%, statements >= 94%, branches >= 85%. CI runs `npm run test:coverage` on every push and PR; new code needs tests that keep these.
- Tests live in `test/acp/` and use the fake agent and fake agy CLI in `test/fixtures/`. `test/acp/live.test.ts` is gated by `AGY_ACP_LIVE=1` (uses `GEMINI_API_KEY` if set, otherwise your agy login; installs `opencode-bridge` globally).
