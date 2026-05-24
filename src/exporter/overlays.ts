import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { AttendanceSession, MeetingExport } from "./types";

export async function writeAssOverlay(
  meeting: MeetingExport,
  outputPath = meeting.outputs.overlayPath,
  maxDurationSeconds?: number,
): Promise<string> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  const durationMs = Math.min(
    meeting.durationMs,
    Math.max(1, maxDurationSeconds ?? Number.POSITIVE_INFINITY) * 1_000,
  );
  const events = buildOverlayEvents(meeting, durationMs);
  await writeFile(outputPath, `${assHeader()}\n${events.join("\n")}\n`);
  return outputPath;
}

function buildOverlayEvents(meeting: MeetingExport, durationMs: number): string[] {
  const events: string[] = [];
  const title = escapeAss(meeting.title);
  const date = escapeAss(meeting.dateLabel);

  events.push(dialogue(0, durationMs, "Title", title));
  events.push(dialogue(0, durationMs, "Date", date));

  for (let startMs = 0; startMs < durationMs; startMs += 5_000) {
    const endMs = Math.min(durationMs, startMs + 5_000);
    const speaker = currentSpeaker(meeting, startMs);
    const people = currentPeople(meeting.attendance.sessions, startMs, meeting.startedAt);
    events.push(dialogue(startMs, endMs, "Speaker", `Speaking: ${escapeAss(speaker)}`));
    events.push(dialogue(startMs, endMs, "Footer", `In VC: ${escapeAss(people.join(", ") || "None")}`));
  }

  return events;
}

function currentSpeaker(meeting: MeetingExport, offsetMs: number): string {
  const segment = meeting.speakerSegments.find(
    (candidate) =>
      candidate.offsetMs <= offsetMs &&
      candidate.offsetMs + candidate.durationMs > offsetMs,
  );
  if (!segment) {
    return "No active speaker";
  }

  return (
    meeting.speakerTotals.find((total) => total.userId === segment.userId)?.displayName ??
    segment.userId
  );
}

function currentPeople(
  sessions: AttendanceSession[],
  offsetMs: number,
  meetingStartedAt: string,
): string[] {
  const meetingStartMs = Date.parse(meetingStartedAt);
  return sessions
    .filter((session) => {
      const joinedOffset = Date.parse(session.joinedAt) - meetingStartMs;
      const leftOffset = session.leftAt ? Date.parse(session.leftAt) - meetingStartMs : Number.POSITIVE_INFINITY;
      return joinedOffset <= offsetMs && leftOffset > offsetMs;
    })
    .map((session) => session.displayName || session.username || session.userId)
    .slice(0, 8);
}

function assHeader(): string {
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Title,Arial,72,&H00FFFFFF,&H00FFFFFF,&H00111111,&HAA000000,-1,0,0,0,100,100,0,0,1,4,1,8,80,80,70,1
Style: Date,Arial,42,&H00DDDDDD,&H00FFFFFF,&H00111111,&HAA000000,0,0,0,0,100,100,0,0,1,3,1,8,80,80,155,1
Style: Speaker,Arial,56,&H00FFFFFF,&H00FFFFFF,&H00111111,&HAA000000,-1,0,0,0,100,100,0,0,1,4,1,5,80,80,80,1
Style: Footer,Arial,34,&H00DDDDDD,&H00FFFFFF,&H00111111,&HAA000000,0,0,0,0,100,100,0,0,1,3,1,2,80,80,70,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;
}

function dialogue(startMs: number, endMs: number, style: string, text: string): string {
  return `Dialogue: 0,${formatAssTime(startMs)},${formatAssTime(endMs)},${style},,0,0,0,,${text}`;
}

function formatAssTime(ms: number): string {
  const totalCentiseconds = Math.floor(ms / 10);
  const centiseconds = totalCentiseconds % 100;
  const totalSeconds = Math.floor(totalCentiseconds / 100);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}`;
}

function escapeAss(value: string): string {
  return value.replace(/[{}]/g, "").replace(/\n/g, " ");
}
