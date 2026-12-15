import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import fs from "node:fs";
import path from "node:path";
import type { ServerResponse } from "node:http";
import type { FocusRegion, GprData, HealthInfo, StreamMessage, UcdpData } from "../shared/types";
import type { Repo } from "./db";
import { shouldNotify } from "./collector/notify";

export interface AppDeps {
  repo: Repo;
  health: () => HealthInfo;
  staticDir?: string;
  focus?: FocusRegion | null;
  /** Indice de risque géopolitique (null tant qu'il n'a jamais été téléchargé). */
  gpr?: () => GprData | null;
  /** Violence armée réelle (UCDP), null tant qu'elle n'a jamais été téléchargée. */
  ucdp?: () => UcdpData | null;
}

/** Diffuseur Server-Sent Events. */
export class Broadcaster {
  private clients = new Set<ServerResponse>();

  add(res: ServerResponse): void {
    this.clients.add(res);
    res.on("close", () => this.clients.delete(res));
  }

  send(msg: StreamMessage): void {
    const payload = `event: ${msg.type}\ndata: ${JSON.stringify(msg)}\n\n`;
    for (const c of this.clients) c.write(payload);
  }

  heartbeat(): void {
    for (const c of this.clients) c.write(`: ping\n\n`);
  }

  get size(): number {
    return this.clients.size;
  }
}

export async function buildApp(deps: AppDeps): Promise<{ app: FastifyInstance; broadcaster: Broadcaster; pump: () => void }> {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
  const broadcaster = new Broadcaster();
  const { repo } = deps;

  app.get<{ Querystring: { hours?: string } }>("/api/events", async (req) => {
    const hours = Math.min(24 * 30, Math.max(1, Number(req.query.hours ?? 72) || 72));
    return repo.listSince(new Date(Date.now() - hours * 3600_000).toISOString());
  });

  app.get<{ Params: { id: string } }>("/api/events/:id", async (req, reply) => {
    const ev = repo.getEvent(req.params.id);
    if (!ev) return reply.code(404).send({ error: "Événement introuvable" });
    return ev;
  });

  app.get<{ Querystring: { limit?: string } }>("/api/alerts", async (req) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
    return repo.latestAlerts(limit);
  });

  app.get("/api/health", async () => deps.health());

  app.get("/api/focus", async () => {
    const f = deps.focus;
    return f ? ({ name: f.name, nameEn: f.nameEn, bbox: f.bbox, view: f.view } satisfies FocusRegion) : null;
  });

  app.get("/api/gpr", async () => deps.gpr?.() ?? null);
  app.get("/api/ucdp", async () => deps.ucdp?.() ?? null);

  app.get("/api/stream", (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`retry: 5000\n\n`);
    res.write(`event: health\ndata: ${JSON.stringify({ type: "health", health: deps.health() } satisfies StreamMessage)}\n\n`);
    broadcaster.add(res);
    req.raw.on("close", () => res.end());
  });

  // En production : sert le front compilé.
  if (deps.staticDir && fs.existsSync(deps.staticDir)) {
    await app.register(fastifyStatic, { root: path.resolve(deps.staticDir), wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "Introuvable" });
      return reply.sendFile("index.html");
    });
  }

  /**
   * Diffuse les événements nouveaux ou modifiés. La base sert de file d'attente : ainsi les
   * scripts lancés dans un autre processus (collect, seed, simulate-alert) sont aussi diffusés.
   */
  const pump = (): void => {
    for (const { event, alert } of repo.takeUnbroadcast()) {
      broadcaster.send({ type: shouldNotify(event, alert) ? "alert" : "event", event });
    }
  };

  return { app, broadcaster, pump };
}
