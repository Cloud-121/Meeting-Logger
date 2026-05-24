import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type MeetingStatus = {
  ended: boolean;
  transcribed: boolean;
  summarized: boolean;
  published: boolean;
  readyToPublish: boolean;
  youtubeUrl?: string;
  publishedAt?: string;
};

type MeetingListItem = {
  id: string;
  status: MeetingStatus;
};

type MeetingExport = {
  id: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  dateLabel: string;
  agendas: Array<{ originalName: string; storedPath: string }>;
  attendance: {
    currentHumans: number;
    maxConcurrentHumans: number;
    totalUniqueJoined: number;
    sessions: Array<{
      userId: string;
      username: string;
      displayName: string;
      joinedAt: string;
      leftAt?: string;
      durationMs?: number;
    }>;
  };
  speakerSegments: Array<{ userId: string; durationMs: number }>;
  speakerTotals: Array<{
    userId: string;
    displayName: string;
    username: string;
    totalSpeakingMs: number;
    segmentCount: number;
  }>;
  outputs: {
    youtubeVideoPath: string;
    transcriptTextPath: string;
    recapPath: string;
  };
  status: MeetingStatus;
  publish: {
    youtubeUrl?: string;
    publishedAt?: string;
  } | null;
};

type Config = {
  openAiConfigured: boolean;
  transcribeModel: string;
  summaryModel: string;
};

type RenderJobState = {
  status: "idle" | "running" | "completed" | "failed";
  label: string;
  progress: number;
  stage: string;
  outputPath?: string;
  error?: string;
  startedAt?: string;
  updatedAt?: string;
};

type MeetingVideo = {
  fileName: string;
  label: string;
  size: number;
  modifiedAt: string;
  downloadUrl: string;
};

const fetchOptions: RequestInit = { credentials: "include" };

function App(): React.ReactElement {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [meetings, setMeetings] = useState<MeetingListItem[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [meeting, setMeeting] = useState<MeetingExport | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [status, setStatus] = useState("Ready.");
  const [sampleSeconds, setSampleSeconds] = useState(60);
  const [transcript, setTranscript] = useState("");
  const [recap, setRecap] = useState("");
  const [renameValue, setRenameValue] = useState("");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [renderJob, setRenderJob] = useState<RenderJobState | null>(null);
  const [videos, setVideos] = useState<MeetingVideo[]>([]);

  useEffect(() => {
    void checkAuth();
  }, []);

  useEffect(() => {
    if (authenticated) {
      void loadInitial();
    }
  }, [authenticated]);

  useEffect(() => {
    if (authenticated && selected) {
      void loadMeeting(selected);
      void refreshMeetingMedia(selected);
    }
  }, [authenticated, selected]);

  useEffect(() => {
    if (!authenticated || !selected) {
      return;
    }

    const interval = window.setInterval(() => {
      void refreshMeetingMedia(selected);
    }, 2000);

    return () => window.clearInterval(interval);
  }, [authenticated, selected]);

  async function checkAuth(): Promise<void> {
    const response = await fetch("/api/auth/status", fetchOptions);
    const json = (await response.json()) as { authenticated: boolean };
    setAuthenticated(json.authenticated);
  }

  async function handleLogin(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setLoginError("");
    const response = await fetch("/api/auth/login", {
      ...fetchOptions,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });

    if (!response.ok) {
      setLoginError("Invalid password.");
      return;
    }

    setPassword("");
    setAuthenticated(true);
  }

  async function handleLogout(): Promise<void> {
    await fetch("/api/auth/logout", { ...fetchOptions, method: "POST" });
    setAuthenticated(false);
    setMeetings([]);
    setSelected("");
    setMeeting(null);
  }

  async function loadInitial(): Promise<void> {
    const [meetingsResponse, configResponse] = await Promise.all([
      fetch("/api/meetings", fetchOptions),
      fetch("/api/config", fetchOptions),
    ]);

    if (meetingsResponse.status === 401) {
      setAuthenticated(false);
      return;
    }

    const meetingsJson = (await meetingsResponse.json()) as { meetings: MeetingListItem[] };
    setMeetings(meetingsJson.meetings);
    setSelected((current) => current || meetingsJson.meetings[0]?.id || "");
    setConfig((await configResponse.json()) as Config);
  }

  async function refreshMeetingMedia(meetingId: string): Promise<void> {
    const [statusResponse, videosResponse] = await Promise.all([
      fetch(`/api/meetings/${meetingId}/render/status`, fetchOptions),
      fetch(`/api/meetings/${meetingId}/videos`, fetchOptions),
    ]);

    if (statusResponse.ok) {
      setRenderJob((await statusResponse.json()) as RenderJobState);
    }

    if (videosResponse.ok) {
      const json = (await videosResponse.json()) as { videos: MeetingVideo[] };
      setVideos(json.videos);
    }
  }

  async function refreshRenderStatus(meetingId: string): Promise<void> {
    await refreshMeetingMedia(meetingId);
  }

  async function loadMeeting(meetingId: string): Promise<void> {
    setStatus(`Loading ${meetingId}...`);
    const response = await fetch(`/api/meetings/${meetingId}`, fetchOptions);
    if (!response.ok) {
      setStatus("Failed to load meeting.");
      return;
    }

    const meetingJson = (await response.json()) as MeetingExport;
    setMeeting(meetingJson);
    setRenameValue(meetingJson.id);
    setYoutubeUrl(meetingJson.publish?.youtubeUrl ?? meetingJson.status.youtubeUrl ?? "");
    setTranscript(await fetchText(`/api/meetings/${meetingId}/transcript`));
    setRecap(await fetchText(`/api/meetings/${meetingId}/recap`));
    setStatus("Ready.");
  }

  async function runAction(label: string, endpoint: string, body?: unknown): Promise<void> {
    if (!selected) {
      return;
    }

    setStatus(`${label} started...`);
    const response = await fetch(endpoint, {
      ...fetchOptions,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const result = (await response.json()) as { error?: string; outputPath?: string };
    if (!response.ok) {
      setStatus(`${label} failed: ${result.error ?? response.statusText}`);
      return;
    }

    setStatus(result.outputPath ? `${label} done: ${result.outputPath}` : `${label} done.`);
    await loadInitial();
    await loadMeeting(selected);
  }

  async function startRender(label: string, sampleSeconds?: number): Promise<void> {
    if (!selected) {
      return;
    }

    setStatus(`${label} started...`);
    const response = await fetch(`/api/meetings/${selected}/render`, {
      ...fetchOptions,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sampleSeconds ? { sampleSeconds } : {}),
    });
    const result = (await response.json()) as { error?: string; status?: RenderJobState };
    if (!response.ok) {
      setStatus(`${label} failed: ${result.error ?? response.statusText}`);
      return;
    }

    if (result.status) {
      setRenderJob(result.status);
    }
    setStatus(`${label} running. Progress updates every few seconds.`);
    void refreshRenderStatus(selected);
  }

  useEffect(() => {
    if (!renderJob) {
      return;
    }

    if (renderJob.status === "completed") {
      setStatus(renderJob.outputPath ? `Render complete: ${renderJob.outputPath}` : "Render complete.");
    } else if (renderJob.status === "failed") {
      setStatus(`Render failed: ${renderJob.error ?? "Unknown error"}`);
    } else if (renderJob.status === "running") {
      setStatus(`${renderJob.label} — ${renderJob.progress}% (${renderJob.stage})`);
    }
  }, [renderJob]);

  async function handleRename(): Promise<void> {
    if (!selected || !renameValue.trim() || renameValue.trim() === selected) {
      return;
    }

    setStatus("Renaming meeting...");
    const response = await fetch(`/api/meetings/${selected}/rename`, {
      ...fetchOptions,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newId: renameValue.trim() }),
    });
    const result = (await response.json()) as { error?: string; id?: string };
    if (!response.ok || !result.id) {
      setStatus(`Rename failed: ${result.error ?? response.statusText}`);
      return;
    }

    setSelected(result.id);
    await loadInitial();
    setStatus(`Renamed to ${result.id}.`);
  }

  async function handleDelete(): Promise<void> {
    if (!selected) {
      return;
    }

    if (!window.confirm(`Delete meeting "${selected}" and all artifacts? This cannot be undone.`)) {
      return;
    }

    setStatus("Deleting meeting...");
    const response = await fetch(`/api/meetings/${selected}`, {
      ...fetchOptions,
      method: "DELETE",
    });
    const result = (await response.json()) as { error?: string };
    if (!response.ok) {
      setStatus(`Delete failed: ${result.error ?? response.statusText}`);
      return;
    }

    await loadInitial();
    setMeeting(null);
    setStatus("Meeting deleted.");
  }

  async function handlePublish(): Promise<void> {
    if (!selected || !youtubeUrl.trim()) {
      return;
    }

    setStatus("Publishing meeting...");
    const response = await fetch(`/api/meetings/${selected}/publish`, {
      ...fetchOptions,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ youtubeUrl: youtubeUrl.trim() }),
    });
    const result = (await response.json()) as { error?: string };
    if (!response.ok) {
      setStatus(`Publish failed: ${result.error ?? response.statusText}`);
      return;
    }

    await loadInitial();
    await loadMeeting(selected);
    setStatus("Meeting published to public API.");
  }

  async function handleUnpublish(): Promise<void> {
    if (!selected) {
      return;
    }

    setStatus("Unpublishing meeting...");
    const response = await fetch(`/api/meetings/${selected}/publish`, {
      ...fetchOptions,
      method: "DELETE",
    });
    const result = (await response.json()) as { error?: string };
    if (!response.ok) {
      setStatus(`Unpublish failed: ${result.error ?? response.statusText}`);
      return;
    }

    await loadInitial();
    await loadMeeting(selected);
    setStatus("Meeting removed from public API.");
  }

  async function saveTextField(label: string, endpoint: string, text: string): Promise<void> {
    if (!selected) {
      return;
    }

    setStatus(`Saving ${label.toLowerCase()}...`);
    const response = await fetch(endpoint, {
      ...fetchOptions,
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const result = (await response.json()) as { error?: string; outputPath?: string };
    if (!response.ok) {
      setStatus(`Save ${label.toLowerCase()} failed: ${result.error ?? response.statusText}`);
      return;
    }

    await loadInitial();
    await loadMeeting(selected);
    setStatus(result.outputPath ? `${label} saved: ${result.outputPath}` : `${label} saved.`);
  }

  if (authenticated === null) {
    return (
      <main>
        <p>Checking authentication...</p>
      </main>
    );
  }

  if (!authenticated) {
    return (
      <main className="login">
        <header>
          <h1>Gulf Coast Mesh Meeting Export</h1>
          <p>Sign in to manage meeting exports.</p>
        </header>
        <form className="panel login-form" onSubmit={(event) => void handleLogin(event)}>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          <button type="submit">Sign in</button>
          {loginError ? <span className="warn">{loginError}</span> : null}
        </form>
      </main>
    );
  }

  const selectedStatus = meeting?.status ?? meetings.find((item) => item.id === selected)?.status;

  return (
    <main>
      <header className="header-row">
        <div>
          <h1>Gulf Coast Mesh Meeting Export</h1>
          <p>Browse meeting artifacts, render YouTube MP4s, transcribe audio, and publish recaps.</p>
        </div>
        <button type="button" onClick={() => void handleLogout()}>
          Sign out
        </button>
      </header>

      <section className="panel">
        <label>
          Meeting
          <select value={selected} onChange={(event) => setSelected(event.target.value)}>
            {meetings.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id}
              </option>
            ))}
          </select>
        </label>
        {selectedStatus ? <StatusBadges status={selectedStatus} /> : null}
        <span className={config?.openAiConfigured ? "ok" : "warn"}>
          OpenAI: {config?.openAiConfigured ? "configured" : "missing OPENAI_API_KEY"}
        </span>
      </section>

      {meeting && (
        <>
          <section className="grid">
            <Card title="Meeting">
              <p>{meeting.dateLabel}</p>
              <p>{formatDuration(meeting.durationMs)} timeline</p>
              <p>{meeting.agendas.length} agenda file(s)</p>
            </Card>
            <Card title="Attendance">
              <p>{meeting.attendance.totalUniqueJoined} unique joined</p>
              <p>{meeting.attendance.maxConcurrentHumans} max concurrent</p>
              <p>{meeting.attendance.sessions.length} sessions</p>
            </Card>
            <Card title="Speakers">
              <p>{meeting.speakerSegments.length} captured segments</p>
              <p>{meeting.speakerTotals.length} speakers</p>
              <p>Top: {meeting.speakerTotals[0]?.displayName ?? "None"}</p>
            </Card>
          </section>

          <section className="panel actions">
            <label>
              Sample seconds
              <input
                type="number"
                min="1"
                value={sampleSeconds}
                onChange={(event) => setSampleSeconds(Number(event.target.value))}
              />
            </label>
            <button onClick={() => runAction("Realtime audio", `/api/meetings/${selected}/audio/realtime`, { sampleSeconds })}>
              Render Sample Audio
            </button>
            <button onClick={() => void startRender(`Sample MP4 (${sampleSeconds}s)`, sampleSeconds)}>
              Render Sample MP4
            </button>
            <button onClick={() => void startRender("Full YouTube MP4")}>
              Render Full MP4
            </button>
            <button onClick={() => runAction("Transcription", `/api/meetings/${selected}/transcribe`)}>
              Transcribe
            </button>
            <button onClick={() => runAction("Summary", `/api/meetings/${selected}/summarize`)}>
              Summarize
            </button>
          </section>

          {renderJob && renderJob.status !== "idle" ? (
            <section className="panel render-panel">
              <div className="render-panel-header">
                <strong>{renderJob.label || "MP4 render"}</strong>
                <span className={renderJob.status === "failed" ? "warn" : renderJob.status === "completed" ? "ok" : ""}>
                  {renderJob.status === "running"
                    ? `${renderJob.progress}%`
                    : renderJob.status === "completed"
                      ? "Complete"
                      : renderJob.status === "failed"
                        ? "Failed"
                        : renderJob.status}
                </span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${renderJob.status}`}
                  style={{ width: `${Math.max(renderJob.status === "completed" ? 100 : 0, renderJob.progress)}%` }}
                />
              </div>
              <p>{renderJob.stage || "Waiting..."}</p>
              {renderJob.error ? <p className="warn">{renderJob.error}</p> : null}
            </section>
          ) : null}

          {videos.length > 0 ? (
            <section className="panel downloads-panel">
              <h2>Downloads</h2>
              <ul className="downloads-list">
                {videos.map((video) => (
                  <li key={video.fileName}>
                    <div>
                      <strong>{video.label}</strong>
                      <span>{formatFileSize(video.size)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.location.assign(video.downloadUrl)}
                    >
                      Download
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="panel publish-panel">
            <label>
              YouTube URL
              <input
                type="url"
                placeholder="https://www.youtube.com/watch?v=..."
                value={youtubeUrl}
                onChange={(event) => setYoutubeUrl(event.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={!meeting.status.readyToPublish || !youtubeUrl.trim()}
              onClick={() => void handlePublish()}
            >
              Publish to public API
            </button>
            {meeting.status.published ? (
              <button type="button" className="danger" onClick={() => void handleUnpublish()}>
                Unpublish
              </button>
            ) : null}
            {meeting.publish?.youtubeUrl ? (
              <a href={meeting.publish.youtubeUrl} target="_blank" rel="noreferrer">
                View published YouTube link
              </a>
            ) : null}
          </section>

          <section className="panel manage-panel">
            <label>
              Rename meeting
              <input value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
            </label>
            <button type="button" onClick={() => void handleRename()}>
              Rename
            </button>
            <button type="button" className="danger" onClick={() => void handleDelete()}>
              Delete meeting
            </button>
          </section>

          <section className="grid wide">
            <Card title="Top Speakers">
              <ol>
                {meeting.speakerTotals.slice(0, 10).map((speaker) => (
                  <li key={speaker.userId}>
                    {speaker.displayName}: {formatDuration(speaker.totalSpeakingMs)} ({speaker.segmentCount} segments)
                  </li>
                ))}
              </ol>
            </Card>
            <Card title="Recent Attendance">
              <ol>
                {meeting.attendance.sessions.slice(0, 12).map((session) => (
                  <li key={`${session.userId}-${session.joinedAt}`}>
                    {session.displayName} joined {new Date(session.joinedAt).toLocaleString()}
                  </li>
                ))}
              </ol>
            </Card>
          </section>

          <section className="grid wide">
            <EditableTextCard
              title="Transcript"
              value={transcript}
              placeholder="No transcript yet. Transcribe or paste text here."
              onChange={setTranscript}
              onSave={() => saveTextField("Transcript", `/api/meetings/${selected}/transcript`, transcript)}
            />
            <EditableTextCard
              title="Recap"
              value={recap}
              placeholder="No recap yet. Summarize or paste text here."
              onChange={setRecap}
              onSave={() => saveTextField("Recap", `/api/meetings/${selected}/recap`, recap)}
            />
          </section>
        </>
      )}

      <footer>{status}</footer>
    </main>
  );
}

function StatusBadges(props: { status: MeetingStatus }): React.ReactElement {
  const items = [
    ["Ended", props.status.ended],
    ["Transcribed", props.status.transcribed],
    ["Summarized", props.status.summarized],
    ["Published", props.status.published],
  ] as const;

  return (
    <div className="badges">
      {items.map(([label, active]) => (
        <span key={label} className={active ? "badge ok" : "badge"}>
          {label}
        </span>
      ))}
    </div>
  );
}

function Card(props: { title: string; children: React.ReactNode }): React.ReactElement {
  return (
    <article className="card">
      <h2>{props.title}</h2>
      {props.children}
    </article>
  );
}

function EditableTextCard(props: {
  title: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onSave: () => void | Promise<void>;
}): React.ReactElement {
  return (
    <article className="card editable-card">
      <div className="editable-card-header">
        <h2>{props.title}</h2>
        <button type="button" onClick={() => void props.onSave()}>
          Save {props.title.toLowerCase()}
        </button>
      </div>
      <textarea
        className="editor"
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </article>
  );
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, fetchOptions);
  return response.ok ? response.text() : "";
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.round(ms / 1_000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours}h ${minutes}m ${seconds}s`;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1_073_741_824) {
    return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  }
  if (bytes >= 1_048_576) {
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

createRoot(document.getElementById("root")!).render(<App />);
