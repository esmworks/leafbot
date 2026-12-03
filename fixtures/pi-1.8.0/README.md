# pi 1.8.0 RPC fixtures (Faz 0b, 4 Dec 2026)

`events.jsonl` holds only what `pi --mode rpc` wrote on **stdout** during the Faz 0b probe runs, in order
(scenarios: basic, resume, tools, abort, steer, env, kill twice, then minpath, abortbash and the three
workspace-extension runs: default, `--no-approve`, `--approve`; then the host extension with `--no-approve` and an
extension placed in the agent dir). Some scenarios appear more than once because they were rerun while the probe
was being fixed. The model was a mock OpenAI-compatible
endpoint inside the probe, not a real provider. Commands the probe wrote to stdin (`prompt`, `set_model`,
`abort`, `steer`, `get_state`, `get_messages`) follow `docs/rpc-commands.md` of pi 1.8.0 and are not in this
file. `probe-extension.js` is the extension the probe loaded with `-e`: it takes its setup over stdin
(`/orb-setup <json>`), registers the host's MCP server with a bearer header and the model provider with its
API key in memory. Local paths are replaced with placeholders (`/probe`, `/Users/user`); where a path was split across two
streaming deltas the pieces are masked separately, so a few read like `/private/tmp/u/s/` and `s/scratchpad/f`.
