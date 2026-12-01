import { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useUrlState } from "@/lib/url-state";
import { formatInvoiceContactAddress, invoiceCompanyKey } from "../../../shared/statementInvoices";
import { statementCompanies, type StatementAddress, type StatementCompanyId } from "../../../shared/statements";
import { useStatementAccounts } from "./StatementAccountContext";
import { AddressEditor } from "./StatementSettings";
import { companyName } from "./StatementTransactions";
import { csvCell, downloadText, ErrorMessage, jsonRequest, StatementModal, statementRequest, SubmitButton, useStatementSort } from "./StatementUi";

type Company = { id: StatementCompanyId; name: string; legalName: string; shortName: string; address: string; revision: number };
type Overview = { companies: Company[]; contacts: StatementAddress[] };
type Scope = { companyId: StatementCompanyId; financialAccountId?: string };
type RecentTransaction = Scope & { name: string; description: string; date: string; creationTime: number };
type Counterparty = Pick<StatementAddress, "companyId" | "financialAccountId" | "name"> & {
  key: string; address: string; contact?: StatementAddress; latest?: RecentTransaction;
};
const counterpartyKey = (companyId: string, account: string | undefined, name: string) =>
  JSON.stringify([companyId, account ?? "", invoiceCompanyKey(name)]);

function addressCounterparties(contacts: StatementAddress[], transactions: RecentTransaction[]) {
  const rows = new Map<string, Counterparty>();
  const byName = new Map<string, string>();
  for (const contact of contacts) {
    const { _id: key, name, companyId, financialAccountId } = contact;
    rows.set(key, { key, contact, name, companyId, financialAccountId, address: formatInvoiceContactAddress(contact) });
    const matchingNames = [name, contact.invoiceName, ...contact.aliases ?? []];
    for (const value of matchingNames) if (value?.trim()) {
      const lookup = counterpartyKey(companyId, financialAccountId, value);
      if (value === name || !byName.has(lookup)) byName.set(lookup, key);
    }
  }
  for (const recent of transactions) {
    const { companyId, financialAccountId, name } = recent;
    const scopeKey = counterpartyKey(companyId, financialAccountId, name);
    const key = byName.get(scopeKey) ?? byName.get(counterpartyKey(companyId, undefined, name)) ?? byName.get(counterpartyKey("all", undefined, name)) ?? scopeKey;
    const row = rows.get(key) ?? { key, name, companyId, financialAccountId, address: "" };
    if (!row.latest || row.latest.date < recent.date || (row.latest.date === recent.date && row.latest.creationTime < recent.creationTime)) {
      rows.set(key, { ...row, latest: recent });
    }
  }
  return [...rows.values()];
}

async function scopeCounterparties(scope: Scope, signal: AbortSignal) {
  const params = new URLSearchParams({ companyId: scope.companyId });
  if (scope.financialAccountId) params.set("financialAccountId", scope.financialAccountId);
  const transactions: RecentTransaction[] = [];
  let after = "";
  for (;;) {
    params.set("after", after);
    const page = await statementRequest<{ rows: Omit<RecentTransaction, keyof Scope>[]; next: string | null }>(`/address-overview/counterparties?${params}`, { signal });
    transactions.push(...page.rows.map(row => ({ ...scope, ...row })));
    if (page.next === null) return transactions;
    if (page.next === after) throw new Error("Could not finish loading counterparties");
    after = page.next;
  }
}

export function StatementAddressOverview({ revision, canExport, onSaved }: { revision: number; canExport: boolean; onSaved: () => void }) {
  const accounts = useStatementAccounts();
  const [overview, setOverview] = useState<Overview>();
  const [transactions, setTransactions] = useState<RecentTransaction[]>();
  const [error, setError] = useState(""), [transactionsError, setTransactionsError] = useState(""), [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [editCompany, setEditCompany] = useState<Company>(), [editCounterparty, setEditCounterparty] = useState<Counterparty>();
  const [search, setSearch] = useUrlState("overviewSearch", ""), [missing, setMissing] = useUrlState("overviewMissing", "no", { allowedValues: ["no", "yes"] });
  const [page, setPage] = useState(0);
  const scopesKey = JSON.stringify([
    ...statementCompanies.map(company => ({ companyId: company.id })),
    ...accounts.map(account => ({ companyId: account.companyId, financialAccountId: account.id })),
  ]);

  useEffect(() => {
    const request = new AbortController();
    setError("");
    void statementRequest<Overview>("/address-overview", { signal: request.signal }).then(setOverview)
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  }, [revision]);

  useEffect(() => {
    const request = new AbortController();
    setTransactions(undefined);
    setTransactionsError("");
    const scopes = JSON.parse(scopesKey) as Scope[];
    void Promise.all(scopes.map(scope => scopeCounterparties(scope, request.signal))).then(results => {
      if (!request.signal.aborted) setTransactions(results.flat());
    }).catch(error => { if (!request.signal.aborted) setTransactionsError(error.message); });
    return () => request.abort();
  }, [scopesKey]);

  useEffect(() => setPage(0), [search, missing]);
  const counterparties = useMemo(() => addressCounterparties(overview?.contacts ?? [], transactions ?? []), [overview, transactions]);
  const companySort = useStatementSort("overviewCompanies", ["name", "legalName", "shortName", "address"] as const, "name", "asc");
  const counterpartySort = useStatementSort("overviewCounterparties", ["name", "scope", "address", "date", "description"] as const, "name", "asc");
  const scopeName = (row: Counterparty) => row.companyId === "all" ? "All companies" : companyName(row.financialAccountId ?? row.companyId, accounts);
  const searchTerm = invoiceCompanyKey(search);
  const matches = (address: string, fields: Array<string | undefined>) =>
    (missing !== "yes" || !address.trim()) && invoiceCompanyKey([address, ...fields].join(" ")).includes(searchTerm);
  const companies = (overview?.companies ?? []).filter(row => matches(row.address, [row.name, row.legalName, row.shortName]))
    .sort((a, b) => companySort.compare(a[companySort.sort], b[companySort.sort]));
  const compareCounterparty = (row: Counterparty) => {
    switch (counterpartySort.sort) {
      case "scope": return scopeName(row);
      case "date": return row.latest?.date;
      case "description": return row.latest?.description;
      default: return row[counterpartySort.sort];
    }
  };
  const parties = counterparties.filter(row => matches(row.address, [row.name, row.contact?.invoiceName, ...row.contact?.aliases ?? [], scopeName(row)]))
    .sort((a, b) => counterpartySort.compare(compareCounterparty(a), compareCounterparty(b)));
  const pageSize = 25, currentPage = Math.min(page, Math.max(0, Math.ceil(parties.length / pageSize) - 1));

  const exportCsv = async (section: "companies" | "counterparties") => {
    setExportError("");
    setExporting(true);
    try {
      await statementRequest<Overview>("/address-overview?export=1");
      const rows = section === "companies"
        ? [["Name", "Legal invoice name", "Short name", "Address"], ...companies.map(row => [row.name, row.legalName, row.shortName, row.address])]
        : [["Name", "Company / account", "Address", "Last description", "Last transaction date"], ...parties.map(row => [row.name, scopeName(row), row.address, row.latest?.description, row.latest?.date])];
      downloadText(`address-overview-${section}.csv`, "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n"), "text/csv;charset=utf-8");
    } catch (error) { setExportError(error instanceof Error ? error.message : "Addresses could not be exported"); }
    finally { setExporting(false); }
  };

  return <div className="statement-address-overview">
    <div className="statement-panel statement-contact-filters">
      <label>Search<Input aria-label="Search all addresses" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name or address" /></label>
      <label className="statement-checkbox"><Checkbox checked={missing === "yes"} onCheckedChange={checked => setMissing(checked ? "yes" : "no")} />Missing address only</label>
    </div>
    <ErrorMessage error={error || exportError} />
    {!overview && !error && <p role="status" className="statement-panel-empty">Loading addresses…</p>}
    {overview && <>
      <section className="statement-panel" aria-label="Our Companies">
        <div className="statement-section-heading"><h2>Our Companies</h2>
          <Button variant="outline" disabled={!canExport || exporting || !companies.length || Boolean(error)} onClick={() => void exportCsv("companies")}><Download size={15} />Export companies CSV</Button>
        </div>
        <div className="table-wrap"><table className="data-table"><thead><tr>
          {companySort.head("name", "Company")}{companySort.head("legalName", "Legal invoice name")}{companySort.head("shortName", "Short name")}{companySort.head("address", "Sender address")}<th>Actions</th>
        </tr></thead><tbody>{companies.map(row => <tr key={row.id}>
          <td>{row.name}</td><td>{row.legalName || "—"}</td><td>{row.shortName || "—"}</td><AddressCell value={row.address} />
          <td><Button variant="outline" size="sm" onClick={() => setEditCompany(row)}>Edit address</Button></td>
        </tr>)}</tbody></table></div>
        {!companies.length && <p className="statement-panel-empty">No companies match these filters.</p>}
      </section>
      <section className="statement-panel" aria-label="Counterparties">
        <div className="statement-section-heading"><h2>Counterparties</h2>
          <Button variant="outline" disabled={!canExport || exporting || !transactions || !parties.length || Boolean(error)} onClick={() => void exportCsv("counterparties")}><Download size={15} />Export counterparties CSV</Button>
        </div>
        <ErrorMessage error={transactionsError} />
        {!transactions && !transactionsError && <p role="status" className="statement-panel-empty">Loading counterparty transactions…</p>}
        <div className="table-wrap"><table className="data-table"><thead><tr>
          {counterpartySort.head("name", "Counterparty")}{counterpartySort.head("scope", "Company / account")}{counterpartySort.head("address", "Address")}{counterpartySort.head("date", "Last transaction")}{counterpartySort.head("description", "Last description")}<th>Actions</th>
        </tr></thead><tbody>{parties.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(row => <tr key={row.key}>
          <td>{row.name}</td><td>{scopeName(row)}</td><AddressCell value={row.address} /><td>{row.latest?.date || "—"}</td><td>{row.latest?.description || "—"}</td>
          <td><Button variant="outline" size="sm" onClick={() => setEditCounterparty(row)}>{row.address ? "Edit address" : "Add address"}</Button></td>
        </tr>)}</tbody></table></div>
        {transactions && !parties.length && <p className="statement-panel-empty">No counterparties match these filters.</p>}
        {parties.length > 0 && <div className="statement-pagination"><span>{parties.length} counterparties</span>
          <Button variant="outline" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
          <Button variant="outline" size="sm" disabled={(currentPage + 1) * pageSize >= parties.length} onClick={() => setPage(currentPage + 1)}>Next</Button>
        </div>}
      </section>
    </>}
    {editCompany && <CompanyAddressEditor company={editCompany} onClose={() => setEditCompany(undefined)} onSaved={onSaved} />}
    {editCounterparty && <AddressEditor entry={editCounterparty.contact} initialContact={editCounterparty} companyId={editCounterparty.companyId} onClose={() => setEditCounterparty(undefined)} onSaved={onSaved} />}
  </div>;
}

function AddressCell({ value }: { value: string }) {
  return <td className="statement-overview-address">{value || <span className="statement-missing-address">Missing address</span>}</td>;
}

function CompanyAddressEditor({ company, onSaved, onClose }: { company: Company; onSaved: () => void; onClose: () => void }) {
  const [draft, setDraft] = useState({ legalName: company.legalName, shortName: company.shortName, address: company.address });
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  return <StatementModal title={`Edit sender address · ${company.name}`} onClose={onClose} busy={busy}>
    <form onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      setError("");
      try {
        await statementRequest("/address-overview/company", jsonRequest("PATCH", { ...draft, companyId: company.id, revision: company.revision }));
        onSaved();
        onClose();
      } catch (error) { setError(error instanceof Error ? error.message : "Sender address could not be saved"); }
      finally { setBusy(false); }
    }}>
      <div className="statement-fields">
        <label>Legal invoice name<Input maxLength={250} value={draft.legalName} onChange={event => setDraft({ ...draft, legalName: event.target.value })} /></label>
        <label>Short name<Input maxLength={120} value={draft.shortName} onChange={event => setDraft({ ...draft, shortName: event.target.value })} /></label>
        <label className="statement-field-full">Sender address<Textarea aria-label="Sender address" maxLength={2000} rows={4} value={draft.address} onChange={event => setDraft({ ...draft, address: event.target.value })} /></label>
      </div>
      <ErrorMessage error={error} />
      <div className="statement-dialog-footer"><SubmitButton busy={busy}>Save sender address</SubmitButton></div>
    </form>
  </StatementModal>;
}
