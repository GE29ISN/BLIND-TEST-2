const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const os = require('os');
const BuzzerManager = require('./buzzerManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const buzzerManager = new BuzzerManager();

// Récupère l'IP locale pour l'affichage Mobile Hybride
function getLocalIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// État global du jeu
let gameState = {
  phase: 'IDLE', // IDLE | OPEN | JUDGING | REOPEN_PROMPT | ROUND_END | PODIUM
  roundNumber: 0,
  roundOpenTimestamp: 0,
  pairingMode: false, // true quand l'admin appaire un buzzer physique à une équipe
  pairingTeamId: null,
  teams: [
    { id: 't1', name: 'Équipe 1', color: '#ef4444', score: 0, buzzerId: 'hw-0', lockedOut: false, stats: { fastestMs: null, wrongCount: 0, rightCount: 0 } },
    { id: 't2', name: 'Équipe 2', color: '#3b82f6', score: 0, buzzerId: 'hw-1', lockedOut: false, stats: { fastestMs: null, wrongCount: 0, rightCount: 0 } },
    { id: 't3', name: 'Équipe 3', color: '#10b981', score: 0, buzzerId: 'hw-2', lockedOut: false, stats: { fastestMs: null, wrongCount: 0, rightCount: 0 } },
    { id: 't4', name: 'Équipe 4', color: '#f59e0b', score: 0, buzzerId: 'hw-3', lockedOut: false, stats: { fastestMs: null, wrongCount: 0, rightCount: 0 } }
  ],
  buzzQueue: [], // [{ teamId, teamName, color, timestamp, deltaMs, reactionMs }]
  currentJudgeIndex: 0
};

function updateHardwareLeds() {
  const ledMap = {};
  if (gameState.phase === 'OPEN') {
    // Allume toutes les équipes non bloquées
    gameState.teams.forEach(t => {
      if (t.buzzerId && t.buzzerId.startsWith('hw-')) {
        ledMap[t.buzzerId] = !t.lockedOut;
      }
    });
  } else if (gameState.phase === 'JUDGING') {
    // Allume UNIQUEMENT l'équipe actuellement jugée
    const currentBuzz = gameState.buzzQueue[gameState.currentJudgeIndex];
    if (currentBuzz) {
      const team = gameState.teams.find(t => t.id === currentBuzz.teamId);
      if (team && team.buzzerId && team.buzzerId.startsWith('hw-')) {
        ledMap[team.buzzerId] = true;
      }
    }
  }
  buzzerManager.setLeds(ledMap);
}

function broadcastState() {
  updateHardwareLeds();
  io.emit('stateUpdate', {
    ...gameState,
    localIp: getLocalIp(),
    port: 3000
  });
}

function handleIncomingBuzz(buzzerId) {
  const now = Date.now();

  // Mode appairage dans l'Admin
  if (gameState.pairingMode && gameState.pairingTeamId) {
    // Retire ce buzzerId d'une autre équipe si déjà utilisé
    gameState.teams.forEach(t => {
      if (t.buzzerId === buzzerId) t.buzzerId = null;
    });
    const target = gameState.teams.find(t => t.id === gameState.pairingTeamId);
    if (target) {
      target.buzzerId = buzzerId;
    }
    gameState.pairingMode = false;
    gameState.pairingTeamId = null;
    broadcastState();
    return;
  }

  // On accepte les buzz pendant OPEN, et aussi les 2e/3e buzz pendant JUDGING
  // (au cas où les joueurs ont appuyé quelques ms après le 1er avant que le DJ coupe le son)
  if (gameState.phase !== 'OPEN' && gameState.phase !== 'JUDGING') return;
  if (gameState.buzzQueue.length >= 3) return;

  const team = gameState.teams.find(t => t.buzzerId === buzzerId);
  if (!team || team.lockedOut) return;

  // Évite les doubles buzz de la même équipe
  if (gameState.buzzQueue.some(b => b.teamId === team.id)) return;

  const firstTimestamp = gameState.buzzQueue.length > 0 ? gameState.buzzQueue[0].timestamp : now;
  const deltaMs = now - firstTimestamp;
  const reactionMs = now - gameState.roundOpenTimestamp;

  // Enregistre la stat du réflexe le plus rapide
  if (team.stats.fastestMs === null || reactionMs < team.stats.fastestMs) {
    team.stats.fastestMs = reactionMs;
  }

  gameState.buzzQueue.push({
    teamId: team.id,
    teamName: team.name,
    color: team.color,
    timestamp: now,
    deltaMs,
    reactionMs
  });

  if (gameState.phase === 'OPEN') {
    gameState.phase = 'JUDGING';
    gameState.currentJudgeIndex = 0;
  }

  io.emit('buzzSound', { position: gameState.buzzQueue.length, team });
  broadcastState();
}

// Écoute des buzzers physiques USB
buzzerManager.on('buzz', ({ buzzerId }) => {
  handleIncomingBuzz(buzzerId);
});

io.on('connection', (socket) => {
  // Envoi initial
  socket.emit('stateUpdate', { ...gameState, localIp: getLocalIp(), port: 3000 });

  // Buzz depuis simulateur clavier ou smartphone mobile
  socket.on('virtualBuzz', ({ buzzerId }) => {
    handleIncomingBuzz(buzzerId);
  });

  // --- COMMANDES ADMIN ---
  socket.on('admin:startRound', () => {
    gameState.roundNumber += 1;
    gameState.phase = 'OPEN';
    gameState.roundOpenTimestamp = Date.now();
    gameState.buzzQueue = [];
    gameState.currentJudgeIndex = 0;
    gameState.teams.forEach(t => (t.lockedOut = false));
    broadcastState();
  });

  socket.on('admin:reopenRound', () => {
    // Relance la manche en cours sans débloquer ceux qui ont déjà eu faux
    gameState.phase = 'OPEN';
    gameState.roundOpenTimestamp = Date.now();
    gameState.buzzQueue = [];
    gameState.currentJudgeIndex = 0;
    broadcastState();
  });

  socket.on('admin:judge', ({ isCorrect }) => {
    if (gameState.phase !== 'JUDGING') return;
    const currentBuzz = gameState.buzzQueue[gameState.currentJudgeIndex];
    if (!currentBuzz) return;

    const team = gameState.teams.find(t => t.id === currentBuzz.teamId);
    if (!team) return;

    if (isCorrect) {
      team.score += 1;
      team.stats.rightCount += 1;
      gameState.phase = 'ROUND_END';
      io.emit('judgeFeedback', { isCorrect: true, teamName: team.name, color: team.color });
    } else {
      team.score -= 1; // Peut descendre en négatif
      team.stats.wrongCount += 1;
      team.lockedOut = true; // Bloqué jusqu'à la prochaine chanson
      io.emit('judgeFeedback', { isCorrect: false, teamName: team.name, color: team.color });

      // Passe au 2e ou 3e de la file s'il existe
      if (gameState.currentJudgeIndex + 1 < gameState.buzzQueue.length) {
        gameState.currentJudgeIndex += 1;
      } else {
        // Plus personne dans la file -> Pop-up pour relancer la manche
        gameState.phase = 'REOPEN_PROMPT';
      }
    }
    broadcastState();
  });

  socket.on('admin:skipRound', () => {
    gameState.phase = 'ROUND_END';
    gameState.buzzQueue = [];
    broadcastState();
  });

  socket.on('admin:endGame', () => {
    gameState.phase = 'PODIUM';
    broadcastState();
  });

  socket.on('admin:resetGame', () => {
    gameState.phase = 'IDLE';
    gameState.roundNumber = 0;
    gameState.buzzQueue = [];
    gameState.teams.forEach(t => {
      t.score = 0;
      t.lockedOut = false;
      t.stats = { fastestMs: null, wrongCount: 0, rightCount: 0 };
    });
    broadcastState();
  });

  socket.on('admin:adjustScore', ({ teamId, delta }) => {
    const team = gameState.teams.find(t => t.id === teamId);
    if (team) {
      team.score += delta;
      broadcastState();
    }
  });

  socket.on('admin:updateTeam', ({ teamId, name, color }) => {
    const team = gameState.teams.find(t => t.id === teamId);
    if (team) {
      if (name !== undefined) team.name = name;
      if (color !== undefined) team.color = color;
      broadcastState();
    }
  });

  socket.on('admin:addTeam', () => {
    const idx = gameState.teams.length + 1;
    const colors = ['#ec4899', '#8b5cf6', '#06b6d4', '#84cc16', '#f97316'];
    gameState.teams.push({
      id: `t-${Date.now()}`,
      name: `Équipe ${idx}`,
      color: colors[(idx - 1) % colors.length],
      score: 0,
      buzzerId: idx <= 8 ? `hw-${idx - 1}` : `mob-${idx}`,
      lockedOut: false,
      stats: { fastestMs: null, wrongCount: 0, rightCount: 0 }
    });
    broadcastState();
  });

  socket.on('admin:removeTeam', ({ teamId }) => {
    gameState.teams = gameState.teams.filter(t => t.id !== teamId);
    broadcastState();
  });

  socket.on('admin:startPairing', ({ teamId }) => {
    gameState.pairingMode = true;
    gameState.pairingTeamId = teamId;
    broadcastState();
  });

  socket.on('admin:cancelPairing', () => {
    gameState.pairingMode = false;
    gameState.pairingTeamId = null;
    broadcastState();
  });
});

server.listen(3000, () => {
  console.log(`\n🎧 Serveur Blind Test lancé !`);
  console.log(`👉 Interface Admin  : http://localhost:3000/admin.html`);
  console.log(`👉 Écran Public TV  : http://localhost:3000/display.html`);
  console.log(`👉 Buzzer Mobile    : http://${getLocalIp()}:3000/mobile.html\n`);
});