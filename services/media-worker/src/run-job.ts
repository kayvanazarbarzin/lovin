// One media job in its own process (T-516, ADR-010): `node run-job.ts <jobDir>` reads
// `<jobDir>/job.json` and `<jobDir>/input`, runs the job's FFmpeg commands, probes each output and
// writes `<jobDir>/result.json` — `{ ok: true, input, outputs }` or `{ ok: false, error }`. It never
// opens anything but files of its job directory; the supervisor (main.ts) bounds its wall time. A
// video project render (`compose`, T-555) has no `input`: it probes each file its layers and audio
// name, so an unreadable file fails the job, a layer must have a picture, and an audio entry whose
// file has no sound (a silent clip) is left out of the mix.
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { commandsOf, parseProbe, probeArgs, type Command, type JobSpec } from './commands.ts';
import { composeCommand, type ComposeSpec } from './compose.ts';

const MAX_OUTPUT_BYTES = Number(process.env['MEDIA_MAX_OUTPUT_MB'] ?? '500') * 1024 * 1024;

function probe(file: string) {
  const run = spawnSync('ffprobe', probeArgs(file), { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`MEDIA_UNREADABLE: ${run.stderr.trim().slice(0, 300)}`);
  return parseProbe(run.stdout);
}

/** The render's spec without silent audio, once every file it names was probed. */
function audible(dir: string, spec: ComposeSpec): ComposeSpec {
  const files = new Set([...spec.layers, ...spec.audio].map((item) => item.file));
  const probes = new Map([...files].map((file) => [file, probe(`${dir}/${file}`)]));
  if (spec.layers.some((layer) => !probes.get(layer.file)?.video))
    throw new Error('MEDIA_NOT_VIDEO');
  return { ...spec, audio: spec.audio.filter((sound) => probes.get(sound.file)?.audio) };
}

function runJob(dir: string) {
  const spec = JSON.parse(readFileSync(`${dir}/job.json`, 'utf8')) as JobSpec | ComposeSpec;
  mkdirSync(`${dir}/out`, { recursive: true });
  if (spec.kind === 'compose') {
    const heard = audible(dir, spec);
    const outputs = runCommands(dir, [composeCommand(heard, dir)]);
    return { ok: true, input: { layers: heard.layers.length, audio: heard.audio.length }, outputs };
  }
  const source = probe(`${dir}/input`);
  return { ok: true, input: source, outputs: runCommands(dir, commandsOf(spec, dir, source)) };
}

function runCommands(dir: string, commands: Command[]) {
  const outputs = [];
  for (const command of commands) {
    const run = spawnSync('ffmpeg', command.args, { encoding: 'utf8' });
    if (run.status !== 0) throw new Error(`MEDIA_FAILED: ${run.stderr.trim().slice(0, 300)}`);
    const bytes = statSync(command.output).size;
    if (bytes > MAX_OUTPUT_BYTES) throw new Error('MEDIA_OUTPUT_TOO_LARGE');
    outputs.push({ file: command.output.slice(dir.length + 1), bytes, ...probe(command.output) });
  }
  return outputs;
}

const dir = process.argv[2];
if (!dir) throw new Error('usage: run-job.ts <jobDir>');
let result: unknown;
try {
  result = runJob(dir);
} catch (error) {
  result = { ok: false, error: error instanceof Error ? error.message : String(error) };
}
// Written whole, then renamed: the Lavin worker never reads a half-written result.
writeFileSync(`${dir}/result.json.part`, JSON.stringify(result));
renameSync(`${dir}/result.json.part`, `${dir}/result.json`);
