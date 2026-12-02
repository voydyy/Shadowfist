import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createDatabase, ensureProfile, getProfile, getLeaderboard, saveMatchStart, recordReports, recordForfeit, markUnconfirmed } from './db.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const DISCONNECT_GRACE_MS = 20_000;
const RESULT_CONFIRM_MS = 30_000;
const HOLD_BY_ACTION = new Map([[0, 12], [1, 12], [4, 18], [6, 18], [7, 18], [10, 30], [14, 22], [15, 22], [19, 30], [20, 30], [21, 30], [23, 12]]);
const actionHoldDuration = (action) => HOLD_BY_ACTION.get(action) || 10;
const playerIdPattern = /^[a-zA-Z0-9_-]{16,64}$/;

const pool = await createDatabase(process.env.DATABASE_URL);
const queue = [];
const rooms = new Map();
const socketsByPlayer = new Map();
const MESSAGE_RATE_WINDOW_MS = 1_000;
const MAX_MESSAGES_PER_WINDOW = 120;

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function cleanName(value) {
  if (typeof value !== 'string') return 'Jogador';
  const name = value.replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 24);
  return name || 'Jogador';
}

function safeMods(value) {
  const allowed = ['punchSpeed', 'punchDmg', 'kickReach', 'kickDmg', 'kickSpeed', 'moveSpeed', 'jumpPower', 'fallSpeed', 'punchKnockback', 'punchStun', 'perfectBlock', 'autoCounter', 'damageTaken'];
  const output = {};
  if (!value || typeof value !== 'object') return output;
  for (const key of allowed) {
    const number = Number(value[key]);
    if (Number.isFinite(number)) output[key] = Math.max(0, Math.min(4, number));
  }
  return output;
}

function send(ws, data) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function broadcast(room, data, exceptSeat = 0) {
  for (const seat of [1, 2]) if (seat !== exceptSeat) send(room.sockets[seat], data);
}

function removeFromQueue(ws) {
  const index = queue.findIndex((entry) => entry.ws === ws);
  if (index >= 0) queue.splice(index, 1);
}

function roomSeat(room, playerId) {
  if (room.players[1]?.playerId === playerId) return 1;
  if (room.players[2]?.playerId === playerId) return 2;
  return 0;
}

function publicPlayer(player) {
  return {
    displayName: player.displayName,
    rating: Number(player.rating) || 1000,
    learnerType: player.learnerType,
    learner: player.learner,
    mods: player.mods,
  };
}

async function pairWaitingPlayers() {
  if (queue.length < 2) return;
  const ordered = [...queue].sort((a, b) => a.joinedAt - b.joinedAt);
  for (const first of ordered) {
    if (first.ws.readyState !== WebSocket.OPEN || !queue.includes(first)) continue;
    const waitSeconds = (Date.now() - first.joinedAt) / 1000;
    const allowedDiff = 150 + Math.min(450, Math.floor(waitSeconds * 5));
    const candidate = queue
      .filter((entry) => entry !== first && entry.ws.readyState === WebSocket.OPEN && entry.playerId !== first.playerId)
      .filter((entry) => Math.abs(entry.rating - first.rating) <= allowedDiff)
      .sort((a, b) => Math.abs(a.rating - first.rating) - Math.abs(b.rating - first.rating))[0];
    if (!candidate) continue;
    removeFromQueue(first.ws);
    removeFromQueue(candidate.ws);
    const id = randomUUID();
    const room = {
      id,
      seed: randomBytes(4).readUInt32LE(0) || 1,
      players: { 1: first, 2: candidate },
      sockets: { 1: first.ws, 2: candidate.ws },
      actions: { 1: null, 2: null },
      actionSeq: 0, pendingActionAcks: new Map(), resultVersion: 0, persistencePromise: null, startAt: 0,
      ready: new Set(),
      reports: {},
      status: 'awaiting_ready',
      disconnectTimer: null,
      resultTimer: null,
      actionsCount: 0,
    };
    first.ws.roomId = id; first.ws.seat = 1;
    candidate.ws.roomId = id; candidate.ws.seat = 2;
    try {
      await saveMatchStart(pool, room);
      if (first.ws.readyState !== WebSocket.OPEN || candidate.ws.readyState !== WebSocket.OPEN) {
        await pool.execute(`UPDATE ranked_matches SET status = 'abandoned', finished_at = CURRENT_TIMESTAMP WHERE match_id = ? AND status = 'awaiting_ready'`, [room.id]).catch(() => {});
        for (const player of [first, candidate]) {
          player.ws.roomId = null; player.ws.seat = 0;
          if (socketsByPlayer.get(player.playerId) === player.ws) socketsByPlayer.delete(player.playerId);
        }
        return;
      }
      rooms.set(id, room);
      send(first.ws, { type: 'match_found', matchId: id, seat: 1, seed: room.seed, opponent: publicPlayer(candidate) });
      send(candidate.ws, { type: 'match_found', matchId: id, seat: 2, seed: room.seed, opponent: publicPlayer(first) });
    } catch (error) {
      console.error('Não foi possível registrar a sala ranked:', error.message);
      first.ws.roomId = null; candidate.ws.roomId = null;
      send(first.ws, { type: 'error', code: 'match_create_failed', message: 'Falha ao abrir a sala. Tente novamente.' });
      send(candidate.ws, { type: 'error', code: 'match_create_failed', message: 'Falha ao abrir a sala. Tente novamente.' });
    }
    return;
  }
}

async function enterQueue(ws, data) {
  const playerId = typeof data.playerId === 'string' ? data.playerId : '';
  if (!playerIdPattern.test(playerId)) return send(ws, { type: 'error', code: 'invalid_id', message: 'Identificador de jogador inválido.' });
  if (ws.roomId) return send(ws, { type: 'error', code: 'already_in_match', message: 'Esta conexão já pertence a uma partida.' });
  const existing = socketsByPlayer.get(playerId);
  if (existing && existing !== ws && existing.readyState === WebSocket.OPEN) {
    return send(ws, { type: 'error', code: 'duplicate_connection', message: 'Este perfil já está conectado em outra aba.' });
  }
  const name = cleanName(data.displayName);
  const profile = await ensureProfile(pool, playerId, name);
  const serialized = JSON.stringify(data.learner ?? {});
  if (Buffer.byteLength(serialized) > 420_000) return send(ws, { type: 'error', code: 'learner_too_large', message: 'A memória do pupilo excede o limite.' });
  const entry = {
    ws, playerId, displayName: cleanName(profile.display_name), rating: Number(profile.rating) || 1000,
    learnerType: String(data.learnerType || 'qlearning').slice(0, 24),
    learner: data.learner && typeof data.learner === 'object' ? data.learner : {},
    mods: safeMods(data.mods), joinedAt: Date.now(), wins: Number(profile.wins) || 0,
  };
  ws.playerId = playerId;
  ws.roomId = null;
  socketsByPlayer.set(playerId, ws);
  removeFromQueue(ws);
  queue.push(entry);
  send(ws, { type: 'queued', rating: entry.rating, position: queue.length, message: 'Aguardando outro jogador real. O ranked não usa bots.' });
  await pairWaitingPlayers();
}

async function persistAgreedResult(room) {
  if (room.persistencePromise) return room.persistencePromise;
  room.persistencePromise = (async () => {
    while (true) {
      clearTimeout(room.resultTimer);
      const version = room.resultVersion;
      const result = await recordReports(pool, room);
      if (result.status === 'awaiting_opponent' && room.resultVersion !== version) continue;
      if (result.status === 'awaiting_opponent') {
        room.resultTimer = setTimeout(async () => {
          try { await markUnconfirmed(pool, room.id); } catch (error) { console.error('Falha ao encerrar resultado pendente:', error.message); }
          for (const seat of [1, 2]) send(room.sockets[seat], { type: 'result_unconfirmed', message: 'O resultado não foi confirmado pelos dois clientes; o rating permaneceu igual.' });
          finishRoom(room);
        }, RESULT_CONFIRM_MS);
        return send(room.sockets[room.lastReporterSeat], { type: 'result_pending', message: 'Resultado enviado. Aguardando confirmação do adversário.' });
      }
      if (result.status === 'disputed') {
        room.status = 'disputed';
        broadcast(room, { type: 'result_disputed', message: 'Os resultados informados divergiram. Nenhuma pontuação foi alterada.' });
        finishRoom(room);
        return;
      }
      if (result.status !== 'completed' || !result.winnerId) {
        broadcast(room, { type: 'error', code: 'result_save_failed', message: 'O resultado não pôde ser confirmado.' });
        return;
      }
      const winnerId = result.winnerId;
      for (const seat of [1, 2]) {
        const playerId = room.players[seat].playerId;
        const profile = seat === 1 ? result.player1 : result.player2;
        const delta = seat === 1 ? result.player1Delta : result.player2Delta;
        send(room.sockets[seat], {
          type: 'match_result', confirmed: true, matchId: room.id, winnerId,
          won: playerId === winnerId, rating: Number(profile.rating), delta,
          wins: Number(profile.wins), losses: Number(profile.losses),
          winnerName: room.players[roomSeat(room, winnerId)]?.displayName || 'Jogador',
        });
      }
      finishRoom(room);
    }
  })();
  try { return await room.persistencePromise; }
  finally { room.persistencePromise = null; }
}

async function finalizeForfeit(room, winnerSeat, reason) {
  if (!rooms.has(room.id) || ['complete', 'disputed', 'abandoned'].includes(room.status)) return;
  clearTimeout(room.disconnectTimer);
  clearTimeout(room.resultTimer);
  try {
    const winnerId = room.players[winnerSeat]?.playerId;
    const result = await recordForfeit(pool, room, winnerId);
    if (result.status !== 'completed') {
      broadcast(room, { type: 'match_abandoned', message: 'Partida encerrada sem alteração de rating.' });
      finishRoom(room);
      return;
    }
    room.status = 'complete';
    for (const seat of [1, 2]) {
      const profile = seat === 1 ? result.player1 : result.player2;
      const delta = seat === 1 ? result.player1Delta : result.player2Delta;
      send(room.sockets[seat], {
        type: 'match_result', confirmed: true, matchId: room.id,
        winnerId, won: room.players[seat].playerId === winnerId,
        rating: Number(profile.rating), delta, wins: Number(profile.wins), losses: Number(profile.losses),
        reason, winnerName: room.players[winnerSeat].displayName,
      });
    }
    finishRoom(room);
  } catch (error) {
    console.error('Falha ao aplicar abandono:', error.message);
    broadcast(room, { type: 'error', code: 'forfeit_save_failed', message: 'Não foi possível registrar o abandono.' });
  }
}

function finishRoom(room) {
  clearTimeout(room.disconnectTimer);
  clearTimeout(room.resultTimer);
  room.status = room.status === 'disputed' ? 'disputed' : room.status === 'abandoned' ? 'abandoned' : 'complete';
  rooms.delete(room.id);
  for (const seat of [1, 2]) {
    const ws = room.sockets[seat];
    if (ws?.roomId === room.id) { ws.roomId = null; ws.seat = 0; }
  }
}

async function handleSocketMessage(ws, message) {
  switch (message.type) {
    case 'queue':
      return enterQueue(ws, message);
    case 'cancel_queue':
      removeFromQueue(ws);
      send(ws, { type: 'queue_cancelled' });
      return;
    case 'cancel_match': {
      const room = rooms.get(ws.roomId);
      if (room && (room.status === 'awaiting_ready' || (room.status === 'playing' && Date.now() < room.startAt))) {
        room.status = 'abandoned';
        await pool.execute(`UPDATE ranked_matches SET status = 'abandoned', finished_at = CURRENT_TIMESTAMP WHERE match_id = ? AND status IN ('awaiting_ready','playing')`, [room.id]).catch(() => {});
        broadcast(room, { type: 'match_abandoned', message: 'A busca foi cancelada antes do início; ninguém recebeu ou perdeu rating.' });
        finishRoom(room);
      }
      return;
    }
    case 'resume': {
      const playerId = typeof message.playerId === 'string' ? message.playerId : '';
      const room = rooms.get(String(message.matchId || ''));
      const seat = room ? roomSeat(room, playerId) : 0;
      if (!room || !seat || !['playing', 'awaiting_ready', 'result_pending'].includes(room.status)) return send(ws, { type: 'error', code: 'cannot_resume', message: 'Não foi possível retomar esta partida.' });
      if (room.sockets[seat] && room.sockets[seat] !== ws) room.sockets[seat].terminate();
      clearTimeout(room.disconnectTimer);
      room.pendingActionAcks.clear();
      room.sockets[seat] = ws; ws.playerId = playerId; ws.roomId = room.id; ws.seat = seat;
      socketsByPlayer.set(playerId, ws);
      const resumeAt = Date.now() + 500;
      send(ws, { type: 'resume_match', matchId: room.id, seat, seed: room.seed, resumeAt,
        opponent: publicPlayer(room.players[seat === 1 ? 2 : 1]), actions: room.actions, started: ['playing', 'result_pending'].includes(room.status) });
      broadcast(room, { type: 'opponent_reconnected', actions: room.actions, resumeAt });
      return;
    }
    case 'ready': {
      const room = rooms.get(ws.roomId);
      if (!room || room.status !== 'awaiting_ready' || room.sockets[ws.seat] !== ws) return;
      if (!Number.isInteger(message.action) || message.action < 0 || message.action > 23) return;
      room.actions[ws.seat] = { action: message.action, holdMax: actionHoldDuration(message.action), tick: 0 };
      room.ready.add(ws.seat);
      if (room.ready.size < 2) return send(ws, { type: 'waiting_ready' });
      room.status = 'playing';
      room.startAt = Date.now() + 800;
      try {
        const [updated] = await pool.execute(`UPDATE ranked_matches SET status = 'playing' WHERE match_id = ? AND status = 'awaiting_ready'`, [room.id]);
        if (updated.affectedRows !== 1 || room.status !== 'playing') return;
      } catch (error) {
        console.error('Falha ao iniciar partida no banco:', error.message);
        room.status = 'abandoned';
        await pool.execute(`UPDATE ranked_matches SET status = 'abandoned', finished_at = CURRENT_TIMESTAMP WHERE match_id = ? AND status IN ('awaiting_ready','playing')`, [room.id]).catch(() => {});
        broadcast(room, { type: 'error', code: 'match_start_failed', message: 'O servidor não conseguiu registrar o início da partida; ninguém recebeu ou perdeu rating.' });
        finishRoom(room);
        return;
      }
      if (room.status !== 'playing') return;
      broadcast(room, { type: 'start_match', matchId: room.id, seed: room.seed, startAt: room.startAt, actions: room.actions });
      return;
    }
    case 'action': {
      const room = rooms.get(ws.roomId);
      const seat = ws.seat;
      if (!room || room.status !== 'playing' || room.sockets[seat] !== ws) return;
      if (!Number.isInteger(message.action) || message.action < 0 || message.action > 23) return;
      if (message.seat !== seat) return send(ws, { type: 'error', code: 'invalid_seat', message: 'Ação enviada para o lado errado.' });
      const tick = Number.isInteger(message.tick) ? Math.max(0, Math.min(2_000_000, message.tick)) : 0;
      const action = { action: message.action, holdMax: actionHoldDuration(message.action), tick };
      room.actions[seat] = action;
      room.actionsCount++;
      const seq = ++room.actionSeq;
      room.pendingActionAcks.set(seq, new Set());
      broadcast(room, { type: 'action', seq, seat, ...action });
      return;
    }
    case 'action_ack': {
      const room = rooms.get(ws.roomId);
      const pending = room?.pendingActionAcks.get(Number(message.seq));
      if (!room || !pending || ![1, 2].includes(ws.seat)) return;
      pending.add(ws.seat);
      if (pending.size === 2) {
        const seq = Number(message.seq);
        room.pendingActionAcks.delete(seq);
        broadcast(room, { type: 'action_release', seq });
      }
      return;
    }
    case 'result': {
      const room = rooms.get(ws.roomId);
      if (!room || !['playing', 'result_pending'].includes(room.status) || ![1, 2].includes(message.winnerSeat)) return;
      const winnerId = room.players[message.winnerSeat].playerId;
      const previous = room.reports[ws.seat];
      if (previous && previous !== winnerId) return send(ws, { type: 'error', code: 'result_conflict', message: 'O resultado desta partida já foi enviado.' });
      room.reports[ws.seat] = winnerId;
      room.lastReporterSeat = ws.seat;
      room.resultVersion++;
      room.status = 'result_pending';
      try { await persistAgreedResult(room); }
      catch (error) {
        console.error('Falha ao confirmar resultado:', error.message);
        send(ws, { type: 'error', code: 'result_save_failed', message: 'Falha ao salvar o resultado; o rating não mudou.' });
        if (room.status === 'result_pending' && !room.resultTimer) {
          room.resultTimer = setTimeout(async () => {
            try { await markUnconfirmed(pool, room.id); } catch (saveError) { console.error('Falha ao encerrar resultado pendente:', saveError.message); }
            for (const seat of [1, 2]) send(room.sockets[seat], { type: 'result_unconfirmed', message: 'O resultado não foi confirmado pelo servidor; o rating permaneceu igual.' });
            finishRoom(room);
          }, RESULT_CONFIRM_MS);
        }
      }
      return;
    }
    case 'forfeit': {
      const room = rooms.get(ws.roomId);
      if (!room || room.status !== 'playing') return;
      return finalizeForfeit(room, ws.seat === 1 ? 2 : 1, 'forfeit');
    }
    case 'ping': return send(ws, { type: 'pong', at: Date.now() });
    default: return send(ws, { type: 'error', code: 'unknown_message', message: 'Mensagem não reconhecida.' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/api/health') {
    try { await pool.query('SELECT 1'); return json(res, 200, { ok: true, database: 'ready', online: true }); }
    catch { return json(res, 503, { ok: false, database: 'unavailable', online: false }); }
  }
  if (req.method === 'GET' && url.pathname === '/api/ranked/profile') {
    const playerId = url.searchParams.get('playerId') || '';
    if (!playerIdPattern.test(playerId)) return json(res, 400, { error: 'Identificador inválido.' });
    try {
      const profile = await getProfile(pool, playerId, cleanName(url.searchParams.get('name')));
      return json(res, 200, profile);
    } catch (error) {
      console.error('Falha ao consultar perfil:', error.message);
      return json(res, 503, { error: 'Ranking temporariamente indisponível.' });
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/ranked/leaderboard') {
    try { return json(res, 200, { players: await getLeaderboard(pool, 10) }); }
    catch (error) {
      console.error('Falha ao consultar ranking:', error.message);
      return json(res, 503, { error: 'Ranking temporariamente indisponível.' });
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 404, { error: 'Não encontrado.' });
  let requestPath = url.pathname === '/' ? '/index.html' : url.pathname;
  if (requestPath.includes('..') || requestPath.includes('\\')) return json(res, 400, { error: 'Caminho inválido.' });
  const filePath = path.join(PUBLIC_DIR, requestPath);
  try {
    const body = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentTypes = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': contentTypes[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
    return res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    return json(res, 404, { error: 'Não encontrado.' });
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 524_288, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') return socket.destroy();
  const origin = req.headers.origin;
  const expectedHosts = [req.headers['x-forwarded-host'], req.headers.host]
    .filter(Boolean).flatMap((value) => String(value).split(',').map((part) => part.trim()));
  if (origin && expectedHosts.length) {
    try {
      const originHost = new URL(origin).host;
      const allowed = expectedHosts.some((candidate) => {
        if (originHost === candidate) return true;
        return originHost.startsWith('8328-') && candidate.startsWith('3000-')
          && originHost.slice(5) === candidate.slice(5);
      });
      if (!allowed) return socket.destroy();
    } catch { return socket.destroy(); }
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  ws.isAlive = true; ws.roomId = null; ws.seat = 0; ws.playerId = null;
  ws.messageWindowStartedAt = Date.now(); ws.messageCountInWindow = 0;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async (raw) => {
    const now = Date.now();
    if (now - ws.messageWindowStartedAt >= MESSAGE_RATE_WINDOW_MS) {
      ws.messageWindowStartedAt = now;
      ws.messageCountInWindow = 0;
    }
    if (++ws.messageCountInWindow > MAX_MESSAGES_PER_WINDOW) return ws.close(1008, 'Limite de mensagens');
    if (raw.length > 524_288) return ws.close(1009, 'Mensagem muito grande');
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch { return send(ws, { type: 'error', code: 'invalid_json', message: 'Mensagem inválida.' }); }
    try { await handleSocketMessage(ws, message); }
    catch (error) {
      console.error('Falha ao processar mensagem online:', error.message);
      send(ws, { type: 'error', code: 'server_error', message: 'Erro temporário do servidor online.' });
    }
  });
  ws.on('close', () => {
    if (ws.playerId && socketsByPlayer.get(ws.playerId) === ws) socketsByPlayer.delete(ws.playerId);
    removeFromQueue(ws);
    const room = rooms.get(ws.roomId);
    if (!room || room.sockets[ws.seat] !== ws) return;
    send(room.sockets[ws.seat === 1 ? 2 : 1], { type: 'opponent_disconnected', graceMs: DISCONNECT_GRACE_MS });
    room.disconnectTimer = setTimeout(() => {
      const connectedSeat = room.sockets[ws.seat === 1 ? 2 : 1]?.readyState === WebSocket.OPEN ? (ws.seat === 1 ? 2 : 1) : 0;
      if (room.status === 'playing' && connectedSeat) void finalizeForfeit(room, connectedSeat, 'disconnect');
      else {
        if (room.status === 'result_pending') {
          void pool.execute(`UPDATE ranked_matches SET status = 'unconfirmed', finished_at = CURRENT_TIMESTAMP WHERE match_id = ? AND status = 'result_pending'`, [room.id]).catch(() => {});
          broadcast(room, { type: 'result_unconfirmed', message: 'A conexão caiu antes da confirmação dos dois resultados; nenhum rating foi alterado.' });
        } else {
          void pool.execute(`UPDATE ranked_matches SET status = 'abandoned', finished_at = CURRENT_TIMESTAMP WHERE match_id = ? AND status = 'awaiting_ready'`, [room.id]).catch(() => {});
          broadcast(room, { type: 'match_abandoned', message: 'A partida foi encerrada após a desconexão; o rating não mudou.' });
        }
        finishRoom(room);
      }
    }, DISCONNECT_GRACE_MS);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
  void pairWaitingPlayers();
}, 10_000);

server.listen(PORT, '0.0.0.0', () => console.log(`Shadow Fist Online ouvindo na porta ${PORT}`));
server.on('close', () => clearInterval(heartbeat));
