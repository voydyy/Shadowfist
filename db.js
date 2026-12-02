import mysql from 'mysql2/promise';
import fs from 'node:fs/promises';

export async function createDatabase(databaseUrl) {
  if (!databaseUrl) throw new Error('DATABASE_URL não está configurado no ambiente gerenciado.');
  const pool = mysql.createPool(databaseUrl);
  const migration = await fs.readFile(new URL('./migrations/001-ranked.sql', import.meta.url), 'utf8');
  for (const statement of migration.split(';').map((part) => part.trim()).filter(Boolean)) {
    await pool.query(statement);
  }
  await pool.query('SELECT 1');
  return pool;
}

export async function ensureProfile(pool, playerId, displayName) {
  const name = displayName.slice(0, 32) || 'Jogador';
  await pool.execute(
    `INSERT INTO ranked_profiles (player_id, display_name, rating, wins, losses)
     VALUES (?, ?, 1000, 0, 0)
     ON DUPLICATE KEY UPDATE display_name = VALUES(display_name), last_seen = CURRENT_TIMESTAMP`,
    [playerId, name],
  );
  const [rows] = await pool.execute(
    'SELECT player_id, display_name, rating, wins, losses FROM ranked_profiles WHERE player_id = ?',
    [playerId],
  );
  return rows[0];
}

export async function getProfile(pool, playerId, displayName) {
  return ensureProfile(pool, playerId, displayName);
}

export async function getLeaderboard(pool, limit = 10) {
  const safeLimit = Math.max(1, Math.min(10, Math.trunc(Number(limit) || 10)));
  const [rows] = await pool.query(
    `SELECT display_name, rating, wins, losses FROM ranked_profiles
      WHERE wins + losses > 0
      ORDER BY rating DESC, wins DESC, display_name ASC LIMIT ${safeLimit}`,
  );
  return rows;
}

export async function saveMatchStart(pool, room) {
  await pool.execute(
    `INSERT INTO ranked_matches
      (match_id, player1_id, player2_id, player1_rating_before, player2_rating_before, status)
     VALUES (?, ?, ?, ?, ?, 'awaiting_ready')`,
    [room.id, room.players[1].playerId, room.players[2].playerId,
      room.players[1].rating, room.players[2].rating],
  );
}

export async function recordReports(pool, room) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      'SELECT * FROM ranked_matches WHERE match_id = ? FOR UPDATE', [room.id],
    );
    const match = rows[0];
    if (!match || ['completed', 'disputed', 'unconfirmed', 'abandoned'].includes(match.status)) {
      await conn.rollback();
      return { status: match?.status || 'missing' };
    }
    if (!['playing', 'result_pending'].includes(match.status)) {
      await conn.rollback();
      return { status: 'not_started' };
    }
    const report1 = room.reports[1] || null;
    const report2 = room.reports[2] || null;
    await conn.execute(
      `UPDATE ranked_matches SET player1_report = ?, player2_report = ?, status = ? WHERE match_id = ?`,
      [report1, report2, report1 || report2 ? 'result_pending' : 'playing', room.id],
    );
    if (!report1 || !report2) {
      await conn.commit();
      return { status: 'awaiting_opponent' };
    }
    if (report1 !== report2) {
      await conn.execute(
        `UPDATE ranked_matches SET status = 'disputed', finished_at = CURRENT_TIMESTAMP WHERE match_id = ?`,
        [room.id],
      );
      await conn.commit();
      return { status: 'disputed' };
    }
    const result = await settleWinner(conn, match, report1, 'completed');
    await conn.commit();
    return { status: 'completed', ...result };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function recordForfeit(pool, room, winnerId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      'SELECT * FROM ranked_matches WHERE match_id = ? FOR UPDATE', [room.id],
    );
    const match = rows[0];
    if (!match || ['completed', 'disputed', 'unconfirmed', 'abandoned'].includes(match.status)) {
      await conn.rollback();
      return { status: match?.status || 'missing' };
    }
    if (!['playing', 'result_pending'].includes(match.status)) {
      await conn.execute(
        `UPDATE ranked_matches SET status = 'abandoned', finished_at = CURRENT_TIMESTAMP WHERE match_id = ?`,
        [room.id],
      );
      await conn.commit();
      return { status: 'abandoned' };
    }
    const result = await settleWinner(conn, match, winnerId, 'completed');
    await conn.commit();
    return { status: 'completed', ...result };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function markUnconfirmed(pool, matchId) {
  await pool.execute(
    `UPDATE ranked_matches SET status = 'unconfirmed', finished_at = CURRENT_TIMESTAMP
      WHERE match_id = ? AND status = 'result_pending'`,
    [matchId],
  );
}

async function settleWinner(conn, match, winnerId, status) {
  if (winnerId !== match.player1_id && winnerId !== match.player2_id) {
    throw new Error('Vencedor não pertence à partida.');
  }
  const ids = [match.player1_id, match.player2_id].sort();
  const locked = {};
  for (const id of ids) {
    const [rows] = await conn.execute(
      'SELECT player_id, display_name, rating, wins, losses FROM ranked_profiles WHERE player_id = ? FOR UPDATE', [id],
    );
    if (!rows[0]) throw new Error('Perfil ranked não encontrado.');
    locked[id] = rows[0];
  }
  const player1 = locked[match.player1_id];
  const player2 = locked[match.player2_id];
  const score1 = winnerId === match.player1_id ? 1 : 0;
  const expected1 = 1 / (1 + 10 ** ((player2.rating - player1.rating) / 400));
  const delta1 = Math.round(32 * (score1 - expected1));
  const delta2 = -delta1;
  await conn.execute(
    `UPDATE ranked_profiles SET rating = GREATEST(100, rating + ?),
       wins = wins + ?, losses = losses + ?, last_seen = CURRENT_TIMESTAMP WHERE player_id = ?`,
    [delta1, score1, 1 - score1, match.player1_id],
  );
  await conn.execute(
    `UPDATE ranked_profiles SET rating = GREATEST(100, rating + ?),
       wins = wins + ?, losses = losses + ?, last_seen = CURRENT_TIMESTAMP WHERE player_id = ?`,
    [delta2, 1 - score1, score1, match.player2_id],
  );
  const [after] = await conn.execute(
    'SELECT player_id, display_name, rating, wins, losses FROM ranked_profiles WHERE player_id IN (?, ?)',
    [match.player1_id, match.player2_id],
  );
  const profiles = Object.fromEntries(after.map((profile) => [profile.player_id, profile]));
  await conn.execute(
    `UPDATE ranked_matches SET status = ?, winner_id = ?, player1_rating_after = ?,
       player2_rating_after = ?, finished_at = CURRENT_TIMESTAMP WHERE match_id = ?`,
    [status, winnerId, profiles[match.player1_id].rating, profiles[match.player2_id].rating, match.match_id],
  );
  return {
    winnerId,
    player1: profiles[match.player1_id],
    player2: profiles[match.player2_id],
    player1Delta: profiles[match.player1_id].rating - player1.rating,
    player2Delta: profiles[match.player2_id].rating - player2.rating,
  };
}
