import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { MeetingExport, SpeakerSegment, SpeakerTotal, AttendanceSession } from "./types";

const BYTES_PER_SECOND_PCM = 48_000 * 2 * 2;

type MeetingJson = {
  id?: string;
  startedAt?: string;
  endedAt?: string;
  agendas?: MeetingExport["agendas"];
  attendance?: {
    currentHumans?: number;
    maxConcurrentHumans?: number;
    totalUniqueJoined?: number;
  };
};

type AttendanceJson = {
  summary?: MeetingJson["attendance"];
  activeSessions?: AttendanceSession[];
  completedSessions?: AttendanceSession[];
  allSessions?: AttendanceSession[];
};

type RecordingJson = {
  startedAt?: string;
  stoppedAt?: string;
  outputPath?: string;
  segments?: Array<Partial<SpeakerSegment>>;
};

export async function listMeetingIds(recordingsDir = "recordings"): Promise<string[]> {
  const entries = await readdir(recordingsDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
}

export async function normalizeMeeting(
  meetingId: string,
  recordingsDir = "recordings",
): Promise<MeetingExport> {
  const meetingDirectory = path.resolve(recordingsDir, meetingId);
  const meetingJson = await readJson<MeetingJson>(path.join(meetingDirectory, "meeting.json"));
  const attendanceJson = await readJson<AttendanceJson>(
    path.join(meetingDirectory, "attendance.json"),
  );
  const recordingJson = await readJson<RecordingJson>(
    path.join(meetingDirectory, "recording.json"),
  ).catch(() => undefined);

  const startedAt = requiredString(
    meetingJson.startedAt ?? recordingJson?.startedAt,
    `Meeting ${meetingId} has no startedAt timestamp.`,
  );
  const attendanceSessions = normalizeAttendanceSessions(attendanceJson);
  const speakerSegments = await normalizeSpeakerSegments(
    meetingDirectory,
    startedAt,
    recordingJson,
  );
  const endedAt = inferEndedAt(startedAt, meetingJson, recordingJson, attendanceSessions, speakerSegments);
  const durationMs = Math.max(1_000, Date.parse(endedAt) - Date.parse(startedAt));
  const displayNames = buildUserDisplayLookup(attendanceSessions);
  const speakerTotals = buildSpeakerTotals(speakerSegments, displayNames);

  const normalized: MeetingExport = {
    id: meetingJson.id ?? meetingId,
    meetingDirectory,
    startedAt,
    endedAt,
    durationMs,
    dateLabel: formatDateLabel(startedAt),
    title: "Gulf Coast Mesh Weekly Meeting",
    agendas: meetingJson.agendas ?? [],
    attendance: {
      currentHumans: meetingJson.attendance?.currentHumans ?? attendanceJson.summary?.currentHumans ?? 0,
      maxConcurrentHumans:
        meetingJson.attendance?.maxConcurrentHumans ??
        attendanceJson.summary?.maxConcurrentHumans ??
        0,
      totalUniqueJoined:
        meetingJson.attendance?.totalUniqueJoined ??
        attendanceJson.summary?.totalUniqueJoined ??
        new Set(attendanceSessions.map((session) => session.userId)).size,
      sessions: attendanceSessions,
    },
    speakerSegments,
    speakerTotals,
    outputs: buildOutputPaths(meetingDirectory, startedAt),
    generatedAt: new Date().toISOString(),
  };

  await writeFile(
    normalized.outputs.normalizedPath,
    JSON.stringify(normalized, null, 2),
  );
  return normalized;
}

async function normalizeSpeakerSegments(
  meetingDirectory: string,
  startedAt: string,
  recordingJson?: RecordingJson,
): Promise<SpeakerSegment[]> {
  if (recordingJson?.segments?.length) {
    return recordingJson.segments
      .filter((segment): segment is Partial<SpeakerSegment> & { userId: string; path: string } =>
        Boolean(segment.userId && segment.path),
      )
      .map((segment) => {
        const offsetMs =
          segment.offsetMs ?? Math.max(0, Date.parse(segment.startedAt ?? startedAt) - Date.parse(startedAt));
        const durationMs = segment.durationMs ?? 0;
        const segmentStartedAt = segment.startedAt ?? new Date(Date.parse(startedAt) + offsetMs).toISOString();
        return {
          userId: segment.userId,
          startedAt: segmentStartedAt,
          endedAt:
            segment.endedAt ??
            new Date(Date.parse(segmentStartedAt) + durationMs).toISOString(),
          offsetMs,
          durationMs,
          path: path.resolve(segment.path),
          failed: segment.failed,
          error: segment.error,
        };
      })
      .filter((segment) => !segment.failed && segment.durationMs > 0)
      .sort((left, right) => left.offsetMs - right.offsetMs);
  }

  const rawDirectory = path.join(meetingDirectory, "raw-audio");
  const files = await readdir(rawDirectory).catch(() => []);
  const startedAtMs = Date.parse(startedAt);
  const segments: SpeakerSegment[] = [];

  for (const filename of files) {
    if (!filename.endsWith(".pcm")) {
      continue;
    }

    const match = /^(\d+)-(.+)\.pcm$/.exec(filename);
    if (!match) {
      continue;
    }

    const [, timestamp, userId] = match;
    const filePath = path.join(rawDirectory, filename);
    const fileStat = await stat(filePath).catch(() => undefined);
    if (!fileStat?.size) {
      continue;
    }

    const segmentStartMs = Number(timestamp);
    const durationMs = Math.round((fileStat.size / BYTES_PER_SECOND_PCM) * 1_000);
    segments.push({
      userId,
      startedAt: new Date(segmentStartMs).toISOString(),
      endedAt: new Date(segmentStartMs + durationMs).toISOString(),
      offsetMs: Math.max(0, segmentStartMs - startedAtMs),
      durationMs,
      path: filePath,
    });
  }

  return segments.sort((left, right) => left.offsetMs - right.offsetMs);
}

function normalizeAttendanceSessions(attendanceJson: AttendanceJson): AttendanceSession[] {
  const sessions = attendanceJson.allSessions?.length
    ? attendanceJson.allSessions
    : [
        ...(attendanceJson.completedSessions ?? []),
        ...(attendanceJson.activeSessions ?? []),
      ];

  return sessions.sort(
    (left, right) => Date.parse(left.joinedAt) - Date.parse(right.joinedAt),
  );
}

function inferEndedAt(
  startedAt: string,
  meetingJson: MeetingJson,
  recordingJson: RecordingJson | undefined,
  attendanceSessions: AttendanceSession[],
  speakerSegments: SpeakerSegment[],
): string {
  const candidates = [
    meetingJson.endedAt,
    recordingJson?.stoppedAt,
    ...attendanceSessions.map((session) => session.leftAt ?? session.joinedAt),
    ...speakerSegments.map((segment) => segment.endedAt),
  ].filter((value): value is string => Boolean(value));

  if (candidates.length === 0) {
    return new Date(Date.parse(startedAt) + 60_000).toISOString();
  }

  return new Date(Math.max(...candidates.map((candidate) => Date.parse(candidate)))).toISOString();
}

function buildUserDisplayLookup(sessions: AttendanceSession[]): Map<string, { displayName: string; username: string }> {
  const lookup = new Map<string, { displayName: string; username: string }>();
  for (const session of sessions) {
    lookup.set(session.userId, {
      displayName: session.displayName || session.username || session.userId,
      username: session.username || session.userId,
    });
  }
  return lookup;
}

function buildSpeakerTotals(
  segments: SpeakerSegment[],
  displayNames: Map<string, { displayName: string; username: string }>,
): SpeakerTotal[] {
  const totals = new Map<string, SpeakerTotal>();

  for (const segment of segments) {
    const names = displayNames.get(segment.userId);
    const total = totals.get(segment.userId) ?? {
      userId: segment.userId,
      displayName: names?.displayName ?? segment.userId,
      username: names?.username ?? segment.userId,
      totalSpeakingMs: 0,
      segmentCount: 0,
    };

    total.totalSpeakingMs += segment.durationMs;
    total.segmentCount += 1;
    totals.set(segment.userId, total);
  }

  return [...totals.values()].sort(
    (left, right) => right.totalSpeakingMs - left.totalSpeakingMs,
  );
}

function buildOutputPaths(meetingDirectory: string, startedAt: string): MeetingExport["outputs"] {
  const dateSlug = startedAt.slice(0, 10);
  return {
    normalizedPath: path.join(meetingDirectory, "meeting-export.json"),
    realtimeAudioPath: path.join(meetingDirectory, "exports", "meeting-realtime.wav"),
    condensedAudioPath: path.join(meetingDirectory, "exports", "meeting-condensed.mp3"),
    overlayPath: path.join(meetingDirectory, "exports", "youtube-overlay.ass"),
    youtubeVideoPath: path.join(meetingDirectory, "youtube", `gulf-coast-mesh-${dateSlug}.mp4`),
    transcriptTextPath: path.join(meetingDirectory, "transcript", "transcript.txt"),
    recapPath: path.join(meetingDirectory, "summary", "recap.md"),
  };
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

function requiredString(value: string | undefined, message: string): string {
  if (!value) {
    throw new Error(message);
  }
  return value;
}

function formatDateLabel(startedAt: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "long",
    timeZone: "America/Chicago",
  }).format(new Date(startedAt));
}
