import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveMeetingDirectory } from "./meetingLibrary";

export type RenderJobStatus = "idle" | "running" | "completed" | "failed";

export type RenderJobState = {
  status: RenderJobStatus;
  label: string;
  progress: number;
  stage: string;
  outputPath?: string;
  error?: string;
  startedAt?: string;
  updatedAt?: string;
};

const idleState = (): RenderJobState => ({
  status: "idle",
  label: "",
  progress: 0,
  stage: "",
});

const writeQueues = new Map<string, Promise<RenderJobState>>();

function statusPath(meetingId: string, recordingsDir: string): string {
  return path.join(resolveMeetingDirectory(meetingId, recordingsDir), "exports", "render-status.json");
}

function queueKey(meetingId: string, recordingsDir: string): string {
  return `${recordingsDir}:${meetingId}`;
}

export async function readRenderStatus(
  meetingId: string,
  recordingsDir = process.env.RECORDINGS_DIR?.trim() || "recordings",
): Promise<RenderJobState> {
  try {
    const raw = JSON.parse(await readFile(statusPath(meetingId, recordingsDir), "utf8")) as RenderJobState;
    if (!raw.status) {
      return idleState();
    }
    return raw;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return idleState();
    }
    if (error instanceof SyntaxError) {
      console.error(`Ignoring corrupt render status for ${meetingId}.`);
      return idleState();
    }
    throw error;
  }
}

export async function writeRenderStatus(
  meetingId: string,
  update: Partial<RenderJobState>,
  recordingsDir = process.env.RECORDINGS_DIR?.trim() || "recordings",
): Promise<RenderJobState> {
  const key = queueKey(meetingId, recordingsDir);
  const previous = writeQueues.get(key) ?? Promise.resolve(idleState());
  const next = previous
    .catch(() => idleState())
    .then(() => writeRenderStatusInner(meetingId, update, recordingsDir));
  writeQueues.set(key, next);
  return next;
}

async function writeRenderStatusInner(
  meetingId: string,
  update: Partial<RenderJobState>,
  recordingsDir: string,
): Promise<RenderJobState> {
  const current = await readRenderStatus(meetingId, recordingsDir);
  const next: RenderJobState = {
    ...current,
    ...update,
    progress: clampProgress(update.progress ?? current.progress),
    updatedAt: new Date().toISOString(),
  };

  if (update.status === "running" && !next.startedAt) {
    next.startedAt = next.updatedAt;
  }

  const filePath = statusPath(meetingId, recordingsDir);
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`);
  await rename(tempPath, filePath);
  return next;
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
