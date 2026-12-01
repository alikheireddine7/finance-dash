import { useStatementAccounts } from "./StatementAccountContext";
import { Fragment, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoPopover } from "@/components/ui/finance-visuals";
import { useUrlState } from "@/lib/url-state";
import {
  statementContext,
  statementAmountMinor,
  statementCurrencyScale,
} from "../../../shared/statements";
import {
  ErrorMessage,
  SelectField,
  StatusPill,
  jsonRequest,
  statementRequest,
  useStatementSort,
} from "./StatementUi";
import { companyName } from "./StatementTransactions";
import { buildStatementArchive, statementArchiveName, statementDocumentMonth } from "./statementLibraryArchive";
type Item = {
  id: string;
  source: "uploaded" | "generated";
  number: string;
  companyId?: string;
  financialAccountId?: string;
  counterparty: string;
  reference: string;
  date: string;
  transactionDate: string;
  createdAt: string;
  amount: string;
  currency: string;
  direction: string;
  documentType: string;
  status: string;
  downloadedAt?: string | number;
  file: boolean;
  predecessorId?: string;
  supersededBy?: string;
};
function amountOrder(a: Item, b: Item) {
  const value = (r: Item) => {
    try {
      return (
        BigInt(statementAmountMinor(r.amount || "0", r.currency || "EUR")) *
        10n ** BigInt(8 - statementCurrencyScale(r.currency || "EUR"))
      );
    } catch {
      return null;
    }
  };
  const x = value(a),
    y = value(b);
  return x === null
    ? y === null
      ? 0
      : -1
    : y === null
      ? 1
      : x < y
        ? -1
        : x > y
          ? 1
          : 0;
}
const filePath = (r: Item) =>
  r.source === "generated"
    ? `/created-invoices/${r.id}/file`
    : `/documents/${r.id}/file`;
const viewFile = (r: Item) => `/api/statements${filePath(r)}${r.source === "uploaded" ? "?inline=1" : ""}`;
export function StatementLibrary({
  company,
  revision,
  canDownload,
}: {
  company: string;
  revision: number;
  canDownload: boolean;
}) {
  const accounts = useStatementAccounts();
  const [rows, setRows] = useState<Item[]>([]),
    [selected, setSelected] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [preparingArchive, setPreparingArchive] = useState(false),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [accountFilter, setAccountFilter] = useUrlState(
    "libraryAccount",
    "all",
  );
  const [search, setSearch] = useUrlState("librarySearch", ""),
    [source, setSource] = useUrlState("librarySource", "all"),
    [downloaded, setDownloaded] = useUrlState("downloaded", "all"),
    [month, setMonth] = useUrlState("documentMonth", ""),
    [direction, setDirection] = useUrlState("documentDirection", "all");
  const sort = useStatementSort(
    "library",
    [
      "number",
      "date",
      "transactionDate",
      "createdAt",
      "companyId",
      "counterparty",
      "reference",
      "amount",
      "currency",
      "documentType",
      "source",
      "status",
      "downloadedAt",
    ] as const,
    "date",
  );
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setLoaded(false);
    setError("");
    void (async () => {
      const all: Item[] = [];
      for (const source of ["uploaded", "generated"]) {
        let cursor = "";
        for (let pages = 0; pages < 500; pages++) {
          const page = await statementRequest<{
            items: Item[];
            isDone: boolean;
            continueCursor: string;
          }>(`/library?${new URLSearchParams({ source, cursor })}`, {
            signal: controller.signal,
          });
          all.push(...page.items);
          if (page.isDone) break;
          if (page.continueCursor === cursor || pages === 499)
            throw new Error(
              "Library coverage incomplete; narrow the saved-data scope before downloading all",
            );
          cursor = page.continueCursor;
        }
      }
      if (!controller.signal.aborted) {
        setRows(all);
        setLoaded(true);
      }
    })()
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [revision]);
  const context = statementContext(company);
  const scopedAccount = context.financialAccountId || (accountFilter === "all" ? undefined : accountFilter);
  const scoped = rows.filter(r => (!context.companyId || r.companyId === context.companyId) &&
    (!scopedAccount || r.financialAccountId === scopedAccount));
  const filtered = scoped.filter(
      r =>
        (source === "all" || r.source === source) &&
        (downloaded === "all" ||
          Boolean(r.downloadedAt) === (downloaded === "yes")) &&
        (!month || statementDocumentMonth(r) === month) &&
        (direction === "all" || direction === r.direction) &&
        [r.number, r.counterparty, r.reference, r.documentType]
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
  const groups = [...new Set(filtered.map(statementDocumentMonth))].sort().reverse();
  const monthFiles = (period: string, direction?: string) => scoped.filter(row =>
    row.file && statementDocumentMonth(row) === period && (!direction || row.direction === direction));
  const archiveScope = scopedAccount ? companyName(scopedAccount, accounts) : context.companyId ? companyName(context.companyId) : "Statements";
  const archiveDisabled = busy || !loaded || !canDownload;
  const selectedItems = filtered.filter(r => selected.includes(r.id));
  const action = async (items: Item[], action: string) => {
    setBusy(true);
    setError("");
    try {
      const results: Array<{ id: string; outcome: string; message?: string }> =
        [];
      for (const source of ["uploaded", "generated"] as const) {
        const ids = items.filter((r) => r.source === source).map((r) => r.id);
        for (let i = 0; i < ids.length; i += 100)
          results.push(
            ...(await statementRequest<typeof results>(
              "/library/actions",
              jsonRequest("POST", {
                source,
                ids: ids.slice(i, i + 100),
                action,
              }),
            )),
          );
      }
      const success = results
        .filter((r) => r.outcome === "success")
        .map((r) => r.id);
      setRows((old) =>
        old.map((r) =>
          success.includes(r.id)
            ? {
                ...r,
                ...(action === "cancel"
                  ? { status: "cancelled" }
                  : {
                      downloadedAt:
                        action === "downloaded" ? Date.now() : undefined,
                    }),
              }
            : r,
        ),
      );
      setNotice(
        results
          .map(
            (r) => `${r.id}: ${r.outcome}${r.message ? ` — ${r.message}` : ""}`,
          )
          .join("\n"),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Document action failed");
    } finally {
      setBusy(false);
    }
  };
  const download = async (items: Item[], label = `${archiveScope} documents`) => {
    const files = items.filter(row => row.file);
    if (!files.length || archiveDisabled) return;
    setBusy(true);
    setPreparingArchive(true);
    setError("");
    setNotice("");
    try {
      const archive = await buildStatementArchive(files.map(row => ({
        id: row.id,
        company: row.companyId ? companyName(row.companyId) : "Unassigned company",
        month: statementDocumentMonth(row),
        direction: row.direction,
        reference: row.reference || row.number,
        url: viewFile(row),
      })));
      const url = URL.createObjectURL(archive);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${statementArchiveName(label, "Statements documents")}.zip`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      await action(files, "downloaded");
      setNotice(result => `${files.length} ${files.length === 1 ? "file" : "files"} in ${anchor.download}.\n${result}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed");
    } finally {
      setPreparingArchive(false);
      setBusy(false);
    }
  };
  const downloadMonth = (period: string, direction?: string) => void download(
    monthFiles(period, direction), `${archiveScope} ${period}${direction ? direction === "in" ? " Incoming" : " Outgoing" : ""}`,
  );
  return (
    <section className="statement-panel statement-library">
      <div className="statement-filterbar statement-library-filters">
        <label>Search<Input
          aria-label="Search document library"
          placeholder="Search documents"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        /></label>
        <SelectField
          label="Document financial account"
          value={context.financialAccountId || accountFilter}
          disabled={Boolean(context.financialAccountId)}
          onChange={setAccountFilter}
          options={[
            { value: "all", label: "All accounts" },
            ...accounts
              .filter(
                (a) => !context.companyId || a.companyId === context.companyId,
              )
              .map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <SelectField
          label="Source"
          value={source}
          onChange={setSource}
          options={[
            { value: "all", label: "All" },
            { value: "uploaded", label: "Uploaded" },
            { value: "generated", label: "Generated" },
          ]}
        />
        <SelectField
          label="Download status"
          value={downloaded}
          onChange={setDownloaded}
          options={[
            { value: "all", label: "All" },
            { value: "yes", label: "Downloaded" },
            { value: "no", label: "Not downloaded" },
          ]}
        />
        <label>
          Month
          <Input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </label>
        <SelectField
          label="Direction"
          value={direction}
          onChange={setDirection}
          options={[
            { value: "all", label: "All" },
            { value: "in", label: "Incoming" },
            { value: "out", label: "Outgoing" },
          ]}
        />
      </div><div className="statement-library-actions row-actions">
        {month && <Button disabled={archiveDisabled || !monthFiles(month).length} onClick={() => downloadMonth(month)}>
          Download month ZIP
        </Button>}
        <Button variant="outline"
          disabled={busy || !filtered.length}
          onClick={() => setSelected(filtered.map((r) => r.id))}
        >
          Select visible
        </Button>
        <Button variant="outline"
          disabled={archiveDisabled || !selectedItems.some(row => row.file)}
          onClick={() => void download(selectedItems)}
        >
          Download selected
        </Button>
        <Button variant="outline"
          disabled={archiveDisabled || !filtered.some(row => row.file)}
          onClick={() => void download(filtered)}
        >
          Download all matching
        </Button>
        <Button variant="outline"
          disabled={busy || !selected.length}
          onClick={() =>
            void action(
              filtered.filter((r) => selected.includes(r.id)),
              "cancel",
            )
          }
        >
          Cancel selected
        </Button>
        <Button variant="outline"
          disabled={busy || !selected.length}
          onClick={() =>
            void action(
              filtered.filter((r) => selected.includes(r.id)),
              "not_downloaded",
            )
          }
        >
          Mark not downloaded
        </Button>
      </div>
      <ErrorMessage error={error} />
      {busy && <p className="statement-panel-empty" role="status">{preparingArchive ? "Preparing ZIP…" : "Loading documents…"}</p>}
      {!busy && !error && !filtered.length && <p className="statement-panel-empty">No documents match these filters.</p>}
      {notice && (
        <details>
          <summary>Operation results</summary>
          <pre>{notice}</pre>
        </details>
      )}
      {groups.map((group) => {
        const items = filtered.filter(r => statementDocumentMonth(r) === group);
        return (
          <section key={group}>
            <div className="statement-section-heading">
              <h2>{group}</h2><div className="row-actions">
              <Button
                variant="outline"
                onClick={() =>
                  setSelected([
                    ...new Set([...selected, ...items.map((r) => r.id)]),
                  ])
                }
              >
                Select month
              </Button>
              {month !== group && <Button disabled={archiveDisabled || !monthFiles(group).length} onClick={() => downloadMonth(group)}>
                {group === "Undated" ? "Download undated ZIP" : "Download month ZIP"}
              </Button>}
              {["in", "out"].map((d) => (
                <Button
                  key={d}
                  disabled={archiveDisabled || !monthFiles(group, d).length}
                  variant="outline"
                  onClick={() => downloadMonth(group, d)}
                >
                  Download {d === "in" ? "incoming" : "outgoing"}
                </Button>
              ))}</div>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Select</th>
                    {sort.head("number", "Document")}
                    {sort.head("date", "Issue / document date")}
                    {sort.head("transactionDate", "Transaction date")}
                    {sort.head("createdAt", "Created")}
                    {sort.head("companyId", "Company / account")}
                    {sort.head("counterparty", "Counterparty")}
                    {sort.head("reference", "Reference")}
                    {sort.head("amount", "Amount")}
                    {sort.head("currency", "Currency")}
                    {sort.head("documentType", "Type")}
                    {sort.head("source", "Source")}
                    {sort.head("status", "Status")}
                    {sort.head("downloadedAt", "Downloaded")}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {[...items]
                    .sort(
                      (a, b) =>
                        a.direction.localeCompare(b.direction) ||
                        (sort.sort === "amount"
                          ? amountOrder(a, b) * (sort.order === "asc" ? 1 : -1)
                          : sort.compare(
                              sort.sort === "downloadedAt"
                                ? Boolean(a.downloadedAt).toString()
                                : a[sort.sort],
                              sort.sort === "downloadedAt"
                                ? Boolean(b.downloadedAt).toString()
                                : b[sort.sort],
                            )),
                    )
                    .map((r, index, sorted) => (
                      <Fragment key={r.id}>
                        {(index === 0 ||
                          sorted[index - 1].direction !== r.direction) && (
                          <tr>
                            <th colSpan={15}>
                              {r.direction === "in"
                                ? "Incoming"
                                : r.direction === "out"
                                  ? "Outgoing"
                                  : "Direction unresolved"}
                            </th>
                          </tr>
                        )}
                        <tr>
                          <td>
                            <Checkbox
                              aria-label={`Select ${r.number}`}
                              checked={selected.includes(r.id)}
                              onCheckedChange={(v) =>
                                setSelected((old) =>
                                  v
                                    ? [...old, r.id]
                                    : old.filter((id) => id !== r.id),
                                )
                              }
                            />
                          </td>
                          <td><div className="statement-inline-items">
                            {r.number}
                            {r.predecessorId && (
                              <InfoPopover label="Regenerated version">This document replaces an earlier version.</InfoPopover>
                            )}
                          </div></td>
                          <td className="statement-nowrap">{r.date || "Unverified"}</td>
                          <td className="statement-nowrap">{r.transactionDate}</td>
                          <td className="statement-nowrap">{new Date(r.createdAt).toLocaleString()}</td>
                          <td>
                            {companyName(
                              r.financialAccountId || r.companyId,
                              accounts,
                            )}
                          </td>
                          <td>{r.counterparty}</td>
                          <td>{r.reference}</td>
                          <td>{r.amount}</td>
                          <td>{r.currency}</td>
                          <td>{r.documentType.replaceAll("_", " ")}</td>
                          <td>{r.source}</td>
                          <td>
                            <StatusPill value={r.status} />
                          </td>
                          <td>{r.downloadedAt ? "Yes" : "No"}</td>
                          <td><div className="row-actions">
                            {r.file && canDownload && (
                              <>
                                <a
                                  target="_blank"
                                  rel="noreferrer"
                                  href={viewFile(r)}
                                >
                                  View
                                </a>
                                <Button
                                  variant="ghost"
                                  disabled={archiveDisabled}
                                  onClick={() => void download([r])}
                                >
                                  Download
                                </Button>
                              </>
                            )}
                            <Button
                              variant="ghost"
                              onClick={() => void action([r], "cancel")}
                            >
                              Cancel
                            </Button>
                          </div></td>
                        </tr>
                      </Fragment>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </section>
  );
}
