import {
  Attachment,
  ChatInputCommandInteraction,
  MessageFlags,
  SlashCommandBuilder,
} from "discord.js";
import { MeetingManager } from "../services/meetingManager";

export const meetingCommand = new SlashCommandBuilder()
  .setName("meeting")
  .setDescription("Manage the Gulf Coast Mesh weekly meeting.")
  .addSubcommand((subcommand) =>
    subcommand
      .setName("start")
      .setDescription("Start or resume the meeting bot in the weekly voice channel."),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("agenda")
      .setDescription("Attach a PDF agenda to the active meeting.")
      .addAttachmentOption((option) =>
        option
          .setName("pdf")
          .setDescription("Agenda PDF to save with the meeting artifacts.")
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("end")
      .setDescription("End the active meeting, save the recording, and leave voice."),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName("status")
      .setDescription("Show the current meeting bot status."),
  );

export async function handleMeetingCommand(
  interaction: ChatInputCommandInteraction,
  meetingManager: MeetingManager,
): Promise<void> {
  const subcommand = interaction.options.getSubcommand();

  if (subcommand === "start") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await meetingManager.startMeeting(`manual:${interaction.user.id}`, {
      userId: interaction.user.id,
      roleIds: getInteractionRoleIds(interaction),
    });
    if (!result.ok) {
      await interaction.editReply(result.message);
      return;
    }

    await interaction.editReply(result.message);
    return;
  }

  if (subcommand === "agenda") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const attachment = interaction.options.getAttachment("pdf", true) as Attachment;
    const result = await meetingManager.attachAgenda(attachment, interaction.user.id);
    await interaction.editReply(result.message);
    return;
  }

  if (subcommand === "end") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await meetingManager.endMeeting(`manual:${interaction.user.id}`);
    await interaction.editReply(result.message);
    return;
  }

  if (subcommand === "status") {
    await interaction.reply({
      content: meetingManager.getStatus(),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({
    content: `Unknown meeting subcommand: ${subcommand}`,
    flags: MessageFlags.Ephemeral,
  });
}

function getInteractionRoleIds(interaction: ChatInputCommandInteraction): string[] {
  if (!interaction.inGuild()) {
    return [];
  }

  const roles = interaction.member?.roles;
  if (!roles) {
    return [];
  }

  if (Array.isArray(roles)) {
    return roles;
  }

  return [...roles.cache.keys()];
}
