import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isStatementOwner, requirePermission, statementMember } from "./statementAccess";
import { statementCompany } from "./statementSchema";
import {
  preparedAttachmentResult, prepareStatementAttachment, savedAttachmentResult, saveStatementAttachment,
  transactionAttachmentArgs, transactionAttachmentInput,
} from "./statements";
import { statementCompanies, statementQueueStatus } from "../shared/statements";
import { statementPartnerLinkDays, statementPartnerTokenPattern } from "../shared/statementPartnerReview";

const ownerArgs = { serviceToken: v.string(), actor: v.string() };
const guestArgs = { serviceToken: v.string(), tokenHash: v.string() };
const transactionId = v.id("statementTransactions");
const linkFields = {
  id: v.id("statementPartnerLinks"), label: v.string(), companyIds: v.array(statementCompany),
  createdAt: v.number(), expiresAt: v.number(), revokedAt: v.optional(v.number()),
};
const fileKind = v.union(v.literal("document"), v.literal("invoice"));
const fileFields = { id: v.string(), kind: fileKind, name: v.string() };
const partnerRow = v.object({
  id: transactionId, date: v.string(), counterparty: v.string(), description: v.string(), reference: v.string(),
  amountMinor: v.string(), currency: v.string(), direction: v.union(v.literal("in"), v.literal("out")),
  status: v.string(), revision: v.number(), canAttach: v.boolean(), hasFiles: v.boolean(),
});
const unavailable = "This partner review link is invalid, expired, or revoked.";
type Context = QueryCtx | MutationCtx;
type Link = Doc<"statementPartnerLinks">;

function publicLink(row: Link) {
  return { id: row._id, label: row.label, companyIds: row.companyIds, createdAt: row.createdAt, expiresAt: row.expiresAt, revokedAt: row.revokedAt };
}

async function owner(ctx: Context, args: { serviceToken: string; actor: string }) {
  const access = await statementMember(ctx, args, "settings");
  if (!isStatementOwner(access)) throw new ConvexError("Owner access is required for Partner Review Links");
  return access;
}

function authorizeService(serviceToken: string) {
  if (!process.env.CONVEX_SERVICE_TOKEN || serviceToken !== process.env.CONVEX_SERVICE_TOKEN) throw new ConvexError("Unauthorized");
}

async function partner(ctx: Context, args: { serviceToken: string; tokenHash: string }) {
  authorizeService(args.serviceToken);
  const link = await ctx.db.query("statementPartnerLinks").withIndex("by_tokenHash", q => q.eq("tokenHash", args.tokenHash)).unique();
  if (!link || link.revokedAt !== undefined || link.expiresAt <= Date.now()) throw new ConvexError(unavailable);
  const issuer = await ctx.db.query("statementMembers").withIndex("by_actor", q => q.eq("actor", link.owner)).unique();
  if (!issuer || !isStatementOwner(issuer) || !issuer.permissions?.includes("view")
    || !issuer.permissions.includes("documents") || !issuer.permissions.includes("download")) throw new ConvexError(unavailable);
  return { ...link, canComplete: issuer.permissions.includes("complete") };
}

function visible(row: Doc<"statementTransactions"> | null, companyId: string): row is Doc<"statementTransactions"> {
  return Boolean(row && row.companyId === companyId && !row.deletedAt && !row.hiddenAt);
}

async function transaction(ctx: Context, link: Link, id: Id<"statementTransactions">) {
  const row = await ctx.db.get(id);
  if (!row?.companyId || !link.companyIds.includes(row.companyId) || !visible(row, row.companyId)) throw new ConvexError("Transaction not found");
  return row;
}

async function recordLinkChange(ctx: MutationCtx, actor: string, id: string, action: string) {
  await ctx.db.insert("statementAudit", { actor, entityType: "partner_review_link", entityId: id, action, details: "", createdAt: new Date().toISOString() });
}

export const links = query({
  args: { ...ownerArgs, cursor: v.optional(v.string()) },
  returns: v.object({ items: v.array(v.object(linkFields)), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const access = await owner(ctx, args);
    const page = await ctx.db.query("statementPartnerLinks").withIndex("by_owner", q => q.eq("owner", access.actor)).order("desc")
      .paginate({ cursor: args.cursor ?? null, numItems: 25 });
    return { items: page.page.map(publicLink), cursor: page.continueCursor, done: page.isDone };
  },
});

export const createLink = mutation({
  args: { ...ownerArgs, tokenHash: v.string(), label: v.string(), companyIds: v.array(statementCompany) },
  returns: v.object(linkFields),
  handler: async (ctx, args) => {
    const access = await owner(ctx, args);
    requirePermission(access, "documents");
    requirePermission(access, "download");
    const label = args.label.trim();
    const companyIds = [...new Set(args.companyIds)];
    if (!label || label.length > 80 || !companyIds.length || args.companyIds.length > statementCompanies.length || !statementPartnerTokenPattern.test(args.tokenHash)) {
      throw new ConvexError("Enter a name and select at least one company");
    }
    const createdAt = Date.now(), expiresAt = createdAt + statementPartnerLinkDays * 86_400_000;
    const id = await ctx.db.insert("statementPartnerLinks", { label, companyIds, owner: access.actor, tokenHash: args.tokenHash, createdAt, expiresAt });
    await recordLinkChange(ctx, access.actor, id, "created");
    return { id, label, companyIds, createdAt, expiresAt };
  },
});

export const revokeLink = mutation({
  args: { ...ownerArgs, id: v.id("statementPartnerLinks") }, returns: v.null(),
  handler: async (ctx, args) => {
    const access = await owner(ctx, args);
    const link = await ctx.db.get(args.id);
    if (!link || link.owner !== access.actor) throw new ConvexError("Partner review link not found");
    if (link.revokedAt === undefined) {
      await ctx.db.patch(link._id, { revokedAt: Date.now() });
      await recordLinkChange(ctx, access.actor, link._id, "revoked");
    }
    return null;
  },
});

export const open = query({
  args: guestArgs,
  returns: v.object({ companies: v.array(v.object({ id: statementCompany, name: v.string() })), expiresAt: v.number() }),
  handler: async (ctx, args) => {
    const link = await partner(ctx, args);
    return { companies: statementCompanies.filter(company => link.companyIds.includes(company.id)), expiresAt: link.expiresAt };
  },
});

function canAttach(row: Doc<"statementTransactions">) {
  return row.status !== "completed" && !row.doneAt && !row.forgottenAt && row.documentIds.length < 20
    && (row.companyId !== "lovemedo" || Boolean(row.financialAccountId));
}

export const scan = query({
  args: { ...guestArgs, companyId: statementCompany, cursor: v.optional(v.string()), search: v.string(), direction: v.optional(v.union(v.literal("in"), v.literal("out"))), pending: v.boolean(), invoices: v.boolean() },
  returns: v.object({ rows: v.array(partnerRow), cursor: v.string(), done: v.boolean() }),
  handler: async (ctx, args) => {
    const link = await partner(ctx, args);
    if (!link.companyIds.includes(args.companyId)) throw new ConvexError("Company access is required");
    const page = await ctx.db.query("statementTransactions").withIndex("by_companyId_and_date", q => q.eq("companyId", args.companyId)).order("desc")
      .paginate({ cursor: args.cursor ?? null, numItems: 150, maximumRowsRead: 150 });
    const rows = [];
    const search = args.search.toLowerCase();
    for (const row of page.page) {
      if (!visible(row, args.companyId) || (args.direction && row.direction !== args.direction)) continue;
      const status = statementQueueStatus(row);
      if (args.pending && status !== "pending") continue;
      if (search && ![row.counterparty, row.description, row.date, row.reference].some(value => value?.toLowerCase().includes(search))) continue;
      const hasFiles = Boolean(row.documentIds.length || row.generatedInvoiceId);
      if (args.invoices && (!hasFiles || !(await availableFiles(ctx, row)).length)) continue;
      rows.push({ id: row._id, date: row.date, counterparty: row.counterparty ?? "", description: row.description, reference: row.reference ?? "",
        amountMinor: row.amountMinor, currency: row.currency, direction: row.direction, status, revision: row.revision, canAttach: canAttach(row), hasFiles });
    }
    return { rows, cursor: page.continueCursor, done: page.isDone };
  },
});

async function availableFiles(ctx: QueryCtx, row: Doc<"statementTransactions">, requested?: { kind: "document" | "invoice"; id: string }) {
  const files: { kind: "document" | "invoice"; id: string; name: string; contentType: string; storageId: Id<"_storage"> }[] = [];
  async function sameCompany(ids: Id<"statementTransactions">[]) {
    if (!ids.includes(row._id) || ids.length > 100 || !row.companyId) return false;
    const companyId = row.companyId;
    const rows = await Promise.all(ids.map(id => id === row._id ? row : ctx.db.get(id)));
    return rows.every(record => visible(record, companyId));
  }
  if (row.generatedInvoiceId && (!requested || (requested.kind === "invoice" && requested.id === row.generatedInvoiceId))) {
    const invoice = await ctx.db.get(row.generatedInvoiceId);
    if (invoice?.state === "ready" && invoice.storageId && invoice.companyId === row.companyId) {
      const sources = JSON.parse(invoice.sourceJson) as { transactionId: Id<"statementTransactions"> }[];
      if (await sameCompany(sources.map(source => source.transactionId))) {
        files.push({ kind: "invoice", id: invoice._id, name: `Invoice ${invoice.number}.pdf`, contentType: "application/pdf", storageId: invoice.storageId });
      }
    }
  }
  for (const id of row.documentIds) {
    if (requested && (requested.kind !== "document" || requested.id !== id)) continue;
    const document = await ctx.db.get(id);
    if (!document || document.companyId !== row.companyId || document.generatedInvoiceId || document.quarantined || document.cancelledAt
      || document.status !== "ready" || !["invoice", "receipt", "supporting"].includes(document.documentType)
      || !["application/pdf", "image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"].includes(document.contentType)
      || !await sameCompany(document.transactionIds)) continue;
    files.push({ kind: "document", id: document._id, name: document.fileName, contentType: document.contentType, storageId: document.storageId });
  }
  return files;
}

export const files = query({
  args: { ...guestArgs, transactionId }, returns: v.array(v.object(fileFields)),
  handler: async (ctx, args) => {
    const link = await partner(ctx, args);
    return (await availableFiles(ctx, await transaction(ctx, link, args.transactionId))).map(({ id, kind, name }) => ({ id, kind, name }));
  },
});

export const file = query({
  args: { ...guestArgs, transactionId, kind: fileKind, id: v.string() },
  returns: v.union(v.null(), v.object({ name: v.string(), contentType: v.string(), url: v.string() })),
  handler: async (ctx, args) => {
    const link = await partner(ctx, args);
    const [file] = await availableFiles(ctx, await transaction(ctx, link, args.transactionId), args);
    const url = file && await ctx.storage.getUrl(file.storageId);
    return url ? { name: file.name, contentType: file.contentType, url } : null;
  },
});

function attachmentAccess(link: Link & { canComplete: boolean }, row: Doc<"statementTransactions">) {
  if (!row.companyId || !link.companyIds.includes(row.companyId) || !visible(row, row.companyId)) throw new ConvexError("Transaction not found");
  return { actor: `Partner review · ${link.label} (${link._id})`, canComplete: link.canComplete };
}

export const prepareAttachment = mutation({
  args: { ...guestArgs, ...transactionAttachmentArgs }, returns: preparedAttachmentResult,
  handler: async (ctx, args) => {
    const link = await partner(ctx, args);
    return prepareStatementAttachment(ctx, args, async row => attachmentAccess(link, row));
  },
});

export const attach = mutation({
  args: { ...guestArgs, ...transactionAttachmentInput }, returns: savedAttachmentResult,
  handler: (ctx, args) => {
    authorizeService(args.serviceToken);
    return saveStatementAttachment(ctx, args, async row => attachmentAccess(await partner(ctx, args), row));
  },
});
