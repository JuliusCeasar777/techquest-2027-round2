import { getSetting } from './db.mjs';

const rateBuckets = new Map();

export function checkRateLimit(key, limit = 20, windowMs = 60_000) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    rateBuckets.set(key, { start: now, count: 1 });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

export function logSecurityEvent(db, { participantId = null, eventType, severity = 'info', details = '', ipAddress = '' }) {
  db.prepare(`
    INSERT INTO security_logs (participant_id, event_type, severity, details, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(participantId, eventType, severity, String(details).slice(0, 500), ipAddress, Date.now());
}

export function getTimerState(db, participant) {
  const durationMinutes = Math.max(15, parseInt(getSetting(db, 'durationMinutes', '75'), 10) || 75);
  const durationMs = durationMinutes * 60 * 1000;
  const now = Date.now();

  if (!participant.started_at) {
    return {
      started: false,
      durationMinutes,
      durationMs,
      remainingMs: durationMs,
      expired: false,
      finished: Boolean(participant.finished_at)
    };
  }

  const endAt = participant.started_at + durationMs;
  const remainingMs = participant.finished_at ? 0 : Math.max(0, endAt - now);
  return {
    started: true,
    startedAt: participant.started_at,
    endAt,
    durationMinutes,
    durationMs,
    remainingMs,
    expired: remainingMs <= 0 && !participant.finished_at,
    finished: Boolean(participant.finished_at),
    elapsedMs: (participant.finished_at || Math.min(now, endAt)) - participant.started_at
  };
}

export function computeLeaderboard(db) {
  const participants = db.prepare(`
    SELECT id, access_code, name, college, selected_language, started_at, finished_at, status, verified_rank
    FROM participants
    WHERE status != 'disqualified'
  `).all();

  const durationMinutes = Math.max(15, parseInt(getSetting(db, 'durationMinutes', '75'), 10) || 75);
  const durationMs = durationMinutes * 60 * 1000;
  const now = Date.now();

  const bestSubStmt = db.prepare(`
    SELECT
      s.question_id,
      q.stage,
      q.stage_name,
      q.points AS max_points,
      s.score,
      s.passed_cases,
      s.total_cases,
      s.submitted_at
    FROM submissions s
    JOIN questions q ON q.id = s.question_id
    WHERE s.participant_id = ? AND s.is_final_run = 1
    ORDER BY s.score DESC, s.passed_cases DESC, s.submitted_at ASC
  `);

  const rows = participants.map((p) => {
    const subs = bestSubStmt.all(p.id);
    const bestByQuestion = new Map();
    for (const s of subs) {
      if (!bestByQuestion.has(s.question_id)) {
        bestByQuestion.set(s.question_id, s);
      }
    }

    let totalScore = 0;
    let maxPossible = 0;
    let problemsSolved = 0;
    let passedCases = 0;
    let totalCases = 0;
    let lastAcceptedAt = p.started_at || 0;

    if (p.selected_language) {
      const langQuestions = db.prepare('SELECT id, points FROM questions WHERE language = ?').all(p.selected_language);
      for (const lq of langQuestions) maxPossible += lq.points;
    } else {
      maxPossible = 500;
    }

    for (const b of bestByQuestion.values()) {
      totalScore += b.score;
      passedCases += b.passed_cases;
      totalCases += b.total_cases;
      if (b.passed_cases === b.total_cases && b.total_cases > 0) {
        problemsSolved += 1;
      }
      if (b.submitted_at > lastAcceptedAt) {
        lastAcceptedAt = b.submitted_at;
      }
    }

    const accuracy = totalCases > 0 ? Math.round((passedCases / totalCases) * 1000) / 10 : 0;
    const rawElapsed = p.started_at
      ? (p.finished_at || Math.min(now, p.started_at + durationMs)) - p.started_at
      : 0;
    const timeTakenMs = Math.max(0, p.finished_at ? rawElapsed : (lastAcceptedAt > (p.started_at || 0) ? lastAcceptedAt - p.started_at : rawElapsed));

    return {
      participantId: p.id,
      accessCode: p.access_code,
      name: p.name,
      college: p.college,
      language: p.selected_language || 'Not Selected',
      status: p.status,
      problemsSolved,
      passedCases,
      totalCases,
      accuracy,
      totalScore: Math.round(totalScore * 100) / 100,
      maxPossible: maxPossible || 500,
      timeTakenMs,
      finished: Boolean(p.finished_at),
      verifiedRank: p.verified_rank
    };
  });

  rows.sort((a, b) => {
    if (a.verifiedRank != null && b.verifiedRank != null) return a.verifiedRank - b.verifiedRank;
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    if (b.problemsSolved !== a.problemsSolved) return b.problemsSolved - a.problemsSolved;
    if (b.accuracy !== a.accuracy) return b.accuracy - a.accuracy;
    if (a.timeTakenMs !== b.timeTakenMs) return a.timeTakenMs - b.timeTakenMs;
    return a.name.localeCompare(b.name);
  });

  return rows.map((row, idx) => ({
    ...row,
    rank: idx + 1
  }));
}
