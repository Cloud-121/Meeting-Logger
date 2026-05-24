import { Attachment } from "discord.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeFileName } from "./fileNames";

export type SavedAgenda = {
  originalName: string;
  storedPath: string;
  contentType?: string | null;
  uploadedBy: string;
  uploadedAt: string;
  size: number;
};

export async function saveAgendaPdf(
  attachment: Attachment,
  meetingDirectory: string,
  uploadedBy: string,
): Promise<SavedAgenda> {
  const isPdf =
    attachment.contentType?.toLowerCase().includes("pdf") ||
    attachment.name.toLowerCase().endsWith(".pdf");

  if (!isPdf) {
    throw new Error("Please upload a PDF agenda.");
  }

  const response = await fetch(attachment.url);
  if (!response.ok) {
    throw new Error(`Failed to download agenda PDF: ${response.status} ${response.statusText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (!buffer.subarray(0, 4).equals(Buffer.from("%PDF"))) {
    throw new Error("The uploaded agenda does not appear to be a valid PDF file.");
  }

  const agendaDirectory = path.join(meetingDirectory, "agenda");
  await mkdir(agendaDirectory, { recursive: true });

  const filename = safeFileName(attachment.name.endsWith(".pdf") ? attachment.name : `${attachment.name}.pdf`);
  const storedPath = path.join(agendaDirectory, filename);
  await writeFile(storedPath, buffer);

  return {
    originalName: attachment.name,
    storedPath,
    contentType: attachment.contentType,
    uploadedBy,
    uploadedAt: new Date().toISOString(),
    size: buffer.length,
  };
}
