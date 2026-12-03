// openrustbot probe extension: the host sends its setup over stdin, so the MCP key and the model key
// are never in argv, the environment or a file.
export default function (pi) {
  pi.registerCommand("orb-setup", {
    description: "openrustbot: connect the host's MCP server and model provider",
    handler: async (args, ctx) => {
      const cfg = JSON.parse(String(args ?? "{}"));
      if (cfg.mcpUrl) {
        pi.registerMcpServer("orb", {
          url: cfg.mcpUrl,
          headers: { Authorization: `Bearer ${cfg.mcpKey}` },
          exposure: "direct",
        });
      }
      if (cfg.baseUrl) {
        pi.registerProvider("orb-llm", {
          name: "orb mock",
          baseUrl: cfg.baseUrl,
          apiKey: cfg.apiKey,
          api: "openai-completions",
          models: [{ id: "mock", name: "mock", input: ["text"], reasoning: false, contextWindow: 32000, maxTokens: 4096,
                     cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        });
      }
      ctx.ui.notify("orb:ready", "info");
    },
  });
}
