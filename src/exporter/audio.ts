import { createReadStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { MeetingExport, SpeakerSegment } from "./types";
import { runCommand } from "./process";

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE;

export async function renderRealtimeAudio(
  meeting: MeetingExport,
  maxDurationSeconds?: number,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  await mkdir(path.dirname(meeting.outputs.realtimeAudioPath), { recursive: true });

  const durationMs = Math.min(
    meeting.durationMs,
    Math.max(1, maxDurationSeconds ?? Number.POSITIVE_INFINITY) * 1_000,
  );
  const chunkMs = 5 * 60 * 1_000;
  const chunkPaths: string[] = [];
  const totalChunks = Math.max(1, Math.ceil(durationMs / chunkMs));

  for (let startMs = 0; startMs < durationMs; startMs += chunkMs) {
    const endMs = Math.min(durationMs, startMs + chunkMs);
    const chunkPath = path.join(
      path.dirname(meeting.outputs.realtimeAudioPath),
      `chunk-${String(chunkPaths.length).padStart(4, "0")}.wav`,
    );
    await renderAudioChunk(meeting.speakerSegments, chunkPath, startMs, endMs);
    chunkPaths.push(chunkPath);
    onProgress?.(chunkPaths.length / totalChunks);
  }

  if (chunkPaths.length === 1) {
    await runCommand("ffmpeg", [
      "-y",
      "-i",
      chunkPaths[0],
      "-ac",
      "2",
      "-ar",
      "48000",
      meeting.outputs.realtimeAudioPath,
    ]);
    return meeting.outputs.realtimeAudioPath;
  }

  const listPath = path.join(path.dirname(meeting.outputs.realtimeAudioPath), "audio-chunks.txt");
  await writeFile(
    listPath,
    chunkPaths.map((chunkPath) => `file '${chunkPath.replaceAll("'", "'\\''")}'`).join("\n"),
  );
  await runCommand("ffmpeg", [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listPath,
    "-c",
    "copy",
    meeting.outputs.realtimeAudioPath,
  ]);

  return meeting.outputs.realtimeAudioPath;
}

export async function renderCondensedAudio(meeting: MeetingExport): Promise<string> {
  await mkdir(path.dirname(meeting.outputs.condensedAudioPath), { recursive: true });
  await runPipedFfmpeg(meeting.outputs.condensedAudioPath, meeting.speakerSegments);
  return meeting.outputs.condensedAudioPath;
}

async function renderAudioChunk(
  segments: SpeakerSegment[],
  outputPath: string,
  chunkStartMs: number,
  chunkEndMs: number,
): Promise<void> {
  const overlapping = segments.filter(
    (segment) =>
      segment.offsetMs < chunkEndMs &&
      segment.offsetMs + segment.durationMs > chunkStartMs,
  );

  if (overlapping.length === 0) {
    await runCommand("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `anullsrc=channel_layout=stereo:sample_rate=48000:d=${(chunkEndMs - chunkStartMs) / 1_000}`,
      outputPath,
    ]);
    return;
  }

  const args = ["-y"];
  const filterParts: string[] = [];

  for (const [index, segment] of overlapping.entries()) {
    args.push("-f", "s16le", "-ar", "48000", "-ac", "2", "-i", segment.path);
    const trimStartMs = Math.max(0, chunkStartMs - segment.offsetMs);
    const delayMs = Math.max(0, segment.offsetMs - chunkStartMs);
    const label = `a${index}`;
    filterParts.push(
      `[${index}:a]atrim=start=${trimStartMs / 1_000},asetpts=PTS-STARTPTS,adelay=${delayMs}:all=1[${label}]`,
    );
  }

  const durationSeconds = (chunkEndMs - chunkStartMs) / 1_000;
  const mixInputs = overlapping.map((_, index) => `[a${index}]`).join("");
  const filter =
    overlapping.length === 1
      ? `${filterParts.join(";")};[a0]atrim=duration=${durationSeconds}[mix]`
      : `${filterParts.join(";")};${mixInputs}amix=inputs=${overlapping.length}:normalize=0:duration=longest,atrim=duration=${durationSeconds}[mix]`;

  args.push("-filter_complex", filter, "-map", "[mix]", "-ac", "2", "-ar", "48000", outputPath);
  await runCommand("ffmpeg", args);
}

function runPipedFfmpeg(outputPath: string, segments: SpeakerSegment[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      [
        "-y",
        "-f",
        "s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-i",
        "pipe:0",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "96k",
        outputPath,
      ],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`));
    });

    void pipeSegments(child.stdin, segments).catch((error: unknown) => {
      child.stdin.destroy(error instanceof Error ? error : undefined);
      reject(error);
    });
  });
}

async function pipeSegments(output: NodeJS.WritableStream, segments: SpeakerSegment[]): Promise<void> {
  for (const segment of segments) {
    await new Promise<void>((resolve, reject) => {
      const input = createReadStream(segment.path);
      input.on("error", reject);
      input.on("end", resolve);
      input.pipe(output, { end: false });
    });
  }
  output.end();
}

export function pcmDurationMs(byteSize: number): number {
  return Math.round((byteSize / BYTES_PER_SECOND) * 1_000);
}
