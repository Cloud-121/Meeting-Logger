import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadOpenAiSettings } from "../exporter/openaiConfig";
import type { MeetingExport } from "../exporter/types";

export function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1_000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}h ${minutes}m ${seconds}s`;
}

export function printOpenAiConfigStatus(): void {
  const settings = loadOpenAiSettings();
  if (settings.apiKey) {
    console.log(`OpenAI: configured (transcribe=${settings.transcribeModel}, summary=${settings.summaryModel})`);
    return;
  }

  console.log("OpenAI: missing OPENAI_API_KEY (transcription and summaries unavailable)");
}

export function printMeetingSummary(meeting: MeetingExport): void {
  console.log("");
  console.log(`Meeting: ${meeting.id}`);
  console.log(`  Date:     ${meeting.dateLabel}`);
  console.log(`  Duration: ${formatDuration(meeting.durationMs)}`);
  console.log(`  Agendas:  ${meeting.agendas.length} file(s)`);
  console.log("");
  console.log("Attendance:");
  console.log(`  Unique joined:   ${meeting.attendance.totalUniqueJoined}`);
  console.log(`  Max concurrent:  ${meeting.attendance.maxConcurrentHumans}`);
  console.log(`  Sessions:        ${meeting.attendance.sessions.length}`);
  console.log("");
  console.log("Speakers:");
  console.log(`  Segments: ${meeting.speakerSegments.length}`);
  console.log(`  Speakers: ${meeting.speakerTotals.length}`);
  console.log(`  Top:      ${meeting.speakerTotals[0]?.displayName ?? "None"}`);
  console.log("");
}

export function printTopSpeakers(meeting: MeetingExport, limit = 10): void {
  console.log("Top speakers:");
  if (meeting.speakerTotals.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const speaker of meeting.speakerTotals.slice(0, limit)) {
    console.log(
      `  ${speaker.displayName}: ${formatDuration(speaker.totalSpeakingMs)} (${speaker.segmentCount} segments)`,
    );
  }
  console.log("");
}

export function printRecentAttendance(meeting: MeetingExport, limit = 12): void {
  console.log("Recent attendance:");
  if (meeting.attendance.sessions.length === 0) {
    console.log("  (none)");
    return;
  }

  for (const session of meeting.attendance.sessions.slice(0, limit)) {
    console.log(`  ${session.displayName} joined ${new Date(session.joinedAt).toLocaleString()}`);
  }
  console.log("");
}

export async function readOptionalText(filePath: string): Promise<string> {
  return readFile(filePath, "utf8").catch((error: unknown) => {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "";
    }

    throw error;
  });
}

export async function readTranscript(meetingId: string, recordingsDir = "recordings"): Promise<string> {
  const filePath = path.resolve(recordingsDir, meetingId, "transcript", "transcript.txt");
  return readOptionalText(filePath);
}

export async function readRecap(meetingId: string, recordingsDir = "recordings"): Promise<string> {
  const filePath = path.resolve(recordingsDir, meetingId, "summary", "recap.md");
  return readOptionalText(filePath);
}

export function printTextPreview(label: string, text: string, maxLines = 40): void {
  console.log(`${label}:`);
  if (!text.trim()) {
    console.log("  (not generated yet)");
    console.log("");
    return;
  }

  const terminalWidth = process.stdout.columns || 80;
  const wrapWidth = Math.max(40, terminalWidth - 2);
  const lines = wrapText(text, wrapWidth);
  const preview = lines.slice(0, maxLines);
  for (const line of preview) {
    console.log(`  ${line}`);
  }

  if (lines.length > maxLines) {
    console.log(`  ... (${lines.length - maxLines} more lines)`);
  }

  console.log("");
}

function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }

    let remaining = paragraph;
    while (remaining.length > width) {
      let breakAt = remaining.lastIndexOf(" ", width);
      if (breakAt <= 0) {
        breakAt = width;
      }

      lines.push(remaining.slice(0, breakAt).trimEnd());
      remaining = remaining.slice(breakAt).trimStart();
    }

    lines.push(remaining);
  }

  return lines;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
