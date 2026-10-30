// Voice notes, up to 2 minutes. AAC in MP4 wherever the browser can record it (Safari; Chrome and
// Edge on Windows, macOS and Android), since every browser plays it, older iPhones included.
// Elsewhere (Firefox, Chrome on Linux) Opus in WebM, which iPhones play from iOS 17.4.
import { MAX_VOICE_SECONDS } from "./config";

const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/mp4"];
const MAX_VOICE_MS = MAX_VOICE_SECONDS * 1000;

export const canRecord = () => typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

// Asks for the microphone (the browser prompts the first time) and starts recording. onEnd runs if
// recording has to end on its own (2 minutes, the page hidden, the mic taken away): call stop() then.
// The length is measured here because MediaRecorder files often carry none (Chrome's WebM before
// 140, every fragmented MP4), so players would show Infinity or 0:00.
export async function recordVoice(onEnd: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }); // echo and noise reduction are on by default
  const rec = new MediaRecorder(stream, {
    mimeType: TYPES.find((t) => MediaRecorder.isTypeSupported(t)),
    audioBitsPerSecond: 32_000, // speech stays clear; 2 minutes ≈ 0.5 MB (Chrome on Windows raises AAC to 96k: 1.4 MB)
  });
  const chunks: Blob[] = [];
  let startedAt = performance.now();
  rec.onstart = () => (startedAt = performance.now());
  rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
  // "stop" comes once, after the last chunk, whether we stopped it or it stopped itself (tracks ended).
  const stoppedAt = new Promise<number>((done) => (rec.onstop = () => done(performance.now())));
  const hidden = () => document.visibilityState === "hidden" && onEnd();
  const cap = setTimeout(onEnd, MAX_VOICE_MS);
  document.addEventListener("visibilitychange", hidden);
  for (const t of stream.getAudioTracks()) t.onended = onEnd;
  rec.start(); // no timeslice: one piece at the end, which also lets Chrome write the length into WebM
  const release = () => {
    clearTimeout(cap);
    document.removeEventListener("visibilitychange", hidden);
    for (const t of stream.getTracks()) t.stop(); // turns the browser's and the phone's mic indicator off
  };
  return {
    async stop() {
      if (rec.state !== "inactive") rec.stop();
      const durationMs = Math.min(MAX_VOICE_MS, Math.round((await stoppedAt) - startedAt));
      release();
      const type = rec.mimeType.split(";")[0].trim() || "audio/mp4";
      return { file: new File(chunks, `Voice note.${type === "audio/webm" ? "webm" : "m4a"}`, { type }), durationMs };
    },
    cancel() {
      if (rec.state !== "inactive") rec.stop();
      release();
    },
  };
}
