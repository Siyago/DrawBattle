import { rankWithWorkersAI } from "./ai-judge.js";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const ROOM_DURATION = 90;
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BASE64 = 5_592_408;
const MAX_WS_MESSAGE_BYTES = 16 * 1024;
const REFERENCE_IDS = ["apple","house","cat","rocket","tree","fish","bicycle","umbrella","balloon","car","sun","mug","flower","book","boat","key","guitar","clock","shoe","bird","lamp","camera","crown","pizza","butterfly","umbrella2"];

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
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : { error: "بيانات الطلب غير صالحة." };
  } catch { return { error: "بيانات الطلب غير صالحة." }; }
}
function scorerUrl(env, path) {
  if (!env.SCORER_URL) throw new Error("SCORER_URL is not configured");
  return env.SCORER_URL.replace(/\/$/, "") + path;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      const body = await readJson(request, 2048);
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
      const body = await readJson(request, 2048);
      if (body.error) return json({ error: body.error }, 400);
      const name = String(body.name || "").trim().slice(0, 20);
      if (!name) return json({ error: "اكتب اسم اللاعب أولاً." }, 400);
      const room = env.DRAW_ROOMS.get(env.DRAW_ROOMS.idFromName(joinMatch[1]));
      return room.fetch("https://room.internal/join", {
        method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ name })
      });
    }

    const roomMatch = url.pathname.match(/^\/api\/rooms\/(\d{4})\/(submit|results|gallery|feedback)$/);
    if (roomMatch) {
      const room = env.DRAW_ROOMS.get(env.DRAW_ROOMS.idFromName(roomMatch[1]));
      if (roomMatch[2] === "submit" && request.method === "POST") {
        const body = await readJson(request);
        if (body.error) return json({ error: body.error }, 400);
        return room.fetch("https://room.internal/submit", {
          method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body)
        });
      }
      if (roomMatch[2] === "results" && request.method === "GET") {
        return room.fetch("https://room.internal/results" + url.search);
      }
      if (roomMatch[2] === "feedback" && request.method === "POST") {
        const body = await readJson(request, 8192);
        if (body.error) return json({ error: body.error }, 400);
        return room.fetch("https://room.internal/feedback", {
          method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body)
        });
      }
      if (roomMatch[2] === "gallery" && request.method === "GET") {
        return room.fetch("https://room.internal/gallery" + url.search);
      }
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
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map();
    this.room = null;
    this.finalizing = false;
  }
  async putLarge(key, value) {
    const chunkSize = 700_000;
    const count = Math.ceil(value.length / chunkSize);
    for (let index = 0; index < count; index++) {
      await this.state.storage.put(`${key}:chunk:${index}`, value.slice(index * chunkSize, (index + 1) * chunkSize));
    }
    await this.state.storage.put(`${key}:meta`, count);
  }
  async getLarge(key) {
    const count = await this.state.storage.get(`${key}:meta`);
    if (!Number.isInteger(count) || count < 1) return null;
    const chunks = [];
    for (let index = 0; index < count; index++) {
      const chunk = await this.state.storage.get(`${key}:chunk:${index}`);
      if (typeof chunk !== "string") return null;
      chunks.push(chunk);
    }
    return chunks.join("");
  }
  async loadRoom() {
    if (!this.room) this.room = await this.state.storage.get("room") || null;
    return this.room;
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/model/rank" && request.method === "POST") {
      const data = await readJson(request, 128 * 1024);
      if (data.error) return json({ error: data.error }, 400);
      const reference = data.reference;
      const drawings = data.drawings;
      if (!Array.isArray(reference) || reference.length !== 512 || !drawings || typeof drawings !== "object") return json({ error: "بيانات النموذج غير صالحة." }, 400);
      const model = await this.state.storage.get("pairwise_model") || { weights: Array(512).fill(1), trained_count: 0 };
      const rows = Object.entries(drawings);
      if (rows.length < 2 || rows.length > 4 || rows.some(([, vector]) => !Array.isArray(vector) || vector.length !== 512)) return json({ error: "متجهات الرسومات غير صالحة." }, 400);
      const ranked = rows.map(([drawing_id, vector]) => {
        let score = 0;
        for (let i = 0; i < 512; i++) score += model.weights[i] * Number(reference[i]) * Number(vector[i]);
        return { drawing_id, raw_score: score };
      }).sort((a, b) => b.raw_score - a.raw_score);
      const min = Math.min(...ranked.map(item => item.raw_score));
      const max = Math.max(...ranked.map(item => item.raw_score));
      return json({ rankings: ranked.map((item, index) => ({ drawing_id: item.drawing_id, rank: index + 1, score: max === min ? 50 : Math.round((item.raw_score - min) / (max - min) * 100), features: { learned_pairwise_score: Number(item.raw_score.toFixed(6)) } })), trained_count: model.trained_count });
    }
    if (url.pathname === "/model/feedback" && request.method === "POST") {
      const data = await readJson(request, 128 * 1024);
      if (data.error) return json({ error: data.error }, 400);
      const { reference, winner, loser, reference_id, voter_id } = data;
      if (![reference, winner, loser].every(vector => Array.isArray(vector) && vector.length === 512) || !reference_id || !voter_id) return json({ error: "بيانات التدريب غير صالحة." }, 400);
      const model = await this.state.storage.get("pairwise_model") || { weights: Array(512).fill(1), trained_count: 0, rows: [] };
      const diff = new Array(512);
      let margin = 0;
      for (let i = 0; i < 512; i++) {
        diff[i] = Number(reference[i]) * (Number(winner[i]) - Number(loser[i]));
        margin += model.weights[i] * diff[i];
      }
      const probability = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, margin))));
      const rate = 0.12 / Math.sqrt(1 + model.trained_count / 25);
      for (let i = 0; i < 512; i++) {
        model.weights[i] = Math.max(-5, Math.min(5, model.weights[i] + rate * ((1 - probability) * diff[i] - 0.0005 * (model.weights[i] - 1))));
      }
      model.trained_count++;
      model.rows ||= [];
      model.rows.push({ reference_id: String(reference_id).slice(0, 100), voter_id: String(voter_id).slice(0, 80), diff, created_at: Date.now() });
      if (model.rows.length > 5000) model.rows.splice(0, model.rows.length - 5000);
      await this.state.storage.put("pairwise_model", model);
      return json({ saved: true, trained_count: model.trained_count });
    }
    if (url.pathname === "/create" && request.method === "POST") {
      const data = await readJson(request, 2048);
      if (data.error) return json({ error: data.error }, 400);
      const existing = await this.loadRoom();
      if (existing && existing.expiresAt > Date.now()) return json({ error: "رمز الغرفة مستخدم." }, 409);
      if (existing) await this.state.storage.deleteAll();
      const player = { id: crypto.randomUUID(), name: data.name };
      this.room = {
        code: data.code, hostId: player.id, status: "waiting", players: [player],
        duration: ROOM_DURATION, startedAt: null, referenceId: null, finishedIds: [],
        result: null, expiresAt: Date.now() + ROOM_TTL_MS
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
      const data = await readJson(request, 2048);
      if (data.error) return json({ error: data.error }, 400);
      const player = { id: crypto.randomUUID(), name: data.name };
      this.room.players.push(player);
      await this.state.storage.put("room", this.room);
      this.broadcast({ type: "players", players: this.room.players, status: this.room.status });
      return json({ code: this.room.code, player, hostId: this.room.hostId, players: this.room.players, status: this.room.status });
    }
    if (url.pathname === "/submit" && request.method === "POST") return this.submit(request);
    if (url.pathname === "/feedback" && request.method === "POST") return this.recordFeedback(request);
    if (url.pathname === "/results" && request.method === "GET") return this.getResults(url);
    if (url.pathname === "/gallery" && request.method === "GET") return this.getGallery(url);
    if (url.pathname.endsWith("/ws")) {
      await this.loadRoom();
      return this.webSocket(request);
    }
    return json({ error: "مسار غير معروف." }, 404);
  }

  async submit(request) {
    const room = await this.loadRoom();
    if (!room || room.expiresAt <= Date.now()) return json({ error: "الغرفة غير موجودة أو انتهت صلاحيتها." }, 404);
    if (room.status !== "playing") return json({ error: "الجولة ليست في حالة استقبال الرسومات." }, 409);
    const data = await readJson(request);
    if (data.error) return json({ error: data.error }, 400);
    const playerId = String(data.playerId || "");
    if (!room.players.some(player => player.id === playerId)) return json({ error: "هوية اللاعب غير صالحة." }, 401);
    if (room.finishedIds.includes(playerId)) return json({ error: "تم استلام رسمك مسبقًا." }, 409);
    const drawing = String(data.drawingPngBase64 || "").replace(/^data:image\/png;base64,/, "");
    if (drawing.length < 100 || drawing.length > MAX_IMAGE_BASE64) {
      return json({ error: "حجم الرسمة خارج الحدود." }, 413);
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(drawing)) {
      return json({ error: "صيغة الصورة غير صالحة." }, 400);
    }
    await this.putLarge("drawing:" + playerId, drawing);
    room.finishedIds.push(playerId);
    await this.state.storage.put("room", room);
    this.broadcast({ type: "player-finished", playerId, finishedCount: room.finishedIds.length, totalPlayers: room.players.length });
    if (room.finishedIds.length >= room.players.length) this.state.waitUntil(this.finalizeRound(room));
    return json({ accepted: true, received: room.finishedIds.length, total: room.players.length });
  }

  async recordFeedback(request) {
    const room = await this.loadRoom();
    if (!room || room.status !== "finished" || !room.result) return json({ error: "النتائج غير جاهزة للتقييم." }, 409);
    const data = await readJson(request, 8192);
    if (data.error) return json({ error: data.error }, 400);
    const playerId = String(data.playerId || "");
    const winnerId = String(data.winner_id || "");
    const loserId = String(data.loser_id || "");
    if (!room.players.some(player => player.id === playerId)) return json({ error: "هوية المصوّت غير صالحة." }, 401);
    const rankedIds = new Set((room.result.rankings || []).map(item => item.playerId));
    if (!rankedIds.has(winnerId) || !rankedIds.has(loserId) || winnerId === loserId) {
      return json({ error: "المقارنة لا تخص رسومات هذه الجولة." }, 400);
    }
    const vectors = await this.state.storage.get("trainingVectors");
    const voteKey = [playerId, winnerId, loserId].join(":");
    const feedbackKeys = room.feedbackKeys || [];
    if (feedbackKeys.includes(voteKey)) return json({ error: "سبق تسجيل هذا التقييم." }, 409);
    if (vectors?.reference && vectors.drawings?.[winnerId] && vectors.drawings?.[loserId]) {
      try {
        const model = this.env.DRAW_ROOMS.get(this.env.DRAW_ROOMS.idFromName("__global_pairwise_model__"));
        const response = await model.fetch("https://model.internal/model/feedback", {
          method: "POST", headers: JSON_HEADERS,
          body: JSON.stringify({ reference: vectors.reference, winner: vectors.drawings[winnerId], loser: vectors.drawings[loserId], reference_id: room.referenceId, voter_id: playerId })
        });
        const payload = await response.json();
        if (!response.ok) return json(payload, response.status);
        room.feedbackKeys = [...feedbackKeys, voteKey].slice(-100);
        await this.state.storage.put("room", room);
        return json(payload);
      } catch {
        return json({ error: "تعذر حفظ التدريب الآن." }, 502);
      }
    }
    if (!this.env.SCORER_URL || !this.env.SCORER_API_KEY) return json({ error: "بيانات التدريب لهذه الجولة غير متاحة." }, 503);
    try {
      const response = await fetch(scorerUrl(this.env, "/feedback"), {
        method: "POST", headers: { ...JSON_HEADERS, "X-API-Key": this.env.SCORER_API_KEY },
        body: JSON.stringify({ reference_id: room.referenceId, winner_id: winnerId, loser_id: loserId, voter_id: playerId })
      });
      const payload = await response.json();
      if (response.ok) { room.feedbackKeys = [...feedbackKeys, voteKey].slice(-100); await this.state.storage.put("room", room); }
      return json(payload, response.status);
    } catch { return json({ error: "تعذر حفظ التقييم البشري الآن." }, 502); }
  }

  async getResults(url) {
    const room = await this.loadRoom();
    const playerId = url.searchParams.get("playerId");
    if (!room || !room.players.some(player => player.id === playerId)) return json({ error: "غير مصرح." }, 401);
    if (!room.result) return json({ status: room.status, ready: false }, 202);
    return json({ status: room.status, ready: true, result: room.result });
  }

  async getGallery(url) {
    const room = await this.loadRoom();
    const playerId = url.searchParams.get("playerId");
    if (!room || !room.players.some(player => player.id === playerId)) return json({ error: "غير مصرح." }, 401);
    if (!room.result) return json({ error: "النتائج غير جاهزة." }, 409);
    const drawings = [];
    for (const player of room.players) {
      const image = await this.getLarge("drawing:" + player.id);
      if (image) drawings.push({ playerId: player.id, name: player.name, image: "data:image/png;base64," + image });
    }
    return json({ drawings });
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
      status: room.status, duration: room.duration, startedAt: room.startedAt,
      referenceId: room.referenceId, resultReady: Boolean(room.result)
    }));

    server.addEventListener("message", async event => {
      if (typeof event.data !== "string" || new TextEncoder().encode(event.data).length > MAX_WS_MESSAGE_BYTES) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message || typeof message !== "object" || Array.isArray(message)) return;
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
        current.referenceId = REFERENCE_IDS[crypto.getRandomValues(new Uint32Array(1))[0] % REFERENCE_IDS.length];
        current.finishedIds = [];
        current.result = null;
        current.expiresAt = current.startedAt + current.duration * 1000 + 30 * 60 * 1000;
        await this.state.storage.put("room", current);
        await this.state.storage.setAlarm(current.startedAt + current.duration * 1000);
        this.broadcast({ type: "started", duration: current.duration, startedAt: current.startedAt, referenceId: current.referenceId });
        return;
      }
    });
    const close = () => { if (this.sessions.get(playerId) === server) this.sessions.delete(playerId); };
    server.addEventListener("close", close);
    server.addEventListener("error", close);
    return new Response(null, { status: 101, webSocket: client });
  }

  async finalizeRound(room) {
    if (this.finalizing || !["playing", "judging"].includes(room.status)) return;
    this.finalizing = true;
    room.status = "judging";
    await this.state.storage.put("room", room);
    await this.state.storage.setAlarm(Date.now() + 5 * 60 * 1000);
    const submissions = [];
    for (const player of room.players) {
      const drawing = await this.getLarge("drawing:" + player.id);
      if (drawing) submissions.push({ drawing_id: player.id, drawing_png_base64: drawing });
    }
    let result;
    if (submissions.length < 2) {
      result = { rankings: [], ranking_calibrated: false, error: "لم تصل رسومات كافية للتحكيم (يلزم رسمان على الأقل)." };
    } else {
      try {
        const assetResponse = await this.env.ASSETS.fetch(new Request(`https://assets.internal/references/${room.referenceId}.svg`));
        if (!assetResponse.ok) throw new Error("reference asset unavailable");
        const referenceSvg = await assetResponse.text();
        const names = new Map(room.players.map(player => [player.id, player.name]));

        if (this.env.AI) {
          try {
            result = await rankWithWorkersAI(this.env, referenceSvg, submissions);
          } catch (aiError) {
            if (!this.env.SCORER_URL || !this.env.SCORER_API_KEY) throw aiError;
            result = null;
          }
        }

        if (!result) {
          if (!this.env.SCORER_URL || !this.env.SCORER_API_KEY) {
            throw new Error("No available judging engine");
          }
          const referenceBytes = new TextEncoder().encode(referenceSvg);
          let referenceBinary = "";
          for (let offset = 0; offset < referenceBytes.length; offset += 0x8000) {
            referenceBinary += String.fromCharCode(...referenceBytes.subarray(offset, offset + 0x8000));
          }
          const response = await fetch(scorerUrl(this.env, "/rank"), {
            method: "POST",
            headers: { ...JSON_HEADERS, "X-API-Key": this.env.SCORER_API_KEY },
            body: JSON.stringify({
              reference_id: room.referenceId,
              reference_svg_base64: btoa(referenceBinary),
              submissions
            })
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.detail || "scorer request failed");
          result = {
            rankings: payload.rankings.map(item => ({
              playerId: item.drawing_id,
              name: names.get(item.drawing_id) || "لاعب",
              rank: item.rank,
              score: item.score,
              features: item.features
            })),
            ranking_calibrated: Boolean(payload.ranking_calibrated),
            model: payload.model,
            note: payload.note
          };
        } else {
          if (result.training_vectors?.reference && result.training_vectors?.drawings) {
            await this.state.storage.put("trainingVectors", result.training_vectors);
            const model = this.env.DRAW_ROOMS.get(this.env.DRAW_ROOMS.idFromName("__global_pairwise_model__"));
            const trained = await model.fetch("https://model.internal/model/rank", {
              method: "POST", headers: JSON_HEADERS,
              body: JSON.stringify(result.training_vectors)
            });
            if (trained.ok) {
              const learned = await trained.json();
              result.rankings = learned.rankings;
              result.ranking_calibrated = learned.trained_count > 0;
              result.model = "Yafnan Pairwise Ranker (512-d)";
              result.note = learned.trained_count > 0 ? "ترتيب يستخدم نموذجًا خاصًا يتعلم من تقييمات اللاعبين." : "النموذج الخاص يبدأ بالتشابه البصري ويتعلم من تقييمات اللاعبين.";
            }
            delete result.training_vectors;
          }
          result.rankings = result.rankings.map(item => ({
            ...item,
            playerId: item.drawing_id,
            name: names.get(item.drawing_id) || "لاعب"
          }));
        }
      } catch {
        result = { rankings: [], ranking_calibrated: false, error: "تعذر تشغيل التحكيم الآن. الرسومات محفوظة مؤقتًا حتى انتهاء صلاحية الغرفة." };
      }
    }
    room.status = "finished";
    room.result = result;
    room.finishedAt = Date.now();
    await this.state.storage.put("room", room);
    await this.state.storage.setAlarm(Date.now() + 30 * 60 * 1000);
    this.broadcast({ type: "round-results", result });
    this.finalizing = false;
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;
    if (room.status === "playing" && Date.now() >= room.startedAt + room.duration * 1000) {
      await this.finalizeRound(room);
      return;
    }
    if (room.status === "judging" && !room.result) {
      await this.finalizeRound(room);
      return;
    }
    if (room.expiresAt <= Date.now() || room.status === "finished") {
      for (const socket of this.sessions.values()) { try { socket.close(1000, "Room expired"); } catch {} }
      this.sessions.clear();
      this.room = null;
      await this.state.storage.deleteAll();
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
