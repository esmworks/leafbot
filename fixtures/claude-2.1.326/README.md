# Claude Code 2.1.326 stream-json fixtures (Faz 0a, 4 Dec 2026)

`events.jsonl` holds only what the `claude` CLI wrote on **stdout** during the Faz 0a probe runs, in order
(scenarios: basic, resume, interrupt, mcp, env, kill twice, steer, stopbash, outside-list, outside-stdio).
What the probe wrote to stdin is not in it: user messages, `control_request` (`initialize`, `interrupt`) and
`control_response` (`can_use_tool` → allow) have the shapes in PRD "Faz 0a sonuçları". Replay tests need both
sides, so the next recording should log stdin too.

Account email, organisation, org id and local paths are replaced with placeholders. Model: `haiku`
(claude-haiku-5-5). A real-account conformance run happens only when the pinned CLI version changes.
