const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const ROOM_DURATION = 90;
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 4096;
const MAX_WS_MESSAGE_BYTES = 16 * 1024;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function makeRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(bytes, b => (b % 10).toString()).join("");
}
async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > maxBytes) return { error: "حجم الطلب أكبر من المسموح." };
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > maxBytes) return { error: "حجم الطلب أكبر من المسموح." };
  try { const value = JSON.parse(raw); return value && typeof value === "object" && !Array.isArray(value) ? value : { error: "بيانات الطلب غير صالحة." }; } catch { return { error: "بيانات الطلب غير صالحة." }; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      const body = await readJson(request);
      if (body.error) return json({ error: body.error }, 400);
      const name = String(body.name || "").trim().slice(0, 20);
      if (!name) return json({ error: "اكتب اسم اللاعب أولاً." }, 400);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeRoomCode();
        const room = env.DRAW_ROOMS.get(env.DRAW_ROOMS.idFromName(code));
        const response = await room.fetch("https://room.internal/create", {
          method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ code, name })
        });
        if (response.status === 409) continue;
        return new Response(response.body, response);
      }
      return json({ error: "تعذر إنشاء غرفة الآن. حاول مرة ثانية." }, 503);
    }

    const joinMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/join$/);
    if (joinMatch && request.method === "POST") {
      const body = await readJson(request);
      if (body.error) return json({ error: body.error }, 400);
      const name = String(body.name || "").trim().slice(0, 20);
      if (!name) return json({ error: "اكتب اسم اللاعب أولاً." }, 400);
      const room = env.DRAW_ROOMS.get(env.DRAW_ROOMS.idFromName(joinMatch[1]));
      return room.fetch("https://room.internal/join", {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ name })
      });
    }

    const wsMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/ws$/);
    if (wsMatch && request.method === "GET") {
      const room = env.DRAW_ROOMS.get(env.DRAW_ROOMS.idFromName(wsMatch[1]));
      return room.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

export class DrawRoom {
  constructor(state) {
    this.state = state;
    this.sessions = new Map();
    this.strokeRates = new Map();
    this.room = null;
  }
  async loadRoom() {
    if (!this.room) this.room = await this.state.storage.get("room") || null;
    return this.room;
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/create" && request.method === "POST") {
      const data = await readJson(request);
      if (data.error) return json({ error: data.error }, 400);
      const existing = await this.loadRoom();
      if (existing && existing.expiresAt > Date.now()) return json({ error: "رمز الغرفة مستخدم." }, 409);
      const player = { id: crypto.randomUUID(), name: data.name };
      this.room = {
        code: data.code, hostId: player.id, status: "waiting", players: [player],
        duration: ROOM_DURATION, startedAt: null, finishedIds: [],
        expiresAt: Date.now() + ROOM_TTL_MS
      };
      await this.state.storage.put("room", this.room);
      await this.state.storage.setAlarm(this.room.expiresAt);
      return json({ code: this.room.code, player, hostId: this.room.hostId, players: this.room.players, status: this.room.status });
    }
    if (url.pathname === "/join" && request.method === "POST") {
      await this.loadRoom();
      if (!this.room || this.room.expiresAt <= Date.now()) return json({ error: "الغرفة غير موجودة أو انتهت صلاحيتها." }, 404);
      if (this.room.status !== "waiting") return json({ error: "بدأت الجولة بالفعل." }, 409);
      if (this.room.players.length >= 4) return json({ error: "الغرفة مكتملة." }, 409);
      const data = await readJson(request);
      if (data.error) return json({ error: data.error }, 400);
      const player = { id: crypto.randomUUID(), name: data.name };
      this.room.players.push(player);
      await this.state.storage.put("room", this.room);
      this.broadcast({ type: "players", players: this.room.players, status: this.room.status });
      return json({ code: this.room.code, player, hostId: this.room.hostId, players: this.room.players, status: this.room.status });
    }
    if (url.pathname.endsWith("/ws")) {
      await this.loadRoom();
      return this.webSocket(request);
    }
    return json({ error: "مسار غير معروف." }, 404);
  }

  webSocket(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    const playerId = new URL(request.url).searchParams.get("playerId");
    const room = this.room;
    if (!room || !playerId || !room.players.some(player => player.id === playerId)) return json({ error: "تعذر التحقق من اللاعب أو الغرفة." }, 401);
    if (room.expiresAt <= Date.now()) return json({ error: "انتهت صلاحية الغرفة." }, 410);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    const previous = this.sessions.get(playerId);
    if (previous) { try { previous.close(4001, "Reconnected"); } catch {} }
    this.sessions.set(playerId, server);
    server.send(JSON.stringify({
      type: "connected", playerId, hostId: room.hostId, players: room.players,
      status: room.status, duration: room.duration, startedAt: room.startedAt
    }));

    server.addEventListener("message", async event => {
      if (typeof event.data !== "string" || new TextEncoder().encode(event.data).length > MAX_WS_MESSAGE_BYTES) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      const current = await this.loadRoom();
      if (!current || current.expiresAt <= Date.now()) return;

      if (message.type === "start") {
        if (playerId !== current.hostId || current.status !== "waiting") {
          server.send(JSON.stringify({ type: "error", message: "مضيف الغرفة فقط يقدر يبدأ الجولة." }));
          return;
        }
        if (current.players.length < 3) {
          server.send(JSON.stringify({ type: "error", message: "لازم يدخل 3 لاعبين على الأقل قبل بدء الجولة." }));
          return;
        }
        current.status = "playing";
        current.startedAt = Date.now();
        current.finishedIds = [];
        current.expiresAt = current.startedAt + current.duration * 1000 + 30 * 60 * 1000;
        await this.state.storage.put("room", current);
        await this.state.storage.setAlarm(current.startedAt + current.duration * 1000);
        this.broadcast({ type: "started", duration: current.duration, startedAt: current.startedAt });
        return;
      }

      if (message.type === "stroke" && current.status === "playing" && !current.finishedIds.includes(playerId) && Date.now() < current.startedAt + current.duration * 1000) {
        const now = Date.now();
        const rate = this.strokeRates.get(playerId) || { start: now, count: 0 };
        if (now - rate.start >= 1000) { rate.start = now; rate.count = 0; }
        rate.count++;
        this.strokeRates.set(playerId, rate);
        if (rate.count > 30) return;
        const points = Array.isArray(message.points) ? message.points.slice(0, 32) : [];
        const valid = points.length >= 2 && points.every(p =>
          p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) <= 2000 && Math.abs(p.y) <= 2000
        );
        const color = typeof message.color === "string" && /^#[0-9a-fA-F]{6}$/.test(message.color) ? message.color : "#20202a";
        const width = Number.isFinite(message.width) ? Math.max(1, Math.min(40, message.width)) : 5;
        if (valid) this.broadcast({ type: "stroke", playerId, points, color, width }, server);
        return;
      }

      if (message.type === "finish" && current.status === "playing") {
        if (!current.finishedIds.includes(playerId)) current.finishedIds.push(playerId);
        await this.state.storage.put("room", current);
        this.broadcast({ type: "player-finished", playerId, finishedCount: current.finishedIds.length });
        if (current.finishedIds.length >= current.players.length) await this.finishRound(current);
      }
    });
    const close = () => { if (this.sessions.get(playerId) === server) this.sessions.delete(playerId); this.strokeRates.delete(playerId); };
    server.addEventListener("close", close);
    server.addEventListener("error", close);
    return new Response(null, { status: 101, webSocket: client });
  }

  async finishRound(room) {
    if (room.status !== "playing") return;
    room.status = "finished";
    await this.state.storage.put("room", room);
    await this.state.storage.setAlarm(Date.now() + 30 * 60 * 1000);
    this.broadcast({ type: "round-finished" });
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;
    if (room.status === "playing" && Date.now() >= room.startedAt + room.duration * 1000) {
      await this.finishRound(room);
      return;
    }
    if (room.expiresAt <= Date.now() || room.status === "finished") {
      for (const socket of this.sessions.values()) { try { socket.close(1000, "Room expired"); } catch {} }
      this.sessions.clear();
      this.room = null;
      await this.state.storage.delete("room");
      return;
    }
    await this.state.storage.setAlarm(room.expiresAt);
  }
  broadcast(message, except = null) {
    const payload = JSON.stringify(message);
    for (const socket of this.sessions.values()) {
      if (socket !== except) { try { socket.send(payload); } catch {} }
    }
  }
}
