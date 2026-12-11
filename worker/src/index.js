const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function makeRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, b => (b % 10).toString()).join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const playerName = String(body.name || "").trim().slice(0, 20);
      if (!playerName) return json({ error: "اكتب اسم اللاعب أولاً." }, 400);

      const code = makeRoomCode();
      const id = env.DRAW_ROOMS.idFromName(code);
      const room = env.DRAW_ROOMS.get(id);
      const response = await room.fetch("https://room.internal/create", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ code, name: playerName })
      });
      return new Response(response.body, response);
    }

    const joinMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/join$/);
    if (joinMatch && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || "").trim().slice(0, 20);
      if (!name) return json({ error: "اكتب اسم اللاعب أولاً." }, 400);
      const id = env.DRAW_ROOMS.idFromName(joinMatch[1]);
      const room = env.DRAW_ROOMS.get(id);
      return room.fetch("https://room.internal/join", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ name })
      });
    }

    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch) {
      const id = env.DRAW_ROOMS.idFromName(wsMatch[1]);
      return env.DRAW_ROOMS.get(id).fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

export class DrawRoom {
  constructor(state) {
    this.state = state;
    this.sessions = new Map();
    this.room = null;
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/create" && request.method === "POST") {
      const data = await request.json();
      if (!this.room) {
        this.room = {
          code: data.code,
          status: "waiting",
          players: [{ id: crypto.randomUUID(), name: data.name }],
          duration: 90,
          startedAt: null
        };
        await this.state.storage.put("room", this.room);
      }
      return json({ code: this.room.code, players: this.room.players, status: this.room.status });
    }

    if (url.pathname === "/join" && request.method === "POST") {
      this.room ||= await this.state.storage.get("room");
      if (!this.room) return json({ error: "الغرفة غير موجودة." }, 404);
      if (this.room.status !== "waiting") return json({ error: "بدأت الجولة بالفعل." }, 409);
      if (this.room.players.length >= 4) return json({ error: "الغرفة مكتملة." }, 409);
      const data = await request.json();
      const player = { id: crypto.randomUUID(), name: data.name };
      this.room.players.push(player);
      await this.state.storage.put("room", this.room);
      this.broadcast({ type: "players", players: this.room.players, status: this.room.status });
      return json({ code: this.room.code, player, players: this.room.players });
    }

    if (url.pathname.endsWith("/ws")) return this.webSocket(request);

    return json({ error: "مسار غير معروف." }, 404);
  }

  webSocket(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const playerId = crypto.randomUUID();
    this.sessions.set(playerId, server);
    server.send(JSON.stringify({ type: "connected", playerId }));
    server.addEventListener("message", async event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === "start") {
        this.room ||= await this.state.storage.get("room");
        if (!this.room || this.room.status !== "waiting") return;
        this.room.status = "playing";
        this.room.startedAt = Date.now();
        await this.state.storage.put("room", this.room);
        this.broadcast({ type: "started", duration: this.room.duration, startedAt: this.room.startedAt });
        return;
      }
      if (message.type === "stroke" && this.room?.status === "playing") {
        this.broadcast({ type: "stroke", playerId, points: message.points, color: message.color, width: message.width }, server);
      }
      if (message.type === "finish") {
        this.broadcast({ type: "player-finished", playerId });
      }
    });
    const close = () => this.sessions.delete(playerId);
    server.addEventListener("close", close);
    server.addEventListener("error", close);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(message, except = null) {
    const payload = JSON.stringify(message);
    for (const socket of this.sessions.values()) {
      if (socket !== except) {
        try { socket.send(payload); } catch {}
      }
    }
  }
}
