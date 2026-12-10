import { hashPassword, getSetting, setSetting } from './db.mjs';

function makeBigString(len, pattern) {
  let out = '';
  while (out.length < len) out += pattern;
  return out.slice(0, len);
}

export function seedDatabase(db) {
  const now = Date.now();

  const defaultSettings = {
    eventTitle: 'TECHQUEST 2027',
    roundSubtitle: 'Round 2 — The Grand Coding Finale',
    organizer: 'Web2Hub Technologies',
    durationMinutes: '75',
    competitionState: 'active',
    resultsPublished: '0',
    strictProctoring: '1',
    judge0Url: process.env.JUDGE0_URL || '',
    judge0ApiKey: process.env.JUDGE0_API_KEY || ''
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    if (getSetting(db, k, null) === null) {
      setSetting(db, k, v);
    }
  }

  const adminCount = db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
  if (adminCount === 0) {
    const adminPass = process.env.ADMIN_PASSWORD || 'Web2Hub@2027';
    db.prepare(
      'INSERT INTO admins (username, password_hash, display_name, created_at) VALUES (?, ?, ?, ?)'
    ).run('admin', hashPassword(adminPass), 'Web2Hub Organizer', now);
  }

  const participantCount = db.prepare('SELECT COUNT(*) AS c FROM participants').get().c;
  if (participantCount === 0) {
    const sampleParticipants = [
      ['TQ27-001', 'Aarav Sharma', 'IIT Madras', 'aarav@example.edu'],
      ['TQ27-002', 'Diya Nair', 'NIT Trichy', 'diya@example.edu'],
      ['TQ27-003', 'Rohan Verma', 'BITS Pilani', 'rohan@example.edu'],
      ['TQ27-004', 'Meera Krishnan', 'CEG Anna University', 'meera@example.edu'],
      ['TQ27-005', 'Karthik Raja', 'PSG Tech', 'karthik@example.edu']
    ];
    const insertP = db.prepare(
      'INSERT INTO participants (access_code, name, college, email, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const [code, name, college, email] of sampleParticipants) {
      insertP.run(code, name, college, email, now);
    }
  }

  // Remove deprecated C++ questions if migrating an existing DB
  db.prepare("DELETE FROM questions WHERE language = 'cpp'").run();

  const questionCount = db.prepare('SELECT COUNT(*) AS c FROM questions').get().c;
  if (questionCount > 0) return;

  const stage1Tests = [
    { input: '5\n2 3 4 5 6', expectedOutput: '12 6', isSample: true, weight: 1 },
    { input: '4\n-10 -3 -4 -1', expectedOutput: '-14 -1', isSample: true, weight: 1 },
    { input: '1\n-7', expectedOutput: '0 -7', isSample: false, weight: 1 },
    { input: '6\n1 3 5 7 9 11', expectedOutput: '0 11', isSample: false, weight: 1 },
    { input: '6\n0 -2 8 15 14 -6', expectedOutput: '14 15', isSample: false, weight: 1 }
  ];

  const stage2Tests = [
    { input: '6\n12 35 1 10 34 1', expectedOutput: '34', isSample: true, weight: 1 },
    { input: '4\n5 5 5 5', expectedOutput: 'NONE', isSample: true, weight: 1 },
    { input: '5\n-10 -3 -20 -3 -5', expectedOutput: '-5', isSample: false, weight: 1 },
    { input: '1\n42', expectedOutput: 'NONE', isSample: false, weight: 1 },
    { input: '7\n100 100 99 98 99 100 50', expectedOutput: '99', isSample: false, weight: 1 },
    { input: '2\n-1000000000 1000000000', expectedOutput: '-1000000000', isSample: false, weight: 1 }
  ];

  const bigPattern = makeBigString(40000, 'abc');
  const stage3Tests = [
    { input: '2\neceba', expectedOutput: '3', isSample: true, weight: 1 },
    { input: '1\naaaabbc', expectedOutput: '4', isSample: true, weight: 1 },
    { input: '3\naabbccdd', expectedOutput: '6', isSample: false, weight: 1 },
    { input: '2\nabaccc', expectedOutput: '4', isSample: false, weight: 1 },
    { input: '4\nwebtohubtechnologies', expectedOutput: '5', isSample: false, weight: 1 },
    { input: `2\n${bigPattern}dddddddd`, expectedOutput: '9', isSample: false, weight: 2 }
  ];

  const questions = [
    // ==================== STAGE 1: BUG HUNT ====================
    {
      stage: 1,
      stage_name: 'Bug Hunt',
      language: 'python',
      title: 'Parity Sum & Peak Diagnostic',
      difficulty: 'Easy-Medium',
      points: 100,
      description:
        'The diagnostic script below is intended to read N integers, compute the sum of all even integers (including zero and negative evens), and find the maximum value in the sequence.\n\nHowever, the program contains multiple subtle bugs in loop boundaries, parity logic, and initialization. Identify and fix every bug without altering the input/output contract.',
      input_format: 'First line: integer N (1 <= N <= 1000).\nSecond line: N space-separated integers.',
      output_format: 'Print two space-separated integers: <even_sum> <max_value>.',
      constraints: '1 <= N <= 1000\n-10^6 <= arr[i] <= 10^6',
      starter_code: `n = int(input().strip())
arr = list(map(int, input().split()))

even_sum = 0
max_val = 0

for i in range(0, n - 1):
    if arr[i] % 2 == 1:
        even_sum += arr[i]
    if arr[i] > max_val:
        max_val = arr[i]

print(even_sum, max_val)
`,
      sample_input: stage1Tests[0].input,
      sample_output: stage1Tests[0].expectedOutput,
      explanation: 'Even numbers are 2, 4, 6 (sum = 12). Maximum is 6. The starter code skips the last element, checks odd instead of even, and initializes max_val to 0.',
      test_cases: stage1Tests
    },
    {
      stage: 1,
      stage_name: 'Bug Hunt',
      language: 'c',
      title: 'Parity Sum & Peak Diagnostic',
      difficulty: 'Easy-Medium',
      points: 100,
      description:
        'The C program below is intended to read N integers, compute the sum of all even integers (including zero and negative evens), and determine the maximum value in the array.\n\nLocate and fix all bugs in loop bounds, parity checking, and initialization.',
      input_format: 'First line: integer N (1 <= N <= 1000).\nSecond line: N space-separated integers.',
      output_format: 'Print two space-separated integers: <even_sum> <max_value>.',
      constraints: '1 <= N <= 1000\n-10^6 <= arr[i] <= 10^6',
      starter_code: `#include <stdio.h>

int main(void) {
    int n;
    if (scanf("%d", &n) != 1) return 0;

    int arr[1005];
    for (int i = 0; i < n; i++) {
        scanf("%d", &arr[i]);
    }

    long long even_sum = 0;
    int max_val = 0;

    for (int i = 0; i < n - 1; i++) {
        if (arr[i] % 2 == 1) {
            even_sum += arr[i];
        }
        if (arr[i] > max_val) {
            max_val = arr[i];
        }
    }

    printf("%lld %d\\n", even_sum, max_val);
    return 0;
}
`,
      sample_input: stage1Tests[0].input,
      sample_output: stage1Tests[0].expectedOutput,
      explanation: 'Even numbers are 2, 4, 6 (sum = 12). Maximum is 6.',
      test_cases: stage1Tests
    },
    {
      stage: 1,
      stage_name: 'Bug Hunt',
      language: 'java',
      title: 'Parity Sum & Peak Diagnostic',
      difficulty: 'Easy-Medium',
      points: 100,
      description:
        'The Java program below is intended to read N integers, compute the sum of all even integers (including zero and negative evens), and determine the maximum value in the array.\n\nLocate and fix all bugs in loop bounds, parity checking, and initialization. Keep the public class named Main.',
      input_format: 'First line: integer N (1 <= N <= 1000).\nSecond line: N space-separated integers.',
      output_format: 'Print two space-separated integers: <even_sum> <max_value>.',
      constraints: '1 <= N <= 1000\n-10^6 <= arr[i] <= 10^6',
      starter_code: `import java.util.*;

public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        if (!sc.hasNextInt()) return;
        int n = sc.nextInt();
        int[] arr = new int[n];
        for (int i = 0; i < n; i++) {
            arr[i] = sc.nextInt();
        }

        long evenSum = 0;
        int maxVal = 0;

        for (int i = 0; i < n - 1; i++) {
            if (arr[i] % 2 == 1) {
                evenSum += arr[i];
            }
            if (arr[i] > maxVal) {
                maxVal = arr[i];
            }
        }

        System.out.println(evenSum + " " + maxVal);
    }
}
`,
      sample_input: stage1Tests[0].input,
      sample_output: stage1Tests[0].expectedOutput,
      explanation: 'Even numbers are 2, 4, 6 (sum = 12). Maximum is 6.',
      test_cases: stage1Tests
    },

    // ==================== STAGE 2: LOGIC BREAKER ====================
    {
      stage: 2,
      stage_name: 'Logic Breaker',
      language: 'python',
      title: 'Second Largest Distinct Element',
      difficulty: 'Medium',
      points: 150,
      description:
        'Given an array of N integers, find and print the second largest DISTINCT integer.\n\nDuplicate occurrences of the largest number do not count as the second largest. If fewer than two distinct values exist (for instance, N = 1 or all elements are identical), print NONE.',
      input_format: 'First line: integer N (1 <= N <= 100000).\nSecond line: N space-separated integers.',
      output_format: 'Print the second largest distinct integer, or NONE.',
      constraints: '1 <= N <= 100000\n-10^9 <= arr[i] <= 10^9',
      starter_code: `import sys

def solve():
    data = sys.stdin.read().split()
    if not data:
        return
    n = int(data[0])
    arr = list(map(int, data[1:1+n]))

    # Write your logic below and print the result (integer or "NONE")
    print("NONE")

if __name__ == "__main__":
    solve()
`,
      sample_input: stage2Tests[0].input,
      sample_output: stage2Tests[0].expectedOutput,
      explanation: 'Largest is 35, second largest distinct is 34.',
      test_cases: stage2Tests
    },
    {
      stage: 2,
      stage_name: 'Logic Breaker',
      language: 'c',
      title: 'Second Largest Distinct Element',
      difficulty: 'Medium',
      points: 150,
      description:
        'Given an array of N integers, find and print the second largest DISTINCT integer.\n\nDuplicate occurrences of the largest number do not count as the second largest. If fewer than two distinct values exist, print NONE.',
      input_format: 'First line: integer N (1 <= N <= 100000).\nSecond line: N space-separated integers.',
      output_format: 'Print the second largest distinct integer, or NONE.',
      constraints: '1 <= N <= 100000\n-10^9 <= arr[i] <= 10^9',
      starter_code: `#include <stdio.h>
#include <limits.h>

int main(void) {
    int n;
    if (scanf("%d", &n) != 1) return 0;

    // Read N integers and track first & second largest distinct values
    for (int i = 0; i < n; i++) {
        long long x;
        scanf("%lld", &x);
    }

    printf("NONE\\n");
    return 0;
}
`,
      sample_input: stage2Tests[0].input,
      sample_output: stage2Tests[0].expectedOutput,
      explanation: 'Largest is 35, second largest distinct is 34.',
      test_cases: stage2Tests
    },
    {
      stage: 2,
      stage_name: 'Logic Breaker',
      language: 'java',
      title: 'Second Largest Distinct Element',
      difficulty: 'Medium',
      points: 150,
      description:
        'Given an array of N integers, find and print the second largest DISTINCT integer.\n\nDuplicate occurrences of the largest number do not count as the second largest. If fewer than two distinct values exist, print NONE. Keep the public class named Main.',
      input_format: 'First line: integer N (1 <= N <= 100000).\nSecond line: N space-separated integers.',
      output_format: 'Print the second largest distinct integer, or NONE.',
      constraints: '1 <= N <= 100000\n-10^9 <= arr[i] <= 10^9',
      starter_code: `import java.io.*;
import java.util.*;

public class Main {
    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        String first = br.readLine();
        if (first == null || first.trim().isEmpty()) return;
        int n = Integer.parseInt(first.trim());
        StringTokenizer st = new StringTokenizer(br.readLine());
        long[] arr = new long[n];
        for (int i = 0; i < n; i++) {
            arr[i] = Long.parseLong(st.nextToken());
        }

        // Write your logic here
        System.out.println("NONE");
    }
}
`,
      sample_input: stage2Tests[0].input,
      sample_output: stage2Tests[0].expectedOutput,
      explanation: 'Largest is 35, second largest distinct is 34.',
      test_cases: stage2Tests
    },

    // ==================== STAGE 3: CODE MASTER ====================
    {
      stage: 3,
      stage_name: 'Code Master',
      language: 'python',
      title: 'K-Distinct Sliding Window',
      difficulty: 'Hard',
      points: 250,
      description:
        'Given an integer K and a lowercase alphabetic string S, determine the length of the longest contiguous substring of S that contains at most K distinct characters.\n\nNote: Large test cases contain up to 50,000 characters, so an O(N) sliding window algorithm is required to earn full marks.',
      input_format: 'First line: integer K (1 <= K <= 26).\nSecond line: string S consisting of lowercase English letters.',
      output_format: 'Print a single integer: the maximum valid substring length.',
      constraints: '1 <= K <= 26\n1 <= |S| <= 100000',
      starter_code: `import sys

def solve():
    lines = sys.stdin.read().splitlines()
    if len(lines) < 2:
        return
    k = int(lines[0].strip())
    s = lines[1].strip()

    # Implement sliding window for longest substring with <= k distinct chars
    print(0)

if __name__ == "__main__":
    solve()
`,
      sample_input: stage3Tests[0].input,
      sample_output: stage3Tests[0].expectedOutput,
      explanation: 'For K=2 and S="eceba", the longest valid substring is "ece" (length 3).',
      test_cases: stage3Tests
    },
    {
      stage: 3,
      stage_name: 'Code Master',
      language: 'c',
      title: 'K-Distinct Sliding Window',
      difficulty: 'Hard',
      points: 250,
      description:
        'Given an integer K and a lowercase alphabetic string S, determine the length of the longest contiguous substring of S that contains at most K distinct characters.\n\nNote: Large test cases contain up to 50,000 characters, so an O(N) sliding window algorithm is required for full marks.',
      input_format: 'First line: integer K (1 <= K <= 26).\nSecond line: string S consisting of lowercase English letters.',
      output_format: 'Print a single integer: the maximum valid substring length.',
      constraints: '1 <= K <= 26\n1 <= |S| <= 100000',
      starter_code: `#include <stdio.h>
#include <string.h>

static char s[100005];

int main(void) {
    int k;
    if (scanf("%d", &k) != 1) return 0;
    if (scanf("%100000s", s) != 1) return 0;

    // Implement O(N) sliding window using int freq[26]
    printf("0\\n");
    return 0;
}
`,
      sample_input: stage3Tests[0].input,
      sample_output: stage3Tests[0].expectedOutput,
      explanation: 'For K=2 and S="eceba", the longest valid substring is "ece" (length 3).',
      test_cases: stage3Tests
    },
    {
      stage: 3,
      stage_name: 'Code Master',
      language: 'java',
      title: 'K-Distinct Sliding Window',
      difficulty: 'Hard',
      points: 250,
      description:
        'Given an integer K and a lowercase alphabetic string S, determine the length of the longest contiguous substring of S that contains at most K distinct characters.\n\nNote: Large test cases contain up to 50,000 characters, so an O(N) sliding window algorithm is required for full marks. Keep the public class named Main.',
      input_format: 'First line: integer K (1 <= K <= 26).\nSecond line: string S consisting of lowercase English letters.',
      output_format: 'Print a single integer: the maximum valid substring length.',
      constraints: '1 <= K <= 26\n1 <= |S| <= 100000',
      starter_code: `import java.io.*;

public class Main {
    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        String kLine = br.readLine();
        if (kLine == null) return;
        int k = Integer.parseInt(kLine.trim());
        String s = br.readLine();
        if (s == null) return;
        s = s.trim();

        // Implement O(N) sliding window
        System.out.println(0);
    }
}
`,
      sample_input: stage3Tests[0].input,
      sample_output: stage3Tests[0].expectedOutput,
      explanation: 'For K=2 and S="eceba", the longest valid substring is "ece" (length 3).',
      test_cases: stage3Tests
    }
  ];

  const insertQ = db.prepare(`
    INSERT INTO questions (
      stage, stage_name, language, title, difficulty, points,
      description, input_format, output_format, constraints,
      starter_code, sample_input, sample_output, explanation,
      test_cases_json, time_limit_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const q of questions) {
    insertQ.run(
      q.stage,
      q.stage_name,
      q.language,
      q.title,
      q.difficulty,
      q.points,
      q.description,
      q.input_format,
      q.output_format,
      q.constraints,
      q.starter_code,
      q.sample_input,
      q.sample_output,
      q.explanation,
      JSON.stringify(q.test_cases),
      3000,
      now
    );
  }
}
