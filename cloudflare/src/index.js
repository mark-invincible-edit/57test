import { DurableObject } from "cloudflare:workers";

const SERVER_TTL_MS = 25_000;
const COMMAND_TTL_MS = 60_000;
const MAX_COMMANDS_PER_POLL = 10;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  if (!env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) return null;

  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

function readBearer(request) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

function authenticateAdmin(request, env) {
  const supplied = readBearer(request);
  if (!supplied || !env.ADMIN_TOKENS) return null;

  let tokens;
  try {
    tokens = JSON.parse(env.ADMIN_TOKENS);
  } catch {
    return null;
  }

  if (!tokens || typeof tokens !== "object" || Array.isArray(tokens)) return null;
  for (const [adminName, token] of Object.entries(tokens)) {
    if (typeof token === "string" && safeEqual(supplied, token)) {
      return adminName;
    }
  }
  return null;
}

function authenticateServer(request, env) {
  const supplied = request.headers.get("X-Server-Token") || "";
  return Boolean(env.SERVER_TOKEN && safeEqual(supplied, env.SERVER_TOKEN));
}

async function readJson(request, maxBytes = 16_000) {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > maxBytes) throw new Error("Request body is too large.");

  const text = await request.text();
  if (text.length > maxBytes) throw new Error("Request body is too large.");

  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function parseCommand(input) {
  if (typeof input !== "string") {
    return { error: "Enter a command." };
  }

  const text = input.trim();
  if (!text || text.length > 180) {
    return { error: "Commands must be between 1 and 180 characters." };
  }

  const firstSpace = text.indexOf(" ");
  const command = (firstSpace === -1 ? text : text.slice(0, firstSpace)).toLowerCase();
  const remainder = firstSpace === -1 ? "" : text.slice(firstSpace + 1).trim();

  if (command === "announce") {
    if (!remainder) return { error: "Usage: announce <message>" };
    if (remainder.length > 140) return { error: "Announcement must be 140 characters or fewer." };
    return { command: "announce", args: { message: remainder } };
  }

  if (command === "heal") {
    if (remainder) return { error: "Usage: heal" };
    return { command: "heal", args: {} };
  }

  if (command === "bring") {
    const username = remainder;
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
      return { error: "Usage: bring <RobloxUsername>" };
    }
    return { command: "bring", args: { username } };
  }

  return { error: "Unknown command. Available commands: announce, heal, bring." };
}

function validUsername(username) {
  return typeof username === "string" && /^[A-Za-z0-9_]{3,20}$/.test(username);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") {
      if (cors === null) return json({ error: "Origin not allowed." }, 403);
      return new Response(null, { status: 204, headers: cors || {} });
    }

    if (cors === null) {
      return json({ error: "Origin not allowed." }, 403);
    }

    const headers = cors || {};

    try {
      if (url.pathname === "/api/health" && request.method === "GET") {
        return json({ ok: true, service: "roblox-remote-admin" }, 200, headers);
      }

      const registry = env.REGISTRY.getByName("global");

      // Roblox server endpoints authenticate with a secret stored in Creator Hub.
      if (url.pathname === "/api/server/poll" && request.method === "POST") {
        if (!authenticateServer(request, env)) {
          return json({ error: "Invalid server credentials." }, 401, headers);
        }

        const body = await readJson(request);
        if (typeof body.jobId !== "string" || body.jobId.length < 5 || body.jobId.length > 100) {
          return json({ error: "Invalid JobId." }, 400, headers);
        }
        if (!Number.isSafeInteger(body.placeId) || body.placeId <= 0) {
          return json({ error: "Invalid PlaceId." }, 400, headers);
        }
        if (!Array.isArray(body.players) || body.players.length > 100) {
          return json({ error: "Invalid players array." }, 400, headers);
        }

        const players = [];
        for (const player of body.players) {
          if (!player || !Number.isSafeInteger(player.userId) || player.userId <= 0 || !validUsername(player.username)) {
            return json({ error: "A player entry is invalid." }, 400, headers);
          }
          players.push({
            userId: player.userId,
            username: player.username,
            displayName: typeof player.displayName === "string" ? player.displayName.slice(0, 40) : player.username,
          });
        }

        const result = await registry.registerAndPoll({
          jobId: body.jobId,
          placeId: body.placeId,
          players,
        });
        return json(result, 200, headers);
      }

      if (url.pathname === "/api/server/result" && request.method === "POST") {
        if (!authenticateServer(request, env)) {
          return json({ error: "Invalid server credentials." }, 401, headers);
        }

        const body = await readJson(request);
        if (typeof body.jobId !== "string" || typeof body.commandId !== "string" || typeof body.success !== "boolean") {
          return json({ error: "Invalid result payload." }, 400, headers);
        }
        const message = typeof body.message === "string" ? body.message.slice(0, 240) : "";
        const result = await registry.reportResult({
          jobId: body.jobId,
          commandId: body.commandId,
          success: body.success,
          message,
        });
        return json(result, result.ok ? 200 : 409, headers);
      }

      // The remaining endpoints are admin-only.
      const adminName = authenticateAdmin(request, env);
      if (!adminName) return json({ error: "Invalid or missing admin token." }, 401, headers);

      if (url.pathname === "/api/admin/servers" && request.method === "GET") {
        const servers = await registry.listServers();
        return json({ servers }, 200, headers);
      }

      if (url.pathname === "/api/admin/execute" && request.method === "POST") {
        const body = await readJson(request, 4_000);
        if (!validUsername(body.username)) {
          return json({ error: "Enter a valid Roblox username." }, 400, headers);
        }

        const parsed = parseCommand(body.input);
        if (parsed.error) return json({ error: parsed.error }, 400, headers);

        const result = await registry.queueCommand({
          username: body.username,
          command: parsed.command,
          args: parsed.args,
          requestedBy: adminName,
        });

        if (!result.ok) {
          const status = result.code === "PLAYER_NOT_FOUND" ? 404 : result.code === "RATE_LIMITED" ? 429 : 500;
          return json({ error: result.error }, status, headers);
        }
        return json(result, 202, headers);
      }

      if (url.pathname === "/api/admin/command" && request.method === "GET") {
        const id = url.searchParams.get("id") || "";
        if (!/^[0-9a-f-]{36}$/i.test(id)) {
          return json({ error: "Invalid command ID." }, 400, headers);
        }
        const command = await registry.getCommand(id);
        if (!command) return json({ error: "Command not found." }, 404, headers);
        return json({ command }, 200, headers);
      }

      return json({ error: "Route not found." }, 404, headers);
    } catch (error) {
      // Avoid logging request headers or secret values.
      console.error("Remote admin request failed:", error?.message || "Unknown error");
      return json({ error: error?.message || "Internal server error." }, 500, headers);
    }
  },
};

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS servers (
        job_id TEXT PRIMARY KEY,
        place_id INTEGER NOT NULL,
        players_json TEXT NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admin_usage (
        admin_name TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        command_count INTEGER NOT NULL,
        PRIMARY KEY (admin_name, window_start)
      );
      CREATE TABLE IF NOT EXISTS commands (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        target_user_id INTEGER NOT NULL,
        target_username TEXT NOT NULL,
        command TEXT NOT NULL,
        args_json TEXT NOT NULL,
        status TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        delivered_at INTEGER,
        finished_at INTEGER,
        result TEXT
      );
      CREATE INDEX IF NOT EXISTS commands_job_status_idx
        ON commands(job_id, status, created_at);
    `);
  }

  async registerAndPoll({ jobId, placeId, players }) {
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO servers (job_id, place_id, players_json, last_seen)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         place_id = excluded.place_id,
         players_json = excluded.players_json,
         last_seen = excluded.last_seen`,
      jobId,
      placeId,
      JSON.stringify(players),
      now,
    );

    this.sql.exec("DELETE FROM servers WHERE last_seen < ?", now - SERVER_TTL_MS);
    this.sql.exec(
      "UPDATE commands SET status = 'expired', finished_at = ?, result = 'Command expired before delivery.' WHERE status = 'queued' AND expires_at < ?",
      now,
      now,
    );

    const pending = this.sql.exec(
      `SELECT id, target_user_id, target_username, command, args_json, requested_by
       FROM commands
       WHERE job_id = ? AND status = 'queued' AND expires_at >= ?
       ORDER BY created_at ASC
       LIMIT ?`,
      jobId,
      now,
      MAX_COMMANDS_PER_POLL,
    ).toArray();

    const delivered = [];
    for (const row of pending) {
      this.sql.exec(
        "UPDATE commands SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'queued'",
        now,
        row.id,
      );
      delivered.push({
        id: row.id,
        targetUserId: row.target_user_id,
        targetUsername: row.target_username,
        command: row.command,
        args: JSON.parse(row.args_json),
        requestedBy: row.requested_by,
      });
    }

    return { ok: true, commands: delivered, serverTtlMs: SERVER_TTL_MS };
  }

  async queueCommand({ username, command, args, requestedBy }) {
    const now = Date.now();
    const windowStart = Math.floor(now / 60_000) * 60_000;
    const usage = this.sql.exec(
      "SELECT command_count FROM admin_usage WHERE admin_name = ? AND window_start = ?",
      requestedBy,
      windowStart,
    ).toArray()[0];
    if (usage && usage.command_count >= 10) {
      return {
        ok: false,
        code: "RATE_LIMITED",
        error: "This admin token has reached the limit of 10 commands per minute.",
      };
    }
    this.sql.exec(
      `INSERT INTO admin_usage (admin_name, window_start, command_count)
       VALUES (?, ?, 1)
       ON CONFLICT(admin_name, window_start) DO UPDATE SET
         command_count = command_count + 1`,
      requestedBy,
      windowStart,
    );

    const servers = this.sql.exec(
      "SELECT job_id, players_json FROM servers WHERE last_seen >= ?",
      now - SERVER_TTL_MS,
    ).toArray();

    let match = null;
    for (const server of servers) {
      let players;
      try {
        players = JSON.parse(server.players_json);
      } catch {
        continue;
      }
      const player = players.find((entry) => entry.username.toLowerCase() === username.toLowerCase());
      if (player) {
        match = { jobId: server.job_id, player };
        break;
      }
    }

    if (!match) {
      return {
        ok: false,
        code: "PLAYER_NOT_FOUND",
        error: `${username} was not found in an active server. Make sure they are in the game and try again.`,
      };
    }

    const id = crypto.randomUUID();
    const expiresAt = now + COMMAND_TTL_MS;
    this.sql.exec(
      `INSERT INTO commands (
        id, job_id, target_user_id, target_username, command, args_json,
        status, requested_by, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
      id,
      match.jobId,
      match.player.userId,
      match.player.username,
      command,
      JSON.stringify(args),
      requestedBy,
      now,
      expiresAt,
    );

    return {
      ok: true,
      commandId: id,
      targetUsername: match.player.username,
      command,
      status: "queued",
      expiresAt,
    };
  }

  async reportResult({ jobId, commandId, success, message }) {
    const row = this.sql.exec(
      "SELECT job_id, status FROM commands WHERE id = ?",
      commandId,
    ).toArray()[0];

    if (!row || row.job_id !== jobId) {
      return { ok: false, error: "Command not found for this server." };
    }
    if (row.status !== "delivered") {
      return { ok: false, error: `Command is already ${row.status}.` };
    }

    const now = Date.now();
    this.sql.exec(
      "UPDATE commands SET status = ?, finished_at = ?, result = ? WHERE id = ? AND status = 'delivered'",
      success ? "completed" : "failed",
      now,
      message || (success ? "Command completed." : "Command failed."),
      commandId,
    );
    return { ok: true };
  }

  async listServers() {
    const now = Date.now();
    this.sql.exec("DELETE FROM servers WHERE last_seen < ?", now - SERVER_TTL_MS);
    const rows = this.sql.exec(
      "SELECT job_id, place_id, players_json, last_seen FROM servers ORDER BY last_seen DESC",
    ).toArray();

    return rows.map((row) => ({
      jobId: row.job_id,
      placeId: row.place_id,
      players: JSON.parse(row.players_json),
      lastSeen: row.last_seen,
      ageMs: Math.max(0, now - row.last_seen),
    }));
  }

  async getCommand(id) {
    const row = this.sql.exec(
      `SELECT id, target_username, command, status, requested_by,
              created_at, delivered_at, finished_at, result
       FROM commands WHERE id = ?`,
      id,
    ).toArray()[0];

    if (!row) return null;
    return {
      id: row.id,
      targetUsername: row.target_username,
      command: row.command,
      status: row.status,
      requestedBy: row.requested_by,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
      finishedAt: row.finished_at,
      result: row.result,
    };
  }
}
