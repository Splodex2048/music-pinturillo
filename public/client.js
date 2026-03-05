const socket = io();

let state = {
  roomCode: null,
  snapshot: null,
  isHost: false,
  audioReady: false,
  isPlaying: false,
};

// ---- UI refs
const $ = (id) => document.getElementById(id);
const elStatus = $("status");
const elName = $("name");
const elRoomCode = $("roomCode");
const elRoomInfo = $("roomInfo");
const btnCreate = $("btnCreate");
const btnJoin = $("btnJoin");

const btnAudio = $("btnAudio");
const btnPlay = $("btnPlay");
const btnStop = $("btnStop");
const elBpm = $("bpm");
const hostTag = $("hostTag");

const elSecret = $("secret");
const btnSetSecret = $("btnSetSecret");

const elGrid = $("grid");
const elMelody = $("melody");

const elPlayers = $("players");
const elChatLog = $("chatLog");
const elChatInput = $("chatInput");
const btnSend = $("btnSend");

// ---- Tone.js instruments (client-side audio)
let drumSynths, melodySynth;
let stepIndex = 0;

function makeInstruments() {
  // Light/simple: use MembraneSynth/NoiseSynth combos
  drumSynths = [
    new Tone.MembraneSynth().toDestination(), // Kick
    new Tone.NoiseSynth({ envelope: { attack: 0.001, decay: 0.12, sustain: 0 } }).toDestination(), // Snare-ish
    new Tone.MetalSynth({ frequency: 200, envelope: { attack: 0.001, decay: 0.1, release: 0.01 }, harmonicity: 5.1, modulationIndex: 32, resonance: 4000, octaves: 1.2 }).toDestination(), // Hat-ish
    new Tone.Synth({ oscillator: { type: "square" }, envelope: { attack: 0.001, decay: 0.08, sustain: 0 } }).toDestination() // Blip
  ];
  melodySynth = new Tone.Synth({ oscillator: { type: "triangle" } }).toDestination();
}

function setTransport(bpm) {
  Tone.Transport.bpm.value = bpm;
  Tone.Transport.timeSignature = [4, 4];
}

function startLoop() {
  if (state.isPlaying) return;
  state.isPlaying = true;
  stepIndex = 0;

  Tone.Transport.cancel();

  // 16 steps per bar (semiquavers)
  const loop = new Tone.Loop((time) => {
    const snap = state.snapshot;
    if (!snap) return;

    const s = stepIndex % 16;

    // drums
    for (let t = 0; t < snap.grid.length; t++) {
      if (snap.grid[t][s]) {
        if (t === 0) drumSynths[0].triggerAttackRelease("C2", "8n", time);
        else if (t === 1) drumSynths[1].triggerAttackRelease("16n", time);
        else if (t === 2) drumSynths[2].triggerAttackRelease("16n", time);
        else drumSynths[3].triggerAttackRelease("C4", "16n", time);
      }
    }

    // melody
    const mi = snap.melody[s];
    if (mi !== -1) {
      const note = snap.scale[mi];
      melodySynth.triggerAttackRelease(note, "16n", time);
    }

    highlightStep(s);
    stepIndex++;
  }, "16n");

  loop.start(0);
  Tone.Transport.start();
  btnPlay.disabled = true;
  btnStop.disabled = false;
}

function stopLoop() {
  state.isPlaying = false;
  Tone.Transport.stop();
  Tone.Transport.cancel();
  btnPlay.disabled = false;
  btnStop.disabled = true;
  highlightStep(-1);
}

function highlightStep(s) {
  // Visual highlight: add outline by toggling a class on steps
  document.querySelectorAll(".step, .mstep").forEach((n) => n.classList.remove("current"));
  if (s < 0) return;
  document.querySelectorAll(`[data-step="${s}"]`).forEach((n) => n.classList.add("current"));
}

// ---- Rendering
function renderRoom(snapshot) {
  state.snapshot = snapshot;
  state.isHost = snapshot.hostId === socket.id;

  elRoomInfo.textContent = snapshot.roomCode
    ? `Sala: ${snapshot.roomCode}`
    : "";

  hostTag.textContent = state.isHost ? "👑 Eres host" : "Jugador";
  btnSetSecret.disabled = !state.isHost;
  elSecret.disabled = !state.isHost;
  elBpm.disabled = !state.isHost;

  elBpm.value = snapshot.bpm;

  renderPlayers(snapshot.players);
  renderGrid(snapshot);
  renderMelody(snapshot);

  // enable play/stop only after audio
  btnPlay.disabled = !state.audioReady || state.isPlaying;
  btnStop.disabled = !state.audioReady || !state.isPlaying;
}

function renderPlayers(players) {
  const sorted = [...players].sort((a, b) => b.score - a.score);
  elPlayers.innerHTML = sorted.map(p => {
    const crown = p.isHost ? "👑" : "";
    return `${crown}${escapeHtml(p.name)}: ${p.score}`;
  }).join(" · ");
}

function renderGrid(snapshot) {
  const labels = ["Kick", "Snare", "Hat", "Blip"];
  elGrid.innerHTML = "";

  snapshot.grid.forEach((row, t) => {
    const track = document.createElement("div");
    track.className = "track";

    const label = document.createElement("div");
    label.className = "trackLabel";
    label.textContent = labels[t] || `Track ${t+1}`;

    const steps = document.createElement("div");
    steps.className = "stepRow";

    row.forEach((on, s) => {
      const cell = document.createElement("button");
      cell.className = "step" + (on ? " on" : "");
      cell.dataset.track = String(t);
      cell.dataset.step = String(s);
      cell.title = state.isHost ? "Click para activar/desactivar" : "Solo el host edita";
      cell.onclick = () => {
        if (!state.isHost) return;
        socket.emit("toggle_step", { roomCode: snapshot.roomCode, track: t, step: s });
      };
      steps.appendChild(cell);
    });

    track.appendChild(label);
    track.appendChild(steps);
    elGrid.appendChild(track);
  });
}

function renderMelody(snapshot) {
  elMelody.innerHTML = "";
  const row = document.createElement("div");
  row.className = "stepRow";

  for (let s = 0; s < snapshot.melody.length; s++) {
    const mi = snapshot.melody[s];
    const btn = document.createElement("button");
    btn.className = "mstep" + (mi === -1 ? " silent" : " on");
    btn.dataset.step = String(s);
    btn.title = state.isHost ? "Click para rotar nota. Shift+click = silencio" : "Solo el host edita";

    btn.textContent = mi === -1 ? "—" : snapshot.scale[mi].replace("4","").replace("5","");

    btn.onclick = (e) => {
      if (!state.isHost) return;

      if (e.shiftKey) {
        socket.emit("set_melody_step", { roomCode: snapshot.roomCode, step: s, noteIndex: -1 });
        return;
      }
      const next = mi === -1 ? 0 : (mi + 1) % snapshot.scale.length;
      socket.emit("set_melody_step", { roomCode: snapshot.roomCode, step: s, noteIndex: next });
    };

    row.appendChild(btn);
  }

  elMelody.appendChild(row);
}

// ---- Chat
function addChatLine({ system, name, msg }) {
  const p = document.createElement("p");
  p.className = "msg" + (system ? " system" : "");
  if (system) {
    p.textContent = msg;
  } else {
    p.innerHTML = `<span class="who">${escapeHtml(name)}:</span> ${escapeHtml(msg)}`;
  }
  elChatLog.appendChild(p);
  elChatLog.scrollTop = elChatLog.scrollHeight;
}

function escapeHtml(s) {
  return (s ?? "").toString()
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// ---- Socket events
socket.on("connect", () => {
  elStatus.textContent = `Conectado (${socket.id.slice(0, 6)})`;
});

socket.on("disconnect", () => {
  elStatus.textContent = "Desconectado";
});

socket.on("room_update", (snapshot) => renderRoom(snapshot));

socket.on("pattern_update", ({ grid, melody, bpm }) => {
  if (!state.snapshot) return;
  state.snapshot.grid = grid;
  state.snapshot.melody = melody;
  state.snapshot.bpm = bpm;
  setTransport(bpm);
  renderGrid(state.snapshot);
  renderMelody(state.snapshot);
});

socket.on("chat", (line) => addChatLine(line));

// ---- UI handlers
btnCreate.onclick = () => {
  const name = elName.value.trim() || "Host";
  socket.emit("create_room", { name }, (res) => {
    if (!res?.ok) return;
    renderRoom(res.snapshot);
    addChatLine({ system: true, msg: `Sala creada: ${res.roomCode}` });
  });
};

btnJoin.onclick = () => {
  const name = elName.value.trim() || "Jugador";
  const roomCode = elRoomCode.value.trim().toUpperCase();
  socket.emit("join_room", { roomCode, name }, (res) => {
    if (!res?.ok) {
      addChatLine({ system: true, msg: `❌ ${res?.error || "No se pudo unir"}` });
      return;
    }
    renderRoom(res.snapshot);
    addChatLine({ system: true, msg: `Te has unido a ${res.roomCode}` });
  });
};

btnAudio.onclick = async () => {
  try {
    await Tone.start();
    if (!drumSynths || !melodySynth) makeInstruments();
    state.audioReady = true;
    btnAudio.textContent = "✅ Audio listo";
    btnPlay.disabled = !state.snapshot || state.isPlaying;
    btnStop.disabled = !state.snapshot || !state.isPlaying;
  } catch (e) {
    addChatLine({ system: true, msg: "No se pudo iniciar el audio (interacción requerida por el navegador)." });
  }
};

btnPlay.onclick = () => {
  if (!state.snapshot) return;
  setTransport(state.snapshot.bpm);
  startLoop();
};

btnStop.onclick = () => stopLoop();

elBpm.onchange = () => {
  if (!state.snapshot || !state.isHost) return;
  socket.emit("update_bpm", { roomCode: state.snapshot.roomCode, bpm: elBpm.value });
};

btnSetSecret.onclick = () => {
  if (!state.snapshot || !state.isHost) return;
  socket.emit("set_secret", { roomCode: state.snapshot.roomCode, secret: elSecret.value }, (res) => {
    if (!res?.ok) addChatLine({ system: true, msg: `❌ ${res?.error || "No se pudo guardar"}` });
    else addChatLine({ system: true, msg: "✅ Secreto guardado." });
  });
};

function sendChat() {
  if (!state.snapshot) return;
  const msg = elChatInput.value.trim();
  if (!msg) return;
  socket.emit("chat", { roomCode: state.snapshot.roomCode, msg });
  elChatInput.value = "";
}
btnSend.onclick = sendChat;
elChatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendChat();
});

// Styling for current step
const style = document.createElement("style");
style.textContent = `.current{ outline: 2px solid #ffd36a !important; }`;
document.head.appendChild(style);
