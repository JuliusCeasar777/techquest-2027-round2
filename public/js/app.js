const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  participant: null,
  timer: null,
  timerInterval: null,
  selectedLangChoice: null,
  challenges: [],
  activeIdx: 0,
  codeDrafts: new Map(),
  monacoEditor: null,
  monacoReady: false,
  previousView: 'entrance',
  proctoringBound: false,
  lastConsoleText: ''
};

const FILE_NAMES = {
  c: 'solution.c',
  java: 'Main.java',
  python: 'solution.py'
};

const MONACO_LANGS = {
  c: 'c',
  java: 'java',
  python: 'python'
};

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function draftKey(questionId) {
  const code = state.participant?.accessCode || 'anon';
  return `tq27_draft_${code}_${questionId}`;
}

function saveLocalDraft(questionId, code) {
  try {
    localStorage.setItem(draftKey(questionId), code);
    const badge = $('draftSavedBadge');
    if (badge) {
      badge.textContent = '● Saved';
      clearTimeout(badge._t);
      badge._t = setTimeout(() => { badge.textContent = ''; }, 1600);
    }
  } catch {
    // ignore storage quota
  }
}

function loadLocalDraft(questionId) {
  try {
    return localStorage.getItem(draftKey(questionId));
  } catch {
    return null;
  }
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function showView(viewId) {
  const views = ['viewEntrance', 'viewLogin', 'viewLanguage', 'viewArena', 'viewResults'];
  for (const id of views) {
    $(id).classList.toggle('hidden', id !== viewId);
  }
  $('mainTopbar').classList.toggle('hidden', viewId === 'viewArena');
  $('landingNavLinks').classList.toggle('hidden', viewId !== 'viewEntrance');
}

function showToast(msg) {
  const toast = $('integrityToast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toast.classList.add('hidden'), 4000);
}

function playEntranceCurtain() {
  const curtain = $('introCurtain');
  if (!curtain) return;
  try {
    if (sessionStorage.getItem('tq27_intro_seen') === '1') return;
    sessionStorage.setItem('tq27_intro_seen', '1');
  } catch {
    // ignore
  }
  curtain.classList.remove('hidden');
  setTimeout(() => {
    curtain.classList.add('fade-out');
    setTimeout(() => curtain.classList.add('hidden'), 650);
  }, 1150);
}

async function loadConfig() {
  try {
    state.config = await api('/api/config');
    $('heroEventTitle').textContent = state.config.eventTitle || 'TECHQUEST 2027';
    $('heroSubtitle').textContent = state.config.roundSubtitle || 'Round 2 — The Grand Coding Finale';
    $('heroDuration').textContent = `${state.config.durationMinutes || 75} Mins`;

    const compState = (state.config.competitionState || 'active').toUpperCase();
    $('topStatusPill').innerHTML = `<span class="live-pill__dot"></span>Round 2 ${escapeHtml(compState === 'ACTIVE' ? 'Live' : compState)}`;
  } catch {
    // ignore
  }
}

// ==================== MONACO / FALLBACK EDITOR & INLINE ERROR MARKERS ====================
function getCurrentCode() {
  if (state.monacoReady && state.monacoEditor) {
    return state.monacoEditor.getValue();
  }
  return $('fallbackTextarea').value;
}

function clearEditorMarkers() {
  if (state.monacoReady && state.monacoEditor && window.monaco) {
    const model = state.monacoEditor.getModel();
    if (model) window.monaco.editor.setModelMarkers(model, 'techquest-judge', []);
  }
}

function setEditorErrorMarker(lineNumber, message) {
  if (!lineNumber || !state.monacoReady || !state.monacoEditor || !window.monaco) return;
  const model = state.monacoEditor.getModel();
  if (!model) return;
  const clampedLine = Math.min(Math.max(1, Number(lineNumber)), model.getLineCount());
  const maxCol = model.getLineMaxColumn(clampedLine);
  window.monaco.editor.setModelMarkers(model, 'techquest-judge', [
    {
      startLineNumber: clampedLine,
      startColumn: 1,
      endLineNumber: clampedLine,
      endColumn: maxCol,
      message: String(message || 'Error on this line'),
      severity: window.monaco.MarkerSeverity.Error
    }
  ]);
  state.monacoEditor.revealLineInCenter(clampedLine);
}

function setCurrentCode(code, language) {
  clearEditorMarkers();
  if (state.monacoReady && state.monacoEditor) {
    const model = state.monacoEditor.getModel();
    if (model && window.monaco) {
      window.monaco.editor.setModelLanguage(model, MONACO_LANGS[language] || 'plaintext');
    }
    state.monacoEditor.setValue(code);
  } else {
    $('fallbackTextarea').value = code;
    updateFallbackLineNumbers();
  }
}

function updateFallbackLineNumbers() {
  const lines = ($('fallbackTextarea').value || '').split('\n').length;
  $('fallbackLines').innerHTML = Array.from({ length: Math.max(1, lines) }, (_, i) => i + 1).join('<br>');
}

function initEditor(initialCode, language) {
  if (state.monacoReady || state._monacoLoading) {
    setCurrentCode(initialCode, language);
    return;
  }
  state._monacoLoading = true;

  const enableFallback = () => {
    $('monacoHost').classList.add('hidden');
    $('fallbackEditorWrap').classList.remove('hidden');
    $('fallbackTextarea').value = initialCode;
    updateFallbackLineNumbers();
  };

  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs/loader.js';
  script.async = true;

  const fallbackTimer = setTimeout(() => {
    if (!state.monacoReady) enableFallback();
  }, 4500);

  script.onload = () => {
    if (!window.require) {
      clearTimeout(fallbackTimer);
      enableFallback();
      return;
    }
    window.require.config({ paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' } });
    window.require(['vs/editor/editor.main'], () => {
      clearTimeout(fallbackTimer);
      $('fallbackEditorWrap').classList.add('hidden');
      $('monacoHost').classList.remove('hidden');

      const activeQ = state.challenges[state.activeIdx];
      const latestCode = activeQ ? (state.codeDrafts.get(activeQ.id) ?? activeQ.latestCode) : initialCode;

      state.monacoEditor = window.monaco.editor.create($('monacoHost'), {
        value: latestCode,
        language: MONACO_LANGS[language] || 'python',
        theme: 'vs',
        automaticLayout: true,
        fontSize: Number($('fontSizeSelect').value) || 14,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        padding: { top: 12, bottom: 12 },
        tabSize: 4
      });

      state.monacoEditor.onDidChangeModelContent(() => {
        clearEditorMarkers();
        const q = state.challenges[state.activeIdx];
        if (q) {
          const val = state.monacoEditor.getValue();
          state.codeDrafts.set(q.id, val);
          saveLocalDraft(q.id, val);
        }
      });

      state.monacoEditor.addCommand(window.monaco.KeyMod.CtrlCmd | window.monaco.KeyCode.Enter, () => {
        runOrSubmit(false);
      });
      state.monacoEditor.addCommand(window.monaco.KeyMod.CtrlCmd | window.monaco.KeyMod.Shift | window.monaco.KeyCode.Enter, () => {
        runOrSubmit(true);
      });

      state.monacoReady = true;
    }, () => {
      clearTimeout(fallbackTimer);
      enableFallback();
    });
  };

  script.onerror = () => {
    clearTimeout(fallbackTimer);
    enableFallback();
  };

  document.head.appendChild(script);
}

$('fallbackTextarea').addEventListener('input', () => {
  updateFallbackLineNumbers();
  const q = state.challenges[state.activeIdx];
  if (q) {
    const val = $('fallbackTextarea').value;
    state.codeDrafts.set(q.id, val);
    saveLocalDraft(q.id, val);
  }
});

$('fallbackTextarea').addEventListener('scroll', () => {
  $('fallbackLines').scrollTop = $('fallbackTextarea').scrollTop;
});

$('fallbackTextarea').addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const ta = e.target;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + '    ' + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = start + 4;
    updateFallbackLineNumbers();
  }
});

// ==================== DRAGGABLE IDE SPLITTERS ====================
function initSplitters() {
  const splitV = $('splitterV');
  const problemPane = $('problemPane');
  const splitContainer = $('arenaSplit');

  splitV.addEventListener('mousedown', (e) => {
    e.preventDefault();
    splitV.classList.add('dragging');
    const onMove = (ev) => {
      const rect = splitContainer.getBoundingClientRect();
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.min(62, Math.max(26, pct));
      problemPane.style.width = `${clamped}%`;
    };
    const onUp = () => {
      splitV.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  const splitH = $('splitterH');
  const term = $('terminalDrawer');
  splitH.addEventListener('mousedown', (e) => {
    e.preventDefault();
    splitH.classList.add('dragging');
    const startY = e.clientY;
    const startH = term.getBoundingClientRect().height;
    const onMove = (ev) => {
      const nextH = Math.min(window.innerHeight * 0.65, Math.max(130, startH + (startY - ev.clientY)));
      term.style.height = `${nextH}px`;
    };
    const onUp = () => {
      splitH.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}
initSplitters();

document.addEventListener('keydown', (e) => {
  if ($('viewArena').classList.contains('hidden')) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    runOrSubmit(Boolean(e.shiftKey));
  } else if (e.altKey && ['1', '2', '3'].includes(e.key)) {
    const idx = Number(e.key) - 1;
    if (state.challenges[idx]) {
      e.preventDefault();
      switchChallenge(idx);
    }
  }
});

// ==================== TIMER & SILENT PROCTORING ====================
function startCountdownLoop(timerData) {
  clearInterval(state.timerInterval);
  if (!timerData || !timerData.started) return;

  const targetEnd = Date.now() + timerData.remainingMs;

  const tick = () => {
    const rem = Math.max(0, targetEnd - Date.now());
    const badge = $('arenaTimerBadge');
    badge.textContent = formatDuration(rem);
    badge.classList.toggle('warn', rem <= 10 * 60 * 1000 && rem > 3 * 60 * 1000);
    badge.classList.toggle('danger', rem <= 3 * 60 * 1000);

    if (rem <= 0) {
      clearInterval(state.timerInterval);
      $('runCodeBtn').disabled = true;
      $('submitCodeBtn').disabled = true;
      $('submissionStatusLine').textContent = 'Time expired — submissions are locked.';
      showToast('Competition time has ended.');
    }
  };

  tick();
  state.timerInterval = setInterval(tick, 1000);
}

function bindProctoringListeners() {
  if (state.proctoringBound) return;
  state.proctoringBound = true;

  const reportEvent = async (eventType, details) => {
    if ($('viewArena').classList.contains('hidden')) return;
    try {
      await api('/api/participant/security-event', {
        method: 'POST',
        body: JSON.stringify({ eventType, details })
      });
    } catch {
      // ignore
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !$('viewArena').classList.contains('hidden')) {
      showToast('Please stay in the competition tab during Round 2.');
      reportEvent('TAB_SWITCH', 'Participant switched browser tab or minimized window.');
    }
  });

  window.addEventListener('blur', () => {
    if (!$('viewArena').classList.contains('hidden')) {
      reportEvent('WINDOW_BLUR', 'Arena window lost focus.');
    }
  });

  document.addEventListener('paste', (e) => {
    if ($('viewArena').classList.contains('hidden')) return;
    const text = e.clipboardData?.getData('text') || '';
    if (text.length > 140) {
      showToast('Large external paste recorded.');
      reportEvent('PASTE_BURST', `Pasted ${text.length} characters into editor.`);
    }
  });
}

// ==================== ARENA RENDERING ====================
function switchPaneSubtab(tab) {
  document.querySelectorAll('.pane-subtab').forEach((b) => b.classList.toggle('active', b.dataset.panetab === tab));
  $('paneTabProblem').classList.toggle('hidden', tab !== 'problem');
  $('paneTabSubmissions').classList.toggle('hidden', tab !== 'submissions');
}

document.querySelectorAll('.pane-subtab').forEach((btn) => {
  btn.onclick = () => switchPaneSubtab(btn.dataset.panetab);
});

function renderStepper() {
  const container = $('stageStepper');
  container.innerHTML = '';
  let totalScore = 0;
  let maxTotal = 0;

  state.challenges.forEach((ch, idx) => {
    maxTotal += ch.points;
    const best = ch.bestSubmission;
    if (best) totalScore += best.score;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `stage-tab${idx === state.activeIdx ? ' active' : ''}`;

    const dot = document.createElement('span');
    dot.className = 'stage-dot';
    if (best && best.passed_cases === best.total_cases && best.total_cases > 0) {
      dot.classList.add('solved');
    } else if (best && best.score > 0) {
      dot.classList.add('partial');
    }

    const label = document.createElement('span');
    label.textContent = `${ch.stage}. ${ch.stageName}`;
    btn.append(dot, label);
    btn.onclick = () => switchChallenge(idx);
    container.appendChild(btn);
  });

  $('arenaScoreBadge').textContent = `Score: ${Math.round(totalScore * 100) / 100} / ${maxTotal || 500}`;
}

function renderActiveChallenge() {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;

  $('probStageTag').textContent = `Stage ${ch.stage} · ${ch.stageName}`;
  $('probDiffTag').textContent = ch.difficulty;
  $('probPointsTag').textContent = `${ch.points} Points`;
  $('probTitle').textContent = ch.title;
  $('probDesc').textContent = ch.description;
  $('probInputFmt').textContent = ch.inputFormat;
  $('probOutputFmt').textContent = ch.outputFormat;
  $('probConstraints').textContent = ch.constraints;
  $('probSampleIn').textContent = ch.sampleInput;
  $('probSampleOut').textContent = ch.sampleOutput;
  $('probExplanationWrap').textContent = ch.explanation ? `Hint: ${ch.explanation}` : '';

  const bestEl = $('probBestStatus');
  if (ch.bestSubmission) {
    bestEl.classList.remove('hidden');
    bestEl.innerHTML = `<strong>Best Score:</strong> ${escapeHtml(ch.bestSubmission.status)} · ${ch.bestSubmission.passed_cases}/${ch.bestSubmission.total_cases} cases · <strong>${ch.bestSubmission.score} / ${ch.bestSubmission.max_score} pts</strong>`;
  } else {
    bestEl.classList.add('hidden');
  }

  const hist = ch.history || [];
  $('submissionsTabBtn').textContent = `My Submissions (${hist.length})`;
  const histEl = $('probHistoryList');
  if (hist.length > 0) {
    histEl.innerHTML = hist
      .map((h) => {
        const t = new Date(h.submitted_at).toLocaleTimeString();
        const kind = h.is_final_run ? 'Submit' : 'Run';
        const pts = h.is_final_run ? ` · <strong>${h.score}/${h.max_score} pts</strong>` : '';
        return `<div class="history-item">
          <span><strong>${kind}</strong> · ${escapeHtml(h.status)} (${h.passed_cases}/${h.total_cases})${pts}</span>
          <span style="font-family:var(--font-mono); color:var(--text-muted);">${t}</span>
        </div>`;
      })
      .join('');
  } else {
    histEl.textContent = 'No runs or submissions yet.';
  }

  $('editorFileLabel').textContent = FILE_NAMES[ch.language] || 'solution';
  const savedLocal = loadLocalDraft(ch.id);
  const code = state.codeDrafts.get(ch.id) ?? (savedLocal !== null ? savedLocal : ch.latestCode ?? ch.starterCode);
  state.codeDrafts.set(ch.id, code);
  initEditor(code, ch.language);
  renderStepper();
}

function switchChallenge(idx) {
  const cur = state.challenges[state.activeIdx];
  if (cur) state.codeDrafts.set(cur.id, getCurrentCode());
  state.activeIdx = idx;
  renderActiveChallenge();
}

function switchTerminalTab(tabName) {
  document.querySelectorAll('.terminal-tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.term === tabName);
  });
  $('termTabResults').classList.toggle('hidden', tabName !== 'results');
  $('termTabCustom').classList.toggle('hidden', tabName !== 'custom');
  $('termTabConsole').classList.toggle('hidden', tabName !== 'console');
}

async function runOrSubmit(isSubmit) {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;

  const code = getCurrentCode();
  state.codeDrafts.set(ch.id, code);
  saveLocalDraft(ch.id, code);
  clearEditorMarkers();
  const customInput = !isSubmit ? $('customStdinInput').value : null;

  $('runCodeBtn').disabled = true;
  $('submitCodeBtn').disabled = true;
  $('execTimingBadge').textContent = isSubmit ? 'Grading...' : 'Running...';
  $('termTabResults').innerHTML = `<p style="color:var(--accent-cyan);">Running your ${ch.language.toUpperCase()} code...</p>`;
  switchTerminalTab('results');

  try {
    const res = await api(isSubmit ? '/api/participant/submit' : '/api/participant/run', {
      method: 'POST',
      body: JSON.stringify({
        questionId: ch.id,
        code,
        customInput: customInput || null
      })
    });

    $('execTimingBadge').textContent = `${res.status} · ${res.executionMs}ms`;

    if (res.compileError) {
      if (res.compileDiagnosis?.errorLine) {
        setEditorErrorMarker(res.compileDiagnosis.errorLine, res.compileDiagnosis.errorSummary);
      }
      const diag = res.compileDiagnosis?.errorSummary
        ? `<div style="margin-bottom:6px;"><strong>Error Found:</strong> ${escapeHtml(res.compileDiagnosis.errorSummary)}</div>`
        : '';
      $('termTabResults').innerHTML = `<div class="alert-banner alert-error">
        <strong>Compilation Error</strong>
        ${diag}
        <pre class="io-box" style="margin-top:8px; color:#991b1b; background:#fff5f5; border-color:#fecaca;">${escapeHtml(res.compileError)}</pre>
      </div>`;
      state.lastConsoleText = res.compileError;
      $('consoleOutputPre').textContent = res.compileError;
    } else {
      const summaryClass = res.status === 'Accepted' || res.status === 'Custom Run Complete' ? 'alert-info' : 'alert-warn';
      let html = `<div class="alert-banner ${summaryClass}">
        <strong>${escapeHtml(res.status)}</strong> — Passed ${res.passedCases} of ${res.totalCases} test case(s)
        ${isSubmit ? ` · Score: <strong>${res.score} / ${res.maxScore} pts</strong>` : ''}
      </div>`;

      let firstErrorMarked = false;
      for (const r of res.results || []) {
        if (!firstErrorMarked && r.diagnosis?.errorLine) {
          setEditorErrorMarker(r.diagnosis.errorLine, r.diagnosis.errorSummary);
          firstErrorMarked = true;
        }
        const cls = r.passed ? 'pass' : 'fail';
        const label = r.isSample ? (customInput && !isSubmit ? 'Custom Input Run' : `Sample Case #${r.index}`) : `Hidden Case #${r.index}`;
        const badge = r.passed
          ? 'PASSED'
          : (r.timedOut ? 'TIME LIMIT EXCEEDED' : r.runtimeError ? (r.diagnosis?.errorType || 'RUNTIME ERROR') : 'OUTPUT MISMATCH');

        const actualDisplay = r.actualOutput ? escapeHtml(r.actualOutput) : '(no output produced)';

        html += `<div class="case-row ${cls}">
          <div class="case-row__head">
            <span>${label}</span>
            <span>${escapeHtml(badge)} (${r.durationMs}ms)</span>
          </div>`;

        html += `<div class="output-compare-grid">`;
        if (r.isSample && r.input !== undefined) {
          html += `<div class="output-block">
            <div class="output-block__label">Input</div>
            <pre>${escapeHtml(r.input)}</pre>
          </div>`;
        }
        html += `<div class="output-block">
          <div class="output-block__label">Your Program Output</div>
          <pre>${actualDisplay}</pre>
        </div>`;
        if (r.isSample && r.expectedOutput !== undefined) {
          html += `<div class="output-block">
            <div class="output-block__label">Expected Output</div>
            <pre>${escapeHtml(r.expectedOutput)}</pre>
          </div>`;
        }
        html += `</div>`;

        if (r.diagnosis?.errorSummary || r.runtimeError) {
          html += `<div class="diagnosis-box">
            ${r.diagnosis?.errorSummary ? `<div><strong>What went wrong:</strong> ${escapeHtml(r.diagnosis.errorSummary)}</div>` : ''}
            ${r.runtimeError ? `<pre style="margin:6px 0 0; font-family:var(--font-mono); font-size:0.8rem; white-space:pre-wrap;">${escapeHtml(r.runtimeError)}</pre>` : ''}
          </div>`;
        } else if (!r.passed && r.isSample && r.expectedOutput !== undefined) {
          html += `<div class="diagnosis-box diagnosis-box--warn">
            <strong>Output Mismatch:</strong> Your program ran without errors, but printed <code>${actualDisplay}</code> instead of <code>${escapeHtml(r.expectedOutput)}</code>.
          </div>`;
        } else if (!r.passed && !r.isSample) {
          html += `<div class="diagnosis-box diagnosis-box--warn">
            <strong>Hidden Case Mismatch:</strong> Your program printed <code>${actualDisplay}</code>, which did not match this hidden edge case. Check boundary, empty, or negative inputs.
          </div>`;
        }

        html += `</div>`;
      }
      $('termTabResults').innerHTML = html;
      const consoleDump = (res.results || [])
        .map((r) => `=== Case #${r.index} (${r.passed ? 'PASS' : 'FAIL'}, exit=${r.exitCode ?? '?'}) ===\n[Output]\n${r.actualOutput || '(no output)'}${r.stderr ? `\n[Errors]\n${r.stderr}` : ''}`)
        .join('\n\n') || 'Completed.';
      state.lastConsoleText = consoleDump;
      $('consoleOutputPre').textContent = consoleDump;
    }

    const refreshed = await api('/api/participant/challenges');
    state.challenges = refreshed.challenges;
    renderActiveChallenge();
  } catch (err) {
    $('execTimingBadge').textContent = 'Error';
    $('termTabResults').innerHTML = `<div class="alert-banner alert-error">${escapeHtml(err.message)}</div>`;
  } finally {
    $('runCodeBtn').disabled = false;
    $('submitCodeBtn').disabled = false;
  }
}

async function enterArena() {
  const data = await api('/api/participant/challenges');
  state.challenges = data.challenges;
  state.timer = data.timer;
  state.activeIdx = 0;

  try {
    if (sessionStorage.getItem('tq27_guide_dismissed') === '1') {
      $('arenaGuideBar').classList.add('hidden');
    }
  } catch {
    // ignore
  }

  $('arenaUserLabel').textContent = `${state.participant.name} (${state.participant.accessCode})`;
  $('arenaLangBadge').textContent = data.language.toUpperCase();
  showView('viewArena');
  bindProctoringListeners();
  startCountdownLoop(data.timer);
  renderActiveChallenge();

  if (data.timer.finished || data.timer.expired) {
    $('runCodeBtn').disabled = true;
    $('submitCodeBtn').disabled = true;
    $('finishFinaleBtn').textContent = 'View Results';
  }
}

async function syncParticipantSession() {
  try {
    const me = await api('/api/participant/me');
    state.participant = me.participant;
    state.timer = me.timer;

    if (me.participant.selectedLanguage) {
      if (me.timer.finished) {
        await openResults('entrance');
      } else {
        await enterArena();
      }
    } else {
      $('langParticipantName').textContent = me.participant.name;
      $('langParticipantCode').textContent = me.participant.accessCode;
      showView('viewLanguage');
    }
    return true;
  } catch {
    return false;
  }
}

// ==================== RESULTS, PODIUM & CERTIFICATES ====================
async function openResults(fromView = 'entrance') {
  state.previousView = fromView;
  showView('viewResults');
  $('resultsPendingBox').classList.add('hidden');
  $('resultsPublishedBox').classList.add('hidden');

  try {
    const data = await api('/api/results');
    if (!data.published) {
      $('resultsPendingBox').classList.remove('hidden');
      return;
    }

    $('resultsPublishedBox').classList.remove('hidden');
    const podium = $('podiumGrid');
    podium.innerHTML = '';
    const labels = ['Grand Champion · 1st', '1st Runner-Up · 2nd', '2nd Runner-Up · 3rd'];
    const crowns = ['🏆', '🥈', '🥉'];
    (data.winners || []).forEach((w, idx) => {
      const card = document.createElement('div');
      card.className = `podium-card podium-card--${idx + 1}`;
      card.innerHTML = `
        <div class="podium-crown">${crowns[idx] || '★'}</div>
        <div class="podium-rank">${labels[idx] || `#${idx + 1}`}</div>
        <div class="podium-name">${escapeHtml(w.name)}</div>
        <div class="podium-college">${escapeHtml(w.college || 'Finalist')}</div>
        <div class="podium-score">${w.totalScore} / ${w.maxPossible}</div>
        <div style="font-size:0.78rem; color:var(--text-muted); margin-top:8px;">
          ${w.problemsSolved} Solved · ${w.accuracy}% Acc · ${formatDuration(w.timeTakenMs)}
        </div>
      `;
      podium.appendChild(card);
    });

    const tbody = $('leaderboardBody');
    tbody.innerHTML = '';
    for (const row of data.leaderboard || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>#${row.rank}</strong></td>
        <td><strong>${escapeHtml(row.name)}</strong><br><span style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(row.college || row.accessCode)}</span></td>
        <td><span class="tag">${escapeHtml(String(row.language).toUpperCase())}</span></td>
        <td>${row.problemsSolved} / 3</td>
        <td>${row.passedCases} / ${row.totalCases}</td>
        <td>${row.accuracy}%</td>
        <td><strong>${row.totalScore}</strong></td>
        <td style="font-family:var(--font-mono);">${formatDuration(row.timeTakenMs)}</td>
        <td><button class="btn btn-secondary btn-sm cert-open-btn" data-code="${escapeHtml(row.accessCode)}">Certificate</button></td>
      `;
      tbody.appendChild(tr);
    }

    document.querySelectorAll('.cert-open-btn').forEach((btn) => {
      btn.onclick = () => openCertificate(btn.dataset.code);
    });
  } catch {
    $('resultsPendingBox').classList.remove('hidden');
  }
}

async function openCertificate(accessCode) {
  try {
    const data = await api(`/api/certificate/${encodeURIComponent(accessCode)}`);
    const p = data.participant;
    $('certName').textContent = p.name;
    $('certCollege').textContent = p.college || 'National Coding Finalist';
    $('certRank').textContent = `#${p.rank}${p.rank === 1 ? ' (Grand Champion)' : p.rank <= 3 ? ' (Podium Winner)' : ''}`;
    $('certScore').textContent = `${p.totalScore} / ${p.maxPossible}`;
    $('certAccuracy').textContent = `${p.accuracy}%`;
    $('certLang').textContent = String(p.language).toUpperCase();
    $('certId').textContent = data.certificateId;
    $('certRecognition').textContent =
      p.rank === 1
        ? `Awarded First Place Grand Champion honours in ${data.eventTitle} Round 2 hosted by ${data.organizer}, demonstrating exemplary debugging precision and algorithmic mastery.`
        : `Recognized as an official Round 2 National Finalist in ${data.eventTitle} hosted by ${data.organizer}, completing the live coding championship in ${String(p.language).toUpperCase()}.`;
    $('certModal').classList.remove('hidden');
  } catch (err) {
    showToast(err.message);
  }
}

// ==================== EVENT WIRING ====================
const goEnterChallenge = async () => {
  const restored = await syncParticipantSession();
  if (!restored) showView('viewLogin');
};

$('enterChallengeBtn').onclick = goEnterChallenge;
$('navEnterBtn').onclick = goEnterChallenge;

$('brandHomeLink').onclick = (e) => {
  e.preventDefault();
  showView('viewEntrance');
};
$('backToEntranceBtn').onclick = () => showView('viewEntrance');
$('navResultsBtn').onclick = () => openResults('entrance');
$('viewResultsFromHeroBtn').onclick = () => openResults('entrance');
$('refreshResultsBtn').onclick = () => openResults(state.previousView);
$('backFromResultsBtn').onclick = () => showView('viewEntrance');

$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('loginAlert').classList.add('hidden');
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ accessCode: $('accessCodeInput').value })
    });
    state.participant = data.participant;
    state.timer = data.timer;

    if (data.participant.selectedLanguage) {
      await enterArena();
    } else {
      $('langParticipantName').textContent = data.participant.name;
      $('langParticipantCode').textContent = data.participant.accessCode;
      showView('viewLanguage');
    }
  } catch (err) {
    $('loginAlert').textContent = err.message;
    $('loginAlert').classList.remove('hidden');
  }
};

document.querySelectorAll('.lang-card').forEach((card) => {
  card.onclick = () => {
    document.querySelectorAll('.lang-card').forEach((c) => c.classList.remove('selected'));
    card.classList.add('selected');
    state.selectedLangChoice = card.dataset.lang;
    $('lockLanguageBtn').disabled = false;
  };
});

$('lockLanguageBtn').onclick = async () => {
  if (!state.selectedLangChoice) return;
  $('langAlert').classList.add('hidden');
  $('lockLanguageBtn').disabled = true;
  try {
    const res = await api('/api/participant/select-language', {
      method: 'POST',
      body: JSON.stringify({ language: state.selectedLangChoice })
    });
    state.participant.selectedLanguage = res.selectedLanguage;
    state.timer = res.timer;
    await enterArena();
  } catch (err) {
    $('langAlert').textContent = err.message;
    $('langAlert').classList.remove('hidden');
    $('lockLanguageBtn').disabled = false;
  }
};

$('logoutFromLangBtn').onclick = async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  state.participant = null;
  showView('viewEntrance');
};

$('dismissGuideBtn').onclick = () => {
  $('arenaGuideBar').classList.add('hidden');
  try {
    sessionStorage.setItem('tq27_guide_dismissed', '1');
  } catch {
    // ignore
  }
};

$('runCodeBtn').onclick = () => runOrSubmit(false);
$('submitCodeBtn').onclick = () => runOrSubmit(true);

$('resetCodeBtn').onclick = () => {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;
  state.codeDrafts.set(ch.id, ch.starterCode);
  saveLocalDraft(ch.id, ch.starterCode);
  setCurrentCode(ch.starterCode, ch.language);
};

$('fullscreenBtn').onclick = () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
};

$('loadSampleBtn').onclick = () => {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;
  $('customStdinInput').value = ch.sampleInput || '';
  switchTerminalTab('custom');
};

$('copySampleInBtn').onclick = async () => {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;
  await navigator.clipboard?.writeText(ch.sampleInput || '').catch(() => {});
  showToast('Sample input copied.');
};

$('copySampleOutBtn').onclick = async () => {
  const ch = state.challenges[state.activeIdx];
  if (!ch) return;
  await navigator.clipboard?.writeText(ch.sampleOutput || '').catch(() => {});
  showToast('Expected output copied.');
};

$('toggleTermSizeBtn').onclick = () => {
  const term = $('terminalDrawer');
  const isTall = parseInt(term.style.height || '270', 10) > 330;
  term.style.height = isTall ? '270px' : '420px';
  $('toggleTermSizeBtn').textContent = isTall ? 'Expand' : 'Collapse';
};

$('copyConsoleBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText(state.lastConsoleText || $('consoleOutputPre').textContent);
    showToast('Output copied to clipboard.');
  } catch {
    showToast('Clipboard permission unavailable.');
  }
};

$('fontSizeSelect').onchange = (e) => {
  const size = Number(e.target.value) || 14;
  if (state.monacoReady && state.monacoEditor) {
    state.monacoEditor.updateOptions({ fontSize: size });
  }
  $('fallbackTextarea').style.fontSize = `${size}px`;
  $('fallbackLines').style.fontSize = `${size}px`;
};

$('finishFinaleBtn').onclick = async () => {
  if (state.timer?.finished) {
    await openResults('entrance');
    return;
  }
  const checklist = $('finishChecklist');
  checklist.innerHTML = state.challenges
    .map((ch) => {
      const b = ch.bestSubmission;
      const statusText = b
        ? `<span style="color:${b.passed_cases === b.total_cases ? '#047857' : '#b45309'}; font-weight:700;">${b.score}/${ch.points} pts (${b.passed_cases}/${b.total_cases})</span>`
        : '<span style="color:#b91c1c; font-weight:700;">Not Submitted</span>';
      return `<div class="finish-check-row">
        <span><strong>Stage ${ch.stage}:</strong> ${escapeHtml(ch.stageName)}</span>
        ${statusText}
      </div>`;
    })
    .join('');
  $('finishModal').classList.remove('hidden');
};

$('cancelFinishBtn').onclick = () => $('finishModal').classList.add('hidden');
$('confirmFinishBtn').onclick = async () => {
  $('confirmFinishBtn').disabled = true;
  try {
    await api('/api/participant/finish', { method: 'POST' });
    clearInterval(state.timerInterval);
    $('finishModal').classList.add('hidden');
    await openResults('entrance');
  } finally {
    $('confirmFinishBtn').disabled = false;
  }
};

document.querySelectorAll('.terminal-tab-btn').forEach((btn) => {
  btn.onclick = () => switchTerminalTab(btn.dataset.term);
});

$('closeCertBtn').onclick = () => $('certModal').classList.add('hidden');
$('printCertBtn').onclick = () => window.print();

// Boot sequence
playEntranceCurtain();
loadConfig();
