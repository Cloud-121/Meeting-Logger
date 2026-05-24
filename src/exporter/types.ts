export type AttendanceSession = {
  userId: string;
  username: string;
  displayName: string;
  joinedAt: string;
  leftAt?: string;
  durationMs?: number;
};

export type SpeakerSegment = {
  userId: string;
  startedAt: string;
  endedAt: string;
  offsetMs: number;
  durationMs: number;
  path: string;
  failed?: boolean;
  error?: string;
};

export type SpeakerTotal = {
  userId: string;
  displayName: string;
  username: string;
  totalSpeakingMs: number;
  segmentCount: number;
};

export type MeetingExport = {
  id: string;
  meetingDirectory: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  dateLabel: string;
  title: string;
  agendas: Array<{
    originalName: string;
    storedPath: string;
    contentType?: string | null;
    uploadedBy?: string;
    uploadedAt?: string;
    size?: number;
  }>;
  attendance: {
    currentHumans: number;
    maxConcurrentHumans: number;
    totalUniqueJoined: number;
    sessions: AttendanceSession[];
  };
  speakerSegments: SpeakerSegment[];
  speakerTotals: SpeakerTotal[];
  outputs: {
    normalizedPath: string;
    realtimeAudioPath: string;
    condensedAudioPath: string;
    overlayPath: string;
    youtubeVideoPath: string;
    transcriptTextPath: string;
    recapPath: string;
  };
  generatedAt: string;
};

export type RenderOptions = {
  title?: string;
  dateLabel?: string;
  width?: number;
  height?: number;
  maxDurationSeconds?: number;
  outputName?: string;
};
