import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const JUDGE0_LANG_IDS = {
  c: 50,
  java: 62,
  python: 71
};

const MAX_OUTPUT_BYTES = 65536;
const DEFAULT_TIMEOUT_MS = 3000;

function commandExists(cmd, args = ['--version']) {
  try {
    const res = spawnSync(cmd, args, { timeout: 2500, stdio: 'ignore' });
    return res.error == null;
  } catch {
    return false;
  }
}

export function detectLocalRuntimes() {
  return {
    python: commandExists('python', ['--version']) || commandExists('python3', ['--version']),
    java: commandExists('javac', ['-version']) && commandExists('java', ['-version']),
    c: commandExists('gcc', ['--version'])
  };
}

function getPythonBin() {
  return commandExists('python', ['--version']) ? 'python' : 'python3';
}

export function diagnoseError(rawText, language, timedOut = false) {
  if (timedOut) {
    return {
      errorType: 'Time Limit Exceeded',
      errorLine: null,
      errorSummary: 'Your program took longer than the allowed time limit (possible infinite loop or non-optimal O(N^2) complexity).'
    };
  }
  const text = String(rawText || '').trim();
  if (!text) return null;

  let errorType = 'Runtime / Compilation Error';
  let errorLine = null;

  if (language === 'python') {
    const pyLine = text.match(/line\s+(\d+)/i);
    if (pyLine) errorLine = Number(pyLine[1]);
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const lastLine = lines[lines.length - 1] || text;
    const errMatch = lastLine.match(/^([A-Za-z]+Error|Exception):\s*(.+)$/);
    if (errMatch) {
      errorType = errMatch[1];
      return {
        errorType,
        errorLine,
        errorSummary: `${errMatch[1]}${errorLine ? ` on line ${errorLine}` : ''}: ${errMatch[2]}`
      };
    }
    return { errorType, errorLine, errorSummary: lastLine };
  }

  if (language === 'java') {
    const javaLine = text.match(/Main\.java:(\d+):/i) || text.match(/\(Main\.java:(\d+)\)/i);
    if (javaLine) errorLine = Number(javaLine[1]);
    const excMatch = text.match(/(java\.lang\.[A-Za-z]+Exception|error:\s*[^\n]+)/i);
    if (excMatch) {
      errorType = excMatch[1].startsWith('error:') ? 'Compilation Error' : excMatch[1].replace('java.lang.', '');
      return {
        errorType,
        errorLine,
        errorSummary: `${errorType}${errorLine ? ` at line ${errorLine}` : ''}: ${text.split(/\r?\n/)[0]}`
      };
    }
  }

  if (language === 'c' || language === 'cpp') {
    const cLine = text.match(/main\.(?:c|cpp):(\d+):/i);
    if (cLine) errorLine = Number(cLine[1]);
    const errLine = text.split(/\r?\n/).find((l) => /error:/i.test(l));
    if (errLine) {
      errorType = 'Compilation Error';
      return {
        errorType,
        errorLine,
        errorSummary: errLine.replace(/^.*?main\.(?:c|cpp):/, 'Line ')
      };
    }
  }

  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || text;
  return { errorType, errorLine, errorSummary: firstLine };
}

function runProcess(cmd, args, { cwd, stdin = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const child = spawn(cmd, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        PATH: process.env.PATH || '',
        SYSTEMROOT: process.env.SYSTEMROOT || '',
        TEMP: cwd,
        TMP: cwd,
        PYTHONIOENCODING: 'utf-8'
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore kill error
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_BYTES) {
        stdout += chunk.toString('utf8');
        if (stdout.length > MAX_OUTPUT_BYTES) {
          stdout = stdout.slice(0, MAX_OUTPUT_BYTES);
          truncated = true;
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_BYTES) {
        stderr += chunk.toString('utf8');
        if (stderr.length > MAX_OUTPUT_BYTES) {
          stderr = stderr.slice(0, MAX_OUTPUT_BYTES);
        }
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: -1,
        stdout,
        stderr: err.message,
        timedOut,
        truncated,
        durationMs: Date.now() - start
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? -1,
        stdout,
        stderr,
        timedOut,
        truncated,
        durationMs: Date.now() - start
      });
    });

    try {
      child.stdin.write(stdin);
      child.stdin.end();
    } catch {
      // ignore closed pipe
    }
  });
}

export function normalizeOutput(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trim();
}

async function executeWithJudge0({ language, code, testCases, timeLimitMs, judge0Url, judge0ApiKey }) {
  const langId = JUDGE0_LANG_IDS[language];
  const baseUrl = judge0Url.replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json' };
  if (judge0ApiKey) {
    headers['X-RapidAPI-Key'] = judge0ApiKey;
    headers['X-Auth-Token'] = judge0ApiKey;
  }

  const results = [];
  let totalMs = 0;

  for (let i = 0; i < testCases.length; i++) {
    const tc = testCases[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(8000, timeLimitMs + 5000));

    try {
      const resp = await fetch(`${baseUrl}/submissions?base64_encoded=false&wait=true`, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          source_code: code,
          language_id: langId,
          stdin: tc.input,
          cpu_time_limit: Math.max(1, Math.ceil(timeLimitMs / 1000)),
          wall_time_limit: Math.max(2, Math.ceil(timeLimitMs / 1000) + 2)
        })
      });

      clearTimeout(timer);
      if (!resp.ok) {
        throw new Error(`Judge0 returned HTTP ${resp.status}`);
      }
      const data = await resp.json();
      const statusId = data.status?.id || 0;
      const actual = normalizeOutput(data.stdout);
      const expected = tc.expectedOutput == null ? null : normalizeOutput(tc.expectedOutput);
      const execMs = Math.round((parseFloat(data.time || '0') || 0) * 1000);
      totalMs += execMs;

      if (statusId === 6) {
        const compileErr = data.compile_output || data.stderr || 'Compilation error';
        return {
          engine: 'judge0',
          compileError: compileErr,
          compileDiagnosis: diagnoseError(compileErr, language, false),
          results: [],
          totalMs
        };
      }

      const timedOut = statusId === 5;
      const runtimeError = statusId >= 7 && statusId <= 12 ? (data.stderr || data.status?.description || 'Runtime error') : '';
      const passed = !timedOut && !runtimeError && (expected === null ? true : actual === expected);
      const diagnosis = timedOut || runtimeError ? diagnoseError(runtimeError, language, timedOut) : null;

      results.push({
        index: i + 1,
        isSample: Boolean(tc.isSample),
        weight: tc.weight || 1,
        passed,
        timedOut,
        runtimeError,
        diagnosis,
        actualOutput: actual,
        rawStdout: String(data.stdout || ''),
        expectedOutput: tc.isSample && expected !== null ? expected : undefined,
        input: tc.isSample ? tc.input : undefined,
        stderr: data.stderr || '',
        durationMs: execMs
      });
    } catch (err) {
      clearTimeout(timer);
      return {
        engine: 'judge0',
        systemError: `Judge0 execution failed: ${err.message}`,
        results: [],
        totalMs
      };
    }
  }

  return { engine: 'judge0', results, totalMs };
}

async function executeLocally({ language, code, testCases, timeLimitMs }) {
  const runtimes = detectLocalRuntimes();
  if (!runtimes[language]) {
    return {
      engine: 'local-sandbox',
      systemError:
        `Local compiler/runtime for "${language.toUpperCase()}" is not installed on this server, and no Judge0 endpoint is configured. ` +
        `Install the compiler (${language === 'c' ? 'gcc' : language === 'cpp' ? 'g++' : language}) or configure Judge0 in Admin Settings.`,
      results: [],
      totalMs: 0
    };
  }

  const sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), `tq27-${crypto.randomBytes(4).toString('hex')}-`));
  let totalMs = 0;

  try {
    let runCmd = '';
    let runArgs = [];

    if (language === 'python') {
      const file = path.join(sandboxDir, 'main.py');
      await fs.writeFile(file, code, 'utf8');
      runCmd = getPythonBin();
      runArgs = ['-I', file];
    } else if (language === 'c' || language === 'cpp') {
      const ext = language === 'c' ? 'c' : 'cpp';
      const compiler = language === 'c' ? 'gcc' : 'g++';
      const srcFile = path.join(sandboxDir, `main.${ext}`);
      const outFile = path.join(sandboxDir, process.platform === 'win32' ? 'main.exe' : 'main.out');
      await fs.writeFile(srcFile, code, 'utf8');
      const compile = await runProcess(compiler, ['-O2', '-std=' + (language === 'c' ? 'c11' : 'c++17'), srcFile, '-o', outFile], {
        cwd: sandboxDir,
        timeoutMs: 10000
      });
      if (compile.exitCode !== 0 || compile.timedOut) {
        const compileErr = compile.stderr || compile.stdout || 'Compilation failed';
        return {
          engine: 'local-sandbox',
          compileError: compileErr,
          compileDiagnosis: diagnoseError(compileErr, language, compile.timedOut),
          results: [],
          totalMs: compile.durationMs
        };
      }
      runCmd = outFile;
      runArgs = [];
    } else if (language === 'java') {
      const srcFile = path.join(sandboxDir, 'Main.java');
      await fs.writeFile(srcFile, code, 'utf8');
      const compile = await runProcess('javac', [srcFile], {
        cwd: sandboxDir,
        timeoutMs: 12000
      });
      if (compile.exitCode !== 0 || compile.timedOut) {
        const compileErr = compile.stderr || compile.stdout || 'Java compilation failed (ensure public class Main)';
        return {
          engine: 'local-sandbox',
          compileError: compileErr,
          compileDiagnosis: diagnoseError(compileErr, language, compile.timedOut),
          results: [],
          totalMs: compile.durationMs
        };
      }
      runCmd = 'java';
      runArgs = ['-Xmx128m', '-cp', sandboxDir, 'Main'];
    }

    const results = [];
    for (let i = 0; i < testCases.length; i++) {
      const tc = testCases[i];
      const exec = await runProcess(runCmd, runArgs, {
        cwd: sandboxDir,
        stdin: tc.input || '',
        timeoutMs: timeLimitMs || DEFAULT_TIMEOUT_MS
      });
      totalMs += exec.durationMs;

      const actual = normalizeOutput(exec.stdout);
      const expected = tc.expectedOutput == null ? null : normalizeOutput(tc.expectedOutput);
      const runtimeError = exec.timedOut
        ? 'Time Limit Exceeded'
        : exec.exitCode !== 0
          ? (exec.stderr || `Process exited with non-zero status code ${exec.exitCode}`).trim()
          : '';
      const passed = !exec.timedOut && exec.exitCode === 0 && (expected === null ? true : actual === expected);
      const diagnosis = exec.timedOut || runtimeError ? diagnoseError(runtimeError, language, exec.timedOut) : null;

      results.push({
        index: i + 1,
        isSample: Boolean(tc.isSample),
        weight: tc.weight || 1,
        passed,
        timedOut: exec.timedOut,
        exitCode: exec.exitCode,
        runtimeError,
        diagnosis,
        actualOutput: actual,
        rawStdout: exec.stdout,
        expectedOutput: tc.isSample && expected !== null ? expected : undefined,
        input: tc.isSample ? tc.input : undefined,
        stderr: exec.stderr.trim(),
        durationMs: exec.durationMs
      });
    }

    return { engine: 'local-sandbox', results, totalMs };
  } finally {
    await fs.rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function executeCode({ language, code, testCases, timeLimitMs = 3000, judge0Url = '', judge0ApiKey = '' }) {
  if (!['c', 'java', 'python'].includes(language)) {
    return { engine: 'none', systemError: `Unsupported language: ${language}`, results: [], totalMs: 0 };
  }
  if (typeof code !== 'string' || code.length > 64000) {
    return { engine: 'none', systemError: 'Source code exceeds 64 KB limit.', results: [], totalMs: 0 };
  }

  if (judge0Url && judge0Url.trim()) {
    return executeWithJudge0({
      language,
      code,
      testCases,
      timeLimitMs,
      judge0Url: judge0Url.trim(),
      judge0ApiKey: judge0ApiKey.trim()
    });
  }

  return executeLocally({ language, code, testCases, timeLimitMs });
}
