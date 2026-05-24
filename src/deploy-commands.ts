import { REST, Routes } from "discord.js";
import { meetingCommand } from "./commands/meeting";
import { loadConfig } from "./config";

async function main(): Promise<void> {
  const config = loadConfig();
  const rest = new REST({ version: "10" }).setToken(config.discordToken);

  await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), {
    body: [meetingCommand.toJSON()],
  });

  console.log("Registered /meeting commands.");
}

main().catch((error) => {
  console.error("Failed to deploy commands:", error);
  process.exitCode = 1;
});
