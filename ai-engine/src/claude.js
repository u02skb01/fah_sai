import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM, TOOLS } from "./tools.js";

// One Claude conversation. next() returns the tool call Claude wants, or null if it stopped without one.
export function claudeModel(config) {
  const client = new Anthropic({ maxRetries: 1 }); // reads ANTHROPIC_API_KEY, or the "ant auth login" sign-in
  const messages = [{ role: "user", content: "Check this agreement's satellite evidence. Start with compare_images." }];
  const usage = { input: 0, output: 0 };
  return {
    actor: "AI", name: config.model, usage,
    async next(msLeft) {
      const r = await client.beta.messages.create({
        model: config.model, max_tokens: 16000, system: SYSTEM, tools: TOOLS, messages,
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        output_config: { effort: config.effort },
        cache_control: { type: "ephemeral" },
        // If a safety filter wrongly declines the request, the API retries it on its default backup model
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      }, { signal: AbortSignal.timeout(msLeft) });
      usage.input += r.usage.input_tokens + (r.usage.cache_read_input_tokens ?? 0) + (r.usage.cache_creation_input_tokens ?? 0);
      usage.output += r.usage.output_tokens;
      this.name = r.model;
      if (r.stop_reason === "refusal") throw new Error("The model declined the request");
      if (r.stop_reason === "max_tokens") throw new Error("The model's answer was cut off");
      messages.push({ role: "assistant", content: r.content });
      const call = r.content.find((b) => b.type === "tool_use");
      return call ? { id: call.id, name: call.name, input: call.input } : null;
    },
    result(call, content, isError) { messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content, is_error: isError }] }); },
    nudge(t) { messages.push({ role: "user", content: t }); },
  };
}
export function explainError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "The API key was not accepted";
  if (err instanceof Anthropic.RateLimitError) return "The API is rate limited. Try again shortly";
  if (err instanceof Anthropic.NotFoundError) return "The model name in AI_MODEL was not found";
  if (err instanceof Anthropic.APIUserAbortError || err?.name === "TimeoutError") return "The time limit was reached";
  if (err instanceof Anthropic.APIConnectionError) return "Could not reach the API";
  if (err instanceof Anthropic.APIError) return `The API returned an error (${err.status ?? "no status"})`;
  return err.message;
}
