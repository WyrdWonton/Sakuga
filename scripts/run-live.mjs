// Runs the live-network tests (tests/live/*.live.ts).
// NOT part of `npm test` — those tests hit real endpoints.
//
//   npm run test:live
//   SAKUGA_LIVE_GAP=20 npm run test:live     # wider provider spacing per file
//
// One file at a time, with a spacing between them: the AniList client shares
// one rate limiter, so running the files in one process burst them into a
// single minute of the provider's budget (measured: the client's own counter
// reported `budget 0/30` and the provider answered 429 to the requests after
// it). Sequential + spacing keeps the suite inside the provider's window, and
// prints how long it waited so the run's record can name the cause of a
// refusal instead of blaming a test.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '..', 'tests', 'live');
let files = [];
try {
  files = readdirSync(dir)
    .filter((f) => f.endsWith('.live.ts'))
    .sort()
    .map((f) => path.join(dir, f));
} catch {
  // no live test directory: nothing to run
}
if (files.length === 0) {
  console.log('no live tests found in tests/live/ (nothing to run)');
  process.exit(0);
}

const gap = Number(process.env.SAKUGA_LIVE_GAP ?? 12_000);
const sleep = (ms) => {
  // the runner is a gate, not the app: a busy wait is fine here and keeps the
  // script free of another process.
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    /* waiting */
  }
};

let failed = [];
for (let i = 0; i < files.length; i++) {
  console.log(`live file ${i + 1}/${files.length}: ${path.basename(files[i])}`);
  const r = spawnSync(process.execPath, ['--import', 'tsx', '--test', files[i]], {
    stdio: 'inherit'
  });
  const status = r.status ?? r.code;
  if (status !== 0) failed.push(path.basename(files[i]));
  if (i < files.length - 1 && gap > 0) {
    // the provider's per-minute budget is what recovers; the runner says so
    sleep(gap);
  }
}
if (failed.length > 0) {
  console.log('live files that did not pass: ' + failed.join(', '));
  process.exit(1);
}
console.log('live files: ' + files.length + ' run one at a time, ' + gap + 'ms apart (the provider window is what recovers between them)');
process.exit(0);
