import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const number = (name, fallback) => {
  const v = Number(process.env[name] || fallback);
  if (!(v > 0)) throw new Error(`${name} must be a number above 0`);
  return v;
};

export const config = {
  provider: process.env.AI_PROVIDER || "standin",
  model: process.env.AI_MODEL || "claude-opus-5-5",
  effort: process.env.AI_EFFORT || "medium",
  maxSteps: number("AI_MAX_STEPS", 12),
  maxSeconds: number("AI_MAX_SECONDS", 180),
};
if (!["standin", "claude"].includes(config.provider)) throw new Error('AI_PROVIDER must be "standin" or "claude"');
