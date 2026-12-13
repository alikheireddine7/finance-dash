import { testHostname } from "../shared/statementsTest";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { isStatementCompany, statementCurrencyScale } from "../shared/statements";
import { statementPartnerApi, statementPartnerPageSize, statementPartnerPath, statementPartnerSorts, statementPartnerTokenPattern, type StatementPartnerSort } from "../shared/statementPartnerReview";
import { boundedBytes } from "./documentIntake";
import { attachmentContentType, readUpload, saveFileAt, statementHash } from "./statementFileUpload";
import type { StatementEnv } from "./statements";

const partnerApi = api.statementPartnerReview;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
const invalid = "This partner review link is invalid, expired, or revoked.";
const hashToken = (token: string) => statementHash(new TextEncoder().encode(token));

type Row = FunctionReturnType<typeof partnerApi.scan>["rows"][number];
const signedAmount = (row: Row) => (row.direction === "in" ? 1n : -1n) * BigInt(row.amountMinor) * 10n ** BigInt(8 - statementCurrencyScale(row.currency));
function compareRows(key: StatementPartnerSort, order: string, a: Row, b: Row) {
  const comparison = key === "amountMinor" ? (signedAmount(a) > signedAmount(b) ? 1 : signedAmount(a) < signedAmount(b) ? -1 : 0)
    : a[key].localeCompare(b[key]);
  return (order === "asc" ? comparison : -comparison) || a.id.localeCompare(b.id);
}

function reviewError(error: unknown, fallback: string) {
  if (error instanceof ConvexError && typeof error.data === "string") {
    const reason = error.data;
    const status = reason === invalid ? 401 : /access|Unauthorized|Permission required/i.test(reason) ? 403 : /not found/i.test(reason) ? 404 : 400;
    return json({ message: reason }, status);
  }
  return json({ message: fallback }, 400);
}

export async function handleStatementPartnerLinks(request: Request, convex: ConvexHttpClient, credentials: { serviceToken: string; actor: string }) {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/statements/partner-links".length);
  try {
    if (!path && request.method === "GET") return json(await convex.query(partnerApi.links, { ...credentials, cursor: url.searchParams.get("cursor") ?? undefined }));
    if (!path && request.method === "POST") {
      const input = JSON.parse(new TextDecoder().decode(await boundedBytes(request.body, 4096))) as Record<string, unknown>;
      if (typeof input?.label !== "string" || !Array.isArray(input.companyIds) || !input.companyIds.every(isStatementCompany)) {
        return json({ message: "Enter a name and select the companies to share" }, 400);
      }
      const token = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const link = await convex.mutation(partnerApi.createLink, { ...credentials, tokenHash: await hashToken(token), label: input.label, companyIds: input.companyIds });
      const origin = [testHostname, "127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? url.origin : "https://statements.thatcanadian.dev";
      const shareUrl = new URL(statementPartnerPath, origin);
      shareUrl.hash = token;
      return json({ ...link, url: shareUrl.href }, 201);
    }
    const revoke = /^\/([a-zA-Z0-9]+)$/.exec(path);
    if (revoke && request.method === "DELETE") {
      await convex.mutation(partnerApi.revokeLink, { ...credentials, id: revoke[1] as Id<"statementPartnerLinks"> });
      return json({ ok: true });
    }
    return json({ message: "Not found" }, 404);
  } catch (error) {
    return reviewError(error, "Partner review links could not be updated");
  }
}

export async function handleStatementPartnerReview(request: Request, env: StatementEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== statementPartnerApi && !url.pathname.startsWith(`${statementPartnerApi}/`)) return null;
  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token || !statementPartnerTokenPattern.test(token)) return json({ message: invalid }, 401);
  if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return json({ message: "Open this action from Partner Review" }, 403);
  const convex = new ConvexHttpClient(env.CONVEX_URL);
  const credentials = { serviceToken: env.CONVEX_SERVICE_TOKEN, tokenHash: await hashToken(token) };
  const path = url.pathname.slice(statementPartnerApi.length);
  try {
    if (!path && request.method === "GET") return json(await convex.query(partnerApi.open, credentials));
    if (path === "/transactions" && request.method === "GET") {
      const companyId = url.searchParams.get("companyId");
      if (!isStatementCompany(companyId)) return json({ message: "Choose a shared company" }, 400);
      const search = (url.searchParams.get("search") ?? "").trim();
      const direction = url.searchParams.get("direction"), sort = url.searchParams.get("sort") ?? "date", order = url.searchParams.get("order") ?? "desc";
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (search.length > 150 || !statementPartnerSorts.includes(sort as StatementPartnerSort) || !["asc", "desc"].includes(order)
        || !Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) return json({ message: "Invalid search or page" }, 400);
      const filter = { ...credentials, companyId, search, direction: direction === "in" || direction === "out" ? direction : undefined,
        pending: url.searchParams.get("status") === "pending", invoices: url.searchParams.get("view") === "invoices" } as const;
      const started = Date.now();
      let cursor: string | undefined, count = 0, selected: Row[] = [];
      do {
        if (Date.now() - started > 20_000) return json({ message: "The review took too long. Try again." }, 503);
        const page = await convex.consistentQuery(partnerApi.scan, { ...filter, cursor });
        count += page.rows.length;
        selected = [...selected, ...page.rows].sort((a, b) => compareRows(sort as StatementPartnerSort, order, a, b)).slice(0, offset + statementPartnerPageSize);
        if (page.done) break;
        if (!page.cursor || page.cursor === cursor) throw new Error("Incomplete partner review page");
        cursor = page.cursor;
      } while (true);
      await convex.query(partnerApi.open, credentials);
      return json({ rows: selected.slice(offset), total: count });
    }
    const transaction = /^\/transactions\/([a-zA-Z0-9]+)\/(attachments|files)(?:\/(document|invoice)\/([a-zA-Z0-9]+))?$/.exec(path);
    if (!transaction) return json({ message: "Not found" }, 404);
    const id = transaction[1] as Id<"statementTransactions">;
    if (transaction[2] === "attachments" && !transaction[3] && request.method === "POST") {
      await convex.query(partnerApi.open, credentials);
      const file = await readUpload(request, "a PDF or image"), contentType = attachmentContentType(file.bytes);
      const revision = Number(file.values.revision);
      if (!Number.isSafeInteger(revision) || revision < 1) return json({ message: "The current transaction revision is required" }, 400);
      const target = { ...credentials, id, revision, contentHash: await statementHash(file.bytes), complete: file.values.complete === "true" };
      const prepared = await convex.mutation(partnerApi.prepareAttachment, target);
      if ("id" in prepared) return json(prepared);
      const storageId = await saveFileAt(prepared.uploadUrl, file.bytes, contentType);
      const saved = await convex.mutation(partnerApi.attach, { ...target, storageId, fileName: file.name, contentType, size: file.bytes.length });
      return "error" in saved ? json({ message: saved.error }, saved.error === invalid ? 401 : 409) : json(saved, 201);
    }
    if (transaction[2] === "files" && request.method === "GET") {
      if (!transaction[3]) return json(await convex.query(partnerApi.files, { ...credentials, transactionId: id }));
      const file = await convex.query(partnerApi.file, { ...credentials, transactionId: id, kind: transaction[3] as "document" | "invoice", id: transaction[4] });
      if (!file) return json({ message: "Invoice file not found" }, 404);
      const response = await fetch(file.url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        await response.body?.cancel();
        return json({ message: "The saved file could not be loaded" }, 502);
      }
      return new Response(response.body, { headers: { ...headers, "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, "Content-Security-Policy": "sandbox; default-src 'none'" } });
    }
    return json({ message: "Method not allowed" }, 405);
  } catch (error) {
    return reviewError(error, "The partner review request could not finish. Check the file or reload and try again.");
  }
}
