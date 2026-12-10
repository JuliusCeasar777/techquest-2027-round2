/**
 * Tokenize source code into normalized structural tokens for plagiarism detection.
 * Strips comments, collapses string literals/whitespace, and hashes identifiers
 * minimally so simple variable renames or spacing tweaks remain detectable.
 */
export function tokenizeCode(code, language) {
  let cleaned = String(code || '');

  if (language === 'python') {
    cleaned = cleaned.replace(/#[^\n]*/g, ' ');
    cleaned = cleaned.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, ' STR ');
  } else {
    cleaned = cleaned.replace(/\/\*[\s\S]*?\*\//g, ' ');
    cleaned = cleaned.replace(/\/\/[^\n]*/g, ' ');
  }

  cleaned = cleaned.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' STR ');

  const keywords = new Set([
    'if', 'else', 'elif', 'for', 'while', 'return', 'int', 'long', 'float', 'double',
    'char', 'void', 'public', 'static', 'class', 'import', 'include', 'using', 'namespace',
    'def', 'in', 'range', 'print', 'printf', 'scanf', 'cin', 'cout', 'main', 'break',
    'continue', 'switch', 'case', 'true', 'false', 'None', 'null', 'vector', 'string', 'String'
  ]);

  const rawTokens = cleaned.match(/[A-Za-z_][A-Za-z0-9_]*|\d+|==|!=|<=|>=|&&|\|\||[{}()[\];,<>+\-*/%=&|!]/g) || [];
  return rawTokens.map((tok) => {
    if (keywords.has(tok) || !/^[A-Za-z_]/.test(tok)) return tok;
    return 'ID';
  });
}

function buildShingles(tokens, k = 5) {
  const shingles = new Set();
  if (tokens.length < k) {
    if (tokens.length > 0) shingles.add(tokens.join(' '));
    return shingles;
  }
  for (let i = 0; i <= tokens.length - k; i++) {
    shingles.add(tokens.slice(i, i + k).join(' '));
  }
  return shingles;
}

export function computeCodeSimilarity(codeA, codeB, language, starterCode = '') {
  const starterTokens = buildShingles(tokenizeCode(starterCode, language), 5);
  const setA = buildShingles(tokenizeCode(codeA, language), 5);
  const setB = buildShingles(tokenizeCode(codeB, language), 5);

  // Exclude boilerplate shingles identical to starter code so template code doesn't inflate similarity
  for (const s of starterTokens) {
    setA.delete(s);
    setB.delete(s);
  }

  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const s of setA) {
    if (setB.has(s)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : Math.round((intersection / union) * 1000) / 10; // percentage 0..100
}

export function checkSubmissionPlagiarism(db, { participantId, questionId, language, submissionId, code, starterCode, threshold = 75 }) {
  const peers = db.prepare(`
    SELECT s.id, s.participant_id, s.code
    FROM submissions s
    INNER JOIN (
      SELECT participant_id, MAX(id) AS latest_id
      FROM submissions
      WHERE question_id = ? AND language = ? AND is_final_run = 1 AND participant_id != ?
      GROUP BY participant_id
    ) latest ON latest.latest_id = s.id
  `).all(questionId, language, participantId);

  const flags = [];
  const now = Date.now();

  for (const peer of peers) {
    const similarity = computeCodeSimilarity(code, peer.code, language, starterCode);
    if (similarity >= threshold) {
      const [pA, pB, sA, sB] =
        participantId < peer.participant_id
          ? [participantId, peer.participant_id, submissionId, peer.id]
          : [peer.participant_id, participantId, peer.id, submissionId];

      db.prepare(`
        DELETE FROM plagiarism_flags
        WHERE question_id = ? AND participant_a = ? AND participant_b = ?
      `).run(questionId, pA, pB);

      db.prepare(`
        INSERT INTO plagiarism_flags (question_id, language, participant_a, participant_b, submission_a, submission_b, similarity, flagged_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(questionId, language, pA, pB, sA, sB, similarity, now);

      flags.push({ peerId: peer.participant_id, similarity });
    }
  }

  return flags;
}
