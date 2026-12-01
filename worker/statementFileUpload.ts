import type { Id } from "../convex/_generated/dataModel";
import { readBoundedResponseJson } from "../shared/boundedHttp";
import { boundedBytes } from "./documentIntake";

export const maximumFileBytes = 15 * 1024 * 1024;

export const fileName = (value: string) => value.replace(/[\x00-\x1f/\\]/g, "_").slice(0, 240) || "document.pdf";
export async function statementHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join(""); }

export async function readUpload(request: Request, acceptedFiles: string) {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.startsWith("multipart/form-data;")) throw new Error("Upload the file using multipart/form-data");
  const bytes = await boundedBytes(request.body, maximumFileBytes + 64 * 1024);
  const form = await new Response(bytes, { headers: { "Content-Type": contentType } }).formData();
  const selected = form.get("file");
  if (!selected || typeof selected === "string" || selected.size === 0 || selected.size > maximumFileBytes) throw new Error(`Choose ${acceptedFiles} no larger than 15 MB`);
  const values: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) if (key !== "file" && typeof value === "string") values[key] = value;
  return { bytes: new Uint8Array(await selected.arrayBuffer()), name: fileName(selected.name), values };
}

export function attachmentContentType(bytes: Uint8Array): string {
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, 32));
  if (header.startsWith("%PDF-")) return "application/pdf";
  if (bytes.subarray(0, 8).join() === "137,80,78,71,13,10,26,10") return "image/png";
  if (bytes.subarray(0, 3).join() === "255,216,255") return "image/jpeg";
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
  if (header.slice(4, 8) === "ftyp") {
    if (["heic", "heix", "hevc", "hevx"].includes(header.slice(8, 12))) return "image/heic";
    if (["mif1", "msf1"].includes(header.slice(8, 12))) return "image/heif";
  }
  throw new Error("Choose a valid PDF, JPEG, PNG, WebP or HEIC/HEIF file");
}

export async function saveFileAt(uploadUrl: string, bytes: Uint8Array<ArrayBuffer>, contentType: string): Promise<Id<"_storage">> {
  const response = await fetch(uploadUrl, { method: "POST", headers: { "Content-Type": contentType }, body: new Blob([bytes]), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error("The original file could not be saved"); }
  const result = await readBoundedResponseJson<{ storageId?: string }>(response, "Statement storage", 4096);
  if (!result.storageId) throw new Error("File storage returned no identifier");
  return result.storageId as Id<"_storage">;
}
