# Gulf Coast Mesh Meeting Bot

Discord bot for the Gulf Coast Mesh weekly meeting. It joins the weekly voice
channel on Mondays, records meeting audio, saves PDF agendas, and writes meeting
artifacts to a local folder.

## Requirements

- Node.js 20 or newer
- `ffmpeg` on the host path for final recording export
- A Discord bot token with access to the Gulf Coast Mesh server

The bot uses official Discord bot APIs only. It does not screen share PDFs.

## Setup

1. Copy `.env.example` to `.env`.
2. Fill in `DISCORD_TOKEN`, `CLIENT_ID`, and `GUILD_ID`.
3. Confirm `MEETING_VOICE_CHANNEL_ID=1425196850855673957`.
4. Confirm `CONTRIBUTOR_ROLE_ID=1416524624916643951`.
5. Register commands:

```sh
npm run deploy:commands
```

6. Start the bot:

```sh
npm start
```

## Commands

- `/meeting start` joins the weekly voice channel and starts recording. Only
  members with the contributor role can run this manually.
- `/meeting agenda pdf:<file>` saves a PDF agenda with the active meeting.
- `/meeting end` finalizes the recording and leaves voice.
- `/meeting status` shows whether a meeting is active, current voice count,
  max concurrent attendance, total unique joined, and agenda count.

During an active meeting, the bot presence shows the current number of people in
voice.

## Schedule

The bot schedules one Monday job in `America/Chicago` by default:

- `18:20` joins voice and starts recording.

Change `TIMEZONE` in `.env` if the host should use a different zone.

## Recordings

Each meeting is stored under `recordings/YYYY-MM-DD_HH-mm/` by default. If a
meeting starts twice in the same minute, the folder gets a numeric suffix.

Artifacts include:

- `meeting.json` meeting metadata
- `attendance.json` structured join/leave sessions and attendance summary
- `attendance.csv` spreadsheet-friendly attendance sessions for graphing
- `recording.json` recording metadata and captured voice segments
- `meeting-*.mp3` final mixed recording, when `ffmpeg` succeeds
- `raw-audio/*.pcm` per-speaker raw audio segments
- `agenda/*.pdf` uploaded agenda files

If nobody speaks, the bot still saves metadata but does not create an MP3.
Speaker stats are approximate and are based on Discord speaking segments, not
word-level transcription.

## Export App

Start the interactive export CLI:

```sh
npm run app
```

The CLI lets you browse meeting folders, normalize artifacts into
`meeting-export.json`, view meeting stats, render sample or full YouTube MP4
files, transcribe audio, generate AI recaps, and preview transcript/recap text
in the terminal.

Optional web UI (browser):

```sh
npm run app:web
```

Open `http://127.0.0.1:5180` after starting the web stack. Sign in with
`EXPORT_APP_PASSWORD`. The admin UI supports transcribe/summarize, rename,
delete, and publishing meetings to the public API with a YouTube link.

Production / reverse proxy (single port):

```sh
npm run app:web:prod
```

Set these in `.env`:

```env
EXPORT_APP_PASSWORD=change-me
EXPORT_APP_SESSION_SECRET=long-random-string
EXPORT_APP_HOST=0.0.0.0
EXPORT_APP_PORT=3001
```

Example Caddy snippet:

```caddy
meeting.gulfcoastmesh.org {
  reverse_proxy 127.0.0.1:3001
}
```

### Public API

Full reference: [docs/PUBLIC_API.md](docs/PUBLIC_API.md).

No authentication. Only returns meetings that are **ended**, **transcribed**,
**summarized**, and **published** (YouTube URL set in the admin UI).

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/public/meetings` | List published meetings (includes agenda metadata) |
| GET | `/api/public/meetings/:id` | Transcript, recap, YouTube URL, and agendas |
| GET | `/api/public/meetings/:id/agenda/:fileName` | Download agenda PDF |

Example:

```sh
curl https://meeting.gulfcoastmesh.org/api/public/meetings
curl https://meeting.gulfcoastmesh.org/api/public/meetings/2026-05-18_18-31
```

One-shot export commands are also available:

```sh
npm run normalize:meeting -- 2026-05-18_18-31
npm run export:meeting -- 2026-05-18_18-31 --sample=60
npm run transcribe:meeting -- 2026-05-18_18-31
npm run summarize:meeting -- 2026-05-18_18-31
```

MP4 exports are written under each meeting's `youtube/` folder. Intermediate
audio and overlay files are written under `exports/`.

## AI Transcripts And Recaps

Set `OPENAI_API_KEY` in `.env` to enable transcription and summary generation.
Optional model settings:

```env
OPENAI_TRANSCRIBE_MODEL=gpt-4o-mini-transcribe
OPENAI_SUMMARY_MODEL=gpt-4o-mini
```

Transcript artifacts are saved under `transcript/`. Recaps are saved under
`summary/` as brief actionable bulletins (settings, deadlines, and required
member actions)—not full meeting minutes. Audio and transcript text are sent to
the OpenAI API for these features.
