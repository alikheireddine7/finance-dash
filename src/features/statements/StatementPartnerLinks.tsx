import { useEffect, useState, type FormEvent } from "react";
import { Copy, Link2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { statementCompanies, type StatementCompanyId } from "../../../shared/statements";
import { statementPartnerLinkDays, type StatementPartnerLink } from "../../../shared/statementPartnerReview";
import { ErrorMessage, StatementModal, SubmitButton, jsonRequest, statementRequest, useStatementSort } from "./StatementUi";

type Page = { items: StatementPartnerLink[]; cursor: string; done: boolean };
const keys = ["label", "companies", "expiresAt", "status"] as const;
const state = (link: StatementPartnerLink) => link.revokedAt !== undefined ? "Revoked" : link.expiresAt <= Date.now() ? "Expired" : "Active";
const companyNames = (ids: StatementCompanyId[]) => statementCompanies.filter(company => ids.includes(company.id)).map(company => company.name).join(", ");

export function StatementPartnerLinks({ revision }: { revision: number }) {
  const [items, setItems] = useState<StatementPartnerLink[]>([]);
  const [page, setPage] = useState<{ cursor: string; done: boolean }>();
  const [action, setAction] = useState<"new" | StatementPartnerLink>();
  const [share, setShare] = useState<{ label: string; url: string }>();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadRevision, setLoadRevision] = useState(0);
  const sort = useStatementSort("partnerLinks", keys, "expiresAt");

  useEffect(() => {
    const abort = new AbortController();
    statementRequest<Page>("/partner-links", { signal: abort.signal }).then(result => {
      setItems(result.items);
      setPage(result);
      setError("");
    }).catch(reason => { if (!abort.signal.aborted) setError(reason.message); });
    return () => abort.abort();
  }, [revision, loadRevision]);

  const loadMore = async () => {
    if (!page || page.done) return;
    setBusy(true);
    setError("");
    try {
      const next = await statementRequest<Page>(`/partner-links?${new URLSearchParams({ cursor: page.cursor })}`);
      setItems(current => [...current, ...next.items]);
      setPage(next);
    } catch (error) { setError(error instanceof Error ? error.message : "Links could not be loaded"); }
    finally { setBusy(false); }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      await statementRequest(`/partner-links/${id}`, { method: "DELETE" });
      setItems(rows => rows.map(row => row.id === id ? { ...row, revokedAt: Date.now() } : row));
      setAction(undefined);
    } catch (error) { setError(error instanceof Error ? error.message : "The link could not be revoked"); }
    finally { setBusy(false); }
  };

  const ordered = items.map(row => ({ ...row, companies: companyNames(row.companyIds), status: state(row) }))
    .sort((a, b) => sort.compare(a[sort.sort], b[sort.sort]));
  return <section className="statement-panel">
    <div className="statement-section-heading"><Button className="primary-button" onClick={() => setAction("new")}><Plus size={15} />Create link</Button></div>
    <ErrorMessage error={action ? "" : error} />
    <div className="table-wrap"><table className="data-table"><thead><tr>
      {sort.head("label", "Link")}{sort.head("companies", "Companies")}{sort.head("expiresAt", "Expires")}{sort.head("status", "Status")}<th>Actions</th>
    </tr></thead><tbody>{ordered.map(row => <tr key={row.id}>
      <td>{row.label}</td><td>{row.companies}</td><td><time dateTime={new Date(row.expiresAt).toISOString()}>{new Date(row.expiresAt).toLocaleDateString()}</time></td><td>{row.status}</td>
      <td>{row.status === "Active" && <Button variant="outline" size="sm" onClick={() => { setError(""); setAction(row); }}>Revoke link</Button>}</td>
    </tr>)}{!items.length && <tr><td colSpan={5} className="statement-empty">{page ? "No partner review links yet." : "Loading links…"}</td></tr>}</tbody></table></div>
    {page && !page.done && <div className="statement-list-coverage"><Button variant="outline" disabled={busy} onClick={() => void loadMore()}>Load more links</Button></div>}
    {action === "new" && <CreatePartnerLink onClose={() => setAction(undefined)} onCreated={result => {
      setAction(undefined); setShare(result); setCopied(false); setLoadRevision(value => value + 1);
    }} />}
    {action && action !== "new" && <StatementModal title="Revoke partner link" onClose={() => setAction(undefined)} busy={busy}>
      <p>Anyone using <strong>{action.label}</strong> will lose access immediately.</p><ErrorMessage error={error} />
      <div className="statement-dialog-footer"><Button variant="outline" disabled={busy} onClick={() => setAction(undefined)}>Cancel</Button>
        <Button variant="destructive" disabled={busy} onClick={() => void revoke(action.id)}>Revoke link</Button></div>
    </StatementModal>}
    {share && <StatementModal title="Share partner link" onClose={() => setShare(undefined)}>
      <p>Copy the link for {share.label}. It expires in {statementPartnerLinkDays} days.</p>
      <label>Partner review URL<Input readOnly value={share.url} onFocus={event => event.target.select()} /></label>
      <div className="statement-dialog-footer"><Button variant="outline" onClick={() => setShare(undefined)}>Done</Button>
        <Button className="primary-button" onClick={async event => {
          const input = event.currentTarget.closest("[role=dialog]")?.querySelector("input");
          try { await navigator.clipboard.writeText(share.url); setCopied(true); }
          catch { input?.focus(); input?.select(); }
        }}><Copy size={15} />{copied ? "Copied" : "Copy link"}</Button></div>
    </StatementModal>}
  </section>;
}

function CreatePartnerLink({ onClose, onCreated }: { onClose: () => void; onCreated: (link: StatementPartnerLink & { url: string }) => void }) {
  const [label, setLabel] = useState("");
  const [companyIds, setCompanyIds] = useState<StatementCompanyId[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try { onCreated(await statementRequest<StatementPartnerLink & { url: string }>("/partner-links", jsonRequest("POST", { label, companyIds }))); }
    catch (error) { setError(error instanceof Error ? error.message : "The link could not be created"); }
    finally { setBusy(false); }
  };
  return <StatementModal title="Create partner review link" onClose={onClose} busy={busy}>
    <form onSubmit={create}>
      <label>Link name<Input required value={label} maxLength={80} onChange={event => setLabel(event.target.value)} /></label>
      <fieldset className="statement-settings-group statement-partner-companies"><legend>Allowed companies</legend>
        {statementCompanies.map(company => <label key={company.id} className="statement-checkbox">
          <Checkbox checked={companyIds.includes(company.id)} onCheckedChange={checked => setCompanyIds(current => checked ? [...current, company.id] : current.filter(id => id !== company.id))} />{company.name}
        </label>)}
      </fieldset>
      <ErrorMessage error={error} />
      <div className="statement-dialog-footer"><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
        <SubmitButton busy={busy} disabled={!label.trim() || !companyIds.length}><Link2 size={15} />Create link</SubmitButton></div>
    </form>
  </StatementModal>;
}
