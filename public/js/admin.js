const $ = (id) => document.getElementById(id);
let latestOverview = null;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function switchTab(tab) {
  document.querySelectorAll('.admin-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ['control', 'participants', 'questions', 'submissions', 'security', 'results'].forEach((t) => {
    $(`tab-${t}`).classList.toggle('hidden', t !== tab);
  });
}

document.querySelectorAll('.admin-tab').forEach((btn) => {
  btn.onclick = () => switchTab(btn.dataset.tab);
});

async function loadOverview() {
  try {
    const data = await api('/api/admin/overview');
    latestOverview = data;
    $('adminLoginSection').classList.add('hidden');
    $('adminDashboard').classList.remove('hidden');
    $('adminLogoutBtn').classList.remove('hidden');

    $('mParticipants').textContent = data.participants.length;
    $('mSubmissions').textContent = data.recentSubmissions.length;
    $('mPlagiarism').textContent = data.plagiarismFlags.length;
    $('mSecurity').textContent = data.securityLogs.length;

    const s = data.settings;
    $('cfgState').value = s.competitionState || 'active';
    $('cfgDuration').value = s.durationMinutes || '75';
    $('cfgPublished').value = s.resultsPublished || '0';
    $('cfgJudge0Url').value = s.judge0Url || '';
    $('cfgJudge0Key').value = s.judge0ApiKey || '';

    const rt = data.runtimes || {};
    $('runtimeSummary').innerHTML = `Local Runtimes: Python (${rt.python ? '✓' : '✗'}), Java (${rt.java ? '✓' : '✗'}), C (${rt.c ? '✓' : '✗'}) · Judge0: ${s.judge0Url ? 'Configured' : 'Off'}`;

    // Participants table
    $('adminParticipantsBody').innerHTML = data.participants
      .map(
        (p) => `<tr>
          <td><code>${escapeHtml(p.access_code)}</code></td>
          <td><strong>${escapeHtml(p.name)}</strong><br><span style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(p.college)}</span></td>
          <td>${escapeHtml((p.selected_language || 'Unlocked').toUpperCase())}</td>
          <td><span class="tag">${escapeHtml(p.status)}</span></td>
          <td>${p.sessionActive ? 'Active Lock' : 'Idle'}</td>
          <td style="display:flex; flex-wrap:wrap; gap:6px;">
            <button class="btn btn-secondary btn-sm p-act" data-id="${p.id}" data-act="unlock-session">Unlock</button>
            <button class="btn btn-secondary btn-sm p-act" data-id="${p.id}" data-act="reset-attempt">Reset</button>
            ${
              p.status === 'disqualified'
                ? `<button class="btn btn-success btn-sm p-act" data-id="${p.id}" data-act="reinstate">Reinstate</button>`
                : `<button class="btn btn-danger btn-sm p-act" data-id="${p.id}" data-act="disqualify">Disqualify</button>`
            }
          </td>
        </tr>`
      )
      .join('');

    document.querySelectorAll('.p-act').forEach((btn) => {
      btn.onclick = async () => {
        if (btn.dataset.act === 'reset-attempt' && !window.confirm('Reset all submissions and language lock for this participant?')) return;
        await api(`/api/admin/participants/${btn.dataset.id}/action`, {
          method: 'POST',
          body: JSON.stringify({ action: btn.dataset.act })
        });
        loadOverview();
      };
    });

    // Questions table
    $('adminQuestionsBody').innerHTML = data.questions
      .map(
        (q) => `<tr>
          <td>Stage ${q.stage} (${escapeHtml(q.stage_name)})</td>
          <td><span class="tag">${escapeHtml(q.language.toUpperCase())}</span></td>
          <td>${escapeHtml(q.title)}</td>
          <td>${q.points}</td>
          <td>${q.testCases.length}</td>
          <td><button class="btn btn-danger btn-sm q-del" data-id="${q.id}">Delete</button></td>
        </tr>`
      )
      .join('');

    document.querySelectorAll('.q-del').forEach((btn) => {
      btn.onclick = async () => {
        if (!window.confirm('Delete this challenge?')) return;
        await api(`/api/admin/questions/${btn.dataset.id}`, { method: 'DELETE' });
        loadOverview();
      };
    });

    // Plagiarism flags
    $('adminPlagBody').innerHTML = data.plagiarismFlags.length
      ? data.plagiarismFlags
          .map(
            (f) => `<tr>
              <td>${escapeHtml(f.question_title)}</td>
              <td>${escapeHtml(f.language.toUpperCase())}</td>
              <td>${escapeHtml(f.name_a)} (${escapeHtml(f.code_a)})</td>
              <td>${escapeHtml(f.name_b)} (${escapeHtml(f.code_b)})</td>
              <td><span class="sev-high">${f.similarity}% Match</span></td>
              <td><button class="btn btn-secondary btn-sm plag-compare" data-a="${f.submission_a}" data-b="${f.submission_b}" data-sim="${f.similarity}">Compare</button></td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="6" style="color:var(--text-muted);">No high-similarity submissions flagged.</td></tr>';

    document.querySelectorAll('.plag-compare').forEach((btn) => {
      btn.onclick = async () => {
        const [subA, subB] = await Promise.all([
          api(`/api/admin/submissions/${btn.dataset.a}`),
          api(`/api/admin/submissions/${btn.dataset.b}`)
        ]);
        $('plagModalTitle').textContent = `Plagiarism Comparison (${btn.dataset.sim}% Structural Similarity)`;
        $('plagLabelA').textContent = `${subA.participant_name} (${subA.access_code})`;
        $('plagLabelB').textContent = `${subB.participant_name} (${subB.access_code})`;
        $('plagCodeA').textContent = subA.code;
        $('plagCodeB').textContent = subB.code;
        $('plagDiffModal').classList.remove('hidden');
      };
    });

    // Submissions table
    $('adminSubsBody').innerHTML = data.recentSubmissions
      .map(
        (sub) => `<tr>
          <td>${escapeHtml(sub.participant_name)} <span style="color:var(--text-muted);">(${escapeHtml(sub.access_code)})</span></td>
          <td>${escapeHtml(sub.stage_name)}</td>
          <td>${escapeHtml(sub.language.toUpperCase())}</td>
          <td>${sub.is_final_run ? 'Submit' : 'Run'}</td>
          <td>${escapeHtml(sub.status)} (${sub.passed_cases}/${sub.total_cases})</td>
          <td><strong>${sub.score}</strong> / ${sub.max_score}</td>
          <td><button class="btn btn-secondary btn-sm sub-view" data-id="${sub.id}">View Code</button></td>
        </tr>`
      )
      .join('');

    document.querySelectorAll('.sub-view').forEach((btn) => {
      btn.onclick = async () => {
        const sub = await api(`/api/admin/submissions/${btn.dataset.id}`);
        $('subModalTitle').textContent = `${sub.participant_name} — ${sub.question_title} (${sub.language.toUpperCase()})`;
        $('subModalCode').textContent = sub.code;
        $('subCodeModal').classList.remove('hidden');
      };
    });

    // Security logs
    $('adminSecBody').innerHTML = data.securityLogs
      .map(
        (l) => `<tr>
          <td style="font-family:var(--font-mono); font-size:0.78rem;">${new Date(l.created_at).toLocaleTimeString()}</td>
          <td>${l.participant_name ? escapeHtml(`${l.participant_name} (${l.access_code})`) : 'System'}</td>
          <td><code>${escapeHtml(l.event_type)}</code></td>
          <td class="sev-${escapeHtml(l.severity)}">${escapeHtml(l.severity.toUpperCase())}</td>
          <td>${escapeHtml(l.details)}</td>
        </tr>`
      )
      .join('');

    // Leaderboard
    $('adminLeaderboardBody').innerHTML = data.leaderboard
      .map(
        (r) => `<tr>
          <td><strong>#${r.rank}</strong></td>
          <td><strong>${escapeHtml(r.name)}</strong> (${escapeHtml(r.accessCode)})</td>
          <td>${escapeHtml(String(r.language).toUpperCase())}</td>
          <td>${r.problemsSolved} / 3</td>
          <td>${r.passedCases} / ${r.totalCases}</td>
          <td>${r.accuracy}%</td>
          <td><strong>${r.totalScore}</strong></td>
          <td style="font-family:var(--font-mono);">${formatDuration(r.timeTakenMs)}</td>
        </tr>`
      )
      .join('');
  } catch {
    $('adminLoginSection').classList.remove('hidden');
    $('adminDashboard').classList.add('hidden');
  }
}

$('adminLoginForm').onsubmit = async (e) => {
  e.preventDefault();
  $('adminLoginAlert').classList.add('hidden');
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('adminUser').value, password: $('adminPass').value })
    });
    await loadOverview();
  } catch (err) {
    $('adminLoginAlert').textContent = err.message;
    $('adminLoginAlert').classList.remove('hidden');
  }
};

$('adminLogoutBtn').onclick = async () => {
  await api('/api/admin/logout', { method: 'POST' });
  location.reload();
};

$('saveSettingsBtn').onclick = async () => {
  await api('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify({
      competitionState: $('cfgState').value,
      durationMinutes: $('cfgDuration').value,
      resultsPublished: $('cfgPublished').value,
      judge0Url: $('cfgJudge0Url').value,
      judge0ApiKey: $('cfgJudge0Key').value
    })
  });
  await loadOverview();
  alert('Competition settings saved.');
};

$('addParticipantForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/participants', {
      method: 'POST',
      body: JSON.stringify({
        accessCode: $('newPCode').value,
        name: $('newPName').value,
        college: $('newPCollege').value
      })
    });
    $('addParticipantForm').reset();
    await loadOverview();
  } catch (err) {
    alert(err.message);
  }
};

$('importCsvBtn').onclick = async () => {
  const raw = $('bulkCsvInput').value.trim();
  if (!raw) return;
  const participants = raw
    .split(/\r?\n/)
    .map((line) => line.split(',').map((s) => s.trim()))
    .filter((parts) => parts.length >= 2 && parts[0] && parts[1])
    .map(([accessCode, name, college = '', email = '']) => ({ accessCode, name, college, email }));
  if (participants.length === 0) {
    alert('No valid rows found. Use accessCode,name,college per line.');
    return;
  }
  const res = await api('/api/admin/participants/import', {
    method: 'POST',
    body: JSON.stringify({ participants })
  });
  $('bulkCsvInput').value = '';
  await loadOverview();
  alert(`Imported ${res.imported} finalist(s), skipped ${res.skipped}.`);
};

$('addQuestionForm').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const testCases = JSON.parse($('qTests').value || '[]');
    await api('/api/admin/questions', {
      method: 'POST',
      body: JSON.stringify({
        stage: Number($('qStage').value),
        language: $('qLang').value,
        title: $('qTitle').value,
        points: Number($('qPoints').value),
        description: $('qDesc').value,
        starterCode: $('qStarter').value,
        testCases
      })
    });
    $('addQuestionForm').reset();
    await loadOverview();
  } catch (err) {
    alert(err.message);
  }
};

$('runPlagScanBtn').onclick = async () => {
  const res = await api('/api/admin/plagiarism/scan', { method: 'POST' });
  await loadOverview();
  alert(`Plagiarism scan complete. ${res.flagsCreated} flagged pair(s).`);
};

$('publishResultsBtn').onclick = async () => {
  await api('/api/admin/results/verify', { method: 'POST', body: JSON.stringify({ publish: true }) });
  await loadOverview();
  alert('Official results & certificates are now published!');
};

$('unpublishResultsBtn').onclick = async () => {
  await api('/api/admin/results/verify', { method: 'POST', body: JSON.stringify({ publish: false }) });
  await loadOverview();
};

$('refreshAdminBtn').onclick = () => loadOverview();
$('closeSubModalBtn').onclick = () => $('subCodeModal').classList.add('hidden');
$('closePlagModalBtn').onclick = () => $('plagDiffModal').classList.add('hidden');

$('exportCsvBtn').onclick = () => {
  if (!latestOverview?.leaderboard?.length) return;
  const header = ['Rank', 'AccessCode', 'Name', 'College', 'Language', 'Solved', 'PassedCases', 'TotalCases', 'Accuracy%', 'TotalScore', 'TimeTaken'];
  const rows = latestOverview.leaderboard.map((r) => [
    r.rank,
    r.accessCode,
    `"${String(r.name).replace(/"/g, '""')}"`,
    `"${String(r.college || '').replace(/"/g, '""')}"`,
    r.language,
    r.problemsSolved,
    r.passedCases,
    r.totalCases,
    r.accuracy,
    r.totalScore,
    formatDuration(r.timeTakenMs)
  ].join(','));
  const csv = [header.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'techquest-2027-round2-standings.csv';
  a.click();
};

loadOverview();
