/**
 * Process entry. Loads the real main module inside a guard so
 * that an error while LOADING it — a missing module, a syntax error, a native
 * module that will not load — is reported in words with a log file, not as a
 * bare stack. (a packaged build requiring a file it did not ship) died
 * exactly there, before any code of main.ts could run.
 *
 * It also makes the standard streams safe first. A Windows GUI app may start
 * with no usable console handle; Node then throws `EBADF` the first time
 * anything reads `process.stdout`/`process.stderr` (measured under wine: a
 * dependency that checks `process.stderr` while loading killed the start). A
 * stream that cannot be opened is replaced with one that discards output —
 * logging never decides whether the app starts.
 *
 * Keep this file tiny and dependency-free beyond electron + node builtins.
 */
import { Writable } from 'node:stream';
import { failStartup } from './startup-fail';

for (const name of ['stdout', 'stderr'] as const) {
  try {
    void process[name].fd;
  } catch {
    const sink = new Writable({
      write(_chunk, _enc, cb) {
        cb();
      }
    });
    Object.defineProperty(process, name, { value: Object.assign(sink, { fd: -1, isTTY: false }), configurable: true });
  }
}

try {
  require('./main');
} catch (e) {
  failStartup(e);
}
