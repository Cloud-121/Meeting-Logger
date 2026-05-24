import OpenAI from "openai";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadOpenAiSettings, requireOpenAiKey } from "./openaiConfig";
import { MeetingExport } from "./types";

export type SummaryResult = {
  model: string;
  recapMarkdown: string;
  generatedAt: string;
};

const RECAP_SYSTEM_PROMPT = `You write Gulf Coast Mesh meeting recaps as short community bulletins for node operators.

Include ONLY information that members need to act on or configure, when it appears in the transcript:
- Configuration changes (advert times, SF/spreading factor, CR values, firmware/MQTT settings)
- Scheduled maintenance (tower swaps, cutover windows, dates and times)
- Required member actions and deadlines
- Community-wide requests with exact numbers

Omit entirely:
- Attendance, speaker notes, who said what
- Small talk, thanks, praise, vague "discussed updates"
- Section headers, markdown headings, and filler paragraphs

Style:
- Plain, direct language
- Short paragraphs separated by blank lines
- Use simple bullet lines only for setting lists (e.g. advert intervals)
- Preserve numbers, units, tower names, and dates verbatim from the transcript
- Do not invent details not supported by the transcript
- If nothing actionable was discussed, output exactly: No actionable updates from this meeting.`;

const RECAP_EXAMPLE = `As a community we are asking everyone to set their adverts to the following:
Zero hop- 240 mins
Flood - 23 hours
(New repeaters can be set shorter for the first few days).

We will be switching to default settings (SF7) between Sunday 24th - Monday 25th. At noon on Monday, the Livingston, Laplace towers will be swapped. So if you need these towers to remote into your repeater, please do this before noon.
The "CR" # is your preference. 5 is default if you can get into the mesh easily. 8 is if you have difficulty.`;

export async function summarizeMeeting(meeting: MeetingExport): Promise<SummaryResult> {
  const settings = loadOpenAiSettings();
  const client = new OpenAI({ apiKey: requireOpenAiKey(settings) });
  const transcriptPath = path.join(meeting.meetingDirectory, "transcript", "transcript.txt");
  const transcript = await readFile(transcriptPath, "utf8");

  const response = await client.chat.completions.create({
    model: settings.summaryModel,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content: RECAP_SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: `Write an actionable recap for the Gulf Coast Mesh meeting on ${meeting.dateLabel}.

Match the tone and structure of this example (plain prose, only important operational details):

${RECAP_EXAMPLE}

Transcript:
${transcript}`,
      },
    ],
  });

  const recapMarkdown = response.choices[0]?.message.content?.trim() || "";
  const summaryDirectory = path.join(meeting.meetingDirectory, "summary");
  await mkdir(summaryDirectory, { recursive: true });

  const result: SummaryResult = {
    model: settings.summaryModel,
    recapMarkdown,
    generatedAt: new Date().toISOString(),
  };

  await writeFile(path.join(summaryDirectory, "summary.json"), JSON.stringify(result, null, 2));
  await writeFile(path.join(summaryDirectory, "recap.md"), `${recapMarkdown}\n`);
  await writeFile(path.join(summaryDirectory, "recap.txt"), `${stripMarkdown(recapMarkdown)}\n`);

  return result;
}

function stripMarkdown(value: string): string {
  return value
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/\*(.*?)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1");
}
