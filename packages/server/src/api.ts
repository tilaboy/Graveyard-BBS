import websocket from "@fastify/websocket";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { join } from "node:path";
import { z } from "zod";
import type { Event } from "@graveyard/core";
import { toolFail, type Service } from "./commands.js";
import { defaultDoors } from "./doors/index.js";
import type { RegisteredDoor } from "./doors/types.js";
import { checkPreTool, HookEventSchema, recordStop } from "./hooks.js";
import { readStatic } from "./static.js";
import { readTreeDownload, readTreeFile } from "./files.js";
import { rootOf, worktreePath } from "./worktree.js";
import * as sysop from "./sysop.js";
import {
  buildTools,
  callTool,
  type ToolCtx,
  type ToolResult,
} from "./tools.js";
import type { CallerRow } from "./store.js";

export interface ServerOptions {
  svc: Service;
  doors?: RegisteredDoor[];
  /** Always loopback unless a test says otherwise (tech.md). */
  host?: string;
  port?: number;
  tickMs?: number;
  chaos?: boolean;
  /** Folder with the built browser client; served at /term/. */
  termDir?: string;
}

const send = (reply: FastifyReply, r: ToolResult) => reply.send(r);

/** R6: HTTP + WebSocket. MCP (stdio) proxies to `POST /api/tools/:name`; hooks use `/api/hook/*`. */
export async function startServer(opts: ServerOptions) {
  const { svc } = opts;
  const doors = opts.doors ?? defaultDoors();
  const tools = buildTools();
  const app = Fastify({ logger: false });
  await app.register(websocket);

  // R2.2: every /api request carries the caller's secret; the caller is looked up by its hash.
  const authOf = (req: FastifyRequest): CallerRow | undefined => {
    const h = req.headers.authorization;
    const q = z.object({ token: z.string() }).safeParse(req.query);
    const secret = h?.startsWith("Bearer ")
      ? h.slice(7)
      : q.success
        ? q.data.token
        : undefined;
    return secret ? svc.store.callerBySecret(secret) : undefined;
  };
  // Spec 04 R4.9: opt-in read-only visitors. Only a request with NO token qualifies; a wrong token stays 401.
  const guestOn =
    svc.config.guestRead || process.env["GRAVEYARD_GUEST"] === "1";
  const hasToken = (req: FastifyRequest): boolean =>
    Boolean(req.headers.authorization) ||
    z.object({ token: z.string() }).safeParse(req.query).success;
  const GUEST_TOOLS = new Set(["bbs_whoami", "bbs_list_lessons"]);
  const GUEST_GETS = new Set(["events", "threads", "files", "download"]);
  const guestMayUse = (req: FastifyRequest): boolean => {
    if (!guestOn || hasToken(req)) return false;
    const [path = ""] = req.url.split("?");
    const parts = path.split("/"); // ["", "api", area, name?]
    if (req.method === "GET") return GUEST_GETS.has(parts[2] ?? "");
    return (
      req.method === "POST" &&
      parts[2] === "tools" &&
      GUEST_TOOLS.has(parts[3] ?? "")
    );
  };
  const ctxOf = (c: CallerRow): ToolCtx => ({
    svc,
    doors,
    actor: { handle: c.handle, role: c.role },
  });

  app.get("/api/health", async () => ({ ok: true }));

  // Spec 04 R2.1: the browser terminal and the published games / decks. No secrets here: the page
  // takes its token from the URL fragment and the feed still checks it.
  const files =
    (root: string, csp: boolean) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const tail = z.object({ "*": z.string() }).parse(req.params)["*"];
      const f = readStatic(root, tail);
      if (!f) return reply.code(404).send({ ok: false });
      reply
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store")
        .type(f.type);
      if (csp)
        reply.header(
          "content-security-policy",
          "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
        );
      return reply.send(f.body);
    };
  if (opts.termDir) {
    app.get("/term", async (_req, reply) => reply.redirect("/term/"));
    app.get("/term/*", files(opts.termDir, true));
  }
  app.get("/published/*", files(join(svc.config.dataDir, "published"), false));

  app.addHook("preHandler", async (req, reply) => {
    if (
      req.url.startsWith("/api/") &&
      req.url !== "/api/health" &&
      !authOf(req) &&
      !guestMayUse(req)
    )
      return reply
        .code(401)
        .send(
          toolFail(
            "UNAUTHENTICATED",
            "missing or unknown token",
            "Set GRAVEYARD_TOKEN to a token from `graveyard caller add`.",
          ),
        );
    return undefined;
  });

  app.get("/api/tools", async () =>
    tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.schema),
    })),
  );
  app.post("/api/tools/:name", async (req, reply) => {
    const { name } = z.object({ name: z.string() }).parse(req.params);
    const c = authOf(req);
    if (!c && name === "bbs_whoami")
      return reply.send({
        ok: true,
        value: { handle: "guest", role: "guest", task: null, budget: null },
      });
    // No caller here means the guest gate let it through: bbs_list_lessons only, which ignores the actor.
    const ctx = c
      ? ctxOf(c)
      : {
          svc,
          doors,
          actor: { handle: "guest", role: "guest" },
        };
    return send(
      reply,
      await callTool(tools, ctx as unknown as ToolCtx, name, req.body),
    );
  });

  app.get("/api/threads", async () =>
    Object.values(svc.p.tasks).map((t) => ({
      thread_id: t.thread_id,
      status: t.status,
      owner: t.owner ?? null,
      reason: t.reason ?? null,
      text: t.text,
    })),
  );
  // A file (or one folder level) from the thread's top task worktree, for the terminal's viewer.
  app.get("/api/files/:thread", async (req, reply) => {
    const { thread } = z.object({ thread: z.string() }).parse(req.params);
    const q = z.object({ path: z.string() }).safeParse(req.query);
    if (!q.success)
      return reply
        .code(400)
        .send(toolFail("BAD_ARGS", "path is required", "Add ?path=<file>."));
    if (!svc.p.tasks[thread])
      return reply
        .code(404)
        .send(toolFail("NOT_FOUND", `no thread ${thread}`, "Check the id."));
    const r = readTreeFile(
      worktreePath(svc.config.dataDir, rootOf(svc.p.tasks, thread)),
      q.data.path,
    );
    reply.header("cache-control", "no-store");
    if (!r.ok) return reply.code(r.status).send({ ok: false, error: r.error });
    return reply.send(r);
  });
  // The same file as an attachment (#slides decks, #media images and videos). Same path rules as /api/files.
  app.get("/api/download/:thread", async (req, reply) => {
    const { thread } = z.object({ thread: z.string() }).parse(req.params);
    const q = z.object({ path: z.string() }).safeParse(req.query);
    if (!q.success)
      return reply
        .code(400)
        .send(toolFail("BAD_ARGS", "path is required", "Add ?path=<file>."));
    if (!svc.p.tasks[thread])
      return reply
        .code(404)
        .send(toolFail("NOT_FOUND", `no thread ${thread}`, "Check the id."));
    const r = readTreeDownload(
      worktreePath(svc.config.dataDir, rootOf(svc.p.tasks, thread)),
      q.data.path,
    );
    if (!r.ok) return reply.code(r.status).send({ ok: false, error: r.error });
    return reply
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "no-store")
      .header(
        "content-disposition",
        `attachment; filename="${r.name.replace(/[^A-Za-z0-9._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      )
      .type("application/octet-stream")
      .send(r.body);
  });
  app.get("/api/events", async (req) => {
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .catch(0)
      .parse((req.query as Record<string, unknown>)["after"]);
    return svc.store.events(after);
  });

  // R6.1: live feed. `?after=<seq>` replays what the client missed first.
  app.get("/ws", { websocket: true }, (socket, req) => {
    if (!authOf(req) && !(guestOn && !hasToken(req)))
      return socket.close(4401, "unauthenticated");
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .catch(0)
      .parse((req.query as Record<string, unknown>)["after"]);
    const push = (e: Event) => socket.send(JSON.stringify(e));
    svc.store.events(after).forEach(push);
    const off = svc.onEvent(push);
    socket.on("close", off);
    return undefined;
  });

  // R6.2 Sysop endpoints.
  const sysopRoute = <S extends z.ZodType>(
    path: string,
    schema: S,
    fn: (actor: ToolCtx["actor"], b: z.infer<S>) => ToolResult,
  ) =>
    app.post(`/api/sysop/${path}`, async (req, reply) => {
      const c = authOf(req)!;
      const b = schema.safeParse(req.body);
      if (!b.success)
        return reply
          .code(400)
          .send(
            toolFail(
              "BAD_ARGS",
              b.error.issues.map((i) => i.message).join("; "),
              "Check the body.",
            ),
          );
      return send(reply, fn({ handle: c.handle, role: c.role }, b.data));
    });
  sysopRoute("answer", sysop.SysopBodies.answer, (a, b) =>
    sysop.answer(svc, a, b),
  );
  sysopRoute("approve", sysop.SysopBodies.approve, (a, b) =>
    sysop.approve(svc, a, b),
  );
  sysopRoute("cancel", sysop.SysopBodies.cancel, (a, b) =>
    sysop.cancel(svc, a, b),
  );
  sysopRoute("reorder", sysop.SysopBodies.reorder, (a, b) =>
    sysop.reorder(svc, a, b),
  );
  sysopRoute("steer", sysop.SysopBodies.steer, (a, b) =>
    sysop.steer(svc, a, b),
  );
  sysopRoute("force-done", sysop.SysopBodies.forceDone, (a, b) =>
    sysop.forceDone(svc, a, b),
  );
  if (opts.chaos)
    sysopRoute("chaos-kill", sysop.SysopBodies.chaosKill, (a, b) =>
      a.role === "sysop"
        ? sysop.chaosKill(svc, b)
        : toolFail("ROLE_DENIED", "sysop only", "Test endpoint."),
    );

  // R5: hook support.
  app.post("/api/hook/pre-tool", async (req, reply) => {
    const ev = HookEventSchema.safeParse(req.body);
    if (!ev.success)
      return reply.code(400).send({ allow: false, reason: "bad hook event" });
    const c = authOf(req)!;
    return checkPreTool(svc, { handle: c.handle, role: c.role }, ev.data);
  });
  app.post("/api/hook/packet", async (req) => {
    const c = authOf(req)!;
    const t = svc.currentTask(c.handle);
    return t
      ? callTool(tools, ctxOf(c), "bbs_get_packet", { thread_id: t.thread_id })
      : { ok: true, value: { text: "" } };
  });
  app.post("/api/hook/stop", async (req) => {
    const c = authOf(req)!;
    const b = z
      .object({ diff_stat: z.string().default("") })
      .parse(req.body ?? {});
    recordStop(svc, { handle: c.handle, role: c.role }, b.diff_stat);
    return { ok: true };
  });

  // Design: ticker sends tick(now) every second for lease expiry.
  const timer = setInterval(() => svc.tick(), opts.tickMs ?? 1000);
  timer.unref();

  await app.listen({
    host: opts.host ?? "127.0.0.1",
    port: opts.port ?? svc.config.port,
  });
  const addr = app.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: async () => {
      clearInterval(timer);
      await app.close();
    },
  };
}
