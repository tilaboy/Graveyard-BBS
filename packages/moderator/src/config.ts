import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * The moderator's part of `graveyard.config.json` (git-ignored, optional, in the BBS checkout).
 * `models` maps a role (moderator, designer, builder, reviewer, release) to a model id; a role
 * left out keeps the agent file's own model ("auto"). `moderatorEverySeconds` paces `loop`.
 */
const ModeratorConfigSchema = z
  .object({
    models: z
      .record(z.string(), z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/))
      .default({}),
    moderatorEverySeconds: z.number().int().min(5).max(86_400).default(30),
  })
  .passthrough();
export type ModeratorConfig = {
  models: Record<string, string>;
  moderatorEverySeconds: number;
};

export function loadModeratorConfig(cwd: string): ModeratorConfig {
  const file = join(cwd, "graveyard.config.json");
  const raw: unknown = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  const c = ModeratorConfigSchema.parse(raw);
  return { models: c.models, moderatorEverySeconds: c.moderatorEverySeconds };
}
