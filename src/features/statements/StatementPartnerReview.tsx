import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Download, FileText, LayoutList, Paperclip, Search } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useUrlState } from "@/lib/url-state";
import { statementAmountDecimal, statementCompanies } from "../../../shared/statements";
import { statementPartnerApi, statementPartnerPageSize, statementPartnerSorts, statementPartnerTokenPattern } from "../../../shared/statementPartnerReview";
import { ErrorMessage, SelectField, StatementModal, StatusPill, SubmitButton, useStatementSort } from "./StatementUi";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/400.css";
import "./statements.css";

type Access = FunctionReturnType<typeof api.statementPartnerReview.open>;
type Row = FunctionReturnType<typeof api.statementPartnerReview.scan>["rows"][number];
type FileEntry = FunctionReturnType<typeof api.statementPartnerReview.files>[number];
type Page = { rows: Row[]; total: number };
type RequestFile = (path: string, init?: RequestInit) => Promise<Response>;
const linkUnavailable = "This partner review link is invalid, expired, or revoked.";

export default function StatementPartnerReview() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [access, setAccess] = useState<Access>();
  const [accessError, setAccessError] = useState(statementPartnerTokenPattern.test(token) ? "" : linkUnavailable);
  const partnerFetch = useCallback<RequestFile>(async (path, init) => {
    const response = await fetch(`${statementPartnerApi}${path}`, {
      ...init, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      if (response.status === 401) { setAccess(undefined); setAccessError(linkUnavailable); }
      const error = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(error?.message ?? "Partner Review could not load. Try again.");
    }
    return response;
  }, [token]);
  useEffect(() => {
    if (!statementPartnerTokenPattern.test(token)) return;
    const abort = new AbortController();
    void partnerFetch("", { signal: abort.signal }).then(response => response.json()).then(setAccess)
      .catch(error => { if (!abort.signal.aborted) setAccessError(error.message); });
    return () => abort.abort();
  }, [partnerFetch, token]);

  return <main className="statement-shell statement-partner-shell">
    <header className="statement-topbar"><div className="statement-brand"><span className="statement-brand-icon"><LayoutList size={20} /></span><div><strong>Statements</strong><span>Partner Review</span></div></div></header>
    <div className="statement-content statement-partner-content">
      <div className="statement-page-heading"><h1>Partner Review</h1></div>
      {import.meta.env.VITE_STATEMENTS_FIXTURE && <p className="statement-preview-label"><strong>Demo data</strong> · These are sample transactions.</p>}
      <ErrorMessage error={accessError} />
      {!access && !accessError && <p role="status">Opening partner review…</p>}
      {access && !accessError && <ReviewTable access={access} request={partnerFetch} />}
    </div>
  </main>;
}

function ReviewTable({ access, request }: { access: Access; request: RequestFile }) {
  const [requestedCompany, setCompany] = useUrlState<string>("company", "", { allowedValues: statementCompanies.map(company => company.id) });
  const company = access.companies.find(item => item.id === requestedCompany)?.id ?? access.companies[0]?.id;
  const [view, setView] = useUrlState<string>("view", "transactions", { allowedValues: ["transactions", "invoices"] });
  const [direction, setDirection] = useUrlState<string>("direction", "all", { allowedValues: ["all", "in", "out"] });
  const [status, setStatus] = useUrlState<string>("status", "pending", { allowedValues: ["all", "pending"] });
  const [search, setSearch] = useUrlState("search", "", { isValid: value => value.length <= 150 });
  const [draft, setDraft] = useState(search);
  const [pagination, setPagination] = useState({ key: "", offset: 0 });
  const [page, setPage] = useState<Page & { key: string; offset: number }>();
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [attachment, setAttachment] = useState<Row>();
  const [files, setFiles] = useState<Row>();
  const sort = useStatementSort("partner", statementPartnerSorts, "date");
  const key = JSON.stringify([company, view, direction, status, search, sort.sort, sort.order, revision]);
  const offset = pagination.key === key ? pagination.offset : 0;
  const currentPage = page?.key === key && page.offset === offset ? page : undefined;
  const invoices = view === "invoices";

  useEffect(() => { setDraft(search); }, [search]);
  useEffect(() => {
    if (!company) return;
    const abort = new AbortController();
    const params = new URLSearchParams({ companyId: company, search, view, direction, status: invoices ? "all" : status, sort: sort.sort, order: sort.order, offset: String(offset) });
    void request(`/transactions?${params}`, { signal: abort.signal }).then(response => response.json() as Promise<Page>).then(result => {
      if (abort.signal.aborted) return;
      setPage({ ...result, key, offset }); setError("");
    }).catch(error => { if (!abort.signal.aborted) setError(error.message); });
    return () => abort.abort();
  }, [company, direction, invoices, key, offset, request, search, sort.order, sort.sort, status, view]);

  function show(view: string) { setView(view); setNotice(""); setError(""); }
  return <section className="statement-panel">
    <div className="statement-partner-controls">
      <SelectField label="Company" value={company ?? ""} options={access.companies.map(row => ({ value: row.id, label: row.name }))} onChange={value => { setCompany(value); setError(""); setNotice(""); }} />
      <div className="row-actions" role="group" aria-label="Partner views">
        <Button aria-pressed={!invoices} variant={invoices ? "outline" : "default"} onClick={() => show("transactions")}>Transactions</Button>
        <Button aria-pressed={invoices} variant={invoices ? "default" : "outline"} onClick={() => show("invoices")}>Invoices</Button>
      </div>
      <form className="row-actions" onSubmit={event => { event.preventDefault(); setSearch(draft.trim()); }}>
        <Input type="search" aria-label="Search transactions" placeholder="Search transactions" maxLength={150} value={draft} onChange={event => setDraft(event.target.value)} />
        <Button type="submit" variant="outline" size="icon" aria-label="Search"><Search size={16} /></Button>
      </form>
      <SelectField label="Direction" value={direction} options={[{ value: "all", label: "All" }, { value: "in", label: "Incoming" }, { value: "out", label: "Outgoing" }]} onChange={setDirection} />
      {!invoices && <SelectField label="Status" value={status} options={[{ value: "pending", label: "Pending" }, { value: "all", label: "All statuses" }]} onChange={setStatus} />}
    </div>
    <ErrorMessage error={error} />
    {notice && <div className="statement-notice" role="status">{notice}</div>}
    {!currentPage && !error && <div className="statement-loading" role="status">Loading transactions…</div>}
    {currentPage && <><div className="table-wrap"><table className="data-table statement-partner-table"><thead><tr>
      {sort.head("date", "Date")}{sort.head("counterparty", "Paid to / received from")}{sort.head("description", "Description")}
      {sort.head("reference", "Reference")}{sort.head("amountMinor", "Amount")}{sort.head("status", "Status")}<th>Actions</th>
    </tr></thead><tbody>{currentPage.rows.map(row => <tr key={row.id}>
      <td>{row.date}</td><td>{row.counterparty || "—"}</td><td>{row.description}</td><td>{row.reference || "—"}</td>
      <td className="amount"><span className={`statement-direction ${row.direction}`}>{row.direction === "in" ? "+" : "−"}{statementAmountDecimal(row.amountMinor, row.currency)} {row.currency}</span></td>
      <td><StatusPill value={row.status} /></td><td><div className="row-actions">
        {!invoices && row.canAttach && <Button size="sm" variant="outline" onClick={() => setAttachment(row)}><Paperclip size={14} />Attach file</Button>}
        {row.hasFiles && <Button size="sm" variant="outline" onClick={() => setFiles(row)}><Download size={14} />Download invoices</Button>}
      </div></td>
    </tr>)}{!currentPage.rows.length && <tr><td colSpan={7} className="statement-empty">{invoices ? "No invoice files found." : "No matching transactions."}</td></tr>}</tbody></table></div>
      <div className="statement-list-coverage"><span>{currentPage.total ? `${offset + 1}–${offset + currentPage.rows.length} of ${currentPage.total}` : "0 transactions"}</span>
        <div className="row-actions"><Button size="sm" variant="outline" disabled={!offset} onClick={() => setPagination({ key, offset: offset - statementPartnerPageSize })}><ChevronLeft size={14} />Previous</Button>
          <Button size="sm" variant="outline" disabled={offset + statementPartnerPageSize >= currentPage.total} onClick={() => setPagination({ key, offset: offset + statementPartnerPageSize })}>Next<ChevronRight size={14} /></Button></div></div>
    </>}
    {attachment && <AttachPartnerFile row={attachment} request={request} onClose={() => setAttachment(undefined)} onSaved={completed => {
      setAttachment(undefined); setNotice(completed ? "File attached. Transaction completed." : "File attached."); setRevision(value => value + 1);
    }} />}
    {files && <DownloadPartnerFiles row={files} request={request} onClose={() => setFiles(undefined)} />}
  </section>;
}

function AttachPartnerFile({ row, request, onClose, onSaved }: { row: Row; request: RequestFile; onClose: () => void; onSaved: (completed: boolean) => void }) {
  const [file, setFile] = useState<File>();
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const attach = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.append("file", file); form.append("revision", String(row.revision)); form.append("complete", String(complete));
    setBusy(true); setError("");
    try {
      const response = await request(`/transactions/${row.id}/attachments`, { method: "POST", body: form });
      onSaved(Boolean((await response.json() as { completionRevision?: number }).completionRevision));
    } catch (error) { setError(error instanceof Error ? error.message : "The file could not be attached"); }
    finally { setBusy(false); }
  };
  return <StatementModal title="Attach file" busy={busy} onClose={onClose}>
    <form onSubmit={attach}>
      <p>{row.counterparty || row.description} · {statementAmountDecimal(row.amountMinor, row.currency)} {row.currency}</p>
      <label>Invoice file<Input required type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif" onChange={event => setFile(event.target.files?.[0])} /></label>
      <label className="statement-checkbox"><Checkbox checked={complete} onCheckedChange={checked => setComplete(Boolean(checked))} />This file covers the full transaction amount</label>
      <ErrorMessage error={error} />
      <div className="statement-dialog-footer"><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><SubmitButton busy={busy} disabled={!file}>Attach file</SubmitButton></div>
    </form>
  </StatementModal>;
}

function DownloadPartnerFiles({ row, request, onClose }: { row: Row; request: RequestFile; onClose: () => void }) {
  const [files, setFiles] = useState<FileEntry[]>();
  const [downloading, setDownloading] = useState("");
  const [error, setError] = useState("");
  const path = `/transactions/${row.id}/files`;
  useEffect(() => {
    const abort = new AbortController();
    void request(path, { signal: abort.signal }).then(response => response.json()).then(setFiles)
      .catch(error => { if (!abort.signal.aborted) setError(error.message); });
    return () => abort.abort();
  }, [path, request]);

  const download = async (file: FileEntry) => {
    setDownloading(file.id); setError("");
    try {
      const response = await request(`${path}/${file.kind}/${file.id}`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = file.name; link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setError(error instanceof Error ? error.message : "The invoice could not be downloaded"); }
    finally { setDownloading(""); }
  };
  return <StatementModal title="Download invoices" onClose={onClose} busy={Boolean(downloading)}>
    <p>{row.counterparty || row.description}</p><ErrorMessage error={error} />
    {!error && !files && <p role="status">Loading invoice files…</p>}
    {files?.length === 0 && <p>No invoice files are available.</p>}
    <ul className="statement-partner-files">{files?.map(file => <li key={file.id}><FileText size={16} /><span>{file.name}</span>
      <Button variant="outline" size="sm" disabled={Boolean(downloading)} onClick={() => void download(file)} aria-label={`Download ${file.name}`}><Download size={14} />Download</Button></li>)}</ul>
    <div className="statement-dialog-footer"><Button variant="outline" disabled={Boolean(downloading)} onClick={onClose}>Done</Button></div>
  </StatementModal>;
}
