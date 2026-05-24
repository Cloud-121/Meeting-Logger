import "dotenv/config";
import express from "express";

process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.stack ?? reason.message : String(reason);
  console.error("Unhandled promise rejection:", message);
});
import path from "node:path";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { loadAuthConfig, registerAuthRoutes, requireAdminAuth } from "./auth";
import { listMeetingIds, normalizeMeeting } from "../exporter/artifacts";
import { renderCondensedAudio, renderRealtimeAudio } from "../exporter/audio";
import { loadOpenAiSettings } from "../exporter/openaiConfig";
import {
  deleteMeeting,
  getMeetingStatus,
  getPublishedMeeting,
  listPublishedMeetings,
  publishMeeting,
  renameMeeting,
  resolvePublishedAgendaFile,
  unpublishMeeting,
  writeMeetingRecap,
  writeMeetingTranscript,
} from "../exporter/meetingLibrary";
import { summarizeMeeting } from "../exporter/summarize";
import { transcribeMeeting } from "../exporter/transcribe";
import { getRenderJobStatus, listMeetingVideos, resolveDownloadVideoPath, startRenderJob } from "./renderJobs";

const app = express();
const authConfig = loadAuthConfig();
const host = process.env.EXPORT_APP_HOST?.trim() || "0.0.0.0";
const port = Number(process.env.EXPORT_APP_PORT ?? 3001);
const clientDistPath = path.resolve(__dirname, "client", "dist");
const serveClient =
  process.env.EXPORT_APP_SERVE_CLIENT === "true" &&
  existsSync(path.join(clientDistPath, "index.html"));

app.set("trust proxy", 1);
app.use(express.json({ limit: "2mb" }));

app.use("/api/public", (_request, response, next) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  next();
});

app.options("/api/public/*path", (_request, response) => {
  response.sendStatus(204);
});

registerAuthRoutes(app, authConfig);

app.use("/api", (request, response, next) => {
  if (request.path.startsWith("/public") || request.path.startsWith("/auth")) {
    next();
    return;
  }
  requireAdminAuth(authConfig)(request, response, next);
});

app.get("/api/public/meetings", async (_request, response, next) => {
  try {
    response.json({ meetings: await listPublishedMeetings() });
  } catch (error) {
    next(error);
  }
});

app.get("/api/public/meetings/:meetingId", async (request, response, next) => {
  try {
    const meeting = await getPublishedMeeting(request.params.meetingId);
    if (!meeting) {
      response.status(404).json({ error: "Published meeting not found." });
      return;
    }
    response.json(meeting);
  } catch (error) {
    next(error);
  }
});

app.get("/api/public/meetings/:meetingId/agenda/:fileName", async (request, response, next) => {
  try {
    const filePath = await resolvePublishedAgendaFile(
      request.params.meetingId,
      request.params.fileName,
    );
    response.download(filePath, path.basename(filePath));
  } catch (error) {
    next(error);
  }
});

app.get("/api/config", (_request, response) => {
  const settings = loadOpenAiSettings();
  response.json({
    openAiConfigured: Boolean(settings.apiKey),
    transcribeModel: settings.transcribeModel,
    summaryModel: settings.summaryModel,
  });
});

app.get("/api/meetings", async (_request, response, next) => {
  try {
    const meetingIds = await listMeetingIds();
    const meetings = await Promise.all(
      meetingIds.map(async (meetingId) => ({
        id: meetingId,
        status: await getMeetingStatus(meetingId),
      })),
    );
    response.json({ meetings });
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId", async (request, response, next) => {
  try {
    const meeting = await normalizeMeeting(request.params.meetingId);
    const status = await getMeetingStatus(request.params.meetingId);
    response.json({
      ...meeting,
      status,
      publish: status.published
        ? {
            youtubeUrl: status.youtubeUrl,
            publishedAt: status.publishedAt,
          }
        : null,
    });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/meetings/:meetingId/rename", async (request, response, next) => {
  try {
    const newId = typeof request.body?.newId === "string" ? request.body.newId.trim() : "";
    if (!newId) {
      response.status(400).json({ error: "newId is required." });
      return;
    }

    const renamedId = await renameMeeting(request.params.meetingId, newId);
    response.json({ id: renamedId });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/meetings/:meetingId", async (request, response, next) => {
  try {
    await deleteMeeting(request.params.meetingId);
    response.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/publish", async (request, response, next) => {
  try {
    const youtubeUrl = typeof request.body?.youtubeUrl === "string" ? request.body.youtubeUrl : "";
    const publish = await publishMeeting(request.params.meetingId, youtubeUrl);
    response.json(publish);
  } catch (error) {
    next(error);
  }
});

app.delete("/api/meetings/:meetingId/publish", async (request, response, next) => {
  try {
    await unpublishMeeting(request.params.meetingId);
    response.json({ published: false });
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/audio/realtime", async (request, response, next) => {
  try {
    const meeting = await normalizeMeeting(request.params.meetingId);
    const outputPath = await renderRealtimeAudio(meeting, request.body?.sampleSeconds);
    response.json({ outputPath });
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/audio/condensed", async (request, response, next) => {
  try {
    const meeting = await normalizeMeeting(request.params.meetingId);
    const outputPath = await renderCondensedAudio(meeting);
    response.json({ outputPath });
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/render", async (request, response, next) => {
  try {
    const sampleSeconds =
      typeof request.body?.sampleSeconds === "number" && request.body.sampleSeconds > 0
        ? request.body.sampleSeconds
        : undefined;
    const label = sampleSeconds ? `Sample MP4 (${sampleSeconds}s)` : "Full YouTube MP4";
    const result = await startRenderJob(request.params.meetingId, {
      label,
      sampleSeconds,
      title: request.body?.title,
      dateLabel: request.body?.dateLabel,
      outputName: request.body?.outputName,
    });
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/render/status", async (request, response, next) => {
  try {
    response.json(await getRenderJobStatus(request.params.meetingId));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/videos", async (request, response, next) => {
  try {
    response.json({ videos: await listMeetingVideos(request.params.meetingId) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/video/download", async (request, response, next) => {
  try {
    const filePath = await resolveDownloadVideoPath(request.params.meetingId);
    response.download(filePath, path.basename(filePath));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/video/download/:fileName", async (request, response, next) => {
  try {
    const filePath = await resolveDownloadVideoPath(request.params.meetingId, request.params.fileName);
    response.download(filePath, path.basename(filePath));
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/transcribe", async (request, response, next) => {
  try {
    const meeting = await normalizeMeeting(request.params.meetingId);
    response.json(await transcribeMeeting(meeting));
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:meetingId/summarize", async (request, response, next) => {
  try {
    const meeting = await normalizeMeeting(request.params.meetingId);
    response.json(await summarizeMeeting(meeting));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/transcript", async (request, response, next) => {
  try {
    const filePath = path.resolve("recordings", request.params.meetingId, "transcript", "transcript.txt");
    response.type("text/plain").send(await readOptionalText(filePath));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:meetingId/recap", async (request, response, next) => {
  try {
    const filePath = path.resolve("recordings", request.params.meetingId, "summary", "recap.md");
    response.type("text/markdown").send(await readOptionalText(filePath));
  } catch (error) {
    next(error);
  }
});

app.put("/api/meetings/:meetingId/transcript", async (request, response, next) => {
  try {
    const text = typeof request.body?.text === "string" ? request.body.text : "";
    const outputPath = await writeMeetingTranscript(request.params.meetingId, text);
    response.json({ outputPath, status: await getMeetingStatus(request.params.meetingId) });
  } catch (error) {
    next(error);
  }
});

app.put("/api/meetings/:meetingId/recap", async (request, response, next) => {
  try {
    const text = typeof request.body?.text === "string" ? request.body.text : "";
    const outputPath = await writeMeetingRecap(request.params.meetingId, text);
    response.json({ outputPath, status: await getMeetingStatus(request.params.meetingId) });
  } catch (error) {
    next(error);
  }
});

if (serveClient) {
  app.use(express.static(clientDistPath));
  app.get(/^(?!\/api).*/, (_request, response) => {
    response.sendFile(path.join(clientDistPath, "index.html"));
  });
}

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  void _next;
  const message = error instanceof Error ? error.message : "Unknown server error";
  console.error(message);
  response.status(500).json({ error: message });
});

const server = app.listen(port, host, () => {
  console.log(`Meeting export API listening at http://${host}:${port}`);
  if (serveClient) {
    console.log("Serving export web UI from built client assets.");
  } else {
    console.log("Dev UI: run Vite on http://127.0.0.1:5180 (npm run app:web)");
  }
  console.log("Public API: GET /api/public/meetings");
});

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use. Stop the other export server or change EXPORT_APP_PORT.`);
  } else {
    console.error(error.message);
  }
  process.exit(1);
});

async function readOptionalText(filePath: string): Promise<string> {
  return readFile(filePath, "utf8").catch((error: unknown) => {
    if (isNodeError(error) && error.code === "ENOENT") {
      return "";
    }

    throw error;
  });
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
