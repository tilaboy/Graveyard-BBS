import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/**
 * The moderator's part of `graveyard.config.json` (git-ignored, optional, in the BBS checkout).
 * `models` maps a role (moderator, designer, builder, reviewer, release) to a model id; a role
 * left out keeps the agent file's own model ("auto"). `moderatorEverySeconds` paces `loop`.
 * `maxAgents` caps agents alive at once across all threads: 1..50 or "auto" (the default).
 */
const ModeratorConfigSchema = z
  .object({
    models: z
      .record(z.string(), z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/))
      .default({}),
    moderatorEverySeconds: z.number().int().min(5).max(86_400).default(30),
    maxAgents: z
      .union([z.number().int().min(1).max(50), z.literal("auto")])
      .default("auto"),
  })
  .passthrough();
export type ModeratorConfig = {
  models: Record<string, string>;
  moderatorEverySeconds: number;
  maxAgents: number;
};

/** The machine values `auto` reads; tests pass their own. */
export interface Machine {
  totalmem: number;
  cpus: number;
}
const GIB = 1024 ** 3;

/** auto = max(1, min((RAM - 1 GiB) / 512 MiB, cpus * 3)), at most 50. Agents are light (~20 MB), their tests are CPU-bound. */
export function autoMaxAgents(m: Machine): number {
  const byMem = Math.floor((m.totalmem - GIB) / (GIB / 2));
  return Math.min(50, Math.max(1, Math.min(byMem, m.cpus * 3)));
}

export function loadModeratorConfig(
  cwd: string,
  machine: Machine = { totalmem: totalmem(), cpus: availableParallelism() },
): ModeratorConfig {
  const file = join(cwd, "graveyard.config.json");
  const raw: unknown = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  const c = ModeratorConfigSchema.parse(raw);
  return {
    models: c.models,
    moderatorEverySeconds: c.moderatorEverySeconds,
    maxAgents: c.maxAgents === "auto" ? autoMaxAgents(machine) : c.maxAgents,
  };
}
