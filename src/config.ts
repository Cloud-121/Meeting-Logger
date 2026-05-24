import "dotenv/config";
import path from "node:path";

export type BotConfig = {
  discordToken: string;
  clientId: string;
  guildId: string;
  meetingVoiceChannelId: string;
  contributorRoleId: string;
  timezone: string;
  recordingsDir: string;
};

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function loadConfig(): BotConfig {
  const timezone = process.env.TIMEZONE?.trim() || "America/Chicago";

  return {
    discordToken: requireEnv("DISCORD_TOKEN"),
    clientId: requireEnv("CLIENT_ID"),
    guildId: requireEnv("GUILD_ID"),
    meetingVoiceChannelId:
      process.env.MEETING_VOICE_CHANNEL_ID?.trim() || "1425196850855673957",
    contributorRoleId:
      process.env.CONTRIBUTOR_ROLE_ID?.trim() || "1416524624916643951",
    timezone,
    recordingsDir: path.resolve(process.env.RECORDINGS_DIR?.trim() || "recordings"),
  };
}
