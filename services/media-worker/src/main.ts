// The media worker's sandboxed runner (T-516, ADR-010): it has no network; the Lavin worker hands
// it jobs as directories under MEDIA_JOBS_DIR (`job.json` + `input`) and takes `result.json` back.
// Each job runs in its own process (run-job.ts); one that outlives MEDIA_WALL_SECONDS is killed
// and answered with MEDIA_TIMEOUT, so a hostile file stalls or crashes only its own job.
import { spawn } from 'node:child_process';
import { existsSync, openSync, closeSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = process.env['MEDIA_JOBS_DIR'] ?? '/jobs';
const wallMs = Number(process.env['MEDIA_WALL_SECONDS'] ?? '600') * 1000;
const parallel = Number(process.env['MEDIA_PARALLEL'] ?? '1');
const runJob = fileURLToPath(new URL('./run-job.ts', import.meta.url));
let running = 0;

/** Marks the job taken (exclusive create), so two runners never take the same one. */
function take(dir: string) {
  try {
    closeSync(openSync(`${dir}/taken`, 'wx'));
    return true;
  } catch {
    return false;
  }
}

function start(dir: string) {
  running += 1;
  const child = spawn(process.execPath, [runJob, dir], { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), wallMs);
  child.on('exit', () => {
    clearTimeout(timer);
    running -= 1;
    if (existsSync(`${dir}/result.json`)) return;
    // The Lavin worker may have given up and removed the job directory meanwhile.
    try {
      writeFileSync(
        `${dir}/result.json.part`,
        JSON.stringify({ ok: false, error: 'MEDIA_TIMEOUT' }),
      );
      renameSync(`${dir}/result.json.part`, `${dir}/result.json`);
    } catch {
      // nothing left to answer
    }
  });
}

function scan() {
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    if (running >= parallel) return;
    const dir = `${root}/${name}`;
    if (existsSync(`${dir}/job.json`) && !existsSync(`${dir}/result.json`) && take(dir)) start(dir);
  }
}

setInterval(scan, 500);
