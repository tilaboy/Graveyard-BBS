import { afterEach, describe, expect, it } from "vitest";
import { makeEnv, startServer } from "./helpers.js";

type Server = Awaited<ReturnType<typeof startServer>>;

/** Open the feed; resolve with how it ended: the close code, or "open" once a frame or an open arrives. */
const feed = (url: string, query = ""): Promise<number | "open"> =>
  new Promise((done) => {
    const ws = new WebSocket(
      url.replace(/^http/, "ws") + "/ws?after=0" + query,
    );
    ws.addEventListener("open", () =>
      setTimeout(() => (ws.close(), done("open")), 100),
    );
    ws.addEventListener("close", (e) => done(e.code));
  });

const post = (url: string, path: string, init: RequestInit = {}) =>
  fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: "{}",
  });

describe("guest read access (spec 04 R4.9)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await server?.close();
    delete process.env["GRAVEYARD_GUEST"];
  });

  async function boot(guestRead: boolean) {
    const env = makeEnv({ guestRead });
    const svc = env.open();
    const token = svc.store.addCaller("sysop", "sysop");
    server = await startServer({ svc, port: 0 });
    return { url: server.url, token };
  }

  it("off: no token is 401 on the feed and the socket closes 4401", async () => {
    const { url } = await boot(false);
    expect((await fetch(`${url}/api/events`)).status).toBe(401);
    expect((await post(url, "/api/tools/bbs_whoami")).status).toBe(401);
    expect(await feed(url)).toBe(4401);
  });

  it("on: a visitor without a token can read, and only read", async () => {
    const { url, token } = await boot(true);
    expect((await fetch(`${url}/api/events?after=0`)).status).toBe(200);
    expect((await fetch(`${url}/api/threads`)).status).toBe(200);
    expect(await feed(url)).toBe("open");
    const who = await (await post(url, "/api/tools/bbs_whoami")).json();
    expect(who).toEqual({
      ok: true,
      value: { handle: "guest", role: "guest", task: null, budget: null },
    });
    const lessons = await post(url, "/api/tools/bbs_list_lessons");
    expect(lessons.status).toBe(200);
    expect(await lessons.json()).toMatchObject({ ok: true });

    expect((await post(url, "/api/tools/bbs_post")).status).toBe(401);
    expect((await post(url, "/api/tools/bbs_create_task")).status).toBe(401);
    expect((await post(url, "/api/sysop/force-done")).status).toBe(401);
    expect((await fetch(`${url}/api/tools`)).status).toBe(401);

    // A real caller still gets its own name, not guest.
    const me = await post(url, "/api/tools/bbs_whoami", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await me.json()).toMatchObject({ value: { handle: "sysop" } });
  });

  it("on: a wrong token stays 401 (no fallback to guest)", async () => {
    const { url } = await boot(true);
    const bad = { authorization: "Bearer nope" };
    expect((await fetch(`${url}/api/events`, { headers: bad })).status).toBe(
      401,
    );
    expect((await fetch(`${url}/api/events?token=nope`)).status).toBe(401);
    expect(
      (await post(url, "/api/tools/bbs_whoami", { headers: bad })).status,
    ).toBe(401);
    expect(await feed(url, "&token=nope")).toBe(4401);
  });

  it("env GRAVEYARD_GUEST=1 turns it on", async () => {
    process.env["GRAVEYARD_GUEST"] = "1";
    const { url } = await boot(false);
    expect((await fetch(`${url}/api/events`)).status).toBe(200);
    expect((await post(url, "/api/tools/bbs_post")).status).toBe(401);
  });
});
