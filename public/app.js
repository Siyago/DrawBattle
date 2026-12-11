const $ = (id) => document.getElementById(id);
const lobby = $("lobby");
const game = $("game");
const notice = $("notice");
const gameNotice = $("gameNotice");
let roomCode = null;
let playerId = null;
let socket = null;
let timerInterval = null;
let drawing = false;
let lastPoint = null;
let started = false;

function playerName() { return $("playerName").value.trim(); }
function showNotice(message, target = notice) { target.textContent = message || ""; }

async function api(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "تعذر تنفيذ الطلب.");
  return data;
}

function enterRoom(data) {
  roomCode = data.code;
  if (data.player?.id) playerId = data.player.id;
  $("roomCodeLabel").textContent = roomCode;
  lobby.classList.add("hidden");
  game.classList.remove("hidden");
  renderPlayers(data.players || []);
  connectSocket();
}

function renderPlayers(players) {
  $("players").replaceChildren(...players.map(player => {
    const chip = document.createElement("span");
    chip.className = "player-chip";
    chip.textContent = player.name;
    return chip;
  }));
}

function connectSocket() {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/rooms/${roomCode}/ws`);
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.type === "connected") playerId ||= message.playerId;
    if (message.type === "players") renderPlayers(message.players);
    if (message.type === "started") beginTimer(message.duration, message.startedAt);
    if (message.type === "stroke" && message.playerId !== playerId) drawRemote(message);
    if (message.type === "player-finished") showNotice("أحد اللاعبين أنهى رسمه.", gameNotice);
  });
  socket.addEventListener("open", () => showNotice("اتصلت بالغرفة. شارك الرمز مع أصحابك.", gameNotice));
  socket.addEventListener("close", () => showNotice("انقطع الاتصال بالغرفة. حدّث الصفحة لإعادة المحاولة.", gameNotice));
}

$("createRoom").addEventListener("click", async () => {
  try {
    if (!playerName()) throw new Error("اكتب اسمك أولاً.");
    enterRoom(await api("/api/rooms", { name: playerName() }));
  } catch (error) { showNotice(error.message); }
});

$("joinRoom").addEventListener("click", async () => {
  try {
    if (!playerName()) throw new Error("اكتب اسمك أولاً.");
    const code = $("roomCode").value.trim();
    if (!/^\d{4}$/.test(code)) throw new Error("رمز الغرفة لازم يكون 4 أرقام.");
    enterRoom(await api(`/api/rooms/${code}/join`, { name: playerName() }));
  } catch (error) { showNotice(error.message); }
});

$("startRound").addEventListener("click", () => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "start" }));
});
$("finishRound").addEventListener("click", () => {
  socket?.send(JSON.stringify({ type: "finish" }));
  $("finishRound").disabled = true;
  showNotice("تم تسجيل انتهاء رسمك. التحكيم بيُضاف في المرحلة التالية.", gameNotice);
});

function beginTimer(duration, startedAt) {
  if (started) return;
  started = true;
  $("startRound").disabled = true;
  $("finishRound").disabled = false;
  $("referencePlaceholder").textContent = "الصورة المرجعية التجريبية — سيتم ربط مكتبة الصور لاحقًا";
  const endsAt = startedAt + duration * 1000;
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    $("timer").textContent = `${String(Math.floor(remaining / 60)).padStart(2,"0")}:${String(remaining % 60).padStart(2,"0")}`;
    if (!remaining) {
      clearInterval(timerInterval);
      $("finishRound").disabled = true;
      showNotice("انتهى الوقت! مرحلة حفظ الرسومات والتحكيم قيد الإضافة.", gameNotice);
    }
  };
  tick();
  timerInterval = setInterval(tick, 250);
}

const canvas = $("drawingBoard");
const ctx = canvas.getContext("2d");
function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const old = document.createElement("canvas");
  old.width = canvas.width; old.height = canvas.height;
  old.getContext("2d").drawImage(canvas, 0, 0);
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * ratio));
  canvas.height = Math.max(1, Math.floor(rect.height * ratio));
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (old.width && old.height) ctx.drawImage(old, 0, 0, old.width, old.height, 0, 0, rect.width, rect.height);
}
new ResizeObserver(resizeCanvas).observe(canvas);
function pointFrom(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function paintLine(a, b, color, width) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
}
canvas.addEventListener("pointerdown", event => {
  if (!started) return;
  drawing = true; lastPoint = pointFrom(event); canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (!drawing || !lastPoint) return;
  const next = pointFrom(event);
  const color = $("brushColor").value;
  const width = Number($("brushSize").value);
  paintLine(lastPoint, next, color, width);
  socket?.send(JSON.stringify({ type: "stroke", points: [lastPoint, next], color, width }));
  lastPoint = next;
});
function stopDrawing() { drawing = false; lastPoint = null; }
canvas.addEventListener("pointerup", stopDrawing);
canvas.addEventListener("pointercancel", stopDrawing);
function drawRemote(message) {
  if (!message.points || message.points.length < 2) return;
  paintLine(message.points[0], message.points[1], message.color || "#222", message.width || 5);
}
$("clearBoard").addEventListener("click", () => ctx.clearRect(0, 0, canvas.width, canvas.height));
