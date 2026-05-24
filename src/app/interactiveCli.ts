import "dotenv/config";
import { listMeetingIds, normalizeMeeting } from "../exporter/artifacts";
import { renderRealtimeAudio } from "../exporter/audio";
import { summarizeMeeting } from "../exporter/summarize";
import { transcribeMeeting } from "../exporter/transcribe";
import type { MeetingExport } from "../exporter/types";
import { renderYoutubeVideo } from "../exporter/video";
import {
  printMeetingSummary,
  printOpenAiConfigStatus,
  printRecentAttendance,
  printTextPreview,
  printTopSpeakers,
  readRecap,
  readTranscript,
} from "./cliDisplay";

type MenuAction =
  | "normalize"
  | "status"
  | "sample-audio"
  | "sample-mp4"
  | "full-mp4"
  | "transcribe"
  | "summarize"
  | "view-transcript"
  | "view-recap"
  | "switch"
  | "exit";

type CliPrompts = {
  select: <T>(config: {
    message: string;
    choices: Array<{ name: string; value: T }>;
    default?: T;
  }) => Promise<T>;
  confirm: (config: { message: string; default?: boolean }) => Promise<boolean>;
  number: (config: {
    message: string;
    default?: number;
    min?: number;
    required?: boolean;
  }) => Promise<number | undefined>;
};

async function main(): Promise<void> {
  const prompts = await import("@inquirer/prompts");

  console.log("Gulf Coast Mesh Meeting Export");
  console.log("Interactive CLI — browse meetings, render MP4s, transcribe, and summarize.\n");
  printOpenAiConfigStatus();
  console.log("");

  const meetingIds = await listMeetingIds();
  if (meetingIds.length === 0) {
    console.log("No meetings found under recordings/.");
    return;
  }

  let meetingId = await promptMeetingSelection(prompts, meetingIds);
  let meeting = await loadMeeting(meetingId);

  while (true) {
    const action = await selectMenuAction(prompts, meetingId);

    if (action === "exit") {
      console.log("Goodbye.");
      return;
    }

    if (action === "switch") {
      meetingId = await promptMeetingSelection(prompts, meetingIds);
      meeting = await loadMeeting(meetingId);
      continue;
    }

    try {
      meeting = await runAction(prompts, action, meetingId, meeting);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nFailed: ${message}\n`);
    }
  }
}

async function promptMeetingSelection(prompts: Pick<CliPrompts, "select">, meetingIds: string[]): Promise<string> {
  return prompts.select({
    message: "Select a meeting",
    choices: meetingIds.map((id) => ({ name: id, value: id })),
    default: meetingIds[0],
  });
}

async function selectMenuAction(prompts: Pick<CliPrompts, "select">, meetingId: string): Promise<MenuAction> {
  return prompts.select({
    message: `Meeting ${meetingId} — what next?`,
    choices: [
      { name: "Normalize meeting", value: "normalize" },
      { name: "Show status", value: "status" },
      { name: "Render sample audio", value: "sample-audio" },
      { name: "Render sample YouTube MP4", value: "sample-mp4" },
      { name: "Render full YouTube MP4", value: "full-mp4" },
      { name: "Transcribe meeting", value: "transcribe" },
      { name: "Summarize meeting", value: "summarize" },
      { name: "View transcript", value: "view-transcript" },
      { name: "View recap", value: "view-recap" },
      { name: "Switch meeting", value: "switch" },
      { name: "Exit", value: "exit" },
    ],
  });
}

async function loadMeeting(meetingId: string): Promise<MeetingExport> {
  console.log(`\nLoading ${meetingId}...`);
  const meeting = await normalizeMeeting(meetingId);
  console.log("Ready.\n");
  return meeting;
}

async function runAction(
  prompts: Pick<CliPrompts, "confirm" | "number">,
  action: MenuAction,
  meetingId: string,
  meeting: MeetingExport,
): Promise<MeetingExport> {
  const { confirm, number } = prompts;

  switch (action) {
    case "normalize": {
      const updated = await normalizeMeeting(meetingId);
      console.log(`\nWrote ${updated.outputs.normalizedPath}\n`);
      return updated;
    }

    case "status": {
      printMeetingSummary(meeting);
      printTopSpeakers(meeting);
      printRecentAttendance(meeting);
      return meeting;
    }

    case "sample-audio": {
      const sampleSeconds = await promptSampleSeconds(number);
      console.log(`\nRendering sample audio (${sampleSeconds}s)...`);
      const output = await renderRealtimeAudio(meeting, sampleSeconds);
      console.log(`Done: ${output}\n`);
      return meeting;
    }

    case "sample-mp4": {
      const sampleSeconds = await promptSampleSeconds(number);
      console.log(`\nRendering sample YouTube MP4 (${sampleSeconds}s)...`);
      const output = await renderYoutubeVideo(meeting, { maxDurationSeconds: sampleSeconds });
      console.log(`Done: ${output}\n`);
      return meeting;
    }

    case "full-mp4": {
      const proceed = await confirm({
        message: "Render full meeting MP4? This may take a long time.",
        default: false,
      });
      if (!proceed) {
        console.log("Cancelled.\n");
        return meeting;
      }

      console.log("\nRendering full YouTube MP4...");
      const output = await renderYoutubeVideo(meeting);
      console.log(`Done: ${output}\n`);
      return meeting;
    }

    case "transcribe": {
      const proceed = await confirm({
        message: "Transcribe meeting audio via OpenAI? This may take a long time.",
        default: true,
      });
      if (!proceed) {
        console.log("Cancelled.\n");
        return meeting;
      }

      console.log("\nTranscribing (chunk progress will appear below)...\n");
      const transcript = await transcribeMeeting(meeting);
      console.log(`\nDone: ${meeting.outputs.transcriptTextPath} (${transcript.text.length} chars)\n`);
      return meeting;
    }

    case "summarize": {
      const proceed = await confirm({
        message: "Generate AI recap from transcript?",
        default: true,
      });
      if (!proceed) {
        console.log("Cancelled.\n");
        return meeting;
      }

      console.log("\nSummarizing...\n");
      const summary = await summarizeMeeting(meeting);
      console.log(`\nDone: ${meeting.outputs.recapPath} (${summary.recapMarkdown.length} chars)\n`);
      return meeting;
    }

    case "view-transcript": {
      const text = await readTranscript(meetingId);
      printTextPreview("Transcript", text);
      return meeting;
    }

    case "view-recap": {
      const text = await readRecap(meetingId);
      printTextPreview("Recap", text);
      return meeting;
    }

    default:
      return meeting;
  }
}

async function promptSampleSeconds(number: CliPrompts["number"]): Promise<number> {
  const value = await number({
    message: "Sample duration (seconds)",
    default: 60,
    min: 1,
    required: true,
  });

  return value ?? 60;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
