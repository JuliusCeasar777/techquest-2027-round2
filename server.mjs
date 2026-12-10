import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDb, getAllSettings, getSetting, setSetting, verifyPassword } from './src/db.mjs';
import { seedDatabase } from './src/seed.mjs';
import {
  signToken,
  makeSessionCookie,
  clearSessionCookie,
  getParticipantAuth,
  getAdminAuth
} from './src/auth.mjs';
import { executeCode, detectLocalRuntimes } from './src/executor.mjs';
import { checkSubmissionPlagiarism, computeCodeSimilarity } from './src/plagiarism.mjs';
import { checkRateLimit, logSecurityEvent, getTimerState, computeLeaderboard } from './src/security.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function getClientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' || pathname === '/round2.html' ? '/index.html' : pathname;
  if (relPath === '/admin') relPath = '/admin.html';
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(fallback) && !pathname.startsWith('/api/')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      fs.createReadStream(fallback).pipe(res);
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  fs.createReadStream(fullPath).pipe(res);
}

function sanitizeQuestionForParticipant(q) {
  const allCases = JSON.parse(q.test_cases_json || '[]');
  const sampleCases = allCases.filter((tc) => tc.isSample);
  return {
    id: q.id,
    stage: q.stage,
    stageName: q.stage_name,
    language: q.language,
    title: q.title,
    difficulty: q.difficulty,
    points: q.points,
    description: q.description,
    inputFormat: q.input_format,
    outputFormat: q.output_format,
    constraints: q.constraints,
    starterCode: q.starter_code,
    sampleInput: q.sample_input,
    sampleOutput: q.sample_output,
    explanation: q.explanation,
    timeLimitMs: q.time_limit_ms,
    totalTestCases: allCases.length,
    sampleCases
  };
}

export function createAppServer({ dbPath } = {}) {
  const db = getDb(dbPath);
  seedDatabase(db);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const ip = getClientIp(req);

    try {
      if (!pathname.startsWith('/api/')) {
        serveStatic(req, res, pathname);
        return;
      }

      // ==================== HEALTH & PUBLIC CONFIG ====================
      if (method === 'GET' && pathname === '/api/health') {
        const runtimes = detectLocalRuntimes();
        const judge0Url = getSetting(db, 'judge0Url', '');
        return sendJson(res, 200, {
          ok: true,
          runtimes,
          judge0Configured: Boolean(judge0Url),
          timestamp: Date.now()
        });
      }

      if (method === 'GET' && pathname === '/api/config') {
        const settings = getAllSettings(db);
        const runtimes = detectLocalRuntimes();
        const qualifiedCount = db.prepare("SELECT COUNT(*) AS c FROM participants WHERE status != 'disqualified'").get().c;
        return sendJson(res, 200, {
          eventTitle: settings.eventTitle || 'TECHQUEST 2027',
          roundSubtitle: settings.roundSubtitle || 'Round 2 — The Grand Coding Finale',
          organizer: settings.organizer || 'Web2Hub Technologies',
          durationMinutes: parseInt(settings.durationMinutes || '75', 10),
          competitionState: settings.competitionState || 'active',
          resultsPublished: settings.resultsPublished === '1',
          strictProctoring: settings.strictProctoring === '1',
          judge0Configured: Boolean(settings.judge0Url),
          qualifiedCount,
          runtimes
        });
      }

      if (method === 'GET' && pathname === '/api/results') {
        const published = getSetting(db, 'resultsPublished', '0') === '1';
        const admin = getAdminAuth(req, db);
        if (!published && !admin) {
          return sendJson(res, 200, {
            published: false,
            message: 'Results are pending organizer verification.'
          });
        }
        const leaderboard = computeLeaderboard(db);
        return sendJson(res, 200, {
          published,
          eventTitle: getSetting(db, 'eventTitle', 'TECHQUEST 2027'),
          organizer: getSetting(db, 'organizer', 'Web2Hub Technologies'),
          winners: leaderboard.slice(0, 3),
          leaderboard
        });
      }

      if (method === 'GET' && pathname.startsWith('/api/certificate/')) {
        const accessCode = decodeURIComponent(pathname.replace('/api/certificate/', '')).trim().toUpperCase();
        const published = getSetting(db, 'resultsPublished', '0') === '1';
        const admin = getAdminAuth(req, db);
        if (!published && !admin) {
          return sendJson(res, 403, { error: 'Certificates will be issued once results are officially published.' });
        }
        const leaderboard = computeLeaderboard(db);
        const entry = leaderboard.find((r) => r.accessCode.toUpperCase() === accessCode);
        if (!entry) return sendJson(res, 404, { error: 'Participant not found on verified leaderboard.' });

        const verificationHash = crypto
          .createHash('sha256')
          .update(`${entry.accessCode}:${entry.name}:${entry.totalScore}:TQ2027`)
          .digest('hex')
          .slice(0, 12)
          .toUpperCase();

        return sendJson(res, 200, {
          certificateId: `W2H-TQ27-${verificationHash}`,
          eventTitle: getSetting(db, 'eventTitle', 'TECHQUEST 2027'),
          roundSubtitle: getSetting(db, 'roundSubtitle', 'Round 2 — The Grand Coding Finale'),
          organizer: getSetting(db, 'organizer', 'Web2Hub Technologies'),
          issuedAt: new Date().toISOString().slice(0, 10),
          participant: entry
        });
      }

      // ==================== PARTICIPANT AUTH ====================
      if (method === 'POST' && pathname === '/api/auth/login') {
        if (!checkRateLimit(`login:${ip}`, 25, 60_000)) {
          return sendJson(res, 429, { error: 'Too many login attempts. Please wait a minute.' });
        }
        const body = await readJsonBody(req);
        const accessCode = String(body.accessCode || '').trim().toUpperCase();
        if (!accessCode) {
          return sendJson(res, 400, { error: 'Qualified Participant Access Code is required.' });
        }

        const participant = db.prepare('SELECT * FROM participants WHERE UPPER(access_code) = ?').get(accessCode);
        if (!participant) {
          logSecurityEvent(db, { eventType: 'INVALID_ACCESS_CODE', severity: 'warn', details: `Code: ${accessCode}`, ipAddress: ip });
          return sendJson(res, 401, { error: 'Invalid or unqualified participant access code.' });
        }

        if (participant.status === 'disqualified') {
          return sendJson(res, 403, {
            error: `Access revoked: ${participant.disqualified_reason || 'Disqualified by organizers.'}`
          });
        }

        // Check existing session lock: allow if cookie already matches current session_token
        const existingAuth = getParticipantAuth(req, db);
        const sameSession = existingAuth?.participant?.id === participant.id && !existingAuth.conflict;

        if (participant.session_token && !sameSession) {
          logSecurityEvent(db, {
            participantId: participant.id,
            eventType: 'MULTI_SESSION_BLOCKED',
            severity: 'high',
            details: 'Attempted concurrent login from another browser/device while session active.',
            ipAddress: ip
          });
          return sendJson(res, 409, {
            error: 'An active session already exists for this participant code on another browser/device. Ask an organizer to unlock your session if needed.'
          });
        }

        const nonce = participant.session_token || crypto.randomBytes(16).toString('hex');
        db.prepare('UPDATE participants SET session_token = ? WHERE id = ?').run(nonce, participant.id);

        logSecurityEvent(db, {
          participantId: participant.id,
          eventType: 'PARTICIPANT_LOGIN',
          severity: 'info',
          details: `Authenticated (${participant.name})`,
          ipAddress: ip
        });

        const token = signToken({
          role: 'participant',
          id: participant.id,
          nonce,
          exp: Date.now() + 1000 * 60 * 60 * 6
        });

        return sendJson(
          res,
          200,
          {
            participant: {
              id: participant.id,
              accessCode: participant.access_code,
              name: participant.name,
              college: participant.college,
              selectedLanguage: participant.selected_language,
              status: participant.status
            },
            timer: getTimerState(db, participant)
          },
          { 'Set-Cookie': makeSessionCookie('tq27_participant', token) }
        );
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const auth = getParticipantAuth(req, db);
        if (auth?.participant && !auth.conflict) {
          db.prepare('UPDATE participants SET session_token = NULL WHERE id = ?').run(auth.participant.id);
        }
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie('tq27_participant') });
      }

      // ==================== PARTICIPANT PROTECTED ROUTES ====================
      if (pathname.startsWith('/api/participant/')) {
        const auth = getParticipantAuth(req, db);
        if (!auth || auth.conflict) {
          return sendJson(res, 401, {
            error: auth?.conflict
              ? 'Session conflict detected. Please re-authenticate or contact the organizer.'
              : 'Authentication required.'
          });
        }
        const participant = auth.participant;
        if (participant.status === 'disqualified') {
          return sendJson(res, 403, { error: 'Your participation has been disqualified by the organizers.' });
        }

        if (method === 'GET' && pathname === '/api/participant/me') {
          const timer = getTimerState(db, participant);
          const leaderboard = computeLeaderboard(db);
          const stats = leaderboard.find((l) => l.participantId === participant.id) || null;
          return sendJson(res, 200, {
            participant: {
              id: participant.id,
              accessCode: participant.access_code,
              name: participant.name,
              college: participant.college,
              selectedLanguage: participant.selected_language,
              status: participant.status
            },
            timer,
            stats,
            competitionState: getSetting(db, 'competitionState', 'active')
          });
        }

        if (method === 'POST' && pathname === '/api/participant/select-language') {
          const compState = getSetting(db, 'competitionState', 'active');
          if (compState !== 'active') {
            return sendJson(res, 403, { error: `Competition is currently ${compState}.` });
          }

          const body = await readJsonBody(req);
          const language = String(body.language || '').trim().toLowerCase();
          if (!['c', 'java', 'python'].includes(language)) {
            return sendJson(res, 400, { error: 'Invalid language. Choose C, Java, or Python.' });
          }

          if (participant.selected_language) {
            return sendJson(res, 409, {
              error: `Language is permanently locked to ${participant.selected_language.toUpperCase()} for this round.`
            });
          }

          const now = Date.now();
          db.prepare(`
            UPDATE participants
            SET selected_language = ?, started_at = COALESCE(started_at, ?), status = 'competing'
            WHERE id = ?
          `).run(language, now, participant.id);

          logSecurityEvent(db, {
            participantId: participant.id,
            eventType: 'LANGUAGE_LOCKED',
            severity: 'info',
            details: `Locked language: ${language.toUpperCase()}`,
            ipAddress: ip
          });

          const updated = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant.id);
          return sendJson(res, 200, {
            selectedLanguage: updated.selected_language,
            timer: getTimerState(db, updated)
          });
        }

        if (method === 'GET' && pathname === '/api/participant/challenges') {
          if (!participant.selected_language) {
            return sendJson(res, 400, { error: 'Please select and lock your programming language first.' });
          }
          const rows = db.prepare(`
            SELECT * FROM questions
            WHERE language = ?
            ORDER BY stage ASC, id ASC
          `).all(participant.selected_language);

          const latestSubStmt = db.prepare(`
            SELECT code, status, passed_cases, total_cases, score, max_score, submitted_at, is_final_run
            FROM submissions
            WHERE participant_id = ? AND question_id = ?
            ORDER BY id DESC LIMIT 1
          `);
          const bestSubStmt = db.prepare(`
            SELECT status, passed_cases, total_cases, score, max_score
            FROM submissions
            WHERE participant_id = ? AND question_id = ? AND is_final_run = 1
            ORDER BY score DESC, passed_cases DESC LIMIT 1
          `);
          const historyStmt = db.prepare(`
            SELECT id, status, passed_cases, total_cases, score, max_score, execution_ms, submitted_at, is_final_run
            FROM submissions
            WHERE participant_id = ? AND question_id = ?
            ORDER BY id DESC LIMIT 10
          `);

          const challenges = rows.map((q) => {
            const latest = latestSubStmt.get(participant.id, q.id);
            const best = bestSubStmt.get(participant.id, q.id);
            const history = historyStmt.all(participant.id, q.id);
            return {
              ...sanitizeQuestionForParticipant(q),
              latestCode: latest ? latest.code : q.starter_code,
              bestSubmission: best || null,
              history
            };
          });

          return sendJson(res, 200, {
            language: participant.selected_language,
            timer: getTimerState(db, participant),
            challenges
          });
        }

        if (method === 'POST' && (pathname === '/api/participant/run' || pathname === '/api/participant/submit')) {
          const isSubmit = pathname === '/api/participant/submit';
          if (!checkRateLimit(`exec:${participant.id}`, 18, 60_000)) {
            return sendJson(res, 429, { error: 'Execution rate limit reached. Please wait a few seconds before running again.' });
          }

          const compState = getSetting(db, 'competitionState', 'active');
          if (compState !== 'active') {
            return sendJson(res, 403, { error: `Competition is ${compState}. Submissions are disabled.` });
          }

          const timer = getTimerState(db, participant);
          if (timer.finished) {
            return sendJson(res, 403, { error: 'You have already finalized your Round 2 submission.' });
          }
          if (timer.expired) {
            return sendJson(res, 403, { error: 'Time has expired for your Round 2 session.' });
          }

          if (!participant.selected_language) {
            return sendJson(res, 400, { error: 'Select your programming language before running code.' });
          }

          const body = await readJsonBody(req);
          const questionId = Number(body.questionId);
          const code = String(body.code || '');
          const customInput = body.customInput != null ? String(body.customInput) : null;

          const question = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId);
          if (!question) {
            return sendJson(res, 404, { error: 'Challenge not found.' });
          }
          if (question.language !== participant.selected_language) {
            logSecurityEvent(db, {
              participantId: participant.id,
              eventType: 'LANGUAGE_BYPASS_ATTEMPT',
              severity: 'high',
              details: `Attempted Q${questionId} (${question.language}) while locked to ${participant.selected_language}`,
              ipAddress: ip
            });
            return sendJson(res, 403, { error: 'Challenge language does not match your locked competition language.' });
          }

          const allTests = JSON.parse(question.test_cases_json || '[]');
          let casesToRun;
          if (isSubmit) {
            casesToRun = allTests;
          } else if (customInput !== null && customInput !== '') {
            casesToRun = [{ input: customInput, expectedOutput: null, isSample: true, weight: 1 }];
          } else {
            casesToRun = allTests.filter((t) => t.isSample);
            if (casesToRun.length === 0) casesToRun = allTests.slice(0, 1);
          }

          const judge0Url = getSetting(db, 'judge0Url', '');
          const judge0ApiKey = getSetting(db, 'judge0ApiKey', '');
          const execRes = await executeCode({
            language: participant.selected_language,
            code,
            testCases: casesToRun,
            timeLimitMs: question.time_limit_ms || 3000,
            judge0Url,
            judge0ApiKey
          });

          if (execRes.systemError) {
            return sendJson(res, 503, { error: execRes.systemError, engine: execRes.engine });
          }

          let status = 'Accepted';
          let passedCases = 0;
          let totalWeight = 0;
          let earnedWeight = 0;

          if (execRes.compileError) {
            status = 'Compilation Error';
          } else {
            for (const r of execRes.results) {
              const w = r.weight || 1;
              totalWeight += w;
              if (r.passed) {
                passedCases += 1;
                earnedWeight += w;
              }
            }
            if (customInput !== null && customInput !== '' && !isSubmit) {
              status = execRes.results[0]?.runtimeError ? 'Runtime Error' : 'Custom Run Complete';
            } else if (passedCases === casesToRun.length && casesToRun.length > 0) {
              status = 'Accepted';
            } else if (passedCases > 0) {
              status = 'Partial Credit';
            } else if (execRes.results.some((r) => r.timedOut)) {
              status = 'Time Limit Exceeded';
            } else if (execRes.results.some((r) => r.runtimeError)) {
              status = 'Runtime Error';
            } else {
              status = 'Wrong Answer';
            }
          }

          const score =
            isSubmit && totalWeight > 0
              ? Math.round((question.points * (earnedWeight / totalWeight)) * 100) / 100
              : 0;

          const subInsert = db.prepare(`
            INSERT INTO submissions (
              participant_id, question_id, language, code, status,
              passed_cases, total_cases, score, max_score, execution_ms,
              details_json, submitted_at, is_final_run
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            participant.id,
            question.id,
            participant.selected_language,
            code,
            status,
            passedCases,
            casesToRun.length,
            score,
            question.points,
            execRes.totalMs || 0,
            JSON.stringify({ compileError: execRes.compileError || '', results: execRes.results }),
            Date.now(),
            isSubmit ? 1 : 0
          );

          let plagiarismFlags = [];
          if (isSubmit) {
            plagiarismFlags = checkSubmissionPlagiarism(db, {
              participantId: participant.id,
              questionId: question.id,
              language: participant.selected_language,
              submissionId: Number(subInsert.lastInsertRowid),
              code,
              starterCode: question.starter_code
            });
          }

          // Always return exact actualOutput & error diagnostics for participant's code,
          // while keeping hidden test case inputs & expected answers concealed.
          const safeResults = execRes.results.map((r) => ({
            index: r.index,
            isSample: r.isSample,
            passed: r.passed,
            timedOut: r.timedOut,
            exitCode: r.exitCode,
            runtimeError: r.runtimeError,
            diagnosis: r.diagnosis || null,
            durationMs: r.durationMs,
            input: r.isSample ? r.input : undefined,
            expectedOutput: r.isSample ? r.expectedOutput : undefined,
            actualOutput: r.actualOutput,
            stderr: r.stderr || ''
          }));

          return sendJson(res, 200, {
            isSubmit,
            engine: execRes.engine,
            status,
            compileError: execRes.compileError || '',
            compileDiagnosis: execRes.compileDiagnosis || null,
            passedCases,
            totalCases: casesToRun.length,
            score,
            maxScore: question.points,
            executionMs: execRes.totalMs || 0,
            results: safeResults,
            plagiarismFlagged: plagiarismFlags.length > 0
          });
        }

        if (method === 'POST' && pathname === '/api/participant/finish') {
          const now = Date.now();
          db.prepare(`
            UPDATE participants
            SET finished_at = COALESCE(finished_at, ?), status = 'submitted'
            WHERE id = ?
          `).run(now, participant.id);

          logSecurityEvent(db, {
            participantId: participant.id,
            eventType: 'FINAL_FINISH',
            severity: 'info',
            details: 'Participant finalized Round 2 attempt.',
            ipAddress: ip
          });

          const updated = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant.id);
          return sendJson(res, 200, {
            finished: true,
            timer: getTimerState(db, updated)
          });
        }

        if (method === 'POST' && pathname === '/api/participant/security-event') {
          const body = await readJsonBody(req);
          const eventType = String(body.eventType || 'CLIENT_EVENT').slice(0, 64);
          const details = String(body.details || '').slice(0, 300);
          const severity = ['TAB_SWITCH', 'PASTE_BURST', 'DEVTOOLS_ATTEMPT', 'FULLSCREEN_EXIT'].includes(eventType)
            ? 'warn'
            : 'info';

          logSecurityEvent(db, {
            participantId: participant.id,
            eventType,
            severity,
            details,
            ipAddress: ip
          });

          const count = db.prepare(
            "SELECT COUNT(*) AS c FROM security_logs WHERE participant_id = ? AND severity IN ('warn', 'high')"
          ).get(participant.id).c;

          return sendJson(res, 200, { recorded: true, warningCount: count });
        }
      }

      // ==================== ADMIN AUTH & DASHBOARD ====================
      if (method === 'POST' && pathname === '/api/admin/login') {
        if (!checkRateLimit(`admin-login:${ip}`, 15, 60_000)) {
          return sendJson(res, 429, { error: 'Too many admin login attempts.' });
        }
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
        if (!admin || !verifyPassword(password, admin.password_hash)) {
          logSecurityEvent(db, { eventType: 'ADMIN_LOGIN_FAILED', severity: 'high', details: `User: ${username}`, ipAddress: ip });
          return sendJson(res, 401, { error: 'Invalid organizer credentials.' });
        }
        const token = signToken({
          role: 'admin',
          id: admin.id,
          exp: Date.now() + 1000 * 60 * 60 * 12
        });
        return sendJson(
          res,
          200,
          { admin: { id: admin.id, username: admin.username, displayName: admin.display_name } },
          { 'Set-Cookie': makeSessionCookie('tq27_admin', token, 60 * 60 * 12) }
        );
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie('tq27_admin') });
      }

      if (pathname.startsWith('/api/admin/')) {
        const admin = getAdminAuth(req, db);
        if (!admin) {
          return sendJson(res, 401, { error: 'Organizer admin authentication required.' });
        }

        if (method === 'GET' && pathname === '/api/admin/overview') {
          const settings = getAllSettings(db);
          const runtimes = detectLocalRuntimes();
          const participants = db.prepare('SELECT * FROM participants ORDER BY id ASC').all();
          const questions = db.prepare('SELECT * FROM questions ORDER BY stage ASC, language ASC, id ASC').all();
          const leaderboard = computeLeaderboard(db);

          const recentSubmissions = db.prepare(`
            SELECT s.id, s.participant_id, p.name AS participant_name, p.access_code,
                   s.question_id, q.stage, q.stage_name, q.title AS question_title,
                   s.language, s.status, s.passed_cases, s.total_cases, s.score, s.max_score,
                   s.execution_ms, s.submitted_at, s.is_final_run
            FROM submissions s
            JOIN participants p ON p.id = s.participant_id
            JOIN questions q ON q.id = s.question_id
            ORDER BY s.id DESC LIMIT 80
          `).all();

          const securityLogs = db.prepare(`
            SELECT l.*, p.name AS participant_name, p.access_code
            FROM security_logs l
            LEFT JOIN participants p ON p.id = l.participant_id
            ORDER BY l.id DESC LIMIT 120
          `).all();

          const plagiarismFlags = db.prepare(`
            SELECT pf.*,
                   pa.name AS name_a, pa.access_code AS code_a,
                   pb.name AS name_b, pb.access_code AS code_b,
                   q.title AS question_title, q.stage_name
            FROM plagiarism_flags pf
            JOIN participants pa ON pa.id = pf.participant_a
            JOIN participants pb ON pb.id = pf.participant_b
            JOIN questions q ON q.id = pf.question_id
            ORDER BY pf.similarity DESC, pf.flagged_at DESC
          `).all();

          return sendJson(res, 200, {
            admin,
            settings,
            runtimes,
            participants: participants.map((p) => ({
              ...p,
              sessionActive: Boolean(p.session_token),
              timer: getTimerState(db, p)
            })),
            questions: questions.map((q) => ({
              ...q,
              testCases: JSON.parse(q.test_cases_json || '[]')
            })),
            leaderboard,
            recentSubmissions,
            securityLogs,
            plagiarismFlags
          });
        }

        if (method === 'PUT' && pathname === '/api/admin/settings') {
          const body = await readJsonBody(req);
          const allowed = [
            'eventTitle', 'roundSubtitle', 'organizer', 'durationMinutes',
            'competitionState', 'resultsPublished', 'strictProctoring',
            'judge0Url', 'judge0ApiKey'
          ];
          for (const key of allowed) {
            if (body[key] !== undefined) {
              setSetting(db, key, body[key]);
            }
          }
          return sendJson(res, 200, { ok: true, settings: getAllSettings(db) });
        }

        if (method === 'POST' && pathname === '/api/admin/participants') {
          const body = await readJsonBody(req);
          const accessCode = String(body.accessCode || '').trim().toUpperCase();
          const name = String(body.name || '').trim();
          const college = String(body.college || '').trim();
          const email = String(body.email || '').trim();
          if (!accessCode || !name) {
            return sendJson(res, 400, { error: 'Access code and participant name are required.' });
          }
          try {
            const info = db.prepare(
              'INSERT INTO participants (access_code, name, college, email, created_at) VALUES (?, ?, ?, ?, ?)'
            ).run(accessCode, name, college, email, Date.now());
            return sendJson(res, 201, { id: Number(info.lastInsertRowid), accessCode, name });
          } catch (err) {
            return sendJson(res, 409, { error: 'Access code already exists.' });
          }
        }

        if (method === 'POST' && pathname.match(/^\/api\/admin\/participants\/\d+\/action$/)) {
          const id = Number(pathname.split('/')[4]);
          const body = await readJsonBody(req);
          const action = String(body.action || '');
          const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(id);
          if (!participant) return sendJson(res, 404, { error: 'Participant not found.' });

          if (action === 'unlock-session') {
            db.prepare('UPDATE participants SET session_token = NULL WHERE id = ?').run(id);
          } else if (action === 'reset-attempt') {
            db.prepare('DELETE FROM submissions WHERE participant_id = ?').run(id);
            db.prepare('DELETE FROM plagiarism_flags WHERE participant_a = ? OR participant_b = ?').run(id, id);
            db.prepare(`
              UPDATE participants
              SET selected_language = NULL, started_at = NULL, finished_at = NULL,
                  session_token = NULL, status = 'qualified', disqualified_reason = '', verified_rank = NULL
              WHERE id = ?
            `).run(id);
          } else if (action === 'disqualify') {
            db.prepare(`
              UPDATE participants
              SET status = 'disqualified', disqualified_reason = ?, session_token = NULL
              WHERE id = ?
            `).run(String(body.reason || 'Rule violation'), id);
          } else if (action === 'reinstate') {
            db.prepare(`
              UPDATE participants
              SET status = CASE WHEN finished_at IS NOT NULL THEN 'submitted' WHEN started_at IS NOT NULL THEN 'competing' ELSE 'qualified' END,
                  disqualified_reason = ''
              WHERE id = ?
            `).run(id);
          } else {
            return sendJson(res, 400, { error: 'Unknown participant action.' });
          }

          logSecurityEvent(db, {
            participantId: id,
            eventType: `ADMIN_${action.toUpperCase()}`,
            severity: 'info',
            details: `By ${admin.username}`,
            ipAddress: ip
          });

          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/admin/participants/import') {
          const body = await readJsonBody(req);
          const entries = Array.isArray(body.participants) ? body.participants : [];
          if (entries.length === 0) {
            return sendJson(res, 400, { error: 'Provide at least one participant record to import.' });
          }
          const insertStmt = db.prepare(
            'INSERT OR IGNORE INTO participants (access_code, name, college, email, created_at) VALUES (?, ?, ?, ?, ?)'
          );
          const now = Date.now();
          let imported = 0;
          let skipped = 0;
          for (const item of entries) {
            const code = String(item.accessCode || '').trim().toUpperCase();
            const name = String(item.name || '').trim();
            const college = String(item.college || '').trim();
            const email = String(item.email || '').trim();
            if (!code || !name) {
              skipped++;
              continue;
            }
            const info = insertStmt.run(code, name, college, email, now);
            if (info.changes > 0) imported++;
            else skipped++;
          }
          return sendJson(res, 200, { ok: true, imported, skipped });
        }

        if (method === 'POST' && pathname === '/api/admin/questions') {
          const body = await readJsonBody(req);
          const stage = Number(body.stage || 1);
          const stageMap = { 1: 'Bug Hunt', 2: 'Logic Breaker', 3: 'Code Master' };
          const language = String(body.language || 'python').toLowerCase();
          const testCases = Array.isArray(body.testCases) ? body.testCases : [];
          if (!body.title || !body.description || !['c', 'java', 'python'].includes(language)) {
            return sendJson(res, 400, { error: 'Title, description, and valid language (c, java, python) are required.' });
          }
          const info = db.prepare(`
            INSERT INTO questions (
              stage, stage_name, language, title, difficulty, points,
              description, input_format, output_format, constraints,
              starter_code, sample_input, sample_output, explanation,
              test_cases_json, time_limit_ms, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            stage,
            body.stageName || stageMap[stage] || 'Challenge',
            language,
            body.title,
            body.difficulty || 'Medium',
            Number(body.points || 100),
            body.description,
            body.inputFormat || '',
            body.outputFormat || '',
            body.constraints || '',
            body.starterCode || '',
            body.sampleInput || (testCases[0]?.input || ''),
            body.sampleOutput || (testCases[0]?.expectedOutput || ''),
            body.explanation || '',
            JSON.stringify(testCases),
            Number(body.timeLimitMs || 3000),
            Date.now()
          );
          return sendJson(res, 201, { id: Number(info.lastInsertRowid) });
        }

        if (method === 'PUT' && pathname.match(/^\/api\/admin\/questions\/\d+$/)) {
          const id = Number(pathname.split('/')[4]);
          const body = await readJsonBody(req);
          const existing = db.prepare('SELECT * FROM questions WHERE id = ?').get(id);
          if (!existing) return sendJson(res, 404, { error: 'Question not found.' });

          const testCases = Array.isArray(body.testCases)
            ? body.testCases
            : JSON.parse(existing.test_cases_json || '[]');

          db.prepare(`
            UPDATE questions SET
              stage = ?, stage_name = ?, language = ?, title = ?, difficulty = ?, points = ?,
              description = ?, input_format = ?, output_format = ?, constraints = ?,
              starter_code = ?, sample_input = ?, sample_output = ?, explanation = ?,
              test_cases_json = ?, time_limit_ms = ?
            WHERE id = ?
          `).run(
            Number(body.stage ?? existing.stage),
            body.stageName ?? existing.stage_name,
            body.language ?? existing.language,
            body.title ?? existing.title,
            body.difficulty ?? existing.difficulty,
            Number(body.points ?? existing.points),
            body.description ?? existing.description,
            body.inputFormat ?? existing.input_format,
            body.outputFormat ?? existing.output_format,
            body.constraints ?? existing.constraints,
            body.starterCode ?? existing.starter_code,
            body.sampleInput ?? existing.sample_input,
            body.sampleOutput ?? existing.sample_output,
            body.explanation ?? existing.explanation,
            JSON.stringify(testCases),
            Number(body.timeLimitMs ?? existing.time_limit_ms),
            id
          );
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'DELETE' && pathname.match(/^\/api\/admin\/questions\/\d+$/)) {
          const id = Number(pathname.split('/')[4]);
          db.prepare('DELETE FROM questions WHERE id = ?').run(id);
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'GET' && pathname.match(/^\/api\/admin\/submissions\/\d+$/)) {
          const id = Number(pathname.split('/')[4]);
          const sub = db.prepare(`
            SELECT s.*, p.name AS participant_name, p.access_code, q.title AS question_title, q.stage_name
            FROM submissions s
            JOIN participants p ON p.id = s.participant_id
            JOIN questions q ON q.id = s.question_id
            WHERE s.id = ?
          `).get(id);
          if (!sub) return sendJson(res, 404, { error: 'Submission not found.' });
          return sendJson(res, 200, {
            ...sub,
            details: JSON.parse(sub.details_json || '{}')
          });
        }

        if (method === 'POST' && pathname === '/api/admin/plagiarism/scan') {
          db.prepare('DELETE FROM plagiarism_flags').run();
          const questions = db.prepare('SELECT id, language, starter_code FROM questions').all();
          let flagsCreated = 0;

          for (const q of questions) {
            const subs = db.prepare(`
              SELECT s.id, s.participant_id, s.code
              FROM submissions s
              INNER JOIN (
                SELECT participant_id, MAX(id) AS latest_id
                FROM submissions
                WHERE question_id = ? AND is_final_run = 1
                GROUP BY participant_id
              ) latest ON latest.latest_id = s.id
            `).all(q.id);

            for (let i = 0; i < subs.length; i++) {
              for (let j = i + 1; j < subs.length; j++) {
                const sim = computeCodeSimilarity(subs[i].code, subs[j].code, q.language, q.starter_code);
                if (sim >= 70) {
                  db.prepare(`
                    INSERT INTO plagiarism_flags (question_id, language, participant_a, participant_b, submission_a, submission_b, similarity, flagged_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                  `).run(q.id, q.language, subs[i].participant_id, subs[j].participant_id, subs[i].id, subs[j].id, sim, Date.now());
                  flagsCreated++;
                }
              }
            }
          }
          return sendJson(res, 200, { ok: true, flagsCreated });
        }

        if (method === 'POST' && pathname === '/api/admin/results/verify') {
          const body = await readJsonBody(req);
          if (Array.isArray(body.overrides)) {
            const stmt = db.prepare('UPDATE participants SET verified_rank = ? WHERE id = ?');
            for (const o of body.overrides) {
              stmt.run(o.rank != null ? Number(o.rank) : null, Number(o.participantId));
            }
          }
          if (body.publish !== undefined) {
            setSetting(db, 'resultsPublished', body.publish ? '1' : '0');
          }
          return sendJson(res, 200, {
            ok: true,
            resultsPublished: getSetting(db, 'resultsPublished', '0') === '1',
            leaderboard: computeLeaderboard(db)
          });
        }
      }

      return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
    } catch (err) {
      const status = err.status || 500;
      return sendJson(res, status, { error: err.message || 'Internal server error' });
    }
  });

  return { server, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createAppServer();
  server.listen(port, () => {
    console.log(`TECHQUEST 2027 Round 2 server running at http://localhost:${port}`);
    console.log(`Organizer Admin Portal available at http://localhost:${port}/admin`);
  });
}
