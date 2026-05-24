import {
  EndBehaviorType,
  VoiceConnection,
  VoiceReceiver,
} from "@discordjs/voice";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import prism from "prism-media";
import { safeFileName } from "./fileNames";

type Segment = {
  userId: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  offsetMs: number;
  path: string;
  failed?: boolean;
  error?: string;
};

export type SpeakerStats = {
  userId: string;
  totalSpeakingMs: number;
  segmentCount: number;
};

export type RecordingResult = {
  startedAt: string;
  stoppedAt: string;
  outputPath?: string;
  segments: Segment[];
  speakerStats: SpeakerStats[];
};

type ActiveSegment = {
  stream: Readable;
  segment: Segment;
  done: Promise<void>;
};

export class VoiceRecorder {
  private readonly receiver: VoiceReceiver;
  private readonly startedAt = new Date();
  private readonly rawDirectory: string;
  private readonly activeSegments = new Map<string, ActiveSegment>();
  private readonly segments: Segment[] = [];
  private stopped = false;

  constructor(
    connection: VoiceConnection,
    private readonly meetingDirectory: string,
  ) {
    this.receiver = connection.receiver;
    this.rawDirectory = path.join(meetingDirectory, "raw-audio");
  }

  async start(): Promise<void> {
    await mkdir(this.rawDirectory, { recursive: true });
    this.receiver.speaking.on("start", (userId) => {
      void this.startUserSegment(userId);
    });
  }

  async stop(): Promise<RecordingResult> {
    this.stopped = true;

    for (const activeSegment of this.activeSegments.values()) {
      activeSegment.stream.destroy();
    }

    await Promise.allSettled(
      [...this.activeSegments.values()].map((segment) => segment.done),
    );

    const stoppedAt = new Date();
    const outputPath = await this.mixSegments(stoppedAt);

    const result: RecordingResult = {
      startedAt: this.startedAt.toISOString(),
      stoppedAt: stoppedAt.toISOString(),
      outputPath,
      segments: this.segments,
      speakerStats: this.getSpeakerStats(),
    };

    await writeFile(
      path.join(this.meetingDirectory, "recording.json"),
      JSON.stringify(result, null, 2),
    );

    return result;
  }

  private async startUserSegment(userId: string): Promise<void> {
    if (this.stopped || this.activeSegments.has(userId)) {
      return;
    }

    const segmentStartedAt = new Date();
    const segment: Segment = {
      userId,
      startedAt: segmentStartedAt.toISOString(),
      offsetMs: Math.max(0, segmentStartedAt.getTime() - this.startedAt.getTime()),
      path: path.join(
        this.rawDirectory,
        `${Date.now()}-${safeFileName(userId)}.pcm`,
      ),
    };

    this.segments.push(segment);

    const opusStream = this.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: 1_000,
      },
    });

    const decoder = new prism.opus.Decoder({
      rate: 48_000,
      channels: 2,
      frameSize: 960,
    });

    const done = pipeline(opusStream, decoder, createWriteStream(segment.path))
      .catch((error: Error) => {
        segment.failed = true;
        segment.error = error.message;
        if (!this.stopped) {
          console.error(`Failed to save voice segment for ${userId}:`, error);
        }
      })
      .finally(() => {
        const endedAt = new Date();
        segment.endedAt = endedAt.toISOString();
        segment.durationMs = Math.max(
          0,
          endedAt.getTime() - segmentStartedAt.getTime(),
        );
        this.activeSegments.delete(userId);
      });

    this.activeSegments.set(userId, { stream: opusStream, segment, done });
  }

  private getSpeakerStats(): SpeakerStats[] {
    const stats = new Map<string, SpeakerStats>();

    for (const segment of this.segments) {
      if (segment.failed) {
        continue;
      }

      const current = stats.get(segment.userId) ?? {
        userId: segment.userId,
        totalSpeakingMs: 0,
        segmentCount: 0,
      };

      current.totalSpeakingMs += segment.durationMs ?? 0;
      current.segmentCount += 1;
      stats.set(segment.userId, current);
    }

    return [...stats.values()].sort(
      (left, right) => right.totalSpeakingMs - left.totalSpeakingMs,
    );
  }

  private async mixSegments(stoppedAt: Date): Promise<string | undefined> {
    const validSegments = await this.getValidSegments();
    if (validSegments.length === 0) {
      return undefined;
    }

    const outputPath = path.join(
      this.meetingDirectory,
      `meeting-${this.startedAt.toISOString().replace(/[:.]/g, "-")}.mp3`,
    );

    if (validSegments.length > 200) {
      await runCondensedFfmpeg(outputPath, validSegments);
      return outputPath;
    }

    const args = this.buildFfmpegArgs(outputPath, stoppedAt, validSegments);
    await runFfmpeg(args).catch(async (error: unknown) => {
      console.error("Timed mix failed, falling back to condensed recording:", error);
      await runCondensedFfmpeg(outputPath, validSegments);
    });
    return outputPath;
  }

  private async getValidSegments(): Promise<Segment[]> {
    const validSegments: Segment[] = [];

    for (const segment of this.segments) {
      if (segment.failed) {
        continue;
      }

      const fileStat = await stat(segment.path).catch(() => undefined);
      if (!fileStat || fileStat.size === 0) {
        segment.failed = true;
        segment.error = "Segment file is missing or empty.";
        continue;
      }

      validSegments.push(segment);
    }

    return validSegments;
  }

  private buildFfmpegArgs(
    outputPath: string,
    stoppedAt: Date,
    segments: Segment[],
  ): string[] {
    const args = ["-y"];

    for (const segment of segments) {
      args.push(
        "-f",
        "s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-i",
        segment.path,
      );
    }

    const delayedLabels = segments.map((segment, index) => {
      const label = `a${index}`;
      return `[${index}:a]adelay=${segment.offsetMs}:all=1[${label}]`;
    });

    const mixedDurationSeconds = Math.max(
      1,
      Math.ceil((stoppedAt.getTime() - this.startedAt.getTime()) / 1_000),
    );

    const filter =
      segments.length === 1
        ? `${delayedLabels[0]};[a0]atrim=duration=${mixedDurationSeconds}[mix]`
        : `${delayedLabels.join(";")};${segments
            .map((_, index) => `[a${index}]`)
            .join("")}amix=inputs=${segments.length}:normalize=0:duration=longest,atrim=duration=${mixedDurationSeconds}[mix]`;

    args.push(
      "-filter_complex",
      filter,
      "-map",
      "[mix]",
      "-ac",
      "2",
      "-ar",
      "48000",
      outputPath,
    );

    return args;
  }
}

function runCondensedFfmpeg(
  outputPath: string,
  segments: Segment[],
): Promise<void> {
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

    void writeSegmentsToStream(child.stdin, segments).catch((error: unknown) => {
      child.stdin.destroy(error instanceof Error ? error : undefined);
      reject(error);
    });
  });
}

async function writeSegmentsToStream(
  output: NodeJS.WritableStream,
  segments: Segment[],
): Promise<void> {
  for (const segment of segments) {
    await new Promise<void>((resolve, reject) => {
      const input = createReadStream(segment.path);
      input.on("error", reject);
      output.on("error", reject);
      input.on("end", resolve);
      input.pipe(output, { end: false });
    });
  }

  output.end();
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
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
  });
}
