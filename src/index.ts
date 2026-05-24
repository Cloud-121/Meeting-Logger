import { Client, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { handleMeetingCommand } from "./commands/meeting";
import { loadConfig } from "./config";
import { MeetingManager } from "./services/meetingManager";
import { MeetingScheduler } from "./services/scheduler";

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const meetingManager = new MeetingManager(client, config);
  const scheduler = new MeetingScheduler(config, meetingManager);

  client.once(Events.ClientReady, (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}.`);
    meetingManager.updateBotPresence();
    scheduler.start();
    console.log(
      `Scheduler active for Mondays at 18:20 in ${config.timezone}.`,
    );
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== "meeting") {
      return;
    }

    try {
      await handleMeetingCommand(interaction, meetingManager);
    } catch (error) {
      console.error("Failed to handle /meeting command:", error);
      const message =
        error instanceof Error ? error.message : "Unknown meeting command error.";

      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(`Meeting command failed: ${message}`);
      } else {
        await interaction.reply({
          content: `Meeting command failed: ${message}`,
          flags: MessageFlags.Ephemeral,
        });
      }
    }
  });

  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    void meetingManager.handleVoiceStateUpdate(oldState, newState).catch((error) => {
      console.error("Failed to handle voice state update:", error);
    });
  });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Received ${signal}, shutting down.`);
    scheduler.stop();
    await meetingManager.endMeeting(`process:${signal}`).catch((error) => {
      console.error("Failed to end active meeting during shutdown:", error);
    });
    client.destroy();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await client.login(config.discordToken);
}

main().catch((error) => {
  console.error("Bot crashed:", error);
  process.exitCode = 1;
});
