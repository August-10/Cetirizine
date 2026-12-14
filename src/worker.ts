import { advance, answer, expireQuestion, GameError, join, snapshot, validateQuiz, type Room } from "./game";

interface Env {
  ASSETS: Fetcher;
  ROOMS: DurableObjectNamespace;
  HOST_PASSWORD: string;
}

const DAY = 24 * 60 * 60 * 1000;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function bearer(request: Request): string {
  return request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("Content-Length")) > 100_000) throw new GameError("Request is too large.", 413);
  const text = await request.text();
  if (text.length > 100_000) throw new GameError("Request is too large.", 413);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new GameError("Request must contain valid JSON.");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new GameError("Expected a JSON object.");
  return value as Record<string, unknown>;
}

async function key(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function loginToken(password: string): Promise<string> {
  const expires = String(Date.now() + 8 * 60 * 60 * 1000);
  const signature = await crypto.subtle.sign("HMAC", await key(password), new TextEncoder().encode(expires));
  return `${expires}.${Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("")}`;
}

async function authenticated(request: Request, env: Env): Promise<boolean> {
  const [expires, signature] = bearer(request).split(".");
  if (!expires || !signature || !/^\d+$/.test(expires) || !/^[a-f0-9]{64}$/.test(signature) ||
      Number(expires) <= Date.now()) return false;
  const bytes = Uint8Array.from(signature.match(/.{2}/g)!, pair => parseInt(pair, 16));
  return crypto.subtle.verify("HMAC", await key(env.HOST_PASSWORD), bytes, new TextEncoder().encode(expires));
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
  if (request.method !== "GET") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) throw new GameError("Cross-origin requests are not allowed.", 403);
  }
  if (!env.HOST_PASSWORD) throw new GameError("Hosting is not configured. Set the HOST_PASSWORD secret.", 503);
  if (url.pathname === "/api/login" && request.method === "POST") {
    const input = await body(request);
    if (typeof input.password !== "string" || input.password.length > 1000) throw new GameError("Enter the host password.", 401);
    // Compare fixed-size digests to avoid leaking the password's matching prefix.
    const digest = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
    const [a, b] = await Promise.all([digest(input.password), digest(env.HOST_PASSWORD)]);
    const left = new Uint8Array(a);
    const right = new Uint8Array(b);
    let difference = 0;
    for (let i = 0; i < left.length; i++) difference |= left[i]! ^ right[i]!;
    if (difference !== 0) throw new GameError("Incorrect host password.", 401);
    return json({ token: await loginToken(env.HOST_PASSWORD) });
  }
  if (url.pathname === "/api/rooms" && request.method === "POST") {
    if (!await authenticated(request, env)) throw new GameError("Please sign in as the host again.", 401);
    const input = await body(request);
    const quiz = validateQuiz(input.quiz);
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 900000);
      const hostToken = crypto.randomUUID();
      const room: Room = {
        code, hostToken, quiz, phase: "lobby", index: -1, deadline: null,
        expiresAt: Date.now() + DAY, players: [],
      };
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const response = await stub.fetch(new Request("https://room/internal/init", {
        method: "POST", body: JSON.stringify(room),
      }));
      if (response.status === 409) continue;
      if (!response.ok) throw new Error(`Room initialization failed: ${response.status}`);
      return json({ code, token: hostToken }, 201);
    }
    throw new GameError("Could not allocate a room. Please try again.", 503);
  }
  const match = /^\/api\/rooms\/(\d{6})\/(join|state|answer|advance)$/.exec(url.pathname);
  if (match) {
    const stub = env.ROOMS.get(env.ROOMS.idFromName(match[1]!));
    return stub.fetch(request);
  }
  throw new GameError("Endpoint not found.", 404);
}

function failure(error: unknown): Response {
  if (error instanceof GameError) return json({ error: error.message }, error.status);
  console.error("Quiz request failed", error);
  return json({ error: "An unexpected server error occurred. Please try again." }, 500);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const response = await handle(request, env);
      const secured = new Response(response.body, response);
      secured.headers.set("X-Content-Type-Options", "nosniff");
      secured.headers.set("Referrer-Policy", "no-referrer");
      secured.headers.set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      return secured;
    } catch (error) {
      return failure(error);
    }
  },
};

export class QuizRoom {
  constructor(private ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    // Serialize read/modify/write across awaits, including concurrent submissions.
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        const path = new URL(request.url).pathname;
        let room = await this.ctx.storage.get<Room>("room");
        if (path === "/internal/init" && request.method === "POST") {
          if (room && room.expiresAt > Date.now()) throw new GameError("Room already exists.", 409);
          room = await request.json<Room>();
          await this.ctx.storage.put("room", room);
          await this.schedule(room);
          return json({ ok: true });
        }
        if (!room || Date.now() >= room.expiresAt) throw new GameError("Room not found or expired. Ask the host for a new code.", 404);
        if (expireQuestion(room, Date.now())) {
          await this.ctx.storage.put("room", room);
          await this.schedule(room);
        }
        const action = path.split("/").pop();
        if (action === "join" && request.method === "POST") {
          const input = await body(request);
          const player = join(room, input.name, Date.now());
          await this.ctx.storage.put("room", room);
          return json({ token: player.token, state: snapshot(room, player, Date.now()) }, 201);
        }
        const token = bearer(request);
        const isHost = token === room.hostToken;
        const player = room.players.find(p => p.token === token) ?? null;
        if (!isHost && !player) throw new GameError("Your session is invalid. Join the room again.", 401);
        if (action === "state" && request.method === "GET") return json(snapshot(room, player, Date.now()));
        if (action === "advance" && request.method === "POST") {
          if (!isHost) throw new GameError("Only the host can advance the quiz.", 403);
          const input = await body(request);
          if (input.index !== room.index || input.phase !== room.phase) {
            throw new GameError("The round has changed. Check the current screen before advancing.", 409);
          }
          advance(room, Date.now());
        } else if (action === "answer" && request.method === "POST") {
          if (!player) throw new GameError("Only players can submit answers.", 403);
          const input = await body(request);
          answer(room, player, input.index, input.choice, Date.now());
        } else {
          throw new GameError("Endpoint or method not supported.", 405);
        }
        await this.ctx.storage.put("room", room);
        await this.schedule(room);
        return json(snapshot(room, player, Date.now()));
      } catch (error) {
        return failure(error);
      }
    });
  }

  private async schedule(room: Room): Promise<void> {
    await this.ctx.storage.setAlarm(Math.min(room.deadline ?? room.expiresAt, room.expiresAt));
  }

  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.ctx.storage.get<Room>("room");
      if (!room || Date.now() >= room.expiresAt) {
        await this.ctx.storage.deleteAll();
        return;
      }
      if (expireQuestion(room, Date.now())) await this.ctx.storage.put("room", room);
      await this.schedule(room);
    });
  }
}
