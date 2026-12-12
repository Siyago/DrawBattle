const $ = (id) => document.getElementById(id);
const lobby = $("lobby"), game = $("game"), notice = $("notice"), gameNotice = $("gameNotice");
let roomCode = null, playerId = null, hostId = null, socket = null;
let timerInterval = null, drawing = false, lastPoint = null;
let started = false, finished = false, roomStatus = "waiting", submitting = false;
let currentReferenceId = null, currentResult = null;
let undoStack = [];
let activeTool = "brush";
let desiredDuration = 90;
function formatClock(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function playerName() { return $("playerName").value.trim(); }
function showNotice(message, target = notice) { target.textContent = message || ""; }
async function api(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || data.detail || "تعذر تنفيذ الطلب.");
  return data;
}
function enterRoom(data) {
  roomCode = data.code; playerId = data.player?.id || null; hostId = data.hostId || null; roomStatus = data.status || "waiting";
  $("roomCodeLabel").textContent = roomCode;
  lobby.classList.add("hidden"); game.classList.remove("hidden");
  $("results").classList.add("hidden");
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
  $("startRound").disabled = playerId !== hostId || roomStatus !== "waiting" || players.length < 2;
  $("roundDuration").disabled = playerId !== hostId || roomStatus !== "waiting";
  if (playerId === hostId && roomStatus === "waiting") {
    showNotice(players.length < 2 ? "بانتظار لاعب واحد لبدء الجولة." : "اكتمل الحد الأدنى. تقدر تبدأ الجولة.", gameNotice);
  }
}
function connectSocket() {
  if (!playerId) { showNotice("تعذر تحديد هوية اللاعب. أعد دخول الغرفة.", gameNotice); return; }
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(`${scheme}//${location.host}/api/rooms/${roomCode}/ws?playerId=${encodeURIComponent(playerId)}`);
  socket.addEventListener("message", async event => {
    const message = JSON.parse(event.data);
    if (message.type === "connected") {
      playerId = message.playerId; hostId = message.hostId; roomStatus = message.status || "waiting"; currentReferenceId = message.referenceId || currentReferenceId;
      const serverDuration = Number(message.duration || 90);
      if (playerId === hostId && roomStatus === "waiting" && desiredDuration !== serverDuration) {
        $("roundDuration").value = String(desiredDuration);
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "set-duration", duration: desiredDuration }));
      } else {
        desiredDuration = serverDuration;
        $("roundDuration").value = String(serverDuration);
      }
      $("roundDuration").disabled = playerId !== hostId || roomStatus !== "waiting";
      $("timer").textContent = formatClock(message.duration || 90);
      renderPlayers(message.players || []);
      $("startRound").classList.toggle("hidden", playerId !== hostId);
      if (message.status === "playing" && message.startedAt) beginTimer(message.duration, message.startedAt, message.referenceId);
      if (message.resultReady) loadResults();
    }
    if (message.type === "players") renderPlayers(message.players);
    if (message.type === "duration") {
      desiredDuration = Number(message.duration);
      $("roundDuration").value = String(message.duration);
      $("timer").textContent = formatClock(message.duration);
      showNotice("تم تحديث مدة الجولة إلى " + formatClock(message.duration) + ".", gameNotice);
    }
    if (message.type === "started") beginTimer(message.duration, message.startedAt, message.referenceId);
    if (message.type === "player-finished") showNotice(`وصلت رسومات ${message.finishedCount} من ${message.totalPlayers}.`, gameNotice);
    if (message.type === "round-results") showResults(message.result);
    if (message.type === "error") showNotice(message.message, gameNotice);
  });
  socket.addEventListener("open", () => showNotice("اتصلت بالغرفة. شارك الرمز مع أصحابك.", gameNotice));
  socket.addEventListener("close", () => {
    if (roomStatus !== "finished") showNotice("انقطع الاتصال بالغرفة. حدّث الصفحة لإعادة المحاولة.", gameNotice);
  });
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
$("finishRound").addEventListener("click", submitDrawing);
$("roundDuration").addEventListener("change", () => {
  const duration = Number($("roundDuration").value);
  desiredDuration = duration;
  if (playerId !== hostId || roomStatus !== "waiting" || ![90, 120, 180].includes(duration)) return;
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "set-duration", duration }));
  }
});

function drawContained(context, image, width, height) {
  context.fillStyle = "#ffffff"; context.fillRect(0, 0, width, height);
  const sourceWidth = image.naturalWidth || image.width, sourceHeight = image.naturalHeight || image.height;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const w = sourceWidth * scale, h = sourceHeight * scale;
  context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
}
async function setReferenceImage(referenceId) {
  if (!/^[a-z0-9]+$/.test(referenceId || "")) return;
  currentReferenceId = referenceId;
  const image = new Image();
  image.src = `/references/${referenceId}.svg`;
  image.alt = "الصورة المرجعية";
  image.className = "reference-image";
  image.loading = "eager";
  await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; });
  $("referencePlaceholder").replaceChildren(image);
}
async function beginTimer(duration, startedAt, referenceId) {
  if (started) return;
  roomStatus = "playing"; started = true;
  $("roundDuration").disabled = true;
  $("startRound").disabled = true; $("finishRound").disabled = false;
  try { await setReferenceImage(referenceId); }
  catch { showNotice("تعذر تحميل الصورة المرجعية. أعد تحميل الصفحة.", gameNotice); }
  const endsAt = startedAt + duration * 1000;
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    $("timer").textContent = `${String(Math.floor(remaining / 60)).padStart(2,"0")}:${String(remaining % 60).padStart(2,"0")}`;
    if (!remaining) {
      clearInterval(timerInterval);
      if (!finished) {
        showNotice("انتهى الوقت، جاري إرسال الرسم تلقائيًا…", gameNotice);
        submitDrawing();
      }
    }
  };
  tick(); timerInterval = setInterval(tick, 250);
}
async function submitDrawing() {
  if (!started || finished || submitting) return;
  submitting = true; finished = true;
  $("finishRound").disabled = true;
  showNotice("جاري إرسال رسمك للتحكيم…", gameNotice);
  try {
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = 512; exportCanvas.height = 512;
    drawContained(exportCanvas.getContext("2d"), canvas, 512, 512);
    const drawingPngDataUrl = exportCanvas.toDataURL("image/png");
    const result = await api(`/api/rooms/${roomCode}/submit`, {
      playerId, drawingPngBase64: drawingPngDataUrl
    });
    showNotice(`وصل رسمك (${result.received}/${result.total}). ننتظر بقية الرسومات ثم يبدأ التحكيم.`, gameNotice);
    roomStatus = "submitted";
  } catch (error) {
    finished = false; submitting = false; $("finishRound").disabled = false;
    showNotice(error.message, gameNotice);
  }
}
async function loadResults() {
  try {
    const response = await fetch(`/api/rooms/${roomCode}/results?playerId=${encodeURIComponent(playerId)}`);
    const data = await response.json();
    if (data.ready) await showResults(data.result);
  } catch { showNotice("تعذر تحميل النتائج الآن.", gameNotice); }
}
async function showResults(result) {
  if (!result || currentResult) return;
  currentResult = result; roomStatus = "finished"; finished = true;
  clearInterval(timerInterval); $("finishRound").disabled = true; $("startRound").disabled = true;
  $("results").classList.remove("hidden");
  $("resultList").replaceChildren();
  if (result.error) {
    const error = document.createElement("p"); error.className = "notice"; error.textContent = result.error;
    $("resultList").append(error);
  }
  const rankings = result.rankings || [];
  if (rankings.length) {
    const note = document.createElement("p");
    note.className = "judge-note";
    note.textContent = result.note || (result.ranking_calibrated ? "الترتيب يستخدم نموذجًا تمت معايرته بتفضيلات بشرية." : "النسبة مؤشر تشابه آلي مع الصورة الأصلية، وليست نسبة إتقان معايرة.");
    $("resultList").append(note);
    let gallery = [];
    try {
      const response = await fetch(`/api/rooms/${roomCode}/gallery?playerId=${encodeURIComponent(playerId)}`);
      const data = await response.json(); gallery = data.drawings || [];
    } catch {}
    const images = new Map(gallery.map(item => [item.playerId, item.image]));
    for (const item of rankings) {
      const card = document.createElement("article"); card.className = "result-card";
      const image = document.createElement("img"); image.alt = "رسمة " + item.name; image.src = images.get(item.playerId) || "";
      const info = document.createElement("div"); info.className = "result-info";
      const place = document.createElement("strong"); place.textContent = item.rank === 1 ? "🏆 المركز الأول" : `المركز ${item.rank}`;
      const name = document.createElement("span"); name.textContent = item.name;
      const score = document.createElement("small"); score.textContent = `التشابه مع الصورة الأصلية: ${item.score}%`;
      info.append(place, name, score); card.append(image, info); $("resultList").append(card);
    }
    renderHumanComparisons(rankings);
  }
  showNotice(result.error ? "انتهت الجولة لكن التحكيم تعذر." : "اكتمل التحكيم! شوفوا النتائج تحت.", gameNotice);
}
function renderHumanComparisons(rankings) {
  const section = $("humanFeedback"); section.classList.remove("hidden");
  const title = document.createElement("h3"); title.textContent = "ساعدنا نحسّن التحكيم";
  const hint = document.createElement("p"); hint.textContent = "اختر الرسمة الأقرب للصورة المرجعية في كل مقارنة. تقييمك يُستخدم لتدريب نموذج الترتيب لاحقًا.";
  section.replaceChildren(title, hint);
  const pairs = [];
  for (let i = 0; i < rankings.length; i++) for (let j = i + 1; j < rankings.length; j++) pairs.push([rankings[i], rankings[j]]);
  for (const [a, b] of pairs) {
    const row = document.createElement("div"); row.className = "vote-pair";
    const prompt = document.createElement("p"); prompt.textContent = `أي الرسومتين أقرب للمرجع؟ ${a.name} أم ${b.name}؟`;
    const actions = document.createElement("div"); actions.className = "vote-actions";
    for (const [winner, loser] of [[a,b],[b,a]]) {
      const button = document.createElement("button"); button.className = "secondary small";
      button.textContent = winner.name;
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await api(`/api/rooms/${roomCode}/feedback`, { playerId, winner_id: winner.playerId, loser_id: loser.playerId });
          button.textContent = "تم تسجيل اختيارك ✓";
          for (const other of actions.querySelectorAll("button")) other.disabled = true;
        } catch (error) { button.disabled = false; showNotice(error.message, gameNotice); }
      });
      actions.append(button);
    }
    row.append(prompt, actions); section.append(row);
  }
}
const canvas = $("drawingBoard"), ctx = canvas.getContext("2d");
function resizeCanvas() {
  const rect = canvas.getBoundingClientRect(), old = document.createElement("canvas");
  old.width = canvas.width; old.height = canvas.height; old.getContext("2d").drawImage(canvas, 0, 0);
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * ratio)); canvas.height = Math.max(1, Math.floor(rect.height * ratio));
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.lineCap = "round"; ctx.lineJoin = "round";
  undoStack = [];
  $("undoStroke").disabled = true;
  if (old.width && old.height) ctx.drawImage(old, 0, 0, old.width, old.height, 0, 0, rect.width, rect.height);
}
new ResizeObserver(resizeCanvas).observe(canvas);
function pointFrom(event) { const rect = canvas.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
function paintLine(a, b, color, width) {
  ctx.globalCompositeOperation = activeTool === "eraser" ? "destination-out" : "source-over";
  ctx.strokeStyle = color;
  ctx.lineWidth = activeTool === "eraser" ? Math.max(width, 18) : width;
  ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  ctx.globalCompositeOperation = "source-over";
}
canvas.addEventListener("pointerdown", event => {
  if (!started || finished) return;
  drawing = true;
  if (undoStack.length >= 100) undoStack.shift();
  undoStack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
  $("undoStroke").disabled = false;
  lastPoint = pointFrom(event); canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (!drawing || !lastPoint || finished) return;
  const next = pointFrom(event); paintLine(lastPoint, next, $("brushColor").value, Number($("brushSize").value)); lastPoint = next;
});
function stopDrawing() { drawing = false; lastPoint = null; }
canvas.addEventListener("pointerup", stopDrawing); canvas.addEventListener("pointercancel", stopDrawing);
$("eraserTool").addEventListener("click", () => {
  activeTool = activeTool === "eraser" ? "brush" : "eraser";
  $("eraserTool").classList.toggle("tool-active", activeTool === "eraser");
  $("eraserTool").setAttribute("aria-pressed", String(activeTool === "eraser"));
  $("eraserTool").textContent = activeTool === "eraser" ? "ممحاة مفعّلة" : "ممحاة";
});
$("undoStroke").addEventListener("click", () => {
  if (!started || finished || !undoStack.length) return;
  const previous = undoStack.pop();
  ctx.putImageData(previous, 0, 0);
  $("undoStroke").disabled = undoStack.length === 0;
});
$("clearBoard").addEventListener("click", () => {
  if (!started || finished) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  undoStack = [];
  $("undoStroke").disabled = true;
});
