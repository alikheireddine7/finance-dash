import { handleStatementPartnerReview } from "../worker/statementPartnerReview";
import http from "node:http";
import { AsyncResource } from "node:async_hooks";
import { convexTest } from "convex-test";
import { convexToJson, jsonToConvex, ConvexError } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { createServer } from "vite";
import { chromium } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { statementCompanies, statementAccounts, statementContext } from "../shared/statements";
import { handleStatementApi, type StatementEnv } from "../worker/statements";
import { handleStatementInvoices } from "../worker/statementInvoices";
import { handleMailboxApi } from "../worker/statementMailboxes";
import { handleCaptureDevice } from "../worker/receiptCapture";
import { handleExactApi } from "../worker/exact";
import { invoiceHtml } from "../worker/statementInvoicePdf";
import { statementDemoAccounts, statementDemoRows } from "./statement-demo-data";
process.env.CONVEX_SERVICE_TOKEN = "isolated-statement-fixture";
process.env.STATEMENTS_FIXTURE_PORT ??= "5179";
const auth = { serviceToken: process.env.CONVEX_SERVICE_TOKEN, actor: "Ali" };
const fixturePort = Number(process.env.STATEMENTS_FIXTURE_PORT);
const backendPort = Number(process.env.STATEMENTS_FIXTURE_BACKEND_PORT ?? 8796);
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;
const backendOrigin = `http://127.0.0.1:${backendPort}`;
const demoProfile = process.env.STATEMENTS_FIXTURE_PROFILE === "demo";
const modules = {
  "../convex/exact.ts": () => import("../convex/exact"),
  "../convex/statementRevolut.ts": () => import("../convex/statementRevolut"),
  "../convex/rompslomp.ts": () => import("../convex/rompslomp"),
  "../convex/statementMailboxes.ts": () =>
    import("../convex/statementMailboxes"),
  "../convex/statementCapture.ts": () => import("../convex/statementCapture"),
  "../convex/statementProcessing.ts": () =>
    import("../convex/statementProcessing"),
  "../convex/statementAutomation.ts": () =>
    import("../convex/statementAutomation"),
  "../convex/_generated/server.ts": () => import("../convex/_generated/server"),
  "../convex/statementPartnerReview.ts": () => import("../convex/statementPartnerReview"),
  "../convex/statements.ts": () => import("../convex/statements"),
  "../convex/statementInvoices.ts": () => import("../convex/statementInvoices"),
  "../convex/statementWorkspace.ts": () =>
    import("../convex/statementWorkspace"),
  "../convex/statementIntelligence.ts": () =>
    import("../convex/statementIntelligence"),
  "../convex/statementLibrary.ts": () => import("../convex/statementLibrary"),
  "../convex/statementDesigns.ts": () => import("../convex/statementDesigns"),
};
// Convex scheduled jobs start outside the scheduling mutation. Node timers retain
// AsyncLocalStorage by default; clear that inherited test-only nested transaction.
const timerRoot = new AsyncResource("statement-fixture-scheduler"),
  nativeTimer = globalThis.setTimeout;
globalThis.setTimeout = ((
  callback: (...args: unknown[]) => void,
  delay?: number,
  ...args: unknown[]
) =>
  nativeTimer(
    () => timerRoot.runInAsyncScope(callback, undefined, ...args),
    delay,
  )) as typeof setTimeout;
const t = convexTest(schema, modules);
// The test database has one transaction stack. Serialize its HTTP bridge and drain
// real scheduled handlers; production Convex supplies its own transaction isolation.
let databaseTail: Promise<unknown> = Promise.resolve();
function database<T>(work: () => Promise<T>): Promise<T> {
  const result = databaseTail.then(work);
  databaseTail = result.catch(() => {});
  return result;
}
await t.mutation(api.statements.initialize, {
  serviceToken: auth.serviceToken,
});
for (const company of statementCompanies) {
  await t.mutation(api.statementWorkspace.savePolicy, { ...auth, companyId: company.id, revision: 0, settingsJson: JSON.stringify({ salesInvoiceApproved: true, legalName: demoProfile ? `Demo ${company.name}` : company.name, legalAddress: "SYNTHETIC - Example Lane 1", vat: "TEST-VAT-123" }) });
  if (demoProfile) continue;
  await t.mutation(api.statements.saveAddress, {
    ...auth,
    companyId: company.id,
    name: company.name,
    addressLine1: "SYNTHETIC - Example Lane 1",
    city: "Example City",
    country: "NL",
    notes: "Synthetic browser fixture",
  });
  await t.mutation(api.statements.saveAddress, {
    ...auth,
    companyId: company.id,
    name: "Synthetic Hosting",
    addressLine1: "SYNTHETIC - Sample Lane 2",
    city: "Example City",
    country: "NL",
    description: "Web hosting services",
    notes: "Synthetic browser fixture",
  });
  for (let batch = 0; batch < 2; batch++)
    await t.mutation(api.statements.createTransactions, {
      ...auth,
      requestId: crypto.randomUUID(),
      rows: Array.from({ length: 15 }, (_, i) => ({
        companyId: company.id,
        ...(company.id === "lovemedo"
          ? { financialAccountId: statementAccounts[i % 3].id }
          : {}),
        ...(company.id === "amg-holding" && i % 2 === 0 ? { cardLastFour: "5196" } : {}),
        date: `2026-10-${String(i + 1).padStart(2, "0")}`,
        description: `Synthetic hosting ${batch * 15 + i + 1}`,
        counterparty: i % 4 ? "Synthetic Hosting" : "Unresolved Merchant",
        source:
          company.id === "lovemedo"
            ? statementAccounts[i % 3].provider
            : "Synthetic Bank",
        account: "Fixture account",
        providerId: `${company.id}-${batch}-${i}`,
        amount: `${20 + i}.00`,
        currency: "EUR",
        direction: i % 3 ? ("out" as const) : ("in" as const),
      })),
    });
}
if (demoProfile) for (const demo of statementDemoAccounts) {
  const context = statementContext(demo.workspace);
  for (const [index, name] of [demo.customer, demo.supplier].entries()) {
    await t.mutation(api.statements.saveAddress, {
      ...auth, ...context, companyId: context.companyId!, name,
      addressLine1: `${index + 10} Sample Market Lane`, city: "Demo City", country: "NL", notes: "Fictional demo contact",
    });
  }
  const ids = await t.mutation(api.statements.createTransactions, {
    ...auth, requestId: crypto.randomUUID(), rows: statementDemoRows(demo),
  });
  for (const [index, action] of [[4, "request"], [5, "complete"], [6, "done"]] as const) {
    const [result] = await t.mutation(api.statements.transactionActions, {
      ...auth, ids: [ids[index]], action, ...(action === "complete" ? { reason: "Sample manually verified transaction" } : {}),
    });
    if (result.outcome !== "success") throw new Error(`Could not seed ${action} for ${demo.workspace}: ${result.message}`);
  }
}
await t.run(async (ctx) => {
  const division = 1001, now = Date.now(), generation = "fixture";
  await ctx.db.insert("exactConnections", { key: "primary", state: "connected", leaseUntil: 0, nextAllowedAt: 0, lastDiscoveryAt: now });
  await ctx.db.insert("exactCompanies", { division, name: "Artec", code: "fixture", currency: "EUR", active: true, moveDate: "", discoveredAt: now });
  await ctx.db.insert("exactWorkspaceLinks", { division, companyId: "artec" });
  await ctx.db.insert("exactDatasets", { division, kind: "transactions", generation, cursor: "5", state: "ready", lastCompletedAt: now, nextRunAt: now + 3600000, attempts: 0, pages: 1 });
  const savedLines = demoProfile ? [
    { entry: "workshop", description: "Demo bank line · Workshop payment", amount: -67.80, account: null, name: null, line: 0 },
    { entry: "workshop", description: "Demo supplier line · Workshop payment", amount: 67.80, account: "workshop-account", name: "Harbour Workshop Rentals", line: 1 },
    { entry: "unknown", description: "Demo bank line · Unidentified card charge", amount: -21.50, account: null, name: null, line: 0 },
  ] : [
    { entry: "hosting", description: "Synthetic bank line", amount: -30, account: null, name: null, line: 0 },
    { entry: "hosting", description: "Synthetic supplier line", amount: 30, account: "hosting-account", name: "Synthetic Hosting BV", line: 1 },
    { entry: "unknown", description: "Synthetic unidentified line", amount: -13, account: null, name: null, line: 0 },
  ];
  for (const [index, row] of savedLines.entries()) {
    const id = `fixture-line-${index}`;
    await ctx.db.insert("exactRecords", {
      division, kind: "transactions", generation, providerId: id, parentId: row.entry, deleted: false, updatedAt: now,
      data: { ID: id, EntryID: row.entry, EntryNumber: 100 + index, LineNumber: row.line, Date: "2026-10-30", Description: row.description, Currency: "EUR", AmountFC: row.amount, Account: row.account, AccountName: row.name },
    });
  }
  if (demoProfile) return;
  for (let i = 0; i < 2101; i++)
    await ctx.db.insert("statementTransactions", {
      companyId: "artec",
      date: "2025-01-01",
      description: `Volume fixture ${i}`,
      source: "Isolated volume fixture",
      amountMinor: "100",
      currency: "EUR",
      direction: "out",
      reviewReasons: [],
      origin: "manual",
      status: "pending",
      documentIds: [],
      revision: 1,
      financialRevision: 1,
      createdAt: "2025-01-01T00:00:00Z",
      updatedAt: "2025-01-01T00:00:00Z",
      createdBy: "Ali",
      candidateKey: `volume-${i}`,
      intakeKey: `volume-${i}`,
    });
});
const nativeFetch = globalThis.fetch;
const storageObjects = new Map<string, Blob>();
if (demoProfile) {
  const supplier = "Northline Advisory";
  await t.mutation(api.statements.createTransactions, {
    ...auth, requestId: "document-completion-demo", rows: [
      { description: "AI completion demo", amount: "48.20" },
      { description: "Inbox demo full match", amount: "62.40" },
      { description: "Inbox demo split payment", amount: "100.00" },
    ].map(row => ({ ...row, companyId: "amg-holding" as const, counterparty: supplier, date: "2026-12-01", currency: "EUR", direction: "out" as const, source: "Demo entry" })),
  });
  for (const [name, amount] of [["inbox-full-demo", "62.40"], ["inbox-partial-demo", "35.00"], ["inbox-balance-demo", "65.00"]]) {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    page.drawText(`${supplier} - synthetic invoice`, { x: 64, y: 710 });
    page.drawText(`Total EUR ${amount}`, { x: 64, y: 670 });
    const blob = new Blob([new Uint8Array(await pdf.save())], { type: "application/pdf" });
    await t.run(async ctx => {
      const storageId = await ctx.storage.store(blob), url = await ctx.storage.getUrl(storageId);
      storageObjects.set(url!, blob);
      await ctx.db.insert("statementDocuments", {
        storageId, companyId: "amg-holding", fileName: `${name}.pdf`, size: blob.size, contentHash: name, contentType: blob.type,
        origin: "email", sender: "billing@example.test", subject: `Synthetic receipt EUR ${amount}`, documentType: "invoice",
        status: "needs_review", quarantined: false, attempts: 0, evidence: [], reviewReasons: [], transactionIds: [],
        extracted: JSON.stringify({ amount, currency: "EUR", counterparty: supplier }), createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z",
      });
    });
  }
}
globalThis.fetch = async (input, init) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (
    url.hostname === "some-deployment.convex.cloud" &&
    url.pathname.startsWith("/api/storage/")
  ) {
    if (url.pathname.endsWith("/upload")) {
      const request = new Request(url, { ...init });
      const blob = new Blob([new Uint8Array(await request.arrayBuffer())], {
        type: request.headers.get("Content-Type") ?? "application/octet-stream",
      });
      const storageId = await database(() =>
        t.run((ctx) => ctx.storage.store(blob)),
      );
      const storedUrl = await database(() =>
        t.run((ctx) => ctx.storage.getUrl(storageId)),
      );
      storageObjects.set(storedUrl!, blob);
      return Response.json({ storageId });
    }
    const blob = storageObjects.get(url.href);
    return blob
      ? new Response(blob)
      : new Response("Missing fixture", { status: 404 });
  }
  if (!["127.0.0.1", "localhost"].includes(url.hostname))
    throw new Error(`Fixture blocked external request: ${url.hostname}`);
  return nativeFetch(input, init);
};
const browser = await chromium.launch({ headless: true });
const env = {
  CONVEX_URL: backendOrigin,
  CONVEX_SERVICE_TOKEN: auth.serviceToken,
  OPENROUTER_API_KEY: "",
} as StatementEnv;
const server = http.createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const data = Buffer.concat(chunks),
      url = new URL(req.url ?? "/", backendOrigin);
    if (url.pathname === "/api/query_ts") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ts: "isolated-fixture" }));
      return;
    }
    if (
      [
        "/api/query_at_ts",
        "/api/query",
        "/api/mutation",
        "/api/action",
      ].includes(url.pathname)
    ) {
      const body = JSON.parse(data.toString()),
        args = jsonToConvex(
          Array.isArray(body.args) ? body.args[0] : body.args,
        ) as Record<string, unknown>;
      let value: unknown;
      try {
        value = await database(async () => {
          if (["/api/query", "/api/query_at_ts"].includes(url.pathname))
            return t.query(makeFunctionReference<"query">(body.path), args);
          if (url.pathname === "/api/mutation") {
            const value = await t.mutation(
              makeFunctionReference<"mutation">(body.path),
              args,
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
            await t.finishAllScheduledFunctions(() => {});
            return value;
          }
          return t.action(makeFunctionReference<"action">(body.path), args);
        });
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            status: "success",
            value: convexToJson(value as never),
          }),
        );
      } catch (error) {
        res.statusCode = 560;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            status: "error",
            errorMessage:
              error instanceof Error ? error.message : "Fixture error",
            errorData:
              error instanceof ConvexError ? error.data : String(error),
          }),
        );
      }
      return;
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === "string") headers.set(key, value);
    // Vite's same-origin proxy retains the UI origin. Reconstruct the original request URL.
    const requestUrl = `${fixtureOrigin}${url.pathname}${url.search}`;
    const request = new Request(requestUrl, {
      method: req.method,
      headers,
      ...(!["GET", "HEAD"].includes(req.method ?? "GET")
        ? { body: new Uint8Array(data) }
        : {}),
    });
    let response = await handleStatementPartnerReview(request, env);
    response ??= await handleStatementInvoices(
      request,
      env,
      { username: "Ali", role: "administrator" },
      async (_env, _example, layout, draft, isDraft) => {
        const page = await browser.newPage();
        try {
          await page.route("**/*", (route) => route.abort());
          await page.setContent(invoiceHtml(draft, layout, isDraft));
          return new Uint8Array(
            await page.pdf({
              format: "A4",
              printBackground: true,
              displayHeaderFooter: true,
              headerTemplate: "<div></div>",
              footerTemplate:
                '<div style="font-size:8px;width:100%;text-align:center">SYNTHETIC · Page <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
              margin: {
                top: "0.4in",
                bottom: "0.45in",
                left: "0.5in",
                right: "0.5in",
              },
            }),
          );
        } finally {
          await page.close();
        }
      },
    );
    response ??= await handleMailboxApi(request, env, {
      username: "Ali",
      role: "administrator",
    });
    response ??= await handleCaptureDevice(request, env as WorkerEnv, {
      username: "Ali",
      role: "administrator",
    });
    if (request.method === "GET") response ??= await handleExactApi(request, env, {
      username: "Ali",
      role: "administrator",
    });
    response ??= await handleStatementApi(request, env, {
      username: "Ali",
      role: "administrator",
    });
    response ??= new Response("Not found", { status: 404 });
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        message: e instanceof Error ? e.message : "Fixture failure",
      }),
    );
  }
});
await new Promise<void>((resolve) => server.listen(backendPort, "127.0.0.1", resolve));
const vite = await createServer({
  envDir: false,
  server: {
    host: "127.0.0.1",
    port: fixturePort,
    strictPort: true,
    watch: { ignored: ["**/output/**"] },
    proxy: { "/api": backendOrigin },
  },
});
await vite.listen();
// The lightweight local database has no cron runner. Invoke the real due-reminder mutation for browser tests.
const reminderTicker = setInterval(() => {
  void database(() => t.mutation(internal.statementWorkspace.deliverWeeklyReminders, {}))
    .catch(error => console.error("Fixture reminders could not be delivered", error));
}, 1_000);
console.log(`Isolated synthetic Statements (${demoProfile ? "demo" : "regression"}): ${fixtureOrigin}/statements`);
process.on("SIGTERM", () => {
  clearInterval(reminderTicker);
  void Promise.all([vite.close(), browser.close()]).then(() =>
    server.close(() => process.exit(0)),
  );
});
