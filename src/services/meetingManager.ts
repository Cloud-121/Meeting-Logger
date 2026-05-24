import {
  VoiceConnection,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from "@discordjs/voice";
import {
  ActivityType,
  Attachment,
  ChannelType,
  Client,
  DiscordAPIError,
  PermissionFlagsBits,
  PresenceUpdateStatus,
  VoiceBasedChannel,
  VoiceState,
} from "discord.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { BotConfig } from "../config";
import { SavedAgenda, saveAgendaPdf } from "./agenda";
import { formatForFolder } from "./fileNames";
import { RecordingResult, VoiceRecorder } from "./voiceRecorder";

type ActiveMeeting = {
  id: string;
  startedAt: Date;
  directory: string;
  connection: VoiceConnection;
  recorder: VoiceRecorder;
  agendas: SavedAgenda[];
  startedBy: string;
  hadHumanParticipants: boolean;
  ending: boolean;
  attendance: AttendanceState;
};

type MeetingActionResult = {
  ok: boolean;
  message: string;
};

type ManualStartContext = {
  userId: string;
  roleIds: string[];
};

type AttendanceSession = {
  userId: string;
  username: string;
  displayName: string;
  joinedAt: string;
  leftAt?: string;
  durationMs?: number;
};

type AttendanceState = {
  activeSessions: Map<string, AttendanceSession>;
  completedSessions: AttendanceSession[];
  uniqueParticipantIds: Set<string>;
  maxConcurrentHumans: number;
};

export class MeetingManager {
  private activeMeeting?: ActiveMeeting;

  constructor(
    private readonly client: Client,
    private readonly config: BotConfig,
  ) {}

  async startMeeting(
    startedBy: string,
    manualStartContext?: ManualStartContext,
  ): Promise<MeetingActionResult> {
    if (this.activeMeeting) {
      return {
        ok: true,
        message: `Meeting is already active in <#${this.config.meetingVoiceChannelId}>.`,
      };
    }

    if (
      manualStartContext &&
      !manualStartContext.roleIds.includes(this.config.contributorRoleId)
    ) {
      return {
        ok: false,
        message: `Only members with the contributor role <@&${this.config.contributorRoleId}> can start meetings manually.`,
      };
    }

    const channel = await this.fetchMeetingVoiceChannel();
    const startedAt = new Date();
    const folderName = formatForFolder(startedAt, this.config.timezone);
    const directory = await this.createMeetingDirectory(folderName);

    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 30_000);

    const recorder = new VoiceRecorder(connection, directory);
    await recorder.start();

    this.activeMeeting = {
      id: path.basename(directory),
      startedAt,
      directory,
      connection,
      recorder,
      agendas: [],
      startedBy,
      hadHumanParticipants: this.countHumansInMeetingChannel() > 0,
      ending: false,
      attendance: this.createAttendanceState(),
    };

    this.seedCurrentParticipants(channel);
    await this.writeMetadata();
    this.updateBotPresence();

    return {
      ok: true,
      message: `Meeting started. Recording artifacts will be saved in \`${directory}\`.`,
    };
  }

  async attachAgenda(
    attachment: Attachment,
    uploadedBy: string,
  ): Promise<MeetingActionResult> {
    if (!this.activeMeeting) {
      return {
        ok: false,
        message: "No active meeting. Start one with `/meeting start` before uploading an agenda.",
      };
    }

    const agenda = await saveAgendaPdf(
      attachment,
      this.activeMeeting.directory,
      uploadedBy,
    );

    this.activeMeeting.agendas.push(agenda);
    await this.writeMetadata();

    return {
      ok: true,
      message: `Agenda saved as \`${path.relative(process.cwd(), agenda.storedPath)}\`.`,
    };
  }

  async endMeeting(reason: string): Promise<MeetingActionResult> {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return { ok: false, message: "No active meeting to end." };
    }

    if (meeting.ending) {
      return { ok: true, message: "Meeting is already finalizing." };
    }

    meeting.ending = true;

    let recording: RecordingResult | undefined;
    try {
      this.closeOpenAttendanceSessions(new Date());
      recording = await meeting.recorder.stop();
    } finally {
      meeting.connection.destroy();
    }

    await this.writeMetadata({
      endedAt: new Date().toISOString(),
      endedBy: reason,
      recording,
      speakerStats: recording?.speakerStats ?? [],
      topSpeaker: recording?.speakerStats[0],
    });

    this.activeMeeting = undefined;
    this.updateBotPresence();

    return {
      ok: true,
      message: recording?.outputPath
        ? `Meeting ended. Recording saved to \`${path.relative(process.cwd(), recording.outputPath)}\`.`
        : "Meeting ended. No voice segments were captured.",
    };
  }

  getStatus(): string {
    if (!this.activeMeeting) {
      return "No meeting is active.";
    }

    const startedAt = this.activeMeeting.startedAt.toISOString();
    const agendaCount = this.activeMeeting.agendas.length;
    const attendance = this.getAttendanceSummary();
    return [
      `Meeting is active in <#${this.config.meetingVoiceChannelId}> since ${startedAt}.`,
      `Current in voice: ${attendance.currentHumans}.`,
      `Max in at once: ${attendance.maxConcurrentHumans}.`,
      `Total unique joined: ${attendance.totalUniqueJoined}.`,
      `Agendas saved: ${agendaCount}.`,
    ].join(" ");
  }

  async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const meeting = this.activeMeeting;
    if (!meeting || meeting.ending) {
      return;
    }

    const touchedMeetingChannel =
      oldState.channelId === this.config.meetingVoiceChannelId ||
      newState.channelId === this.config.meetingVoiceChannelId;

    if (!touchedMeetingChannel) {
      return;
    }

    this.trackAttendanceChange(oldState, newState);

    const humans = this.countHumansInMeetingChannel();
    if (humans > 0) {
      meeting.hadHumanParticipants = true;
      await this.writeMetadata();
      this.updateBotPresence();
      return;
    }

    if (meeting.hadHumanParticipants) {
      const result = await this.endMeeting("voice-channel-empty");
      console.log(result.message);
      return;
    }

    await this.writeMetadata();
    this.updateBotPresence();
  }

  updateBotPresence(): void {
    const botUser = this.client.user;
    if (!botUser) {
      return;
    }

    if (!this.activeMeeting) {
      this.client.user?.setPresence({
        status: PresenceUpdateStatus.Online,
        activities: [
          {
            name: "weekly mesh meetings",
            type: ActivityType.Watching,
          },
        ],
      });
      return;
    }

    const attendance = this.getAttendanceSummary();
    botUser.setPresence({
      status: PresenceUpdateStatus.DoNotDisturb,
      activities: [
        {
          name: `${attendance.currentHumans} currently in voice`,
          type: ActivityType.Watching,
        },
      ],
    });
  }

  private async createMeetingDirectory(baseFolderName: string): Promise<string> {
    await mkdir(this.config.recordingsDir, { recursive: true });

    for (let index = 0; index < 100; index += 1) {
      const folderName = index === 0 ? baseFolderName : `${baseFolderName}-${index}`;
      const directory = path.join(this.config.recordingsDir, folderName);

      try {
        await mkdir(directory);
        return directory;
      } catch (error) {
        if (isNodeError(error) && error.code === "EEXIST") {
          continue;
        }

        throw error;
      }
    }

    throw new Error(`Could not create a unique meeting folder for ${baseFolderName}.`);
  }

  private createAttendanceState(): AttendanceState {
    return {
      activeSessions: new Map(),
      completedSessions: [],
      uniqueParticipantIds: new Set(),
      maxConcurrentHumans: 0,
    };
  }

  private seedCurrentParticipants(channel: VoiceBasedChannel): void {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return;
    }

    const joinedAt = meeting.startedAt;
    for (const member of channel.members.values()) {
      if (member.user.bot) {
        continue;
      }

      this.openAttendanceSession(member.id, member.user.tag, member.displayName, joinedAt);
    }
  }

  private trackAttendanceChange(oldState: VoiceState, newState: VoiceState): void {
    const meeting = this.activeMeeting;
    const member = newState.member ?? oldState.member;
    if (!meeting || !member || member.user.bot) {
      return;
    }

    const wasInMeetingChannel = oldState.channelId === this.config.meetingVoiceChannelId;
    const isInMeetingChannel = newState.channelId === this.config.meetingVoiceChannelId;

    if (wasInMeetingChannel === isInMeetingChannel) {
      return;
    }

    const now = new Date();
    if (isInMeetingChannel) {
      this.openAttendanceSession(member.id, member.user.tag, member.displayName, now);
      return;
    }

    this.closeAttendanceSession(member.id, now);
  }

  private openAttendanceSession(
    userId: string,
    username: string,
    displayName: string,
    joinedAt: Date,
  ): void {
    const meeting = this.activeMeeting;
    if (!meeting || meeting.attendance.activeSessions.has(userId)) {
      return;
    }

    meeting.attendance.activeSessions.set(userId, {
      userId,
      username,
      displayName,
      joinedAt: joinedAt.toISOString(),
    });
    meeting.attendance.uniqueParticipantIds.add(userId);
    meeting.attendance.maxConcurrentHumans = Math.max(
      meeting.attendance.maxConcurrentHumans,
      meeting.attendance.activeSessions.size,
    );
  }

  private closeAttendanceSession(userId: string, leftAt: Date): void {
    const meeting = this.activeMeeting;
    const session = meeting?.attendance.activeSessions.get(userId);
    if (!meeting || !session) {
      return;
    }

    const joinedAt = new Date(session.joinedAt);
    const completedSession: AttendanceSession = {
      ...session,
      leftAt: leftAt.toISOString(),
      durationMs: Math.max(0, leftAt.getTime() - joinedAt.getTime()),
    };

    meeting.attendance.activeSessions.delete(userId);
    meeting.attendance.completedSessions.push(completedSession);
  }

  private closeOpenAttendanceSessions(leftAt: Date): void {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return;
    }

    for (const userId of [...meeting.attendance.activeSessions.keys()]) {
      this.closeAttendanceSession(userId, leftAt);
    }
  }

  private getAttendanceSummary(): {
    currentHumans: number;
    maxConcurrentHumans: number;
    totalUniqueJoined: number;
  } {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return {
        currentHumans: 0,
        maxConcurrentHumans: 0,
        totalUniqueJoined: 0,
      };
    }

    return {
      currentHumans: meeting.attendance.activeSessions.size,
      maxConcurrentHumans: meeting.attendance.maxConcurrentHumans,
      totalUniqueJoined: meeting.attendance.uniqueParticipantIds.size,
    };
  }

  private async fetchMeetingVoiceChannel(): Promise<VoiceBasedChannel> {
    const guild = await this.client.guilds.fetch(this.config.guildId).catch((error: unknown) => {
      throw new Error(
        `Could not access guild ${this.config.guildId}. Confirm GUILD_ID is correct and the bot is installed in that server. ${formatDiscordError(error)}`,
      );
    });

    const channel = await guild.channels
      .fetch(this.config.meetingVoiceChannelId)
      .catch((error: unknown) => {
        throw new Error(
          `Could not access meeting voice channel ${this.config.meetingVoiceChannelId} in guild ${this.config.guildId}. Confirm the channel ID is correct and the bot role can View Channel. ${formatDiscordError(error)}`,
        );
      });

    if (!channel || channel.type !== ChannelType.GuildVoice) {
      throw new Error(
        `Channel ${this.config.meetingVoiceChannelId} is not a guild voice channel.`,
      );
    }

    const botMember = guild.members.me;
    const permissions = botMember ? channel.permissionsFor(botMember) : null;
    const requiredPermissions: Array<[bigint, string]> = [
      [PermissionFlagsBits.ViewChannel, "View Channel"],
      [PermissionFlagsBits.Connect, "Connect"],
      [PermissionFlagsBits.Speak, "Speak"],
    ];
    const missingPermissions = requiredPermissions
      .filter(([permission]) => !permissions?.has(permission))
      .map(([, label]) => label);

    if (missingPermissions.length > 0) {
      throw new Error(
        `The bot is missing required permissions in <#${channel.id}>: ${missingPermissions.join(", ")}.`,
      );
    }

    return channel;
  }

  private countHumansInMeetingChannel(): number {
    const channel = this.client.channels.cache.get(this.config.meetingVoiceChannelId);
    if (!channel || channel.type !== ChannelType.GuildVoice) {
      return 0;
    }

    return channel.members.filter((member) => !member.user.bot).size;
  }

  private async writeAttendanceFiles(): Promise<void> {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return;
    }

    const activeSessions = [...meeting.attendance.activeSessions.values()];
    const completedSessions = meeting.attendance.completedSessions;
    const allSessions = [...completedSessions, ...activeSessions];
    const attendance = {
      summary: this.getAttendanceSummary(),
      activeSessions,
      completedSessions,
      allSessions,
    };

    await writeFile(
      path.join(meeting.directory, "attendance.json"),
      JSON.stringify(attendance, null, 2),
    );
    await writeCsv(path.join(meeting.directory, "attendance.csv"), allSessions);
  }

  private async writeMetadata(extra?: Record<string, unknown>): Promise<void> {
    const meeting = this.activeMeeting;
    if (!meeting) {
      return;
    }

    const attendanceSummary = this.getAttendanceSummary();
    const metadata = {
      id: meeting.id,
      startedAt: meeting.startedAt.toISOString(),
      startedBy: meeting.startedBy,
      voiceChannelId: this.config.meetingVoiceChannelId,
      agendas: meeting.agendas,
      attendance: attendanceSummary,
      ...extra,
    };

    await writeFile(
      path.join(meeting.directory, "meeting.json"),
      JSON.stringify(metadata, null, 2),
    );
    await this.writeAttendanceFiles();
  }
}

function formatDiscordError(error: unknown): string {
  if (error instanceof DiscordAPIError) {
    return `Discord returned ${error.code}: ${error.message}.`;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "";
}

async function writeCsv(filePath: string, sessions: AttendanceSession[]): Promise<void> {
  const rows = [
    [
      "userId",
      "username",
      "displayName",
      "joinedAt",
      "leftAt",
      "durationMs",
    ],
    ...sessions.map((session) => [
      session.userId,
      session.username,
      session.displayName,
      session.joinedAt,
      session.leftAt ?? "",
      String(session.durationMs ?? ""),
    ]),
  ];

  const csv = `${rows.map((row) => row.map(csvEscape).join(",")).join("\n")}\n`;
  await writeFile(filePath, csv);
}

function csvEscape(value: string): string {
  if (!/[",\n]/.test(value)) {
    return value;
  }

  return `"${value.replaceAll('"', '""')}"`;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
