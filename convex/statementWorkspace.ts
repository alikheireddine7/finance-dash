import { v, ConvexError } from "convex/values";
import { query, mutation, internalMutation, type QueryCtx, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { paginationOptsValidator } from "convex/server";
import { statementActor, statementAddressPublic, statementCompany } from "./statementSchema";
import {
  statementMember,
  requireScope,
  canReadScope,
  requirePermission,
  validateAccount,
  canManageStatementAddressOverview,
} from "./statementAccess";
import {
  statementPermissions,
  statementAccounts,
  statementCompanies,
  statementIdentity,
} from "../shared/statements";
import { latestStatementWeeklyReminder, nextStatementWeeklyReminder } from "../shared/statementReminderSchedule";
const auth = { serviceToken: v.string(), actor: v.string() };
const stamp = () => new Date().toISOString();
async function addressOverviewOwner(ctx: QueryCtx | MutationCtx, args: { serviceToken: string; actor: string }) {
  const member = await statementMember(ctx, args, "contacts");
  if (!canManageStatementAddressOverview(member)) throw new ConvexError("Owner access is required for All Addresses");
  return member;
}

const companyAddressFields = { legalName: v.string(), shortName: v.string(), address: v.string() };
export const addressOverview = query({
  args: { ...auth, exporting: v.optional(v.boolean()) },
  returns: v.object({
    companies: v.array(v.object({ id: statementCompany, name: v.string(), ...companyAddressFields, revision: v.number() })),
    contacts: v.array(statementAddressPublic),
  }),
  handler: async (ctx, args) => {
    const member = await addressOverviewOwner(ctx, args);
    if (args.exporting) requirePermission(member, "export");
    const companies = await Promise.all(statementCompanies.map(async company => {
      const policy = (await ctx.db.query("statementPolicies").withIndex("by_company", q => q.eq("companyId", company.id)).take(100))
        .find(row => row.financialAccountId === undefined);
      const settings = JSON.parse(policy?.settingsJson ?? "{}");
      return { ...company, legalName: String(settings.legalName ?? ""), shortName: String(settings.zipShortName ?? ""), address: String(settings.legalAddress ?? ""), revision: policy?.revision ?? 0 };
    }));
    const groups = await Promise.all([...member.companyIds, "all" as const].map(company => ctx.db.query("statementAddresses")
      .withIndex("by_companyId", q => q.eq("companyId", company)).take(500)));
    const contacts = groups.flat().filter(row => !row.financialAccountId || member.accountIds?.includes(row.financialAccountId))
      .map(({ _creationTime, ...contact }) => contact);
    return { companies, contacts };
  },
});

export const addressOverviewCounterparties = query({
  args: { ...auth, companyId: statementCompany, financialAccountId: v.optional(v.string()), after: v.string() },
  returns: v.object({ rows: v.array(v.object({ name: v.string(), description: v.string(), date: v.string(), creationTime: v.number() })), next: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const member = await addressOverviewOwner(ctx, args);
    requireScope(member, args);
    await validateAccount(ctx, args);
    const rows = [];
    let after = args.after;
    for (let count = 0; count < 50; count++) {
      const first = await ctx.db.query("statementTransactions").withIndex("by_scope_and_counterparty_and_date", q => q.eq("companyId", args.companyId)
        .eq("financialAccountId", args.financialAccountId).eq("deletedAt", undefined).gt("counterparty", after)).first();
      if (!first?.counterparty) return { rows, next: null };
      after = first.counterparty;
      const latest = await ctx.db.query("statementTransactions").withIndex("by_scope_and_counterparty_and_date", q => q.eq("companyId", args.companyId)
        .eq("financialAccountId", args.financialAccountId).eq("deletedAt", undefined).eq("counterparty", after)).order("desc").first();
      if (latest) rows.push({ name: after, description: latest.description, date: latest.date, creationTime: latest._creationTime });
    }
    return { rows, next: after };
  },
});

async function persistCompanyPolicy(ctx: MutationCtx, actor: string, companyId: Doc<"statementPolicies">["companyId"], financialAccountId: string | undefined, old: Doc<"statementPolicies"> | undefined, settings: object, revision: number) {
  if ((old?.revision ?? 0) !== revision) throw new ConvexError("Settings changed; reload first");
  const settingsJson = JSON.stringify(settings);
  if (settingsJson.length > 20000) throw new ConvexError("Settings too large");
  const fields = { companyId, financialAccountId, settingsJson, revision: revision + 1, actor, updatedAt: stamp() };
  const id = old ? (await ctx.db.patch(old._id, fields), old._id) : await ctx.db.insert("statementPolicies", fields);
  await ctx.db.insert("statementAudit", {
    actor, entityType: "policy", entityId: id, action: "settings_saved",
    details: JSON.stringify({ before: old?.settingsJson, after: fields.settingsJson }), createdAt: stamp(),
  });
}

export const saveOverviewCompanyAddress = mutation({
  args: { ...auth, companyId: statementCompany, ...companyAddressFields, revision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await addressOverviewOwner(ctx, args);
    const legalName = args.legalName.trim(), legalAddress = args.address.trim(), zipShortName = args.shortName.trim();
    if (legalName.length > 250 || legalAddress.length > 2000 || zipShortName.length > 120) throw new ConvexError("Company address details are too long");
    const old = (await ctx.db.query("statementPolicies").withIndex("by_company", q => q.eq("companyId", args.companyId)).take(100))
      .find(row => row.financialAccountId === undefined);
    const settings = JSON.parse(old?.settingsJson ?? "{}");
    if (settings.salesInvoiceApproved && (!legalName || !legalAddress)) throw new ConvexError("Approved sales invoices require a verified legal name and address");
    await persistCompanyPolicy(ctx, member.actor, args.companyId, undefined, old, { ...settings, legalName, legalAddress, zipShortName }, args.revision);
    return null;
  },
});
export const settings = query({
  args: auth,
  returns: v.string(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "settings");
    const accounts = (await ctx.db.query("statementAccounts").take(500)).filter(
      (a) => canReadScope(member, { ...a, financialAccountId: a.key }),
    );
    const policies = (
      await Promise.all(
        member.companyIds.map((companyId) =>
          ctx.db
            .query("statementPolicies")
            .withIndex("by_company", (q) => q.eq("companyId", companyId))
            .take(100),
        ),
      )
    )
      .flat()
      .filter((p) => canReadScope(member, p));
    const members = member.manage
      ? await ctx.db.query("statementMembers").take(100)
      : [];
    return JSON.stringify({
      accounts,
      policies,
      members,
      permissions: statementPermissions,
    });
  },
});
export const saveAccount = mutation({
  args: {
    ...auth,
    key: v.string(),
    companyId: statementCompany,
    name: v.string(),
    provider: v.string(),
    historical: v.boolean(),
    verified: v.boolean(),
    notes: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "settings");
    requireScope(member, { companyId: args.companyId });
    if (!member.manage) throw new ConvexError("Administrator required");
    if (
      !/^[a-z0-9-]{1,80}$/.test(args.key) ||
      !args.name.trim() ||
      args.name.length > 100 ||
      !args.provider.trim() ||
      args.provider.length > 100 ||
      args.notes.length > 2000
    )
      throw new ConvexError("Invalid account details");
    const old = await ctx.db
      .query("statementAccounts")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    const known = statementAccounts.find((a) => a.id === args.key);
    if (
      known &&
      (args.companyId !== known.companyId ||
        args.historical !== known.historical ||
        args.provider !== known.provider)
    )
      throw new ConvexError(
        "Preserve historical account and provider identity",
      );
    if (old && old.companyId !== args.companyId)
      throw new ConvexError(
        "Account ownership requires a separately reviewed migration",
      );
    const { actor: _actor, serviceToken: _token, ...fields } = args;
    if (old) {
      requireScope(member, { ...old, financialAccountId: old.key });
      await ctx.db.patch(old._id, fields);
    } else {
      await ctx.db.insert("statementAccounts", {
        ...fields,
        settingsJson: "{}",
      });
      await ctx.db.patch(member._id, {
        accountIds: [...(member.accountIds ?? []), args.key],
      });
    }
    await ctx.db.insert("statementAudit", {
      actor: member.actor,
      entityType: "account",
      entityId: args.key,
      action: "account_saved",
      details: JSON.stringify(fields),
      createdAt: stamp(),
    });
    return null;
  },
});
export const savePolicy = mutation({
  args: {
    ...auth,
    companyId: statementCompany,
    financialAccountId: v.optional(v.string()),
    settingsJson: v.string(),
    revision: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "settings");
    requireScope(member, args);
    await validateAccount(ctx, args);
    if (args.settingsJson.length > 20000)
      throw new ConvexError("Settings too large");
    const settings = JSON.parse(args.settingsJson);
    if (!settings || Array.isArray(settings) || typeof settings !== "object")
      throw new ConvexError("Invalid settings");
    if (
      settings.salesInvoiceApproved &&
      (!settings.legalName?.trim() || !settings.legalAddress?.trim())
    )
      throw new ConvexError(
        "Approved sales invoices require a verified legal name and address",
      );
    if (
      (settings.automaticComplete || settings.automaticRequest) &&
      (!settings.rulePrecedenceVerified ||
        settings.ruleOrder !== "complete_then_request" ||
        !settings.automaticRulePolicy?.trim())
    )
      throw new ConvexError(
        "Verify and record the automatic rule precedence before enabling rules",
      );
    const old = (
      await ctx.db
        .query("statementPolicies")
        .withIndex("by_company", (q) => q.eq("companyId", args.companyId))
        .take(100)
    ).find((p) => p.financialAccountId === args.financialAccountId);
    await persistCompanyPolicy(ctx, member.actor, args.companyId, args.financialAccountId, old, settings, args.revision);
    return null;
  },
});
export const saveMember = mutation({
  args: {
    ...auth,
    memberActor: statementActor,
    companyIds: v.array(statementCompany),
    accountIds: v.array(v.string()),
    permissions: v.array(v.string()),
    manage: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "settings");
    if (!member.manage) throw new ConvexError("Administrator required");
    if (args.memberActor === member.actor)
      throw new ConvexError(
        "Another administrator must change your permissions",
      );
    if (
      args.companyIds.some((c) => !member.companyIds.includes(c)) ||
      args.accountIds.some((a) => !member.accountIds?.includes(a)) ||
      args.permissions.some(
        (p) =>
          !statementPermissions.some((x) => x === p) ||
          !member.permissions?.includes(p),
      )
    )
      throw new ConvexError("You cannot grant access you do not hold");
    const old = await ctx.db
      .query("statementMembers")
      .withIndex("by_actor", (q) => q.eq("actor", args.memberActor))
      .unique();
    const fields = {
      actor: args.memberActor,
      companyIds: args.companyIds,
      accountIds: args.accountIds,
      permissions: args.permissions,
      manage: args.manage,
    };
    if (old) await ctx.db.patch(old._id, fields);
    else await ctx.db.insert("statementMembers", fields);
    await ctx.db.insert("statementAudit", {
      actor: member.actor,
      entityType: "member",
      entityId: args.memberActor,
      action: "permissions_updated",
      details: JSON.stringify(fields),
      createdAt: stamp(),
    });
    return null;
  },
});
export const notifications = query({
  args: { ...auth, dueOnly: v.optional(v.boolean()) },
  returns: v.string(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "reminders");
    const rows = await ctx.db
      .query("statementNotifications")
      .withIndex("by_actor_due", q => args.dueOnly ? q.eq("actor", member.actor).lte("dueAt", Date.now()) : q.eq("actor", member.actor))
      .order("desc")
      .take(200);
    return JSON.stringify(rows.filter((r) => canReadScope(member, r)));
  },
});
const weeklyReminderFields = {
  companyId: statementCompany, financialAccountId: v.optional(v.string()), weekday: v.number(),
  time: v.string(), message: v.string(), active: v.boolean(),
};

export const weeklyReminders = query({
  args: auth,
  returns: v.array(v.object({
    id: v.id("statementWeeklyReminders"), ...weeklyReminderFields, nextDueAt: v.optional(v.number()), revision: v.number(),
  })),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "reminders");
    const groups = await Promise.all(member.companyIds.map(company => ctx.db.query("statementWeeklyReminders")
      .withIndex("by_companyId", q => q.eq("companyId", company)).take(200)));
    return groups.flat().filter(row => canReadScope(member, row)).map(({ _id, _creationTime, lastDueAt, ...row }) => ({ id: _id, ...row }));
  },
});

export const saveWeeklyReminder = mutation({
  args: { ...auth, ...weeklyReminderFields, id: v.optional(v.id("statementWeeklyReminders")), revision: v.optional(v.number()) },
  returns: v.id("statementWeeklyReminders"),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "reminders");
    requireScope(member, args);
    await validateAccount(ctx, args);
    const message = args.message.trim();
    if (!message || message.length > 500 || !Number.isInteger(args.weekday) || args.weekday < 1 || args.weekday > 7 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(args.time))
      throw new ConvexError("Enter a message, weekday and valid Beirut time");
    const previous = args.id ? await ctx.db.get(args.id) : null;
    if (args.id && !previous) throw new ConvexError("Weekly reminder not found");
    if (previous) {
      requireScope(member, previous);
      if (previous.revision !== args.revision) throw new ConvexError("Weekly reminder changed. Reload it before saving.");
      if (previous.companyId !== args.companyId || previous.financialAccountId !== args.financialAccountId)
        throw new ConvexError("A saved reminder must stay in its original workspace");
    } else {
      const existing = await ctx.db.query("statementWeeklyReminders").withIndex("by_companyId", q => q.eq("companyId", args.companyId)).take(200);
      if (existing.length === 200) throw new ConvexError("Weekly reminder limit reached for this company");
    }
    const unchanged = previous?.active && previous.weekday === args.weekday && previous.time === args.time;
    const nextDueAt = !args.active ? undefined : unchanged ? previous.nextDueAt
      : nextStatementWeeklyReminder(args.weekday, args.time, Date.now(), previous?.lastDueAt);
    const fields = {
      companyId: args.companyId, financialAccountId: args.financialAccountId, weekday: args.weekday, time: args.time,
      message, active: args.active, nextDueAt, revision: (previous?.revision ?? 0) + 1,
    };
    if (!previous) return ctx.db.insert("statementWeeklyReminders", fields);
    await ctx.db.patch(previous._id, fields);
    return previous._id;
  },
});

export const deliverWeeklyReminders = internalMutation({
  args: { now: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const schedules = await ctx.db.query("statementWeeklyReminders")
      .withIndex("by_active_and_nextDueAt", q => q.eq("active", true).gt("nextDueAt", undefined).lte("nextDueAt", now)).take(100);
    if (!schedules.length) return 0;
    const members = (await ctx.db.query("statementMembers").take(100))
      .filter(member => member.permissions?.includes("view") && member.permissions?.includes("reminders"));
    let delivered = 0;
    for (const schedule of schedules) {
      const dueAt = latestStatementWeeklyReminder(schedule.weekday, schedule.time, now);
      for (const member of members) {
        if (!canReadScope(member, schedule)) continue;
        await ctx.db.insert("statementNotifications", {
          actor: member.actor, companyId: schedule.companyId, financialAccountId: schedule.financialAccountId,
          message: schedule.message, dueAt, createdAt: now,
        });
        delivered++;
      }
      await ctx.db.patch(schedule._id, {
        lastDueAt: dueAt, nextDueAt: nextStatementWeeklyReminder(schedule.weekday, schedule.time, now, dueAt),
      });
    }
    return delivered;
  },
});
export const remind = mutation({
  args: {
    ...auth,
    transactionId: v.id("statementTransactions"),
    dueAt: v.number(),
    message: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "reminders"),
      row = await ctx.db.get(args.transactionId);
    if (!row?.companyId) throw new ConvexError("Assign a company first");
    requireScope(member, row);
    if (
      !args.message.trim() ||
      args.message.length > 500 ||
      !Number.isFinite(args.dueAt) ||
      args.dueAt < Date.now()
    )
      throw new ConvexError("Enter a future reminder and message");
    await ctx.db.insert("statementNotifications", {
      actor: member.actor,
      transactionId: row._id,
      companyId: row.companyId,
      financialAccountId: row.financialAccountId,
      message: args.message.trim(),
      dueAt: args.dueAt,
      createdAt: Date.now(),
    });
    return null;
  },
});
export const readNotification = mutation({
  args: { ...auth, id: v.id("statementNotifications") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "reminders"),
      row = await ctx.db.get(args.id);
    if (!row || row.actor !== member.actor)
      throw new ConvexError("Notification not found");
    requireScope(member, row);
    await ctx.db.patch(row._id, { readAt: Date.now() });
    return null;
  },
});
// Explicit, bounded migration; never invoked during deployment or initialization of an existing DB.
export const migrateWorkflow = internalMutation({
  args: { paginationOpts: paginationOptsValidator, dryRun: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("statementTransactions").paginate({
      ...args.paginationOpts,
      numItems: Math.min(100, args.paginationOpts.numItems),
    });
    let changed = 0;
    for (const row of page.page) {
      if (row.financialRevision !== undefined) continue;
      changed++;
      if (!args.dryRun) {
        const events = await ctx.db
          .query("statementAudit")
          .withIndex("by_entityId", (q) => q.eq("entityId", row._id))
          .order("desc")
          .take(200);
        const completion =
          row.status === "completed"
            ? events.find((e) => e.action === "complete")
            : undefined;
        await ctx.db.patch(row._id, {
          financialRevision: row.revision,
          reviewState: row.reviewReasons.length
            ? "unresolved"
            : row.status === "pending"
              ? "pending"
              : "reviewed",
          documentState:
            row.generatedInvoiceState === "ready" || row.documentIds.length
              ? "available"
              : "missing",
          completedAt: completion?.createdAt,
          completedBy: completion?.actor,
          completionReason:
            row.status === "completed"
              ? "historical_completion_reason_unverified"
              : undefined,
        });
      }
    }
    return JSON.stringify({
      changed,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      dryRun: args.dryRun,
    });
  },
});
export const migrateAccess = internalMutation({
  args: { dryRun: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const members = await ctx.db.query("statementMembers").take(100);
    const pending = members.filter((m) => !m.permissions);
    if (!args.dryRun)
      for (const member of pending)
        await ctx.db.patch(member._id, {
          permissions: statementPermissions.filter(
            (p) => member.manage || !["settings"].includes(p),
          ),
          accountIds: [],
        });
    return JSON.stringify({
      members: pending.map((m) => m.actor),
      accountGrants: [],
      dryRun: args.dryRun,
    });
  },
});

// Run only during an explicitly authorized, write-frozen migration. Every operation supports dry run.
export const seedAccountMetadata = internalMutation({
  args: { dryRun: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const pending = [];
    for (const account of statementAccounts) {
      const found = await ctx.db
        .query("statementAccounts")
        .withIndex("by_key", (q) => q.eq("key", account.id))
        .unique();
      if (found) continue;
      pending.push(account.id);
      if (!args.dryRun)
        await ctx.db.insert("statementAccounts", {
          key: account.id,
          companyId: account.companyId,
          name: account.name,
          provider: account.provider,
          historical: account.historical,
          verified: false,
          notes: "Mapping requires verification",
          settingsJson: "{}",
        });
    }
    return JSON.stringify({
      pending,
      dryRun: args.dryRun,
      transactionsMoved: 0,
      cardsAssigned: 0,
    });
  },
});
export const migrateIdentity = internalMutation({
  args: { paginationOpts: paginationOptsValidator, dryRun: v.boolean() },
  returns: v.string(),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("statementTransactions").paginate({
        ...args.paginationOpts,
        numItems: Math.min(100, args.paginationOpts.numItems),
      }),
      changes = [],
      conflicts = [];
    const proposed = new Map<string, string>();
    for (const row of page.page) {
      const identity = statementIdentity(row);
      if (identity) {
        const other = proposed.get(identity);
        if (other && other !== row._id) {
          conflicts.push({ id: row._id, other });
          continue;
        }
        proposed.set(identity, row._id);
      }
      if (identity === row.identity) continue;
      const match = identity
        ? await ctx.db
            .query("statementTransactions")
            .withIndex("by_identity", (q) => q.eq("identity", identity))
            .first()
        : null;
      if (match && match._id !== row._id) {
        conflicts.push({ id: row._id, other: match._id });
        continue;
      }
      changes.push({ id: row._id, before: row.identity, after: identity });
    }
    if (conflicts.length && !args.dryRun)
      throw new ConvexError(
        "Identity collisions require review before migration",
      );
    if (!args.dryRun)
      for (const change of changes)
        await ctx.db.patch(change.id, { identity: change.after });
    return JSON.stringify({
      changes,
      conflicts,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      dryRun: args.dryRun,
    });
  },
});
export const migrationManifest = query({
  args: { ...auth, cursor: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, args) => {
    const member = await statementMember(ctx, args, "settings");
    if (!member.manage) throw new ConvexError("Administrator required");
    const page = await ctx.db
      .query("statementTransactions")
      .paginate({ cursor: args.cursor ?? null, numItems: 100 });
    const rows = page.page
      .filter((r) => canReadScope(member, r))
      .map((r) => ({
        id: r._id,
        companyId: r.companyId,
        financialAccountId: r.financialAccountId,
        source: r.source,
        account: r.account,
        providerId: r.providerId,
        identity: r.identity,
        proposedIdentity: statementIdentity(r),
        cardLastFour: r.cardLastFour,
        date: r.date,
        currency: r.currency,
        amountMinor: r.amountMinor,
        direction: r.direction,
        documentIds: r.documentIds,
      }));
    return JSON.stringify({
      rows,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    });
  },
});

export const configureAccess = internalMutation({
  args: {
    memberActor: statementActor,
    companyIds: v.array(statementCompany),
    accountIds: v.array(v.string()),
    permissions: v.array(v.string()),
    manage: v.boolean(),
    operator: v.string(),
    reason: v.string(),
    dryRun: v.boolean(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    if (!args.operator.trim() || args.reason.trim().length < 10)
      throw new ConvexError(
        "Record the authorizing operator and access policy reason",
      );
    if (
      args.permissions.some(
        (p) => !statementPermissions.some((known) => known === p),
      )
    )
      throw new ConvexError("Unknown action permission");
    for (const key of args.accountIds) {
      const account = await ctx.db
        .query("statementAccounts")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (!account || !args.companyIds.includes(account.companyId))
        throw new ConvexError(
          "Each account grant requires its legal company and seeded account metadata",
        );
    }
    const old = await ctx.db
      .query("statementMembers")
      .withIndex("by_actor", (q) => q.eq("actor", args.memberActor))
      .unique();
    const after = {
      actor: args.memberActor,
      companyIds: [...new Set(args.companyIds)],
      accountIds: [...new Set(args.accountIds)],
      permissions: [...new Set(args.permissions)],
      manage: args.manage,
    };
    if (!args.dryRun) {
      const id = old
        ? (await ctx.db.patch(old._id, after), old._id)
        : await ctx.db.insert("statementMembers", after);
      await ctx.db.insert("statementAudit", {
        entityType: "member",
        entityId: id,
        actor: args.operator,
        action: "explicit_access_configuration",
        details: JSON.stringify({ before: old, after, reason: args.reason }),
        createdAt: stamp(),
      });
    }
    return JSON.stringify({ before: old, after, dryRun: args.dryRun });
  },
});
export const configureNumberSequence = internalMutation({
  args: {
    companyId: statementCompany,
    documentType: v.union(
      v.literal("internal_support"),
      v.literal("sales_invoice"),
    ),
    year: v.string(),
    next: v.number(),
    operator: v.string(),
    reason: v.string(),
    dryRun: v.boolean(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    if (
      !/^\d{4}$/.test(args.year) ||
      !Number.isSafeInteger(args.next) ||
      args.next < 1 ||
      !args.operator.trim() ||
      args.reason.trim().length < 10
    )
      throw new ConvexError(
        "Enter an approved year, next number, operator and policy reason",
      );
    const issuerKey = `legal:${args.companyId}`,
      old = await ctx.db
        .query("statementNumberSequences")
        .withIndex("by_issuer_type_year", (q) =>
          q
            .eq("issuerKey", issuerKey)
            .eq("documentType", args.documentType)
            .eq("year", args.year),
        )
        .unique();
    if (old && args.next < old.next)
      throw new ConvexError("Number sequences cannot be decreased or reused");
    const after = {
      issuerKey,
      documentType: args.documentType,
      year: args.year,
      next: args.next,
    };
    if (!args.dryRun) {
      const id = old
        ? (await ctx.db.patch(old._id, after), old._id)
        : await ctx.db.insert("statementNumberSequences", after);
      await ctx.db.insert("statementAudit", {
        entityType: "number_sequence",
        entityId: id,
        actor: args.operator,
        action: "explicit_number_configuration",
        details: JSON.stringify({ before: old, after, reason: args.reason }),
        createdAt: stamp(),
      });
    }
    return JSON.stringify({ before: old, after, dryRun: args.dryRun });
  },
});
