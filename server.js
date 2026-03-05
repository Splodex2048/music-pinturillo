const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

const rooms = new Map();
/*
rooms.get(roomCode) => {
  hostId: string,
  players: Map(socketId => {name, score}),
  secret: string,
  bpm: number,
  grid: boolean[][], // [tracks][steps]
  scale: string[],
  melody: number[] // note indices per step (or -1)
}
*/

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function defaultRoomState(hostId) {
  return {
    hostId,
    players: new Map(),
    secret: "",
    bpm: 120,
    // 4 drum tracks, 16 steps
    grid: Array.from({ length: 4 }, () => Array.from({ length: 16 }, () => false)),
    // melody: 16 steps, -1 means silent. Notes from a small scale.
    scale: ["C4", "D4", "E4", "G4", "A4", "C5"],
    melody: Array.from({ length: 16 }, () => -1),
  };
}

function publicRoomSnapshot(roomCode) {
  const room = rooms.get(roomCode);
  return {
    roomCode,
    hostId: room.hostId,
    bpm: room.bpm,
    grid: room.grid,
    scale: room.scale,
    melody: room.melody,
    players: Array.from(room.players.entries()).map(([id, p]) => ({
      id,
      name: p.name,
      score: p.score,
      isHost: id === room.hostId
    })),
  };
}

io.on("connection", (socket) => {
  socket.on("create_room", ({ name }, cb) => {
    let code = makeRoomCode();
    while (rooms.has(code)) code = makeRoomCode();

    const room = defaultRoomState(socket.id);
    room.players.set(socket.id, { name: name?.trim() || "Host", score: 0 });
    rooms.set(code, room);

    socket.join(code);
    cb?.({ ok: true, roomCode: code, snapshot: publicRoomSnapshot(code) });
    io.to(code).emit("room_update", publicRoomSnapshot(code));
  });

  socket.on("join_room", ({ roomCode, name }, cb) => {
    const code = (roomCode || "").toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return cb?.({ ok: false, error: "Esa sala no existe." });

    room.players.set(socket.id, { name: name?.trim() || "Jugador", score: 0 });
    socket.join(code);

    cb?.({ ok: true, roomCode: code, snapshot: publicRoomSnapshot(code) });
    io.to(code).emit("room_update", publicRoomSnapshot(code));
    io.to(code).emit("chat", { system: true, msg: `${name || "Un jugador"} se ha unido.` });
  });

  socket.on("set_secret", ({ roomCode, secret }, cb) => {
    const room = rooms.get(roomCode);
    if (!room) return cb?.({ ok: false });
    if (socket.id !== room.hostId) return cb?.({ ok: false, error: "Solo el host puede." });

    room.secret = (secret || "").trim().toLowerCase();
    cb?.({ ok: true });
    io.to(roomCode).emit("chat", { system: true, msg: "El host ha elegido una canción/palabra secreta. ¡Adivinad!" });
  });

  socket.on("update_bpm", ({ roomCode, bpm }) => {
    const room = rooms.get(roomCode);
    if (!room || socket.id !== room.hostId) return;
    const v = Math.max(60, Math.min(180, Number(bpm) || 120));
    room.bpm = v;
    io.to(roomCode).emit("room_update", publicRoomSnapshot(roomCode));
  });

  socket.on("toggle_step", ({ roomCode, track, step }) => {
    const room = rooms.get(roomCode);
    if (!room || socket.id !== room.hostId) return;
    if (track < 0 || track >= room.grid.length) return;
    if (step < 0 || step >= room.grid[0].length) return;

    room.grid[track][step] = !room.grid[track][step];
    io.to(roomCode).emit("pattern_update", { grid: room.grid, melody: room.melody, bpm: room.bpm });
  });

  socket.on("set_melody_step", ({ roomCode, step, noteIndex }) => {
    const room = rooms.get(roomCode);
    if (!room || socket.id !== room.hostId) return;
    if (step < 0 || step >= room.melody.length) return;

    const ni = Number(noteIndex);
    if (ni === -1 || (ni >= 0 && ni < room.scale.length)) {
      room.melody[step] = ni;
      io.to(roomCode).emit("pattern_update", { grid: room.grid, melody: room.melody, bpm: room.bpm });
    }
  });

  socket.on("chat", ({ roomCode, msg }, cb) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    const text = (msg || "").toString().trim();
    if (!text) return;

    const player = room.players.get(socket.id);
    const name = player?.name || "Jugador";

    // Broadcast chat
    io.to(roomCode).emit("chat", { name, msg: text });

    // Guess check (basic)
    const guess = text.toLowerCase();
    if (room.secret && guess === room.secret && socket.id !== room.hostId) {
      // award points
      const p = room.players.get(socket.id);
      if (p) p.score += 10;
      io.to(roomCode).emit("chat", { system: true, msg: `✅ ${name} ha acertado (+10)! La respuesta era: "${room.secret}".` });
      room.secret = ""; // reset
      io.to(roomCode).emit("room_update", publicRoomSnapshot(roomCode));
    }
    cb?.({ ok: true });
  });

  socket.on("disconnect", () => {
    // Remove socket from any room it belonged to
    for (const [code, room] of rooms.entries()) {
      if (!room.players.has(socket.id)) continue;

      const leavingName = room.players.get(socket.id)?.name || "Un jugador";
      room.players.delete(socket.id);

      // if host left, pick a new host
      if (room.hostId === socket.id) {
        const next = room.players.keys().next();
        if (!next.done) {
          room.hostId = next.value;
          io.to(code).emit("chat", { system: true, msg: `👑 Nuevo host: ${room.players.get(room.hostId)?.name || "Jugador"}` });
        }
      }

      // delete room if empty
      if (room.players.size === 0) {
        rooms.delete(code);
      } else {
        io.to(code).emit("chat", { system: true, msg: `${leavingName} se ha ido.` });
        io.to(code).emit("room_update", publicRoomSnapshot(code));
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`));