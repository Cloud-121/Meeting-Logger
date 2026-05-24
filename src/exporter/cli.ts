import { normalizeMeeting } from "./artifacts";
import { renderCondensedAudio, renderRealtimeAudio } from "./audio";
import { summarizeMeeting } from "./summarize";
import { transcribeMeeting } from "./transcribe";
import { renderYoutubeVideo } from "./video";

async function main(): Promise<void> {
  const [command, meetingId, ...args] = process.argv.slice(2);
  if (!command || !meetingId) {
    throw new Error(
      "Usage: npm run export:meeting -- <meeting-id> [--sample=60] or normalize/transcribe/summarize commands.",
    );
  }

  const sampleSeconds = parseSampleSeconds(args);
  const meeting = await normalizeMeeting(meetingId);

  if (command === "normalize") {
    console.log(`Wrote ${meeting.outputs.normalizedPath}`);
    return;
  }

  if (command === "audio") {
    const output = await renderRealtimeAudio(meeting, sampleSeconds);
    console.log(`Wrote ${output}`);
    return;
  }

  if (command === "condensed") {
    const output = await renderCondensedAudio(meeting);
    console.log(`Wrote ${output}`);
    return;
  }

  if (command === "export") {
    const output = await renderYoutubeVideo(meeting, { maxDurationSeconds: sampleSeconds });
    console.log(`Wrote ${output}`);
    return;
  }

  if (command === "transcribe") {
    const transcript = await transcribeMeeting(meeting);
    console.log(`Wrote transcript (${transcript.text.length} chars)`);
    return;
  }

  if (command === "summarize") {
    const summary = await summarizeMeeting(meeting);
    console.log(`Wrote summary (${summary.recapMarkdown.length} chars)`);
    return;
  }

  throw new Error(`Unknown export command: ${command}`);
}

function parseSampleSeconds(args: string[]): number | undefined {
  const sampleArg = args.find((arg) => arg.startsWith("--sample="));
  if (!sampleArg) {
    return undefined;
  }

  const value = Number(sampleArg.split("=")[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
