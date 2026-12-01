import { Zip, ZipPassThrough } from "fflate";

export function statementDocumentMonth(row: { transactionDate: string; date: string; createdAt: string }) {
  for (const date of [row.transactionDate, row.date, row.createdAt]) {
    const month = /^\d{4}-(?:0[1-9]|1[0-2])(?=-\d{2})/.exec(date)?.[0];
    if (month) return month;
  }
  return "Undated";
}

export function statementArchiveName(value: string, fallback: string) {
  const name = value.normalize("NFC").replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, "_")
    .trim().slice(0, 120).replace(/[. ]+$/, "");
  return name || fallback;
}

const extensions: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

type ArchiveEntry = { company: string; month: string; direction: string; reference: string; id: string; url: string };

export async function buildStatementArchive(entries: ArchiveEntry[]) {
  if (entries.length > 65_535) throw new Error("This selection exceeds the file count limit for one ZIP.");
  const chunks: BlobPart[] = [];
  const usedPaths = new Set<string>();
  let size = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    size += chunk.byteLength;
    if (size > 0xffffffff) throw new Error("This selection exceeds the 4 GB limit for one ZIP.");
    chunks.push(chunk);
  });

  try {
    for (const entry of entries) {
      const response = await fetch(entry.url, { signal: AbortSignal.timeout(60_000) });
      const extension = extensions[response.headers.get("Content-Type")?.split(";")[0]?.toLowerCase() ?? ""];
      if (!response.ok || !extension) {
        await response.body?.cancel();
        throw new Error(`Could not download ${entry.reference || entry.id}. Try again.`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || (extension === "pdf" && new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"))
        throw new Error(`Invalid file for ${entry.reference || entry.id}.`);

      const direction = entry.direction === "in" ? "Incoming" : entry.direction === "out" ? "Outgoing" : "Unassigned";
      const folder = `${statementArchiveName(entry.company, "Unassigned company")}/${entry.month}/${direction}`;
      const stem = statementArchiveName(entry.reference.replace(/\.(?:pdf|png|jpe?g|webp|heic|heif)$/i, ""), entry.id);
      let path = `${folder}/${stem}.${extension}`;
      for (let suffix = 2; usedPaths.has(path.toLowerCase()); suffix++) path = `${folder}/${stem}-${suffix}.${extension}`;
      usedPaths.add(path.toLowerCase());
      const file = new ZipPassThrough(path);
      zip.add(file);
      file.push(bytes, true);
    }
    zip.end();
    return new Blob(chunks, { type: "application/zip" });
  } catch (error) {
    zip.terminate();
    throw error;
  }
}
