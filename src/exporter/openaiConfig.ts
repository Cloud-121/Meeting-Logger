import "dotenv/config";

export type OpenAiSettings = {
  apiKey?: string;
  transcribeModel: string;
  summaryModel: string;
};

export function loadOpenAiSettings(): OpenAiSettings {
  return {
    apiKey: process.env.OPENAI_API_KEY?.trim(),
    transcribeModel: process.env.OPENAI_TRANSCRIBE_MODEL?.trim() || "gpt-4o-mini-transcribe",
    summaryModel: process.env.OPENAI_SUMMARY_MODEL?.trim() || "gpt-4o-mini",
  };
}

export function requireOpenAiKey(settings = loadOpenAiSettings()): string {
  if (!settings.apiKey) {
    throw new Error("OPENAI_API_KEY is required for transcription and summaries.");
  }

  return settings.apiKey;
}
