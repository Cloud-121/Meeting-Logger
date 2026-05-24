import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { listMeetingIds, normalizeMeeting } from "./artifacts";

const SAFE_MEETING_ID = /^[a-zA-Z0-9._-]+$/;

export type PublishMetadata = {
  youtubeUrl: string;
  publishedAt: string;
};

export type MeetingStatus = {
  ended: boolean;
  transcribed: boolean;
  summarized: boolean;
  published: boolean;
  readyToPublish: boolean;
  youtubeUrl?: string;
  publishedAt?: string;
};

export type PublishedAgenda = {
  originalName: string;
  contentType?: string | null;
  uploadedAt?: string;
  size?: number;
  downloadUrl: string;
};

export type PublishedMeetingSummary = {
  id: string;
  dateLabel: string;
  startedAt: string;
  endedAt: string;
  youtubeUrl: string;
  publishedAt: string;
  agendas: PublishedAgenda[];
};

export type PublishedMeetingDetail = PublishedMeetingSummary & {
  transcript: string;
  recap: string;
};

export function getRecordingsDir(): string {
  return process.env.RECORDINGS_DIR?.trim() || "recordings";
}

export function validateMeetingId(meetingId: string): void {
  if (!SAFE_MEETING_ID.test(meetingId)) {
    throw new Error("Meeting id may only contain letters, numbers, dots, underscores, and hyphens.");
  }
}

export function resolveMeetingDirectory(meetingId: string, recordingsDir = getRecordingsDir()): string {
  validateMeetingId(meetingId);
  const root = path.resolve(recordingsDir);
  const meetingDirectory = path.resolve(root, meetingId);
  if (!meetingDirectory.startsWith(`${root}${path.sep}`) && meetingDirectory !== root) {
    throw new Error("Invalid meeting path.");
  }
  return meetingDirectory;
}

export async function getMeetingStatus(
  meetingId: string,
  recordingsDir = getRecordingsDir(),
): Promise<MeetingStatus> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);

  const [ended, transcribed, summarized, publish] = await Promise.all([
    isMeetingEnded(meetingDirectory),
    hasNonEmptyFile(path.join(meetingDirectory, "transcript", "transcript.txt")),
    hasNonEmptyFile(path.join(meetingDirectory, "summary", "recap.md")),
    readPublishMetadata(meetingDirectory),
  ]);

  const readyToPublish = ended && transcribed && summarized;

  return {
    ended,
    transcribed,
    summarized,
    published: Boolean(publish),
    readyToPublish,
    youtubeUrl: publish?.youtubeUrl,
    publishedAt: publish?.publishedAt,
  };
}

export async function renameMeeting(
  oldId: string,
  newId: string,
  recordingsDir = getRecordingsDir(),
): Promise<string> {
  validateMeetingId(newId);
  const oldDirectory = resolveMeetingDirectory(oldId, recordingsDir);
  const newDirectory = resolveMeetingDirectory(newId, recordingsDir);

  await assertMeetingExists(oldDirectory);
  if (oldDirectory === newDirectory) {
    return newId;
  }

  try {
    await stat(newDirectory);
    throw new Error(`Meeting "${newId}" already exists.`);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw error;
    }
  }

  await rename(oldDirectory, newDirectory);

  const meetingJsonPath = path.join(newDirectory, "meeting.json");
  try {
    const meetingJson = JSON.parse(await readFile(meetingJsonPath, "utf8")) as { id?: string };
    meetingJson.id = newId;
    await writeFile(meetingJsonPath, JSON.stringify(meetingJson, null, 2));
  } catch {
    // meeting.json may be missing on recovered folders
  }

  return newId;
}

export async function deleteMeeting(meetingId: string, recordingsDir = getRecordingsDir()): Promise<void> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);
  await rm(meetingDirectory, { recursive: true, force: true });
}

export async function publishMeeting(
  meetingId: string,
  youtubeUrl: string,
  recordingsDir = getRecordingsDir(),
): Promise<PublishMetadata> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);

  const status = await getMeetingStatus(meetingId, recordingsDir);
  if (!status.readyToPublish) {
    throw new Error("Meeting must be ended, transcribed, and summarized before publishing.");
  }

  const normalizedUrl = normalizeYoutubeUrl(youtubeUrl);
  const publish: PublishMetadata = {
    youtubeUrl: normalizedUrl,
    publishedAt: new Date().toISOString(),
  };

  await writeFile(path.join(meetingDirectory, "publish.json"), JSON.stringify(publish, null, 2));
  return publish;
}

export async function unpublishMeeting(meetingId: string, recordingsDir = getRecordingsDir()): Promise<void> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);
  await rm(path.join(meetingDirectory, "publish.json"), { force: true });
}

export async function writeMeetingTranscript(
  meetingId: string,
  text: string,
  recordingsDir = getRecordingsDir(),
): Promise<string> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);

  const transcriptDirectory = path.join(meetingDirectory, "transcript");
  await mkdir(transcriptDirectory, { recursive: true });
  const filePath = path.join(transcriptDirectory, "transcript.txt");
  await writeFile(filePath, text.endsWith("\n") ? text : `${text}\n`);
  return filePath;
}

export async function writeMeetingRecap(
  meetingId: string,
  text: string,
  recordingsDir = getRecordingsDir(),
): Promise<string> {
  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  await assertMeetingExists(meetingDirectory);

  const summaryDirectory = path.join(meetingDirectory, "summary");
  await mkdir(summaryDirectory, { recursive: true });
  const filePath = path.join(summaryDirectory, "recap.md");
  await writeFile(filePath, text.endsWith("\n") ? text : `${text}\n`);
  await writeFile(path.join(summaryDirectory, "recap.txt"), `${stripMarkdown(text).trim()}\n`);
  return filePath;
}

export async function listPublishedMeetings(
  recordingsDir = getRecordingsDir(),
): Promise<PublishedMeetingSummary[]> {
  const meetingIds = await listMeetingIds(recordingsDir);
  const summaries: PublishedMeetingSummary[] = [];

  for (const meetingId of meetingIds) {
    try {
      const summary = await getPublishedMeetingSummary(meetingId, recordingsDir);
      if (summary) {
        summaries.push(summary);
      }
    } catch {
      // skip invalid folders
    }
  }

  return summaries.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

export async function getPublishedMeeting(
  meetingId: string,
  recordingsDir = getRecordingsDir(),
): Promise<PublishedMeetingDetail | null> {
  const summary = await getPublishedMeetingSummary(meetingId, recordingsDir);
  if (!summary) {
    return null;
  }

  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  const [transcript, recap] = await Promise.all([
    readOptionalText(path.join(meetingDirectory, "transcript", "transcript.txt")),
    readOptionalText(path.join(meetingDirectory, "summary", "recap.md")),
  ]);

  if (!transcript.trim() || !recap.trim()) {
    return null;
  }

  return {
    ...summary,
    transcript,
    recap,
  };
}

async function getPublishedMeetingSummary(
  meetingId: string,
  recordingsDir: string,
): Promise<PublishedMeetingSummary | null> {
  const status = await getMeetingStatus(meetingId, recordingsDir);
  if (!status.published || !status.readyToPublish || !status.youtubeUrl || !status.publishedAt) {
    return null;
  }

  const meeting = await normalizeMeeting(meetingId, recordingsDir);
  return {
    id: meeting.id,
    dateLabel: meeting.dateLabel,
    startedAt: meeting.startedAt,
    endedAt: meeting.endedAt,
    youtubeUrl: status.youtubeUrl,
    publishedAt: status.publishedAt,
    agendas: toPublicAgendas(meeting.id, meeting.agendas),
  };
}

export async function resolvePublishedAgendaFile(
  meetingId: string,
  fileName: string,
  recordingsDir = getRecordingsDir(),
): Promise<string> {
  const summary = await getPublishedMeetingSummary(meetingId, recordingsDir);
  if (!summary) {
    throw new Error("Published meeting not found.");
  }

  const decodedName = decodeURIComponent(fileName);
  const agenda = summary.agendas.find((entry) => entry.originalName === decodedName);
  if (!agenda) {
    throw new Error("Agenda file not found.");
  }

  const meetingDirectory = resolveMeetingDirectory(meetingId, recordingsDir);
  const filePath = path.resolve(meetingDirectory, "agenda", path.basename(decodedName));
  if (!filePath.startsWith(`${meetingDirectory}${path.sep}`)) {
    throw new Error("Invalid agenda path.");
  }

  await stat(filePath);
  return filePath;
}

function toPublicAgendas(
  meetingId: string,
  agendas: Awaited<ReturnType<typeof normalizeMeeting>>["agendas"],
): PublishedAgenda[] {
  return agendas.map((agenda) => ({
    originalName: agenda.originalName,
    contentType: agenda.contentType,
    uploadedAt: agenda.uploadedAt,
    size: agenda.size,
    downloadUrl: `/api/public/meetings/${meetingId}/agenda/${encodeURIComponent(agenda.originalName)}`,
  }));
}

async function isMeetingEnded(meetingDirectory: string): Promise<boolean> {
  const meetingJson = await readOptionalJson<{ endedAt?: string }>(path.join(meetingDirectory, "meeting.json"));
  if (meetingJson?.endedAt) {
    return true;
  }

  const recordingJson = await readOptionalJson<{ stoppedAt?: string }>(
    path.join(meetingDirectory, "recording.json"),
  );
  if (recordingJson?.stoppedAt) {
    return true;
  }

  try {
    const meetingId = path.basename(meetingDirectory);
    const meeting = await normalizeMeeting(meetingId, path.dirname(meetingDirectory));
    return Boolean(meeting.endedAt && meeting.speakerSegments.length > 0);
  } catch {
    return false;
  }
}

async function readPublishMetadata(meetingDirectory: string): Promise<PublishMetadata | null> {
  const publishPath = path.join(meetingDirectory, "publish.json");
  const publish = await readOptionalJson<PublishMetadata>(publishPath);
  if (!publish?.youtubeUrl?.trim()) {
    return null;
  }

  return {
    youtubeUrl: publish.youtubeUrl.trim(),
    publishedAt: publish.publishedAt || new Date(0).toISOString(),
  };
}

function normalizeYoutubeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("YouTube URL is required.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("YouTube URL must be a valid URL.");
  }

  const host = parsed.hostname.replace(/^www\./, "");
  const allowedHosts = new Set(["youtube.com", "youtu.be", "m.youtube.com"]);
  if (!allowedHosts.has(host)) {
    throw new Error("YouTube URL must point to youtube.com or youtu.be.");
  }

  return parsed.toString();
}

async function hasNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const fileStat = await stat(filePath);
    return fileStat.isFile() && fileStat.size > 0;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function assertMeetingExists(meetingDirectory: string): Promise<void> {
  try {
    const meetingStat = await stat(meetingDirectory);
    if (!meetingStat.isDirectory()) {
      throw new Error("Meeting folder not found.");
    }
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new Error("Meeting folder not found.", { cause: error });
    }
    throw error;
  }
}

async function readOptionalJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function readOptionalText(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function stripMarkdown(value: string): string {
  return value
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}
