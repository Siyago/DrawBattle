const $ = (id) => document.getElementById(id);
const lobby = $("lobby"), game = $("game"), notice = $("notice"), gameNotice = $("gameNotice");
let roomCode = null, playerId = null, hostId = null, socket = null;
let timerInterval = null, drawing = false, lastPoint = null;
let started = false, finished = false, roomStatus = "waiting";

function playerName() { return $("playerName").value.trim(); }
function showNotice(message, target = notice) { target.textContent = message || ""; }
async function api(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "تعذر تنفيذ الطلب.");
  return data;
}
function enterRoom(data) {
  roomCode = data.code; playerId = data.player?.id || null; hostId = data.hostId || null; roomStatus = data.status || "waiting";
  $("roomCodeLabel").textContent = roomCode;
  lobby.classList.add("hidden"); game.classList.remove("hidden");
  renderPlayers(data.players || []);
  $("startRound").classList.toggle("hidden", playerId !== hostId);
  connectSocket();
}
function renderPlayers(players) {
  $("players").replaceChildren(...players.map(player => {
    const chip = document.createElement("span");
    chip.className = "player-chip";
    chip.textContent = player.name + (player.id === hostId ? " · المضيف" : "");
    return chip;
  }));
  $("startRound").disabled = playerId !== hostId || roomStatus !== "waiting" || players.length < 3;
  if (playerId === hostId && roomStatus === "waiting") {
    showNotice(players.length < 3 ? "بانتظار " + (3 - players.length) + " لاعب/لاعبين لبدء الجولة." : "اكتمل الحد الأدنى. تقدر تبدأ الجولة.", gameNotice);
  }
}
function connectSocket() {
  if (!playerId) { showNotice("تعذر تحديد هوية اللاعب. أعد دخول الغرفة.", gameNotice); return; }
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/rooms/${roomCode}/ws?playerId=${encodeURIComponent(playerId)}`);
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.type === "connected") {
      playerId = message.playerId; hostId = message.hostId; roomStatus = message.status || "waiting";
      renderPlayers(message.players || []);
      $("startRound").classList.toggle("hidden", playerId !== hostId);
      if (message.status === "playing" && message.startedAt) beginTimer(message.duration, message.startedAt, message.referenceId);
      if (message.status === "finished") finishUi();
    }
    if (message.type === "players") renderPlayers(message.players);
    if (message.type === "started") beginTimer(message.duration, message.startedAt, message.referenceId);
    if (message.type === "player-finished") showNotice(`أنهى لاعب رسمه (${message.finishedCount}).`, gameNotice);
    if (message.type === "round-finished") finishUi();
    if (message.type === "error") showNotice(message.message, gameNotice);
  });
  socket.addEventListener("open", () => showNotice("اتصلت بالغرفة. شارك الرمز مع أصحابك.", gameNotice));
  socket.addEventListener("close", () => showNotice("انقطع الاتصال بالغرفة. حدّث الصفحة لإعادة المحاولة.", gameNotice));
}
$("createRoom").addEventListener("click", async () => {
  try { if (!playerName()) throw new Error("اكتب اسمك أولاً."); enterRoom(await api("/api/rooms", { name: playerName() })); }
  catch (error) { showNotice(error.message); }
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
  if (playerId === hostId && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "start" }));
});
$("finishRound").addEventListener("click", () => {
  
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "finish" }));
  $("finishRound").disabled = true; finished = true;
  showNotice("تم تسجيل انتهاء رسمك. ننتظر بقية اللاعبين أو انتهاء الوقت.", gameNotice);
});
function setReferenceImage(referenceId) {
  if (!/^[a-z]+$/.test(referenceId || "")) return;
  const image = document.createElement("img");
  image.src = `/references/${referenceId}.svg`;
  image.alt = "الصورة المرجعية";
  image.className = "reference-image";
  image.loading = "eager";
  $("referencePlaceholder").replaceChildren(image);
}
function beginTimer(duration, startedAt, referenceId) {
  if (started) return;
  roomStatus = "playing"; started = true;
  setReferenceImage(referenceId); $("startRound").disabled = true; $("finishRound").disabled = false;
  const endsAt = startedAt + duration * 1000;
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    $("timer").textContent = `${String(Math.floor(remaining / 60)).padStart(2,"0")}:${String(remaining % 60).padStart(2,"0")}`;
    if (!remaining) {
      clearInterval(timerInterval); 
      $("finishRound").disabled = true; finished = true;
      showNotice("انتهى الوقت. ننتظر إكمال الجولة…", gameNotice);
    }
  };
  tick(); timerInterval = setInterval(tick, 250);
}
function finishUi() {
  roomStatus = "finished"; finished = true; clearInterval(timerInterval); 
  $("finishRound").disabled = true; $("startRound").disabled = true; $("timer").textContent = "00:00";
  showNotice("انتهت الجولة. حفظ الرسومات والتحكيم بيكونان في المرحلة التالية.", gameNotice);
}
const canvas = $("drawingBoard"), ctx = canvas.getContext("2d");
function resizeCanvas() {
  const rect = canvas.getBoundingClientRect(), old = document.createElement("canvas");
  old.width = canvas.width; old.height = canvas.height; old.getContext("2d").drawImage(canvas, 0, 0);
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * ratio)); canvas.height = Math.max(1, Math.floor(rect.height * ratio));
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.lineCap = "round"; ctx.lineJoin = "round";
  if (old.width && old.height) ctx.drawImage(old, 0, 0, old.width, old.height, 0, 0, rect.width, rect.height);
}
new ResizeObserver(resizeCanvas).observe(canvas);
function pointFrom(event) { const rect = canvas.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
function paintLine(a, b, color, width) {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
}
canvas.addEventListener("pointerdown", event => {
  if (!started || finished) return;
  drawing = true; lastPoint = pointFrom(event); canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (!drawing || !lastPoint || finished) return;
  const next = pointFrom(event);
  paintLine(lastPoint, next, $("brushColor").value, Number($("brushSize").value));
  lastPoint = next; 
});
function stopDrawing() { drawing = false; lastPoint = null; }
canvas.addEventListener("pointerup", stopDrawing); canvas.addEventListener("pointercancel", stopDrawing);
$("clearBoard").addEventListener("click", () => { if (started && !finished) ctx.clearRect(0, 0, canvas.width, canvas.height); });
