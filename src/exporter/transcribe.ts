import OpenAI from "openai";
import { createReadStream } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderCondensedAudio } from "./audio";
import { loadOpenAiSettings, requireOpenAiKey } from "./openaiConfig";
import { runCommand } from "./process";
import { MeetingExport } from "./types";

export type TranscriptResult = {
  model: string;
  sourceAudioPath: string;
  chunks: Array<{
    path: string;
    text: string;
  }>;
  text: string;
  generatedAt: string;
};

export async function transcribeMeeting(meeting: MeetingExport): Promise<TranscriptResult> {
  const settings = loadOpenAiSettings();
  const client = new OpenAI({ apiKey: requireOpenAiKey(settings) });
  const sourceAudioPath = await renderCondensedAudio(meeting);
  const chunkPaths = await createTranscriptionChunks(meeting, sourceAudioPath);
  const chunks: TranscriptResult["chunks"] = [];

  for (const [index, chunkPath] of chunkPaths.entries()) {
    console.log(`Transcribing chunk ${index + 1}/${chunkPaths.length}: ${chunkPath}`);
    const transcription = await client.audio.transcriptions.create({
      file: createReadStream(chunkPath),
      model: settings.transcribeModel,
    });
    chunks.push({
      path: chunkPath,
      text: transcription.text?.trim() || "",
    });
  }

  const text = chunks.map((chunk) => chunk.text).filter(Boolean).join("\n\n");
  const transcriptDirectory = path.join(meeting.meetingDirectory, "transcript");
  await mkdir(transcriptDirectory, { recursive: true });

  const result: TranscriptResult = {
    model: settings.transcribeModel,
    sourceAudioPath,
    chunks,
    text,
    generatedAt: new Date().toISOString(),
  };

  await writeFile(path.join(transcriptDirectory, "transcript.json"), JSON.stringify(result, null, 2));
  await writeFile(path.join(transcriptDirectory, "transcript.txt"), `${text}\n`);
  await writeFile(path.join(transcriptDirectory, "transcript.srt"), plainTextToSrt(text));

  return result;
}

async function createTranscriptionChunks(
  meeting: MeetingExport,
  sourceAudioPath: string,
): Promise<string[]> {
  const maxChunkBytes = 20 * 1024 * 1024;
  const sourceStat = await stat(sourceAudioPath);
  if (sourceStat.size <= maxChunkBytes) {
    return [sourceAudioPath];
  }

  const chunksDirectory = path.join(meeting.meetingDirectory, "transcript", "chunks");
  await mkdir(chunksDirectory, { recursive: true });
  const chunkPattern = path.join(chunksDirectory, "chunk-%03d.mp3");

  await runCommand("ffmpeg", [
    "-y",
    "-i",
    sourceAudioPath,
    "-f",
    "segment",
    "-segment_time",
    "600",
    "-reset_timestamps",
    "1",
    "-codec:a",
    "libmp3lame",
    "-b:a",
    "64k",
    chunkPattern,
  ]);

  const chunks = (await readdir(chunksDirectory))
    .filter((filename) => filename.endsWith(".mp3"))
    .sort()
    .map((filename) => path.join(chunksDirectory, filename));

  if (chunks.length === 0) {
    throw new Error("Failed to create transcription chunks.");
  }

  return chunks;
}

function plainTextToSrt(text: string): string {
  if (!text.trim()) {
    return "";
  }

  const chunks = text.match(/.{1,500}(?:\s|$)/gs) ?? [text];
  return chunks
    .map((chunk, index) => {
      const start = index * 30;
      const end = start + 30;
      return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${chunk.trim()}\n`;
    })
    .join("\n");
}

function formatSrtTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const wholeSeconds = Math.floor(seconds % 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")},000`;
}
