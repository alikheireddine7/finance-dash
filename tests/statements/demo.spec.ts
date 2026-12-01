import { expect, test, type Page } from "@playwright/test";
import { statementDemoAccounts } from "../../scripts/statement-demo-data";
import { statementContext } from "../../shared/statements";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.hostname === "127.0.0.1" || url.protocol === "data:" ? route.continue() : route.abort();
  });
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
        await page.getByRole("button", { name: "Continue to generation" }).click();
      }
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
  await expect(page.getByText("File attached.", { exact: true })).toBeVisible();
  await openDemoWorkspace(page, demo.workspace, demo.otherExpense);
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
