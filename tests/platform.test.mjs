import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.mjs';
import { resetDbForTests } from '../src/db.mjs';

async function jsonReq(baseUrl, path, { method = 'GET', body, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, data, setCookie };
}

function extractCookie(setCookieHeader, name) {
  const m = String(setCookieHeader || '').match(new RegExp(`${name}=([^;]+)`));
  return m ? `${name}=${m[1]}` : '';
}

test('TECHQUEST 2027 Round 2 full participant, execution, security, plagiarism & admin flow', async () => {
  resetDbForTests();
  const { server } = createAppServer({ dbPath: ':memory:' });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Config, Static Assets & Health
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const adminPageRes = await fetch(`${baseUrl}/admin`);
    assert.equal(adminPageRes.status, 200);
    const logoRes = await fetch(`${baseUrl}/assets/web2hub-logo.jpg`);
    assert.equal(logoRes.status, 200);

    const health = await jsonReq(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.runtimes.python, true);
    assert.equal(health.data.runtimes.java, true);

    // 2. Invalid access code rejected
    const badLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { accessCode: 'INVALID-999' }
    });
    assert.equal(badLogin.status, 401);

    // 3. Valid participant login (TQ27-001) & multi-session block
    const login1 = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { accessCode: 'TQ27-001' }
    });
    assert.equal(login1.status, 200);
    const cookie1 = extractCookie(login1.setCookie, 'tq27_participant');
    assert.ok(cookie1);

    const concurrentLogin = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { accessCode: 'TQ27-001' }
    });
    assert.equal(concurrentLogin.status, 409);

    // 4. Reject removed C++ language, then lock Python
    const rejectCpp = await jsonReq(baseUrl, '/api/participant/select-language', {
      method: 'POST',
      cookie: cookie1,
      body: { language: 'cpp' }
    });
    assert.equal(rejectCpp.status, 400);

    const lockLang = await jsonReq(baseUrl, '/api/participant/select-language', {
      method: 'POST',
      cookie: cookie1,
      body: { language: 'python' }
    });
    assert.equal(lockLang.status, 200);
    assert.equal(lockLang.data.selectedLanguage, 'python');
    assert.equal(lockLang.data.timer.started, true);

    const reselectLang = await jsonReq(baseUrl, '/api/participant/select-language', {
      method: 'POST',
      cookie: cookie1,
      body: { language: 'java' }
    });
    assert.equal(reselectLang.status, 409);

    // 5. Fetch 3 stages for Python (and verify hidden tests are stripped)
    const chRes = await jsonReq(baseUrl, '/api/participant/challenges', { cookie: cookie1 });
    assert.equal(chRes.status, 200);
    assert.equal(chRes.data.challenges.length, 3);
    const [q1, q2, q3] = chRes.data.challenges;
    assert.equal(q1.stageName, 'Bug Hunt');
    assert.equal(q2.stageName, 'Logic Breaker');
    assert.equal(q3.stageName, 'Code Master');
    assert.equal(q1.sampleCases.length, 2);

    // 6. Run buggy Stage 1 starter code -> fails sample cases and returns exact stdout output
    const runBuggy = await jsonReq(baseUrl, '/api/participant/run', {
      method: 'POST',
      cookie: cookie1,
      body: { questionId: q1.id, code: q1.starterCode }
    });
    assert.equal(runBuggy.status, 200);
    assert.equal(runBuggy.data.passedCases, 0);
    assert.equal(runBuggy.data.results[0].actualOutput, '8 5');
    assert.equal(runBuggy.data.results[0].expectedOutput, '12 6');

    // 6b. Run Python code with ZeroDivisionError -> returns structured error diagnosis
    const runErr = await jsonReq(baseUrl, '/api/participant/run', {
      method: 'POST',
      cookie: cookie1,
      body: { questionId: q1.id, code: 'x = 1 / 0\nprint(x)' }
    });
    assert.equal(runErr.status, 200);
    assert.equal(runErr.data.status, 'Runtime Error');
    assert.equal(runErr.data.results[0].diagnosis.errorType, 'ZeroDivisionError');
    assert.equal(runErr.data.results[0].diagnosis.errorLine, 1);
    assert.match(runErr.data.results[0].diagnosis.errorSummary, /ZeroDivisionError/);

    // 7. Submit Stage 1 fixed Python solution -> 100/100
    const fixedStage1Py = `
n = int(input().strip())
arr = list(map(int, input().split()))
even_sum = sum(x for x in arr if x % 2 == 0)
max_val = max(arr)
print(even_sum, max_val)
`;
    const sub1 = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie1,
      body: { questionId: q1.id, code: fixedStage1Py }
    });
    assert.equal(sub1.status, 200);
    assert.equal(sub1.data.status, 'Accepted');
    assert.equal(sub1.data.passedCases, 5);
    assert.equal(sub1.data.score, 100);

    // 8. Submit Stage 2 Logic Breaker Python solution -> 150/150
    const fixedStage2Py = `
import sys
data = sys.stdin.read().split()
n = int(data[0])
vals = sorted(set(map(int, data[1:1+n])), reverse=True)
print(vals[1] if len(vals) >= 2 else "NONE")
`;
    const sub2 = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie1,
      body: { questionId: q2.id, code: fixedStage2Py }
    });
    assert.equal(sub2.status, 200);
    assert.equal(sub2.data.status, 'Accepted');
    assert.equal(sub2.data.passedCases, 6);
    assert.equal(sub2.data.score, 150);

    // 9. Submit Stage 3 Code Master Python O(N) sliding window -> 250/250
    const fixedStage3Py = `
import sys
lines = sys.stdin.read().splitlines()
k = int(lines[0].strip())
s = lines[1].strip()
freq = {}
left = 0
best = 0
for right, ch in enumerate(s):
    freq[ch] = freq.get(ch, 0) + 1
    while len(freq) > k:
        lc = s[left]
        freq[lc] -= 1
        if freq[lc] == 0:
            del freq[lc]
        left += 1
    if right - left + 1 > best:
        best = right - left + 1
print(best)
`;
    const sub3 = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie1,
      body: { questionId: q3.id, code: fixedStage3Py }
    });
    assert.equal(sub3.status, 200);
    assert.equal(sub3.data.status, 'Accepted');
    assert.equal(sub3.data.passedCases, 6);
    assert.equal(sub3.data.score, 250);

    // 10. Security event logging & finish
    const secEvt = await jsonReq(baseUrl, '/api/participant/security-event', {
      method: 'POST',
      cookie: cookie1,
      body: { eventType: 'TAB_SWITCH', details: 'Switched tab during test' }
    });
    assert.equal(secEvt.status, 200);
    assert.ok(secEvt.data.warningCount >= 1);

    const finish1 = await jsonReq(baseUrl, '/api/participant/finish', {
      method: 'POST',
      cookie: cookie1
    });
    assert.equal(finish1.status, 200);
    assert.equal(finish1.data.finished, true);

    // 11. Second participant (TQ27-002) submits copied Python code -> triggers plagiarism flag!
    const login2 = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { accessCode: 'TQ27-002' }
    });
    const cookie2 = extractCookie(login2.setCookie, 'tq27_participant');
    await jsonReq(baseUrl, '/api/participant/select-language', {
      method: 'POST',
      cookie: cookie2,
      body: { language: 'python' }
    });
    const copiedStage3 = fixedStage3Py.replace(/freq/g, 'counts').replace(/best/g, 'ans');
    const subCopy = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie2,
      body: { questionId: q3.id, code: copiedStage3 }
    });
    assert.equal(subCopy.status, 200);
    assert.equal(subCopy.data.plagiarismFlagged, true);

    // 12. Third participant (TQ27-003) runs & passes Java Stage 1 Bug Hunt
    const login3 = await jsonReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { accessCode: 'TQ27-003' }
    });
    const cookie3 = extractCookie(login3.setCookie, 'tq27_participant');
    await jsonReq(baseUrl, '/api/participant/select-language', {
      method: 'POST',
      cookie: cookie3,
      body: { language: 'java' }
    });
    const javaChallenges = await jsonReq(baseUrl, '/api/participant/challenges', { cookie: cookie3 });
    const javaQ1 = javaChallenges.data.challenges[0];
    const fixedJavaQ1 = `
import java.util.*;
public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        if (!sc.hasNextInt()) return;
        int n = sc.nextInt();
        int[] arr = new int[n];
        for (int i = 0; i < n; i++) arr[i] = sc.nextInt();
        long evenSum = 0;
        int maxVal = arr[0];
        for (int i = 0; i < n; i++) {
            if (arr[i] % 2 == 0) evenSum += arr[i];
            if (arr[i] > maxVal) maxVal = arr[i];
        }
        System.out.println(evenSum + " " + maxVal);
    }
}
`;
    // Java compile error returns compileDiagnosis
    const javaErr = await jsonReq(baseUrl, '/api/participant/run', {
      method: 'POST',
      cookie: cookie3,
      body: { questionId: javaQ1.id, code: 'public class Main { public static void main(String[] a) { broken_syntax } }' }
    });
    assert.equal(javaErr.status, 200);
    assert.equal(javaErr.data.status, 'Compilation Error');
    assert.ok(javaErr.data.compileError.length > 0);
    assert.equal(javaErr.data.compileDiagnosis.errorType, 'Compilation Error');

    const javaSub = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie3,
      body: { questionId: javaQ1.id, code: fixedJavaQ1 }
    });
    assert.equal(javaSub.status, 200);
    assert.equal(javaSub.data.status, 'Accepted');
    assert.equal(javaSub.data.score, 100);

    // Cross-language bypass check (Java participant submitting Python Q1)
    const crossLang = await jsonReq(baseUrl, '/api/participant/submit', {
      method: 'POST',
      cookie: cookie3,
      body: { questionId: q1.id, code: fixedStage1Py }
    });
    assert.equal(crossLang.status, 403);

    // 13. Results hidden before organizer publishes
    const resHidden = await jsonReq(baseUrl, '/api/results');
    assert.equal(resHidden.data.published, false);

    // 14. Admin login, inspect overview, publish results & verify certificate
    const adminLogin = await jsonReq(baseUrl, '/api/admin/login', {
      method: 'POST',
      body: { username: 'admin', password: process.env.ADMIN_PASSWORD || 'Web2Hub@2027' }
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = extractCookie(adminLogin.setCookie, 'tq27_admin');

    const overview = await jsonReq(baseUrl, '/api/admin/overview', { cookie: adminCookie });
    assert.equal(overview.status, 200);
    assert.ok(overview.data.plagiarismFlags.length >= 1);
    assert.ok(overview.data.securityLogs.some((l) => l.event_type === 'MULTI_SESSION_BLOCKED'));
    assert.ok(overview.data.securityLogs.some((l) => l.event_type === 'TAB_SWITCH'));
    assert.equal(overview.data.questions.some((q) => q.language === 'cpp'), false);

    // Bulk CSV import endpoint
    const csvImport = await jsonReq(baseUrl, '/api/admin/participants/import', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        participants: [
          { accessCode: 'TQ27-101', name: 'Ananya Rao', college: 'RVCE' },
          { accessCode: 'TQ27-001', name: 'Duplicate Code', college: 'Test' }
        ]
      }
    });
    assert.equal(csvImport.status, 200);
    assert.equal(csvImport.data.imported, 1);
    assert.equal(csvImport.data.skipped, 1);

    const pub = await jsonReq(baseUrl, '/api/admin/results/verify', {
      method: 'POST',
      cookie: adminCookie,
      body: { publish: true }
    });
    assert.equal(pub.status, 200);
    assert.equal(pub.data.resultsPublished, true);

    const resPublished = await jsonReq(baseUrl, '/api/results');
    assert.equal(resPublished.data.published, true);
    assert.equal(resPublished.data.winners[0].accessCode, 'TQ27-001');
    assert.equal(resPublished.data.winners[0].totalScore, 500);

    const cert = await jsonReq(baseUrl, '/api/certificate/TQ27-001');
    assert.equal(cert.status, 200);
    assert.ok(cert.data.certificateId.startsWith('W2H-TQ27-'));
    assert.equal(cert.data.participant.name, 'Aarav Sharma');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    resetDbForTests();
  }
});
