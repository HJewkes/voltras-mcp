// Synthetic speech files -> mixed sound -> the real VoiceListener, with the real voice detector
// and real whisper. Nothing is played or recorded, and no unit is involved.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

const SAMPLE_RATE = 16000;
const FRAME_BYTES = 1024;
const SPOKEN_RMS = 0.07;
const CACHE = process.env.STOP_SIM_CACHE ?? join(tmpdir(), 'stop-word-sim');
mkdirSync(CACHE, { recursive: true });

const sha = (data) => createHash('sha1').update(data).digest('hex');
const samples = (ms) => Math.round((ms * SAMPLE_RATE) / 1000);
const tick = () => new Promise((resolve) => setImmediate(resolve));

export const durationMs = (pcm) => (pcm.length / SAMPLE_RATE) * 1000;

function synthesise(text, voice, speed) {
  const file = join(CACHE, `${sha(`${text}|${voice}|${speed}`)}.raw`);
  if (!existsSync(file)) {
    const wav = `${file}.${process.pid}.wav`;
    execFileSync('espeak-ng', ['-v', voice, '-s', String(speed), '-w', wav, text]);
    const toRaw = ['-ar', String(SAMPLE_RATE), '-ac', '1', '-f', 's16le', '-'];
    writeFileSync(file, execFileSync('ffmpeg', ['-v', 'error', '-i', wav, ...toRaw]));
  }
  return readFileSync(file);
}

/** Speech as samples, with the silence at each end cut and every voice equally loud. */
export function say(text, voice, speed = 165) {
  const raw = synthesise(text, voice, speed);
  const pcm = Float64Array.from(
    { length: raw.length / 2 },
    (_, i) => raw.readInt16LE(i * 2) / 32768,
  );
  const isSound = (x) => Math.abs(x) >= 0.01;
  const cut = pcm.slice(pcm.findIndex(isSound), pcm.findLastIndex(isSound) + 1);
  const rms = Math.sqrt(cut.reduce((sum, x) => sum + x * x, 0) / cut.length);
  return cut.map((x) => x / rms);
}

/** Lay `parts` ({pcm, atMs, db}) over faint noise. Seeded, so the same trial sounds the same. */
export function mix(parts, totalMs) {
  let seed = 12345;
  const out = Float64Array.from({ length: samples(totalMs) }, () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return (seed / 2147483648 - 0.5) * 0.004;
  });
  for (const { pcm, atMs, db } of parts) {
    const start = samples(atMs);
    const gain = SPOKEN_RMS * 10 ** (db / 20);
    for (let i = 0; i < pcm.length && start + i < out.length; i += 1)
      out[start + i] += pcm[i] * gain;
  }
  const buffer = Buffer.alloc(out.length * 2);
  out.forEach((x, i) =>
    buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2),
  );
  return buffer;
}

/** The app's own whisper call, remembering each answer so a second build is quick to compare. */
export function makeWhisper(dist) {
  const adapter = process.env.STOP_SIM_WHISPER;
  const load = adapter && (() => createRequire(import.meta.url)(adapter));
  const real = load ? dist.defaultWhisper(load) : dist.defaultWhisper();
  return async (audio, model) => {
    const file = join(CACHE, `${sha(audio)}.${model}.txt`);
    if (existsSync(file)) return { transcript: readFileSync(file, 'utf8') };
    const result = await real(audio, model);
    writeFileSync(file, result.transcript);
    return result;
  };
}

/** Play one trial into a listener, frame by frame, and return what it acted on and when. */
export async function listen(dist, deps, whisper, { pcm, line }) {
  const stream = new PassThrough();
  const events = [];
  let at = 0;
  const note = (kind) => (e) => events.push({ kind, at, text: e.transcript ?? e.message });
  const listener = new dist.VoiceListener(
    {
      ...deps,
      audioFactory: () => ({ stream, stop: () => undefined }),
      vadFactory: dist.defaultVadFactory,
      whisper,
      now: () => at,
    },
    {
      onSafetyPhrase: note('stop'),
      onVoiceInput: note('voice'),
      onWeightCommand: note('weight'),
      onError: note('error'),
    },
  );
  const armed = listener.start(dist.resolveStartArgs({}));
  const isBusy = () =>
    listener.pendingFrames.length > 0 || listener.drainingFrames || listener.drainingTranscriptions;
  // Not read from the handle: some builds return none from mute().
  let phase = 'before';
  let handle;
  for (let offset = 0; offset + FRAME_BYTES <= pcm.length; offset += FRAME_BYTES) {
    at = offset / (SAMPLE_RATE / 500);
    if (phase === 'before' && at >= line.fromMs) {
      handle = listener.mute(line.text);
      phase = 'speaking';
    }
    if (phase === 'speaking' && at >= line.toMs) {
      listener.unmute(handle);
      phase = 'after';
    }
    stream.write(pcm.subarray(offset, offset + FRAME_BYTES));
    do await tick();
    while (isBusy());
  }
  await armed;
  await listener.stop();
  return events;
}
