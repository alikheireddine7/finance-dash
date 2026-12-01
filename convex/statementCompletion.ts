import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { canReadScope } from "./statementAccess";

export const statementCompletion = v.object({ transactionId: v.id("statementTransactions"), revision: v.number(), canUndo: v.boolean() });

export function statementCompletionFields(actor: string, at: string, reason: string) {
  return { status: "completed" as const, reviewState: "reviewed" as const, completedAt: at, completedBy: actor, completionReason: reason, reopenedAt: undefined };
}

export async function completeLinkedStatement(ctx: MutationCtx, id: Id<"statementTransactions">, member: Doc<"statementMembers">, documentId: Id<"statementDocuments">) {
  if (!member.permissions?.includes("complete")) return;
  const row = await ctx.db.get(id);
  if (!row?.companyId || !canReadScope(member, row) || (row.companyId === "lovemedo" && !row.financialAccountId) ||
      row.deletedAt || row.doneAt || row.forgottenAt || row.status === "completed" || row.reviewReasons.length || BigInt(row.amountMinor) <= 0n) return;

  const links = await ctx.db.query("statementLinks").withIndex("by_transactionId", q => q.eq("transactionId", id)).take(201);
  if (links.length > 200 || !links.some(link => link.documentId === documentId) ||
      links.some(link => link.currency !== row.currency || BigInt(link.amountMinor) <= 0n) ||
      links.reduce((total, link) => total + BigInt(link.amountMinor), 0n) !== BigInt(row.amountMinor)) return;

  let generated = false;
  for (const link of links) {
    const document = await ctx.db.get(link.documentId);
    if (!document || !row.documentIds.includes(link.documentId) || !document.transactionIds.includes(id) ||
        !canReadScope(member, document) || document.status !== "ready" || document.quarantined || document.cancelledAt ||
        document.financialAccountId !== row.financialAccountId || document.companyId !== row.companyId) return;
    if (document.generatedInvoiceId) {
      if ((await ctx.db.get(document.generatedInvoiceId))?.state !== "ready") return;
      generated = true;
    }
  }

  const at = new Date().toISOString(), revision = row.revision + 1;
  const reason = generated ? "generated_document" : "uploaded_pdf";
  await ctx.db.patch(id, { ...statementCompletionFields(member.actor, at, reason), documentState: "available", revision, updatedAt: at });
  await ctx.db.insert("statementAudit", {
    actor: member.actor, entityType: "transaction", entityId: id, action: "complete",
    details: JSON.stringify({ documentId, reason }), createdAt: at,
  });
  return { transactionId: id, revision, canUndo: member.permissions.includes("undo") };
}
