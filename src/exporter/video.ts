import { mkdir } from "node:fs/promises";
import path from "node:path";
import { renderRealtimeAudio } from "./audio";
import { parseFfmpegTimeSeconds } from "./ffmpegProgress";
import { writeAssOverlay } from "./overlays";
import { runCommand } from "./process";
import { MeetingExport, RenderOptions } from "./types";

export type RenderProgressUpdate = {
  progress: number;
  stage: string;
};

export async function renderYoutubeVideo(
  meeting: MeetingExport,
  options: RenderOptions = {},
  onProgress?: (update: RenderProgressUpdate) => void,
): Promise<string> {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const durationSeconds = Math.max(
    1,
    Math.ceil(
      Math.min(
        meeting.durationMs,
        Math.max(1, options.maxDurationSeconds ?? Number.POSITIVE_INFINITY) * 1_000,
      ) / 1_000,
    ),
  );
  const outputPath = options.outputName
    ? path.join(path.dirname(meeting.outputs.youtubeVideoPath), options.outputName)
    : meeting.outputs.youtubeVideoPath;

  const report = (progress: number, stage: string): void => {
    onProgress?.({ progress, stage });
  };

  report(2, "Preparing render");
  await mkdir(path.dirname(outputPath), { recursive: true });

  report(5, "Rendering audio");
  const audioPath = await renderRealtimeAudio(meeting, options.maxDurationSeconds, (fraction) => {
    report(5 + fraction * 45, "Rendering audio");
  });

  report(52, "Building overlay");
  const overlayPath = await writeAssOverlay(meeting, meeting.outputs.overlayPath, options.maxDurationSeconds);

  report(55, "Encoding video");
  await runCommand(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=#101820:s=${width}x${height}:r=30:d=${durationSeconds}`,
      "-i",
      audioPath,
      "-vf",
      `ass=${escapeFilterPath(overlayPath)}`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-shortest",
      outputPath,
    ],
    (stderrChunk) => {
      const elapsedSeconds = parseFfmpegTimeSeconds(stderrChunk);
      if (elapsedSeconds === null) {
        return;
      }

      const encodeFraction = Math.min(1, elapsedSeconds / durationSeconds);
      report(55 + encodeFraction * 44, "Encoding video");
    },
  );

  report(100, "Complete");
  return outputPath;
}

function escapeFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}
