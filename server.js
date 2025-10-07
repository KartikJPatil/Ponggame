const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
const server = http.createServer(app);

// ✅ CORS Configuration - Add your exact URLs here
const allowedOrigins = [
  "https://pong-game-khaki-iota.vercel.app",  // ✅ Your Vercel frontend
  "http://localhost:5173",
  "http://localhost:3000"
];

// ✅ Add Express CORS middleware FIRST
app.use(cors({
  origin: allowedOrigins,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true
}));

app.use(express.json());

// Removed app.options('*', ...) because it causes path-to-regexp errors.
// The above app.use(cors(...)) already handles OPTIONS preflight requests.

// ✅ Socket.IO Server with CORS
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true
  },
  transports: ['polling', 'websocket'],
  allowUpgrades: true,
  pingTimeout: 60000,
  pingInterval: 25000
});

// ✅ Health check endpoints
app.get('/', (req, res) => {
  res.json({ 
    message: 'Pong Socket.IO server is running!', 
    time: new Date().toISOString(),
    allowedOrigins: allowedOrigins,
    activeRooms: Object.keys(games).length
  });
});

app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    activeRooms: Object.keys(games).length,
    timestamp: new Date().toISOString(),
    cors: 'enabled'
  });
});

app.get('/socket.io/test', (req, res) => {
  res.json({ 
    status: 'Socket.IO server ready',
    transports: ['polling', 'websocket'],
    cors: allowedOrigins
  });
});

// Enhanced game state management
const games = {};

io.on("connection", (socket) => {
  console.log(`[CONNECT] Socket ${socket.id} connected from ${socket.handshake.address}`);

  // Join room
  socket.on("join", ({ room }) => {
    console.log(`[JOIN REQUEST] Socket ${socket.id} requesting to join room ${room}`);
    
    if (!games[room]) {
      games[room] = { 
        players: [], 
        sides: {}, 
        host: null,
        gamePhase: "waiting",
        guestReady: false,
        createdAt: new Date()
      };
      console.log(`[ROOM CREATED] Room ${room} created`);
    }
    
    if (games[room].players.length < 2) {
      games[room].players.push(socket.id);
      socket.join(room);

      let side = games[room].players.length === 1 ? "host" : "guest";
      games[room].sides[socket.id] = side;
      
      if (side === "host") {
        games[room].host = socket.id;
        socket.emit("host");
        console.log(`[HOST ASSIGNED] Socket ${socket.id} is now host of room ${room}`);
      }
      
      socket.emit("side", side);
      
      const playerCount = games[room].players.length;
      io.to(room).emit("players", playerCount);
      
      console.log(`[JOIN SUCCESS] Socket ${socket.id} joined room ${room} as ${side}. Players: ${playerCount}`);
      
      if (playerCount === 2) {
        games[room].gamePhase = "ready";
        console.log(`[ROOM FULL] Room ${room} now has 2 players and is ready for setup`);
      }
    } else {
      socket.emit("full");
      console.log(`[FULL] Room ${room} is full. Socket ${socket.id} rejected`);
    }
  });

  // Guest ready system
  socket.on("guest_ready", ({ room }) => {
    console.log(`[GUEST READY] Socket ${socket.id} is ready in room ${room}`);
    
    if (!games[room]) return;
    
    if (games[room].sides[socket.id] === "guest") {
      games[room].guestReady = true;
      io.to(room).emit("guest_ready");
      console.log(`[READY STATE] Guest ready in room ${room}`);
    }
  });

  // Host starts countdown
  socket.on("start_countdown", ({ room }) => {
    console.log(`[START COUNTDOWN] Host starting countdown in room ${room}`);
    
    if (!games[room]) return;
    
    if (games[room].host === socket.id && games[room].guestReady) {
      games[room].gamePhase = "countdown";
      io.to(room).emit("start_countdown");
      console.log(`[COUNTDOWN STARTED] Countdown started in room ${room}`);
    }
  });

  // Play more request system
  socket.on("play_more_request", ({ room, requester }) => {
    console.log(`[PLAY MORE REQUEST] ${requester} wants to play more in room ${room}`);
    
    if (!games[room]) return;
    
    socket.to(room).emit("play_more_request", { requester });
  });

  socket.on("play_more_accepted", ({ room }) => {
    console.log(`[PLAY MORE ACCEPTED] Play more accepted in room ${room}`);
    
    if (!games[room]) return;
    
    games[room].gamePhase = "countdown";
    games[room].guestReady = true;
    
    io.to(room).emit("play_more_accepted");
  });

  socket.on("play_more_declined", ({ room }) => {
    console.log(`[PLAY MORE DECLINED] Play more declined in room ${room}`);
    
    if (!games[room]) return;
    
    socket.to(room).emit("play_more_declined");
  });

  // Leave room explicitly
  socket.on("leave_room", ({ room }) => {
    console.log(`[LEAVE REQUEST] Socket ${socket.id} leaving room ${room}`);
    handlePlayerLeave(socket, room);
  });

  // State updates from host
  socket.on("sync_state", ({ room, state }) => {
    if (!games[room]) {
      console.log(`[SYNC ERROR] Room ${room} does not exist for state sync`);
      return;
    }
    
    if (games[room].host === socket.id) {
      socket.to(room).emit("state_update", state);
    } else {
      console.log(`[SYNC REJECTED] Socket ${socket.id} is not host of room ${room}`);
    }
  });

  // Guest paddle input
  socket.on("paddle_input", ({ room, input }) => {
    if (!games[room]) {
      console.log(`[PADDLE ERROR] Room ${room} does not exist for paddle input`);
      return;
    }
    
    if (games[room].sides[socket.id] === "guest") {
      const hostId = games[room].host;
      if (hostId && hostId !== socket.id) {
        io.to(hostId).emit("guest_paddle_input", input);
      }
    }
  });

  // Chat relay
  socket.on("chat", ({ room, msg, sender }) => {
    if (!games[room]) return;
    
    console.log(`[CHAT] ${sender} in room ${room}: ${msg}`);
    io.to(room).emit("chat", { msg, sender });
  });

  // Heartbeat system
  socket.on("heartbeat", ({ room }) => {
    socket.emit("heartbeat_response", { timestamp: Date.now() });
  });

  // Handle disconnects and cleanup
  socket.on("disconnecting", () => {
    console.log(`[DISCONNECTING] Socket ${socket.id} is disconnecting`);
    for (const room of socket.rooms) {
      if (room !== socket.id && games[room]) {
        handlePlayerLeave(socket, room);
      }
    }
  });

  socket.on("disconnect", (reason) => {
    console.log(`[DISCONNECT] Socket ${socket.id} disconnected: ${reason}`);
  });

  // Helper function to handle player leaving
  function handlePlayerLeave(socket, room) {
    if (!games[room]) return;
    
    const wasHost = games[room].host === socket.id;
    const wasGuest = games[room].sides[socket.id] === "guest";
    
    console.log(`[PLAYER LEAVE] ${wasHost ? 'Host' : 'Guest'} ${socket.id} leaving room ${room}`);
    
    games[room].players = games[room].players.filter(id => id !== socket.id);
    delete games[room].sides[socket.id];
    
    games[room].gamePhase = "waiting";
    games[room].guestReady = false;
    
    if (wasHost) {
      games[room].host = null;
      if (games[room].players.length > 0) {
        games[room].host = games[room].players[0];
        games[room].sides[games[room].host] = "host";
        io.to(games[room].host).emit("host");
        io.to(games[room].host).emit("side", "host");
        console.log(`[HOST TRANSFER] Socket ${games[room].host} is now host of room ${room}`);
        
        if (games[room].players.length === 2) {
          games[room].gamePhase = "ready";
        }
      }
    }
    
    socket.leave(room);
    
    const remainingPlayers = games[room].players.length;
    
    if (remainingPlayers === 0) {
      setTimeout(() => {
        if (games[room] && games[room].players.length === 0) {
          delete games[room];
          console.log(`[CLEANUP] Room ${room} deleted after timeout`);
        }
      }, 30000);
    } else {
      io.to(room).emit("players", remainingPlayers);
      console.log(`[PLAYER LEFT] Room ${room} now has ${remainingPlayers} players`);
      
      if (remainingPlayers === 1) {
        games[room].gamePhase = "waiting";
        games[room].guestReady = false;
      }
    }
  }
});

// Periodic cleanup of empty rooms
setInterval(() => {
  const roomCount = Object.keys(games).length;
  if (roomCount > 0) {
    console.log(`[HEALTH CHECK] Active rooms: ${roomCount}`);
    
    for (const [roomId, room] of Object.entries(games)) {
      if (room.players.length === 0) {
        delete games[roomId];
        console.log(`[PERIODIC CLEANUP] Removed empty room ${roomId}`);
      }
    }
  }
}, 60000);

// Enhanced error handling
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  process.exit(1);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  server.close(() => {
    console.log('Process terminated');
  });
});

// ✅ CRITICAL: Listen on all interfaces for Render
const PORT = process.env.PORT || 4000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🏓 Pong multiplayer server listening on *:${PORT}`);
  console.log(`📡 CORS enabled for: ${allowedOrigins.join(', ')}`);
  console.log(`🌐 Health check available at: http://localhost:${PORT}/`);
  console.log(`🔧 Socket.IO test at: http://localhost:${PORT}/socket.io/test`);
});
