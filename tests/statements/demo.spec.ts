import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { statementDemoAccounts } from "../../scripts/statement-demo-data";
import { statementReminderTimeZone } from "../../shared/statementReminderSchedule";
import { statementContext } from "../../shared/statements";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" || url.protocol === "data:" ? route.continue() : route.abort();
  });
});

test("AI Invoice completes the transaction and Undo keeps the generated PDF", async ({ page }) => {
  const search = "AI completion demo";
  await page.goto(`/statements?${new URLSearchParams({ company: "amg-holding", search, status: "pending" })}`);
  const row = page.getByRole("row").filter({ hasText: search });
  await row.getByRole("button", { name: "AI Invoice", exact: true }).click();
  await page.getByRole("button", { name: "Generate and save", exact: true }).click();
  const result = page.getByRole("dialog", { name: "Document saved", exact: true });
  await expect(result.getByText("Transaction completed.")).toBeVisible();
  const pdf = (await result.getByRole("link", { name: "View", exact: true }).getAttribute("href"))!;
  const completed = await page.request.get(`/api/statements/transactions?${new URLSearchParams({ companyId: "amg-holding", search, status: "completed" })}`);
  expect((await completed.json()).transactions).toMatchObject([{ status: "completed", completionReason: "generated_document" }]);
  await result.getByRole("button", { name: "Undo completion", exact: true }).click();
  await expect(result.getByText("Transaction returned to Pending. The file is still attached.")).toBeVisible();
  await result.getByRole("button", { name: "Close Document saved", exact: true }).click();
  await expect(row.getByText("Pending", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: /Open invoice PDF/ })).toHaveAttribute("href", pdf);
  const original = await page.request.get(pdf);
  expect(original.ok()).toBe(true);
  expect((await original.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await row.getByRole("button", { name: "AI Invoice", exact: true }).click();
  await expect(result.getByRole("link", { name: "View", exact: true })).toHaveAttribute("href", pdf);
  await expect(result.getByRole("button", { name: "Undo completion", exact: true })).toHaveCount(0);
});

test("Inbox matches complete full coverage, preserve original files on Undo, and keep partial coverage Pending", async ({ page }) => {
  const inbox = "/statements?company=amg-holding&view=pending";
  await page.goto(inbox);
  const link = async (file: string, search: string) => {
    await page.getByRole("button", { name: file, exact: true }).click();
    const review = page.getByRole("dialog", { name: file, exact: true });
    await review.getByRole("checkbox", { name: "I checked the original file and fixed the problems shown here.", exact: true }).check();
    await review.getByRole("button", { name: "Save review", exact: true }).click();
    await review.getByRole("button", { name: "Link a transaction", exact: true }).click();
    const match = page.getByRole("dialog", { name: "Link document to transaction", exact: true });
    await match.getByLabel("Search transactions", { exact: true }).fill(search);
    await match.getByRole("combobox", { name: "Transaction", exact: true }).click();
    await page.getByRole("option", { name: new RegExp(search) }).click();
    await match.getByRole("button", { name: "Link evidence", exact: true }).click();
    await expect(review).toHaveCount(0);
  };
  const getTransactions = async (search: string, status: string) => (await (await page.request.get(`/api/statements/transactions?${new URLSearchParams({ companyId: "amg-holding", search, status })}`)).json()).transactions;
  const full = "Inbox demo full match";
  await link("inbox-full-demo.pdf", full);
  await expect(page.getByText("File linked. Transaction completed.", { exact: true })).toBeVisible();
  const [matched] = await getTransactions(full, "completed");
  expect(matched).toMatchObject({ completionReason: "uploaded_pdf" });
  await page.getByRole("button", { name: "Undo completion", exact: true }).click();
  await expect(page.getByText("Transaction returned to Pending. The file is still attached.")).toBeVisible();
  expect(await getTransactions(full, "pending")).toMatchObject([{ documentIds: matched.documentIds, status: "pending" }]);
  const pdf = await page.request.get(`/api/statements/documents/${matched.documentIds[0]}/file?inline=1`);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");

  const partial = "Inbox demo split payment";
  await link("inbox-partial-demo.pdf", partial);
  await expect(page.getByText("File linked.", { exact: true })).toBeVisible();
  expect(await getTransactions(partial, "pending")).toMatchObject([{ status: "pending", documentState: "partial" }]);
  await link("inbox-balance-demo.pdf", partial);
  await expect(page.getByText("File linked. Transaction completed.", { exact: true })).toBeVisible();
  const [split] = await getTransactions(partial, "completed");
  const links = await page.request.get(`/api/statements/transactions/${split._id}/links`);
  expect((await links.json()).map((row: { amountMinor: string }) => row.amountMinor).sort()).toEqual(["3500", "6500"]);
  expect(split.documentIds).toHaveLength(2);
  await page.goto(`/statements?${new URLSearchParams({ company: "amg-holding", view: "completed", search: partial })}`);
  const completedRow = page.getByRole("row").filter({ hasText: partial });
  await expect(completedRow.getByText("Completed", { exact: true })).toBeVisible();
  await completedRow.getByRole("button", { name: `Actions for ${partial}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Undo completion", exact: true }).click();
  await expect(completedRow).toHaveCount(0);
  expect(await getTransactions(partial, "pending")).toMatchObject([{ documentIds: split.documentIds, status: "pending" }]);
});

test("a weekly Beirut reminder appears on the Bell when it is due and can be read, edited and paused", async ({ page }) => {
  test.setTimeout(125_000);
  await page.goto("/statements?company=amg-holding");
  const bell = page.getByRole("button", { name: /^Notifications/ });
  await bell.click();
  await page.getByRole("button", { name: "Manage reminders", exact: true }).click();
  const schedules = page.getByRole("region", { name: "Weekly reminders", exact: true });
  await schedules.getByRole("button", { name: "Add weekly reminder", exact: true }).click();

  const dueAt = Math.ceil((Date.now() + 15_000) / 60_000) * 60_000;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: statementReminderTimeZone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(clock.formatToParts(dueAt).map(({ type, value }) => [type, value]));
  const time = `${parts.hour}:${parts.minute}`;
  const message = "Weekly demo · Check Pending transactions";
  const editor = page.getByRole("dialog", { name: "Add weekly reminder", exact: true });
  await editor.getByLabel("Day", { exact: true }).click();
  await page.getByRole("option", { name: parts.weekday, exact: true }).click();
  await editor.getByLabel("Time (Beirut)", { exact: true }).fill(time);
  await editor.getByLabel("Reminder message", { exact: true }).fill(message);
  await editor.getByRole("button", { name: "Save weekly reminder", exact: true }).click();
  const scheduleRow = schedules.getByRole("listitem").filter({ hasText: message });
  await expect(scheduleRow).toContainText(`${parts.weekday} ${time} Beirut`);
  const dueNow = async () => (await (await page.request.get("/api/statements/notifications?due=1")).json()).filter((row: { message: string }) => row.message === message);
  expect(await dueNow()).toHaveLength(0);
  await expect(bell).toHaveAccessibleName("Notifications, 1 unread", { timeout: 108_000 });
  await bell.click();
  const notice = page.getByRole("dialog", { name: "Notifications", exact: true }).getByRole("listitem").filter({ hasText: message });
  await expect(notice.locator("time")).toHaveAttribute("datetime", new Date(dueAt).toISOString());
  await notice.getByRole("button", { name: "Mark as read", exact: true }).click();
  await expect(bell).toHaveAccessibleName("Notifications");
  expect(await dueNow()).toHaveLength(1);
  await page.keyboard.press("Escape");

  await scheduleRow.getByRole("button", { name: "Edit", exact: true }).click();
  const editing = page.getByRole("dialog", { name: "Edit weekly reminder", exact: true });
  await editing.getByLabel("Time (Beirut)", { exact: true }).fill("09:30");
  await editing.getByRole("button", { name: "Save weekly reminder", exact: true }).click();
  await expect(scheduleRow).toContainText("09:30 Beirut");
  await scheduleRow.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(scheduleRow).toContainText("Paused");
  await scheduleRow.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(scheduleRow).not.toContainText("Paused");
});

test("one month ZIP includes every saved file in the company regardless of library filters", async ({ page }, testInfo) => {
  const month = "2026-09", company = "amg-holding";
  await openDemoWorkspace(page, company, "");
  const headers = { Origin: new URL(page.url()).origin };
  const demoRows = [
    { companyId: company, date: `${month}-03`, direction: "in", counterparty: "Cedar Bay Ventures", reference: "Client invoice", amount: "800.00" },
    { companyId: company, date: `${month}-05`, direction: "out", counterparty: "Mosaic Meeting Rooms", reference: "Receipt/September", amount: "75.00" },
    { companyId: company, date: `${month}-09`, direction: "out", counterparty: "Mosaic Meeting Rooms", reference: "Receipt/September", amount: "94.00" },
    { companyId: company, date: "2026-08-09", direction: "out", counterparty: "Mosaic Meeting Rooms", reference: "August only", amount: "94.00" },
    { companyId: "artec", date: `${month}-10`, direction: "out", counterparty: "Caliper Workshop", reference: "Artec only", amount: "90.00" },
  ];
  const created = await page.request.post("/api/statements/transactions", { headers, data: {
    requestId: "demo-month-archive", rows: demoRows.map((row, i) => ({ ...row, description: `Month archive demo ${i + 1}`, source: "Demo entry", currency: "EUR" })),
  } });
  expect(created.ok()).toBe(true);
  const [incoming, ...uploads] = await created.json() as string[];
  const invoice = await page.request.post("/api/statements/created-invoices/one-click", { headers, data: {
    ids: [incoming], requestId: "f4e215e0-8b52-4c87-9a9a-ad1514db06f2",
    generationOptions: { taxTreatment: "vat", taxRate: "21", taxNote: "", datePolicy: "generation" },
  } });
  expect(invoice.ok()).toBe(true);
  const generated = await invoice.json();
  expect(generated.state).toBe("ready");
  expect(generated.draft.date.slice(0, 7)).not.toBe(month);
  const receipt = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const documents: string[] = [];
  for (const id of uploads) {
    const attached = await page.request.post(`/api/statements/transactions/${id}/attachments`, {
      headers, multipart: { revision: "1", file: { name: "month-demo-receipt.png", mimeType: "image/png", buffer: receipt } },
    });
    expect(attached.ok()).toBe(true);
    documents.push((await attached.json()).id);
  }
  const query = new URLSearchParams({ company, view: "documents", documentMonth: month, documentDirection: "in", librarySource: "generated", downloaded: "no", librarySearch: "deliberately no matches" });
  await page.goto(`/statements?${query}`);
  await expect(page.getByText("No documents match these filters.")).toBeVisible();
  const downloadMonth = page.getByRole("button", { name: "Download month ZIP", exact: true });
  await expect(downloadMonth).toBeEnabled();

  let downloads = 0;
  page.on("download", () => { downloads++; });
  const failingFile = `**/api/statements/documents/${documents[1]}/file?inline=1`;
  await page.route(failingFile, route => route.fulfill({ status: 503 }));
  await downloadMonth.click();
  await expect(page.getByRole("alert")).toContainText("Could not download Receipt/September");
  expect(downloads).toBe(0);
  await page.unroute(failingFile);
  const uploaded = async () => (await (await page.request.get("/api/statements/library?source=uploaded")).json()).items as Array<{ id: string; downloadedAt?: string }>;
  expect((await uploaded()).filter(row => documents.includes(row.id) && row.downloadedAt)).toHaveLength(0);

  const [archive] = await Promise.all([page.waitForEvent("download"), downloadMonth.click()]);
  expect(archive.suggestedFilename()).toBe(`AMG Holding ${month}.zip`);
  const archivePath = testInfo.outputPath(archive.suggestedFilename());
  await archive.saveAs(archivePath);
  const files = unzipSync(await readFile(archivePath));
  const folder = `AMG Holding/${month}`;
  expect(Object.keys(files).sort()).toEqual([
    `${folder}/Incoming/Client invoice.pdf`, `${folder}/Outgoing/Receipt_September-2.png`, `${folder}/Outgoing/Receipt_September.png`,
  ]);
  for (const [path, bytes] of Object.entries(files)) {
    if (path.endsWith(".png")) expect(Buffer.from(bytes)).toEqual(receipt);
    else expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
  }
  await expect(page.getByRole("button", { name: "Download month ZIP", exact: true })).toBeEnabled();
  expect(downloads).toBe(1);
  expect((await uploaded()).filter(row => documents.includes(row.id) && row.downloadedAt).map(row => row.id).sort()).toEqual(documents.slice(0, 2).sort());

  await page.goto(`/statements?view=documents&company=${company}&documentMonth=${month}`);
  const [outgoing] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download outgoing", exact: true }).click()]);
  expect(outgoing.suggestedFilename()).toBe(`AMG Holding ${month} Outgoing.zip`);
  expect(Object.keys(unzipSync(await readFile((await outgoing.path())!))).sort()).toEqual(Object.keys(files).filter(path => path.includes("/Outgoing/")).sort());
});

async function openDemoWorkspace(page: Page, workspace: string, search: string) {
  const query = new URLSearchParams({ status: "all", search });
  if (workspace === "wise-lmd") {
    query.set("company", "all");
    query.set("companyFilter", "lovemedo");
    query.set("financialAccountId", workspace);
  } else {
    query.set("company", workspace);
  }
  await page.goto(`/statements?${query}`);
  await expect(page.getByText("Demo data", { exact: true })).toBeVisible();
}

for (const demo of statementDemoAccounts) {
  test(`${demo.workspace} generates both invoice PDFs from its own demo entries`, async ({ page }) => {
    const examples = [
      { description: demo.sale, counterparty: demo.customer, documentType: "sales_invoice", amount: demo.revenue },
      { description: demo.expense, counterparty: demo.supplier, documentType: "internal_support", amount: demo.charge },
    ];
    for (const example of examples) {
      await openDemoWorkspace(page, demo.workspace, example.description);
      const row = page.locator(".statement-transactions-table tbody tr").filter({ hasText: example.description });
      await expect(row).toContainText(example.counterparty);
      await row.getByRole("button", { name: "AI Invoice", exact: true }).click();
      if (example.documentType === "sales_invoice") {
        await page.getByLabel("Tax treatment", { exact: true }).click();
        await page.getByRole("option", { name: "Charge VAT", exact: true }).click();
        await page.getByLabel("VAT percentage").fill("21");
        await page.getByLabel("Invoice date", { exact: true }).click();
        await page.getByRole("option", { name: "Transaction date", exact: true }).click();
      }
      await page.getByRole("button", { name: "Generate and save", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Document saved" });
      await expect(dialog).toBeVisible({ timeout: 25000 });
      const file = (await dialog.getByRole("link", { name: "View", exact: true }).getAttribute("href"))!;
      const response = await page.request.get(file.replace(/\/file$/, ""));
      expect(response.ok()).toBe(true);
      const saved = await response.json();
      expect(saved).toMatchObject({ state: "ready", draft: { documentType: example.documentType } });
      expect(saved.sources[0].counterparty).toBe(example.counterparty);
      expect(Number(saved.draft.lines[0].amount)).toBe(Number(example.amount));
      if (example.documentType === "sales_invoice") {
        expect(saved.draft.generationOptions).toMatchObject({ taxRate: "21", datePolicy: "transaction" });
        expect(saved.draft.date).toBe("2026-11-28");
      }
      const library = await page.request.get("/api/statements/library?source=generated");
      expect(library.ok()).toBe(true);
      const item = (await library.json()).items.find((entry: { id: string }) => entry.id === saved.id);
      const context = statementContext(demo.workspace);
      expect(item).toMatchObject({ companyId: context.companyId, documentType: example.documentType, file: true });
      expect(item.financialAccountId).toBe(context.financialAccountId);
      const pdf = await page.request.get(file);
      expect(pdf.ok()).toBe(true);
      expect(pdf.headers()["content-type"]).toMatch(/^application\/pdf/);
      const bytes = await pdf.body();
      expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
      expect(bytes.subarray(-32).toString().trimEnd()).toMatch(/%%EOF$/);
    }
  });
}

test("demo CSV preview and duplicate import preserve one saved transaction", async ({ page }) => {
  await openDemoWorkspace(page, "amg-holding", "");
  for (const suffix of ["original", "duplicate"]) {
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const modal = page.getByRole("dialog");
    await modal.locator('input[type="file"]').setInputFiles({
      name: `demo-amg-${suffix}.csv`, mimeType: "text/csv",
      buffer: Buffer.from(`Date,Description,Amount,Currency,Direction,Account,Transaction ID\n2026-11-29,Demo office supplies,48.20,EUR,out,Demo operating,DEMO-BANK-1\n${suffix === "duplicate" ? "\n" : ""}`),
    });
    await modal.getByRole("button", { name: "Check and preview", exact: true }).click();
    await modal.getByRole("button", { name: "Add these transactions", exact: true }).click();
    await expect(modal).toContainText("Transactions are being added");
    await page.getByRole("button", { name: "Close Upload statement or document" }).click();
  }
  await openDemoWorkspace(page, "amg-holding", "Demo office supplies");
  await expect(page.locator(".statement-transactions-table tbody tr").filter({ hasText: "Demo office supplies" })).toHaveCount(1);
});

test("demo row attachment and Done stay linked to their originating transaction", async ({ page }) => {
  const demo = statementDemoAccounts[0];
  await openDemoWorkspace(page, demo.workspace, demo.otherExpense);
  const row = page.locator(".statement-transactions-table tbody tr").filter({ hasText: demo.otherExpense });
  const chooser = page.waitForEvent("filechooser");
  await row.getByRole("button", { name: "Attach file", exact: true }).click();
  const receipt = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  await (await chooser).setFiles({ name: "demo-meeting-room-receipt.png", mimeType: "image/png", buffer: receipt });
  await expect(page.getByText("File attached. Transaction completed.", { exact: true })).toBeVisible();
  const completedQuery = new URLSearchParams({ company: demo.workspace, view: "completed", search: demo.otherExpense });
  await page.goto(`/statements?${completedQuery}`);
  await expect(row.getByText("Completed", { exact: true })).toBeVisible();
  const file = (await row.getByRole("link", { name: "Open attached file" }).getAttribute("href"))!;
  const original = await page.request.get(file);
  expect(original.ok()).toBe(true);
  expect(await original.body()).toEqual(receipt);

  await openDemoWorkspace(page, demo.workspace, `Second instalment from ${demo.customer}`);
  await page.getByRole("button", { name: "Matched", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Mark Done", exact: true }).click();
  await expect(page.getByText("Marked done.", { exact: true })).toBeVisible();
  await expect(page.getByText("No transactions match this view.")).toBeVisible();
});

test("AI Invoice remembers edited details, respects Use once and replaces the supplier reference", async ({ page }) => {
  const companyId = "amg-holding", supplier = "Meridian Design Studio (Demo)";
  const firstAddress = "10 Original Sample Lane", profileAddress = "20 Saved Sample Lane", latestAddress = "30 Updated Address Book Lane";
  const savedDescription = "Saved retainer description";
  await openDemoWorkspace(page, companyId, "");
  const headers = { Origin: new URL(page.url()).origin };
  const contactDetails = { companyId, name: supplier, addressLine1: firstAddress, notes: "", description: "Address Book description" };
  const contact = await page.request.post("/api/statements/address-book", { headers, data: contactDetails });
  expect(contact.ok()).toBe(true);
  const contactId = await contact.json();
  const created = await page.request.post("/api/statements/transactions", { headers, data: {
    requestId: "demo-invoice-details-e2e", rows: ["50.00", "100.00", "1000.00", "250.00", "300.00", "450.00"].map((amount, index) => ({
      companyId, counterparty: supplier, description: `Invoice details demo ${index + 1}`, date: "2026-11-29", amount,
      currency: "EUR", direction: index === 5 ? "in" : "out", source: "Demo entry",
    })),
  } });
  expect(created.ok()).toBe(true);
  const open = async (index: number) => {
    await openDemoWorkspace(page, companyId, `Invoice details demo ${index}`);
    await page.getByRole("button", { name: "AI Invoice", exact: true }).click();
    return page.getByRole("dialog", { name: "Create expense record" });
  };
  const generate = async () => {
    await page.getByRole("button", { name: "Generate and save", exact: true }).click();
    const saved = page.getByRole("dialog", { name: "Document saved" });
    const link = (await saved.getByRole("link", { name: "View", exact: true }).getAttribute("href"))!;
    const response = await page.request.get(link.replace(/\/file$/, ""));
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const reference = (name: string) => ({
    name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64"),
  });
  const address = () => page.getByRole("group", { name: "Counterparty" }).getByLabel("Verified address");
  const description = () => page.getByLabel("Description", { exact: true });

  const first = await open(1);
  await expect(address()).toHaveValue(firstAddress);
  await expect(description()).toHaveValue("Address Book description");
  await first.getByLabel("Reference PDF or image").setInputFiles(reference("initial-reference.png"));
  await first.getByRole("button", { name: "Attach reference", exact: true }).click();
  await expect(first.getByRole("link", { name: "initial-reference.png" })).toBeVisible();
  await address().fill(profileAddress);
  await description().fill(savedDescription);
  await first.getByLabel("Changes to invoice details", { exact: true }).click();
  await page.getByRole("option", { name: "Save for next time", exact: true }).click();
  const firstInvoice = await generate();
  expect(firstInvoice.draft.customerAddress).toBe(profileAddress);
  expect(firstInvoice.draft.lines[0].description).toBe(savedDescription);

  const updated = await page.request.patch(`/api/statements/address-book/${contactId}`, {
    headers, data: { ...contactDetails, addressLine1: latestAddress },
  });
  expect(updated.ok()).toBe(true);
  const second = await open(2);
  await expect(address()).toHaveValue(latestAddress);
  await expect(description()).toHaveValue(savedDescription);
  await second.getByRole("button", { name: "Replace initial-reference.png" }).click();
  await second.getByLabel("Reference PDF or image").setInputFiles(reference("updated-reference.png"));
  await second.getByRole("button", { name: "Save replacement" }).click();
  await expect(second.getByRole("link", { name: "initial-reference.png" })).toHaveCount(0);
  const currentReference = second.getByRole("link", { name: "updated-reference.png" });
  expect((await page.request.get((await currentReference.getAttribute("href"))!)).ok()).toBe(true);
  await address().fill("One-time address");
  await description().fill("One-time description");
  await expect(second.getByLabel("Changes to invoice details", { exact: true })).toHaveText("Use once");
  const secondInvoice = await generate();
  expect(secondInvoice.draft.customerAddress).toBe("One-time address");
  expect(secondInvoice.draft.lines[0].description).toBe("One-time description");
  expect(secondInvoice.layout.design).toEqual(firstInvoice.layout.design);

  const third = await open(3);
  await expect(address()).toHaveValue(latestAddress);
  await expect(description()).toHaveValue(savedDescription);
  await expect(third.getByRole("link", { name: "updated-reference.png" })).toBeVisible();
  await description().fill("New saved description");
  await third.getByLabel("Changes to invoice details", { exact: true }).click();
  await page.getByRole("option", { name: "Save for next time", exact: true }).click();
  await generate();
  await open(4);
  await expect(address()).toHaveValue(latestAddress);
  await expect(description()).toHaveValue("New saved description");
  await page.getByRole("button", { name: "Close Create expense record", exact: true }).click();

  await page.getByRole("button", { name: "Select transactions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Select this page (1)", exact: true }).click();
  await page.getByRole("button", { name: "AI Invoice for selected transactions", exact: true }).click();
  const batch = page.getByRole("dialog", { name: "Generate selected documents" });
  await expect(batch.getByRole("status")).toHaveText("1 saved · 0 failed · 0 skipped · 0 remaining");
  const pdf = (await batch.getByRole("link", { name: "View", exact: true }).getAttribute("href"))!;
  const quickInvoice = await (await page.request.get(pdf.replace(/\/file$/, ""))).json();
  expect(quickInvoice.draft.customerAddress).toBe(latestAddress);
  expect(quickInvoice.draft.lines[0]).toMatchObject({ description: "New saved description", amount: "250.00" });
  expect(quickInvoice.layout.design).toEqual(firstInvoice.layout.design);
  await expect(batch.getByRole("button", { name: "Undo completion", exact: true })).toBeVisible();

  await openDemoWorkspace(page, companyId, "Invoice details demo");
  for (const index of [5, 6]) await page.getByRole("checkbox", { name: `Select Invoice details demo ${index}`, exact: true }).check();
  await page.getByRole("button", { name: "AI Invoice for selected transactions", exact: true }).click();
  await expect(batch.getByRole("status")).toHaveText("1 saved · 0 failed · 0 skipped · 1 remaining");
  await batch.getByLabel("Tax treatment", { exact: true }).click();
  await page.getByRole("option", { name: "Charge VAT", exact: true }).click();
  await batch.getByLabel("VAT percentage").fill("21");
  await batch.getByLabel("Invoice date", { exact: true }).click();
  await page.getByRole("option", { name: "Transaction date", exact: true }).click();
  await batch.getByRole("button", { name: "Generate sales invoices", exact: true }).click();
  await expect(batch.getByRole("status")).toHaveText("2 saved · 0 failed · 0 skipped · 0 remaining");
  await expect(batch.getByRole("button", { name: "Undo completion", exact: true })).toHaveCount(2);
});

test("Owner All Addresses edits both sections and downloads separate filtered CSV files", async ({ page }) => {
  await page.goto("/statements?company=amg-holding");
  await page.getByRole("navigation", { name: "Statement pages" }).getByRole("button", { name: "All Addresses", exact: true }).click();
  const companies = page.getByRole("region", { name: "Our Companies", exact: true });
  const contacts = page.getByRole("region", { name: "Counterparties", exact: true });
  const search = page.getByRole("textbox", { name: "Search all addresses", exact: true });
  await search.fill("AMG Holding");
  const company = companies.getByRole("row").filter({ has: page.getByRole("cell", { name: "AMG Holding", exact: true }) });
  await company.getByRole("button", { name: "Edit address", exact: true }).click();
  const companyEditor = page.getByRole("dialog", { name: "Edit sender address · AMG Holding", exact: true });
  await companyEditor.getByLabel("Short name", { exact: true }).fill("=AMG");
  const address = "15 Sample Market Lane\nNew Demo City";
  await companyEditor.getByRole("textbox", { name: "Sender address", exact: true }).fill(address);
  await companyEditor.getByRole("button", { name: "Save sender address", exact: true }).click();
  await expect(company).toContainText("New Demo City");
  const [businessExport] = await Promise.all([page.waitForEvent("download"), companies.getByRole("button", { name: "Export companies CSV", exact: true }).click()]);
  expect(businessExport.suggestedFilename()).toBe("address-overview-companies.csv");
  const companiesCsv = await readFile((await businessExport.path())!, "utf8");
  expect(companiesCsv).toContain('"Name","Legal invoice name","Short name","Address"');
  expect(companiesCsv).toContain(`"'=AMG","${address}"`);
  expect(companiesCsv).not.toContain("Artec");
  const txn = (await (await page.request.get("/api/statements/transactions?companyId=amg-holding&search=AI%20completion%20demo")).json()).transactions[0];
  const setup = await page.request.post("/api/statements/created-invoices/setup", { headers: { Origin: new URL(page.url()).origin }, data: { ids: [txn._id] } });
  expect((await setup.json()).legalIssuer.address).toBe(address);

  await search.fill("Mosaic Meeting Rooms");
  const counterparty = contacts.getByRole("row").filter({ has: page.getByRole("cell", { name: "Mosaic Meeting Rooms", exact: true }) });
  const missing = page.getByRole("checkbox", { name: "Missing address only", exact: true });
  await missing.check();
  await expect(counterparty).toContainText("Board meeting room rental");
  await counterparty.getByRole("button", { name: "Add address", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Add contact", exact: true });
  await editor.getByLabel("Address line 1", { exact: true }).fill("3 Counterparty Example Lane");
  await editor.getByLabel("City", { exact: true }).fill("Demo City");
  await editor.getByRole("button", { name: "Save contact", exact: true }).click();
  await expect(counterparty).toHaveCount(0);
  await missing.uncheck();
  await expect(counterparty).toContainText("3 Counterparty Example Lane");
  await contacts.getByRole("button", { name: "Last transaction", exact: true }).click();
  await expect(page).toHaveURL(/overviewCounterpartiesSort=date/);
  const [contactsExport] = await Promise.all([page.waitForEvent("download"), contacts.getByRole("button", { name: "Export counterparties CSV", exact: true }).click()]);
  expect(contactsExport.suggestedFilename()).toBe("address-overview-counterparties.csv");
  const contactsCsv = await readFile((await contactsExport.path())!, "utf8");
  expect(contactsCsv).toContain('"Name","Company / account","Address","Last description","Last transaction date"');
  expect(contactsCsv).toContain('"Mosaic Meeting Rooms","AMG Holding","3 Counterparty Example Lane\nDemo City","Board meeting room rental","2026-11-25"');
  expect(contactsCsv).not.toContain("Northline Advisory");
  const saved = await (await page.request.get("/api/statements/address-book")).json();
  expect(saved.find((row: { name: string }) => row.name === "Mosaic Meeting Rooms")).toMatchObject({ companyId: "amg-holding", addressLine1: "3 Counterparty Example Lane" });
});

test("Partner Review opens without a session and limits transactions, attachments and downloads to shared companies", async ({ page, browser }, testInfo) => {
  test.setTimeout(75_000);
  await page.goto("/statements?company=amg-holding&view=partner-links");
  await page.getByRole("button", { name: "Create link", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Create partner review link", exact: true });
  const label = "Demo bookkeeping partner";
  await editor.getByLabel("Link name").fill(label);
  await expect(editor.getByRole("button", { name: "Create link", exact: true })).toBeDisabled();
  await editor.getByRole("checkbox", { name: "AMG Holding", exact: true }).check();
  await editor.getByRole("checkbox", { name: "Inch Engineering", exact: true }).check();
  await editor.getByRole("button", { name: "Create link", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share partner link", exact: true });
  const link = new URL(await share.getByLabel("Partner review URL").inputValue());
  expect(link.pathname).toBe("/statements/partner");
  expect(link.search).toBe("");
  expect(link.hash).toMatch(/^#[a-f0-9]{64}$/);
  await share.getByRole("button", { name: "Done", exact: true }).click();
  const headers = { Origin: link.origin };
  const create = await page.request.post("/api/statements/transactions", { headers, data: {
    requestId: "partner-review-demo", rows: [
      { companyId: "amg-holding", description: "Partner receipt demo", direction: "out" },
      { companyId: "amg-holding", description: "Partner generated demo", direction: "in", counterparty: "Cedar Bay Ventures" },
      { companyId: "artec", description: "Unshared receipt demo", direction: "out" },
      { companyId: "inch-engineering", description: "Second company demo", direction: "out" },
    ].map((row, index) => ({ ...row, date: `2026-09-0${index + 1}`, source: "Partner test", counterparty: row.counterparty ?? "Synthetic Harbor Studio", amount: "100", currency: "EUR" })),
  }});
  expect(create.ok()).toBe(true);
  const [receiptId, generatedId, unsharedId] = await create.json() as string[];
  const generated = await page.request.post("/api/statements/created-invoices/one-click", { headers, data: {
    ids: [generatedId], requestId: "f4e215e0-8b52-4c87-9a9a-ad1514db06f3",
    generationOptions: { taxTreatment: "vat", taxRate: "21", taxNote: "", datePolicy: "generation" },
  }});
  expect(generated.ok()).toBe(true);
  expect((await generated.json()).state).toBe("ready");
  const sample = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const file = { name: "partner-receipt.png", mimeType: "image/png", buffer: sample };
  const unshared = await page.request.post(`/api/statements/transactions/${unsharedId}/attachments`, { headers, multipart: { revision: "1", file } });
  expect(unshared.ok()).toBe(true);
  const unsharedFile = (await unshared.json()).id;

  const context = await browser.newContext({ acceptDownloads: true });
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === link.origin ? route.continue() : route.abort());
    const guest = await context.newPage();
    expect(await context.cookies()).toEqual([]);
    await guest.goto(link.href);
    await expect(guest.getByRole("heading", { name: "Partner Review", exact: true })).toBeVisible();
    await expect(guest.getByRole("button", { name: "AI Invoice", exact: true })).toHaveCount(0);
    await guest.getByRole("combobox", { name: "Company", exact: true }).click();
    await expect(guest.getByRole("option", { name: "Artec", exact: true })).toHaveCount(0);
    await guest.getByRole("option", { name: "Inch Engineering", exact: true }).click();
    await expect(guest.getByText("Second company demo", { exact: true })).toBeVisible();
    await guest.getByRole("combobox", { name: "Company", exact: true }).click();
    await guest.getByRole("option", { name: "AMG Holding", exact: true }).click();
    const search = guest.getByRole("searchbox", { name: "Search transactions", exact: true });
    await search.fill("Partner receipt demo");
    await guest.getByRole("button", { name: "Search", exact: true }).click();
    const row = guest.getByRole("row").filter({ hasText: "Partner receipt demo" });
    await row.getByRole("button", { name: "Attach file", exact: true }).click();
    const attach = guest.getByRole("dialog", { name: "Attach file", exact: true });
    await attach.getByLabel("Invoice file", { exact: true }).setInputFiles(file);
    await attach.getByRole("checkbox", { name: "This file covers the full transaction amount", exact: true }).check();
    await attach.getByRole("button", { name: "Attach file", exact: true }).click();
    await expect(guest.getByText("File attached. Transaction completed.", { exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
    await guest.getByRole("button", { name: "Invoices", exact: true }).click();
    await row.getByRole("button", { name: "Download invoices", exact: true }).click();
    const dialog = guest.getByRole("dialog", { name: "Download invoices", exact: true });
    const [receipt] = await Promise.all([guest.waitForEvent("download"), dialog.getByRole("button", { name: "Download partner-receipt.png", exact: true }).click()]);
    expect(receipt.suggestedFilename()).toBe("partner-receipt.png");
    await receipt.saveAs(testInfo.outputPath(receipt.suggestedFilename()));
    expect(await readFile(testInfo.outputPath(receipt.suggestedFilename()))).toEqual(sample);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await search.fill("Partner generated demo");
    await guest.getByRole("button", { name: "Search", exact: true }).click();
    const generatedRow = guest.getByRole("row").filter({ hasText: "Partner generated demo" });
    await expect(generatedRow).toBeVisible();
    await generatedRow.getByRole("button", { name: "Download invoices", exact: true }).click();
    const [pdf] = await Promise.all([guest.waitForEvent("download"), dialog.getByRole("button", { name: /^Download Invoice .*\.pdf$/ }).click()]);
    expect((await readFile((await pdf.path())!)).subarray(0, 5).toString()).toBe("%PDF-");

    const endpoint = `${link.origin}/api/statements/partner`;
    const bearer = { ...headers, Authorization: `Bearer ${link.hash.slice(1)}` };
    expect((await guest.request.get(`${endpoint}/transactions?companyId=artec`, { headers: bearer })).status()).toBe(403);
    expect((await guest.request.get(`${endpoint}/transactions/${unsharedId}/files/document/${unsharedFile}`, { headers: bearer })).status()).toBe(404);
    expect((await guest.request.get(`${endpoint}/transactions/${receiptId}/files/document/${unsharedFile}`, { headers: bearer })).status()).toBe(404);
    expect((await guest.request.post(`${endpoint}/transactions/${unsharedId}/attachments`, { headers: bearer, multipart: { revision: "2", file } })).status()).toBe(404);
    expect((await guest.request.post(`${endpoint}/transactions/${unsharedId}/attachments`, { headers: { ...bearer, Origin: "https://example.test" }, multipart: { revision: "2", file } })).status()).toBe(403);
    expect((await guest.request.get(endpoint)).status()).toBe(401);
    const ownerRows = await page.request.get("/api/statements/transactions?companyId=amg-holding&status=completed&search=Partner%20receipt%20demo");
    expect((await ownerRows.json()).transactions).toMatchObject([{ _id: receiptId, status: "completed", completedBy: expect.stringContaining(label) }]);
    await page.getByRole("row").filter({ hasText: label }).getByRole("button", { name: "Revoke link", exact: true }).click();
    await page.getByRole("dialog", { name: "Revoke partner link", exact: true }).getByRole("button", { name: "Revoke link", exact: true }).click();
    await expect(page.getByRole("row").filter({ hasText: label })).toContainText("Revoked");
    await guest.reload();
    await expect(guest.getByRole("alert")).toContainText("invalid, expired, or revoked");
    await expect(guest.getByRole("combobox", { name: "Company", exact: true })).toHaveCount(0);
  } finally { await context.close(); }
});
