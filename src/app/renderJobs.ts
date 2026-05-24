import { access, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeMeeting } from "../exporter/artifacts";
import type { MeetingExport } from "../exporter/types";
import { resolveMeetingDirectory } from "../exporter/meetingLibrary";
import { readRenderStatus, writeRenderStatus, type RenderJobState } from "../exporter/renderStatus";
import { renderYoutubeVideo } from "../exporter/video";

const activeRenders = new Set<string>();

export type MeetingVideo = {
  fileName: string;
  label: string;
  size: number;
  modifiedAt: string;
  downloadUrl: string;
};

export async function getRenderJobStatus(meetingId: string): Promise<RenderJobState> {
  const status = await readRenderStatus(meetingId);
  if (status.status === "running") {
    return status;
  }

  if (status.outputPath) {
    const meetingDirectory = resolveMeetingDirectory(meetingId);
    const resolved = await resolveIfAccessible(status.outputPath, meetingDirectory);
    if (resolved) {
      return {
        status: "completed",
        label: status.label || "YouTube MP4",
        progress: 100,
        stage: "Complete",
        outputPath: resolved,
        error: status.status === "failed" ? status.error : undefined,
        startedAt: status.startedAt,
        updatedAt: status.updatedAt,
      };
    }
  }

  const videos = await listMeetingVideos(meetingId);
  if (videos.length === 0) {
    return status;
  }

  const primary = videos.find((video) => !video.fileName.includes("-sample-")) ?? videos[0];
  return {
    status: "completed",
    label: status.label || primary.label,
    progress: 100,
    stage: "Complete",
    outputPath: path.join(resolveMeetingDirectory(meetingId), "youtube", primary.fileName),
    error: status.status === "failed" ? status.error : undefined,
    startedAt: status.startedAt,
    updatedAt: status.updatedAt,
  };
}

export async function startRenderJob(
  meetingId: string,
  options: {
    label: string;
    sampleSeconds?: number;
    title?: string;
    dateLabel?: string;
    outputName?: string;
  },
): Promise<{ started: boolean; status: Awaited<ReturnType<typeof readRenderStatus>> }> {
  if (activeRenders.has(meetingId)) {
    throw new Error("A render is already running for this meeting.");
  }

  activeRenders.add(meetingId);
  const status = await writeRenderStatus(meetingId, {
    status: "running",
    label: options.label,
    progress: 0,
    stage: "Starting",
    outputPath: undefined,
    error: undefined,
    startedAt: new Date().toISOString(),
  });

  void runRenderJob(meetingId, options)
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Render job crashed for ${meetingId}: ${message}`);
    })
    .finally(() => {
      activeRenders.delete(meetingId);
    });

  return { started: true, status };
}

async function runRenderJob(
  meetingId: string,
  options: {
    label: string;
    sampleSeconds?: number;
    title?: string;
    dateLabel?: string;
    outputName?: string;
  },
): Promise<void> {
  let lastWrittenProgress = -1;
  let lastWriteAt = 0;

  const reportProgress = async (progress: number, stage: string): Promise<void> => {
    const now = Date.now();
    if (progress < 100 && progress - lastWrittenProgress < 1 && now - lastWriteAt < 1000) {
      return;
    }

    lastWrittenProgress = progress;
    lastWriteAt = now;

    try {
      await writeRenderStatus(meetingId, {
        status: "running",
        label: options.label,
        progress,
        stage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed to update render progress for ${meetingId}: ${message}`);
    }
  };

  try {
    const meeting = await normalizeMeeting(meetingId);
    const outputName =
      options.outputName ??
      (options.sampleSeconds ? sampleOutputName(meeting, options.sampleSeconds) : undefined);
    const outputPath = await renderYoutubeVideo(
      meeting,
      {
        title: options.title,
        dateLabel: options.dateLabel,
        maxDurationSeconds: options.sampleSeconds,
        outputName,
      },
      ({ progress, stage }) => {
        void reportProgress(progress, stage);
      },
    );

    await writeRenderStatus(meetingId, {
      status: "completed",
      label: options.label,
      progress: 100,
      stage: "Complete",
      outputPath,
      error: undefined,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await writeRenderStatus(meetingId, {
        status: "failed",
        label: options.label,
        stage: "Failed",
        error: message,
      });
    } catch (writeError) {
      const writeMessage = writeError instanceof Error ? writeError.message : String(writeError);
      console.error(`Failed to record render failure for ${meetingId}: ${writeMessage}`);
    }
  }
}

export async function listMeetingVideos(meetingId: string): Promise<MeetingVideo[]> {
  const meetingDirectory = resolveMeetingDirectory(meetingId);
  const youtubeDirectory = path.join(meetingDirectory, "youtube");
  const entries = await readdir(youtubeDirectory).catch(() => []);
  const videos: MeetingVideo[] = [];

  for (const entry of entries) {
    if (!entry.endsWith(".mp4")) {
      continue;
    }

    const filePath = path.join(youtubeDirectory, entry);
    const fileStat = await stat(filePath).catch(() => null);
    if (!fileStat?.isFile()) {
      continue;
    }

    videos.push({
      fileName: entry,
      label: inferVideoLabel(entry),
      size: fileStat.size,
      modifiedAt: fileStat.mtime.toISOString(),
      downloadUrl: `/api/meetings/${meetingId}/video/download/${encodeURIComponent(entry)}`,
    });
  }

  return videos.sort((left, right) => {
    const fullLeft = left.fileName.includes("-sample-") ? 1 : 0;
    const fullRight = right.fileName.includes("-sample-") ? 1 : 0;
    if (fullLeft !== fullRight) {
      return fullLeft - fullRight;
    }
    return right.modifiedAt.localeCompare(left.modifiedAt);
  });
}

export async function resolveDownloadVideoPath(
  meetingId: string,
  fileName?: string,
): Promise<string> {
  if (fileName) {
    return resolveDownloadVideoPathByName(meetingId, fileName);
  }

  const videos = await listMeetingVideos(meetingId);
  const primary = videos.find((video) => !video.fileName.includes("-sample-")) ?? videos[0];
  if (!primary) {
    throw new Error("No rendered MP4 found for this meeting.");
  }

  return resolveDownloadVideoPathByName(meetingId, primary.fileName);
}

export async function resolveDownloadVideoPathByName(
  meetingId: string,
  fileName: string,
): Promise<string> {
  const meetingDirectory = resolveMeetingDirectory(meetingId);
  const decodedName = path.basename(decodeURIComponent(fileName));
  const filePath = path.join(meetingDirectory, "youtube", decodedName);
  const resolved = await resolveIfAccessible(filePath, meetingDirectory);
  if (!resolved) {
    throw new Error("Video file not found.");
  }

  return resolved;
}

function sampleOutputName(meeting: MeetingExport, sampleSeconds: number): string {
  const dateSlug = meeting.startedAt.slice(0, 10);
  return `gulf-coast-mesh-${dateSlug}-sample-${sampleSeconds}s.mp4`;
}

function inferVideoLabel(fileName: string): string {
  const sampleMatch = /-sample-(\d+)s\.mp4$/i.exec(fileName);
  if (sampleMatch) {
    return `Sample MP4 (${sampleMatch[1]}s)`;
  }

  return "Full MP4";
}

async function resolveIfAccessible(
  candidate: string,
  meetingDirectory: string,
): Promise<string | null> {
  const resolved = path.resolve(candidate);
  if (!resolved.startsWith(`${meetingDirectory}${path.sep}`)) {
    return null;
  }

  try {
    await access(resolved);
    return resolved;
  } catch {
    return null;
  }
}
