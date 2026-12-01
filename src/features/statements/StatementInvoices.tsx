import { useEffect, useRef, useState } from "react";
import { useStatementAccounts } from "./StatementAccountContext";
import { TransactionReview } from "./StatementDocuments";
import { FileText, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoPopover } from "@/components/ui/finance-visuals";
import { statementCompanies, statementContext, type StatementAddress, type StatementCompletion } from "../../../shared/statements";
import { applySavedInvoiceDetails, matchingInvoiceAddress, validateInvoicePair, invoiceSelectionLimit, invoiceTotals, validateInvoiceGenerationOptions, type InvoiceGenerationOptions, type InvoiceDraft, type InvoicePairProfile, type InvoicePairDetails, type InvoiceTemplateLayout } from "../../../shared/statementInvoices";
import { companyName, decimalAmount, type StatementTransaction } from "./StatementTransactions";
import { ErrorMessage, SelectField, StatementCompletionUndo, StatementModal, SubmitButton, jsonRequest, statementRequest, useStatementSort } from "./StatementUi";
import { matchingInvoiceProfile, type InvoiceSetup } from "./InvoiceCompanyDetails";
import { ContactReferences } from "./StatementContactReferences";
import { InvoiceGenerationFields, emptyInvoiceGenerationChoice } from "./InvoiceGenerationOptions";
type Example = { id: string; companyId: string; issuerName: string; fileName: string; layout: InvoiceTemplateLayout | null; approved: boolean; analysisState?: "reading" | "failed" | "done"; analysisLeaseUntil?: number; analysisError?: string };
const exampleStatus = (row: Example) => row.approved ? "Yes" : row.analysisState === "reading" ? "AI is reading" : row.analysisState === "failed" ? "Needs retry" : "Needs checking";
type SavedInvoice = { id: string; state: string; revision: number; error?: string; leaseUntil: number; draft: InvoiceDraft; layout: InvoiceTemplateLayout; sources: Array<{ transactionId: string; amount: string; date: string }>; completions?: StatementCompletion[] };
async function pdfBlob(path: string, options?: RequestInit) { const response = await fetch(`/api/statements${path}`, options); if (!response.ok) throw new Error((await response.json()).message ?? "PDF could not be created"); return URL.createObjectURL(await response.blob()); }
function PdfPreview({ url, onClose }: { url: string; onClose: () => void }) { return <StatementModal wide title="Check invoice PDF" onClose={onClose}><div className="row-actions"><a href={url} download="invoice-preview.pdf">Download preview</a></div><iframe title="Invoice PDF preview" src={url} className="statement-invoice-pdf" /></StatementModal>; }
export function InvoiceExamples({ companyId, revision, onSaved, addresses }: { companyId: string; revision: number; onSaved: () => void; addresses: StatementAddress[] }) {
  const [examples, setExamples] = useState<Example[]>([]), [selected, setSelected] = useState(companyId === "all" ? "" : companyId), [editing, setEditing] = useState<Example | null>(null);
  const [issuerName, setIssuerName] = useState(companyId === "all" ? "" : companyName(companyId));
  const issuerOptions = [...new Set([companyName(selected), ...addresses.filter(a => !a.reviewNote && (a.companyId === "all" || a.companyId === selected)).map(a => a.invoiceName || a.name)])].filter(name => name !== "No company").sort();
  const [file, setFile] = useState<File | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const sort = useStatementSort("invoiceExamples", ["issuerName", "fileName", "approved"] as const, "issuerName", "asc");
  useEffect(() => { const abort = new AbortController(); void statementRequest<Example[]>("/invoice-examples", { signal: abort.signal }).then(setExamples).catch(e => { if (!abort.signal.aborted) setError(e.message); }); return () => abort.abort(); }, [revision]);
  useEffect(() => { if (!examples.some(row => row.analysisState === "reading")) return; const timer = window.setTimeout(() => { void statementRequest<Example[]>("/invoice-examples").then(setExamples).catch(e => setError(e.message)); }, 5000); return () => window.clearTimeout(timer); }, [examples]);
  const readAgain = async (id: string) => { setBusy(true); setError(""); try { const result = await statementRequest<{ id: string; message?: string }>(`/invoice-examples/${id}/read`, { method: "POST" }); const rows = await statementRequest<Example[]>("/invoice-examples"); setExamples(rows); setError(result.message ?? ""); const found = rows.find(row => row.id === id); if (found?.layout) setEditing(found); onSaved(); } catch (e) { setError(e instanceof Error ? e.message : "Example could not be read"); } finally { setBusy(false); } };
  return <section className="statement-panel statement-invoice-section"><div className="statement-section-heading"><h2>Invoice examples</h2><InfoPopover label="How invoice examples work">Keep a text-based invoice example up to 5 MB as a reference. Generation uses the company’s approved document design. Supplier examples do not authorize using their branding or issuing documents on their behalf.</InfoPopover></div><ErrorMessage error={error} /><div className="table-wrap"><table className="data-table"><thead><tr>{sort.head("issuerName", "Invoice from")}{sort.head("fileName", "Example PDF")}{sort.head("approved", "Ready to use")}<th>Actions</th></tr></thead><tbody>{[...examples].sort((a, b) => sort.compare(sort.sort === "approved" ? exampleStatus(a) : a[sort.sort], sort.sort === "approved" ? exampleStatus(b) : b[sort.sort])).map(row => <tr key={row.id}><td>{row.issuerName}</td><td>{row.fileName}</td><td>{exampleStatus(row)}</td><td>{row.layout ? <Button variant="outline" size="sm" onClick={() => setEditing(row)}>Check layout</Button> : <Button variant="outline" size="sm" disabled={busy || (row.analysisLeaseUntil ?? 0) > Date.now()} onClick={() => void readAgain(row.id)}>Read again</Button>}{row.analysisError && <InfoPopover label="Why the example needs retrying">{row.analysisError}</InfoPopover>}</td></tr>)}{!examples.length && <tr><td colSpan={4} className="statement-empty">Upload a company’s invoice example to start.</td></tr>}</tbody></table></div><form className="statement-invoice-upload" onSubmit={async event => { event.preventDefault(); if (!file) return; setBusy(true); setError(""); try { const form = new FormData(); form.set("companyId", selected); form.set("issuerName", issuerName); form.set("file", file); const result = await statementRequest<{ id: string; message?: string }>("/invoice-examples", { method: "POST", body: form }); const rows = await statementRequest<Example[]>("/invoice-examples"); setExamples(rows); const found = rows.find(row => row.id === result.id); setEditing(found?.layout ? found : null); setError(result.message ?? ""); onSaved(); } catch (e) { setError(e instanceof Error ? e.message : "Example could not be read"); } finally { setBusy(false); } }}><SelectField label="Workspace" value={selected} onChange={value => { setSelected(value); setIssuerName(companyName(value)); }} options={[{ value: "", label: "Choose company" }, ...statementCompanies.map(c => ({ value: c.id, label: c.name }))]} /><SelectField label="Invoice from" value={issuerName} onChange={setIssuerName} options={[{ value: "", label: "Choose company" }, ...issuerOptions.map(name => ({ value: name, label: name }))]} /><label>Example invoice PDF<Input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={event => setFile(event.target.files?.[0] ?? null)} /></label><SubmitButton busy={busy} disabled={!file || !selected || !issuerName}>Read example with AI</SubmitButton></form>{editing && <ExampleEditor example={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}</section>;
}
function ExampleEditor({ example, onClose, onSaved }: { example: Example; onClose: () => void; onSaved: () => void }) {
  const [layout, setLayout] = useState(example.layout!), [checked, setChecked] = useState(false), [previewed, setPreviewed] = useState(false), [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const change = (next: InvoiceTemplateLayout) => { setLayout(next); setChecked(false); setPreviewed(false); };
  return <StatementModal title={`Invoice example · ${example.issuerName}`} busy={busy} onClose={onClose}><a href={`/api/statements/invoice-examples/${example.id}/file`} target="_blank" rel="noreferrer">Open original example</a><div className="statement-fields"><label className="statement-field-full">Company details<Textarea rows={5} value={layout.sellerDetails} onChange={e => change({ ...layout, sellerDetails: e.target.value })} /></label>{(!layout.copy || layout.copy.fields.some(f => f.key === "payment")) && <label className="statement-field-full">Payment details<Textarea rows={4} value={layout.paymentDetails} onChange={e => change({ ...layout, paymentDetails: e.target.value })} /></label>}</div>{layout.copy && <details><summary>Adjust text positions</summary><div className="statement-fields">{layout.copy.fields.map((field, index) => <fieldset key={field.key}><legend>{field.key}</legend>{(["x", "y", "width", "height", "fontSize"] as const).map(key => <label key={key}>{key === "x" ? "From left" : key === "y" ? "From top" : key === "fontSize" ? "Text size" : key}<Input type="number" step="0.5" value={field[key]} onChange={e => change({ ...layout, copy: { ...layout.copy!, fields: layout.copy!.fields.map((f, i) => i === index ? { ...f, [key]: Number(e.target.value) } : f) } })} /></label>)}</fieldset>)}</div></details>}<ErrorMessage error={error} /><label className="statement-checkbox"><Checkbox checked={checked} disabled={!previewed} onCheckedChange={v => setChecked(Boolean(v))} />I checked the preview. The company details are correct, and no old customer, invoice number or amounts remain.</label><div className="statement-dialog-footer"><Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); setError(""); try { setPreview(await pdfBlob(`/invoice-examples/${example.id}/preview`, jsonRequest("POST", { layout }))); setPreviewed(true); } catch (e) { setError(e instanceof Error ? e.message : "Preview failed"); } finally { setBusy(false); } }}>Preview new layout</Button><Button disabled={busy || !checked || !previewed} onClick={async () => { setBusy(true); setError(""); try { await statementRequest(`/invoice-examples/${example.id}`, jsonRequest("PATCH", { layout, confirmed: true })); onSaved(); onClose(); } catch (e) { setError(e instanceof Error ? e.message : "Example could not be saved"); } finally { setBusy(false); } }}>Save company example</Button></div>{preview && <PdfPreview url={preview} onClose={() => setPreview("")} />}</StatementModal>;
}
type GenerateProps = { rows: StatementTransaction[]; onClose: () => void; onSaved: () => void; generationOptions?: InvoiceGenerationOptions };
export function CreateAiInvoice({ mode, ...props }: GenerateProps & { mode: "review" | "selection" }) {
  return mode === "review" ? <SingleAiInvoice {...props} /> : <BulkAiInvoices {...props} />;
}

type BulkInvoiceResult = {
  row: StatementTransaction;
  outcome: "success" | "pending" | "skipped" | "failed";
  message: string;
  id?: string;
  needsDetails?: boolean;
  completion?: StatementCompletion;
};
function BulkAiInvoices({ rows, onClose, onSaved }: GenerateProps) {
  const started = useRef(false), stop = useRef(false);
  const [results, setResults] = useState<BulkInvoiceResult[]>([]);
  const [busy, setBusy] = useState(true), [correct, setCorrect] = useState<StatementTransaction | null>(null);
  const [sales, setSales] = useState(() => rows.filter(row => row.direction === "in" && row.generatedInvoiceState !== "ready"));
  const [choices, setChoices] = useState(emptyInvoiceGenerationChoice);
  const [options, setOptions] = useState<InvoiceGenerationOptions>(), [error, setError] = useState("");

  async function generate(selection: StatementTransaction[], generationOptions?: InvoiceGenerationOptions) {
    stop.current = false;
    setBusy(true);
    for (const row of selection) {
      let result: BulkInvoiceResult;
      if (stop.current) {
        result = { row, outcome: "skipped", message: "Stopped by user" };
      } else if (row.generatedInvoiceId && row.generatedInvoiceState === "ready") {
        result = { row, outcome: "success", message: row.generatedInvoiceNumber ?? "Existing document", id: row.generatedInvoiceId };
      } else {
        try {
          const saved = await statementRequest<SavedInvoice | { correctionRequired: true }>("/created-invoices/one-click", jsonRequest("POST", {
            requestId: crypto.randomUUID(), ids: [row._id], generationOptions,
          }));
          if ("correctionRequired" in saved) {
            result = { row, outcome: "skipped", message: "Approved company details required", needsDetails: true };
          } else if (saved.state === "ready") {
            result = { row, outcome: "success", message: saved.draft.number, id: saved.id, completion: saved.completions?.find(completion => completion.transactionId === row._id) };
            onSaved();
          } else {
            result = { row, outcome: saved.state === "failed" ? "failed" : "pending", message: saved.error || saved.draft.number };
            onSaved();
          }
        } catch (error) {
          result = { row, outcome: "failed", message: error instanceof Error ? error.message : "Generation failed" };
        }
      }
      setResults(current => [...current, result]);
    }
    setBusy(false);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void generate(rows.filter(row => row.direction === "out" || row.generatedInvoiceState === "ready"));
  }, []);

  return <StatementModal title="Generate selected documents" busy={busy} onClose={onClose}>
    <p role="status">{results.filter(r => r.outcome === "success").length} saved · {results.filter(r => r.outcome === "failed").length} failed · {results.filter(r => r.outcome === "skipped").length} skipped · {rows.length - results.length} remaining</p>
    {busy && <Button variant="outline" onClick={() => { stop.current = true; }}>Stop after current document</Button>}
    {results.length > 0 && <ol>{results.map(result => <li key={result.row._id}>
      {result.row.date} · {result.row.counterparty} · {result.outcome}: {result.message}
      {result.id && <a href={`/api/statements/created-invoices/${result.id}/file`} target="_blank" rel="noreferrer"> View</a>}
      {result.completion && <StatementCompletionUndo completion={result.completion} onSaved={onSaved} message="Completed" />}
      {result.needsDetails && <Button disabled={busy} variant="ghost" onClick={() => setCorrect(result.row)}>Correct details</Button>}
    </li>)}</ol>}
    {!busy && sales.length > 0 && <form onSubmit={event => {
      event.preventDefault();
      try {
        const next = validateInvoiceGenerationOptions(choices);
        setOptions(next);
        setSales([]);
        void generate(sales, next);
      } catch (error) {
        setError(error instanceof Error ? error.message : "Choose invoice options");
      }
    }}>
      <p>{sales.length === 1 ? "Choose tax and date options for the sales invoice." : `These options apply to ${sales.length} sales invoices.`}</p>
      <ErrorMessage error={error} />
      <InvoiceGenerationFields value={choices} onChange={value => { setChoices(value); setError(""); }} />
      <div className="statement-dialog-footer"><Button type="submit">Generate sales invoices</Button></div>
    </form>}
    {correct && <SingleAiInvoice rows={[correct]} onClose={() => setCorrect(null)} onSaved={onSaved} generationOptions={correct.direction === "in" ? options : undefined} />}
  </StatementModal>;
}
function SingleAiInvoice({ rows, onClose, onSaved, generationOptions }: GenerateProps) {
  const row = rows[0], sale = row.direction === "in";
  const [requestId] = useState(() => crypto.randomUUID());
  const [saved, setSaved] = useState<SavedInvoice | null>(null);
  const [setup, setSetup] = useState<InvoiceSetup | null>(null);
  const [details, setDetails] = useState<InvoicePairDetails | null>(null);
  const [choices, setChoices] = useState(emptyInvoiceGenerationChoice);
  const [remember, setRemember] = useState(false);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [editing, setEditing] = useState(false), [reviewing, setReviewing] = useState(false);
  const contact = setup && details ? matchingInvoiceAddress(setup.addresses, details.other.name) : undefined;
  const needsTaxChoices = sale && !generationOptions;
  const title = saved?.state === "ready" ? "Document saved" : needsTaxChoices && !saved ? "Choose invoice options" : sale ? "Create sales invoice" : "Create expense record";

  useEffect(() => {
    const request = new AbortController();
    const open = async () => {
      if (row.generatedInvoiceId && row.generatedInvoiceState === "ready") {
        setSaved(await statementRequest<SavedInvoice>(`/created-invoices/${row.generatedInvoiceId}`, { signal: request.signal }));
        return;
      }
      const setup = await statementRequest<InvoiceSetup>("/created-invoices/setup", { ...jsonRequest("POST", { ids: [row._id] }), signal: request.signal });
      const initial = {
        ours: { name: companyName(row.companyId), address: "", vat: "" },
        other: { name: row.counterparty ?? "", address: "", vat: "" },
        description: row.description.slice(0, 500),
      };
      const prefilled = applySavedInvoiceDetails(setup, initial);
      setDetails({ ...prefilled, ours: setup.legalIssuer ?? prefilled.ours });
      setSetup(setup);
    };
    void open().catch(error => { if (!request.signal.aborted) setError(error.message); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [row._id, row.companyId, row.counterparty, row.description, row.generatedInvoiceId, row.generatedInvoiceState]);

  useEffect(() => {
    if (!saved || !(saved.state === "preparing" || saved.state === "draft" && saved.leaseUntil > Date.now())) return;
    const timer = window.setTimeout(() => { void statementRequest<SavedInvoice>(`/created-invoices/${saved.id}`).then(setSaved).catch(error => setError(error.message)); }, 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const generate = async () => {
    if (!details || !setup) return;
    setBusy(true);
    setError("");
    try {
      const options = needsTaxChoices ? validateInvoiceGenerationOptions(choices) : generationOptions;
      const reviewed = validateInvoicePair(details);
      const document = await statementRequest<SavedInvoice>("/created-invoices", jsonRequest("POST", {
        requestId, generationOptions: options, ids: [row._id], plainDetails: reviewed, remember,
        profileRevision: remember ? matchingInvoiceProfile(setup, reviewed.other.name)?.revision ?? 0 : undefined,
        contactVersion: remember ? contact?.version ?? "" : undefined,
        draft: { number: "", date: row.date, dueDate: "", customer: "", customerAddress: "", currency: row.currency, taxMode: "included", notes: "", lines: [] },
      }));
      setSaved(document);
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Document generation failed");
    } finally { setBusy(false); }
  };
  if (reviewing) return <TransactionReview documents={[]} transaction={row} onClose={() => setReviewing(false)} onSaved={() => { onSaved(); onClose(); }} />;
  if (editing && saved) return <InvoiceEditor id={saved.id} onClose={onClose} onSaved={onSaved} />;
  return <StatementModal title={title} busy={busy} onClose={onClose}>
    {(loading || busy) && <p role="status">{loading ? "Loading saved invoice details…" : "Preparing document…"}</p>}
    <ErrorMessage error={error || saved?.error || ""} />
    {error && <div className="row-actions"><Button variant="outline" onClick={() => setReviewing(true)}>Review transaction</Button>{sale && <a href={`/?company=${encodeURIComponent(row.financialAccountId || row.companyId || "all")}&view=settings`}>Set up company invoices</a>}</div>}
    {setup && details && !saved && <form onSubmit={event => { event.preventDefault(); void generate(); }}>
      <p className="statement-muted">{row.date} · {decimalAmount(row.amountMinor, row.currency)} {row.currency}</p>
      <fieldset disabled={busy} className="statement-fields">
        {(["ours", "other"] as const).map(side => <fieldset key={side}>
          <legend>{side === "ours" ? "Legal issuer" : "Counterparty"}</legend>
          <label>Name<Input required disabled={side === "ours" && Boolean(setup.legalIssuer)} maxLength={250} value={details[side].name} onChange={event => {
            const name = event.target.value;
            const next = { ...details, [side]: { name, address: "", vat: "" } };
            setDetails(side === "other" ? applySavedInvoiceDetails(setup, { ...next, description: row.description.slice(0, 500) }, new Set(["ours.name", "ours.address", "ours.vat", "other.name"])) : next);
          }} /></label>
          <label>Verified address<Textarea required rows={3} disabled={side === "ours" && Boolean(setup.legalIssuer)} maxLength={600} value={details[side].address} onChange={event => setDetails({ ...details, [side]: { ...details[side], address: event.target.value } })} /></label>
        </fieldset>)}
        <label className="statement-field-full">Description<Textarea aria-label="Description" rows={2} maxLength={500} value={details.description} placeholder={row.description} onChange={event => setDetails({ ...details, description: event.target.value })} /></label>
        <SelectField label="Changes to invoice details" value={remember ? "remember" : "once"} onChange={value => setRemember(value === "remember")} options={[{ value: "once", label: "Use once" }, { value: "remember", label: "Save for next time" }]} />
      </fieldset>
      {needsTaxChoices && <InvoiceGenerationFields value={choices} onChange={setChoices} disabled={busy} />}
      {contact?.referenceContactId && <fieldset disabled={busy}><ContactReferences key={contact.referenceContactId} id={contact.referenceContactId} canOpen={setup.canDownloadReferences} /></fieldset>}
      <div className="statement-dialog-footer"><SubmitButton busy={busy}>Generate and save</SubmitButton></div>
    </form>}
    {saved && <><p role="status">{saved.state === "ready" ? `${saved.draft.number} is saved.` : `Document status: ${saved.state}`}</p><InvoiceCompletions saved={saved} onSaved={onSaved} /><div className="statement-dialog-footer">{saved.state === "ready" && <><a href={`/api/statements/created-invoices/${saved.id}/file`} target="_blank" rel="noreferrer">View</a><a href={`/api/statements/created-invoices/${saved.id}/file?download=1`} download>Download</a></>}<Button variant="outline" onClick={() => setEditing(true)}>Edit / history</Button></div></>}
  </StatementModal>;
}

function InvoiceCompletions({ saved, onSaved }: { saved: SavedInvoice; onSaved: () => void }) {
  const completions = saved.completions;
  if (!completions?.length) return null;
  return <div>{completions.map(completion => {
    const source = saved.sources.find(source => source.transactionId === completion.transactionId);
    const message = completions.length > 1 && source ? `${source.date} · ${source.amount} ${saved.draft.currency} · Completed` : "Transaction completed.";
    return <StatementCompletionUndo key={`${completion.transactionId}:${completion.revision}`} completion={completion} onSaved={onSaved} message={message} />;
  })}</div>;
}
function InvoiceFields({ draft, change, disabled = false, showCustomer = true, automaticNumber = false }: { draft: InvoiceDraft; change: (v: InvoiceDraft) => void; disabled?: boolean; showCustomer?: boolean; automaticNumber?: boolean }) {
  return <fieldset disabled={disabled} className="statement-fields"><label>Invoice number<Input required={!automaticNumber} placeholder={automaticNumber ? "Automatic" : undefined} maxLength={80} value={draft.number} onChange={e => change({ ...draft, number: e.target.value })} /></label><label>Invoice date<Input required type="date" value={draft.date} onChange={e => change({ ...draft, date: e.target.value })} /></label><label>Due date<Input type="date" value={draft.dueDate} onChange={e => change({ ...draft, dueDate: e.target.value })} /></label>{showCustomer && <><label>Customer name<Input required maxLength={250} value={draft.customer} onChange={e => change({ ...draft, customer: e.target.value })} /></label><label className="statement-field-full">Customer address<Textarea required maxLength={1000} rows={3} value={draft.customerAddress} onChange={e => change({ ...draft, customerAddress: e.target.value })} /></label><label>Customer VAT number (if any)<Input maxLength={80} value={draft.customerVat ?? ""} onChange={e => change({ ...draft, customerVat: e.target.value })} /></label></>}<label className="statement-field-full">Invoice notes<Textarea maxLength={1500} rows={2} value={draft.notes} onChange={e => change({ ...draft, notes: e.target.value })} /></label></fieldset>;
}
export function CreatedInvoices({ companyId, revision, onSaved }: { companyId: string; revision: number; onSaved: () => void }) {
  const accounts=useStatementAccounts(), context=statementContext(companyId);
  type Row = { id: string; companyId: string; financialAccountId?:string; number: string; documentType: "sales_invoice" | "internal_support"; customer: string; state: string; createdAt: number };
  const [data, setData] = useState<{ invoices: Row[]; truncated: boolean }>({ invoices: [], truncated: false }), [editing, setEditing] = useState<string | null>(null), [error, setError] = useState("");
  const sort = useStatementSort("createdInvoices", ["number", "documentType", "companyId", "customer", "state", "createdAt"] as const, "createdAt");
  useEffect(() => { const abort = new AbortController(); void statementRequest<typeof data>("/created-invoices", { signal: abort.signal }).then(setData).catch(e => { if (!abort.signal.aborted) setError(e.message); }); return () => abort.abort(); }, [revision]);
  return <section className="statement-panel"><div className="statement-section-heading"><h2>Created invoices</h2><InfoPopover label="Create an invoice">Choose Generate AI Invoice from Transactions. Approved company details and designs are reused.</InfoPopover></div><ErrorMessage error={error} /><div className="table-wrap"><table className="data-table"><thead><tr>{sort.head("number", "Invoice number")}{sort.head("documentType", "Type")}{sort.head("companyId", "Company")}{sort.head("customer", "Customer")}{sort.head("state", "Status")}{sort.head("createdAt", "Created")}<th>Actions</th></tr></thead><tbody>{data.invoices.filter(r => companyId === "all" || r.companyId === context.companyId && (!context.financialAccountId || r.financialAccountId===context.financialAccountId)).sort((a, b) => sort.compare(a[sort.sort], b[sort.sort])).map(row => <tr key={row.id}><td>{row.number}</td><td>{row.documentType === "internal_support" ? "Internal record" : "Sales invoice"}</td><td>{companyName(row.financialAccountId||row.companyId,accounts)}</td><td>{row.customer}</td><td>{row.state === "ready" ? "Ready" : row.state === "discarded" ? "Discarded" : row.state === "failed" ? "Needs retry" : row.state === "preparing" ? "AI is working" : "Draft"}</td><td>{new Date(row.createdAt).toLocaleDateString()}</td><td><Button variant="outline" size="sm" onClick={() => setEditing(row.id)}>Open</Button></td></tr>)}{!data.invoices.length && <tr><td colSpan={7} className="statement-empty">Select transactions to create your first invoice.</td></tr>}</tbody></table></div>{data.truncated && <p className="statement-warning">The 100 newest invoices are shown.</p>}{editing && <InvoiceEditor id={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}</section>;
}
export function InvoiceEditor({ id: initialId, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [generationChoices,setGenerationChoices]=useState(emptyInvoiceGenerationChoice);
  const [id,setId]=useState(initialId),[versions,setVersions]=useState<Array<{id:string;number:string;state:string;createdAt:number;actor:string;file:boolean}>>([]),[regenerating,setRegenerating]=useState(false),[description,setDescription]=useState("");
  useEffect(()=>{void statementRequest<typeof versions>(`/created-invoices/${id}/history`).then(setVersions).catch(e=>setError(e.message));},[id]);
  const [saved, setSaved] = useState<SavedInvoice | null>(null), [draft, setDraft] = useState<InvoiceDraft | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [preview, setPreview] = useState(""), [previewRevision, setPreviewRevision] = useState(0), [checked, setChecked] = useState(false);
  const sort = useStatementSort("invoiceLines", ["description", "amount", "taxPercent"] as const, "description", "asc");
  const accept = (row: SavedInvoice) => { setSaved(row); setDraft(row.draft); setChecked(false); };
  useEffect(() => { const abort = new AbortController(); void statementRequest<SavedInvoice>(`/created-invoices/${id}`, { signal: abort.signal }).then(accept).catch(e => { if (!abort.signal.aborted) setError(e.message); }); return () => abort.abort(); }, [id]);
  useEffect(() => { if (!saved || !(saved.state === "preparing" || saved.state === "draft" && saved.leaseUntil > Date.now())) return; const timer = window.setTimeout(() => { void statementRequest<SavedInvoice>(`/created-invoices/${id}`).then(accept).catch(e => setError(e.message)); }, 5000); return () => window.clearTimeout(timer); }, [saved, id]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  if (!saved || !draft) return <StatementModal title="Invoice" onClose={onClose}><ErrorMessage error={error} /><Loader2 className="spin" /></StatementModal>;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved.draft), editable = saved.state === "draft";
  let totals; try { totals = invoiceTotals(draft); } catch { totals = null; }
  const change = (v: InvoiceDraft) => { setDraft(v); setChecked(false); setPreviewRevision(0); };
  const action = async (fn: () => Promise<void>) => { setBusy(true); setError(""); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Invoice action failed"); } finally { setBusy(false); } };
  return <StatementModal wide title={`Invoice ${draft.number}`} busy={busy} onClose={onClose}><ErrorMessage error={error || saved.error || ""} /><InvoiceCompletions saved={saved} onSaved={onSaved} />{saved.state === "preparing" && <p role="status">AI is preparing your draft. Your selection is saved.</p>}{(saved.state === "failed" || (saved.state === "preparing" && saved.leaseUntil < Date.now())) && <Button disabled={busy} onClick={() => void action(async () => { accept(await statementRequest<SavedInvoice>(`/created-invoices/${id}/generate`, { method: "POST" })); onSaved(); })}>Try AI again</Button>}<InvoiceFields draft={draft} change={change} disabled={!editable || busy} /><SelectField label="Line amounts" disabled={!editable || busy} value={draft.taxMode} onChange={v => change({ ...draft, taxMode: v as InvoiceDraft["taxMode"] })} options={[{ value: "included", label: "Already include tax" }, { value: "added", label: "Add tax on top" }]} /><div className="table-wrap statement-invoice-lines"><table className="data-table"><thead><tr>{sort.head("description", "Description")}{sort.head("amount", `Amount (${draft.currency})`)}{sort.head("taxPercent", "Tax %")}</tr></thead><tbody>{[...draft.lines].sort((a, b) => sort.sort === "description" ? sort.compare(a.description, b.description) : sort.compare(Number(a[sort.sort]), Number(b[sort.sort]))).map(line => <tr key={line.transactionId}><td><Textarea aria-label={`Description for ${line.transactionId}`} rows={2} disabled={!editable || busy} value={line.description} onChange={e => change({ ...draft, lines: draft.lines.map(l => l.transactionId === line.transactionId ? { ...l, description: e.target.value } : l) })} /></td><td><Input aria-label={`Amount for ${line.transactionId}`} disabled={!editable || busy} value={line.amount} onChange={e => change({ ...draft, lines: draft.lines.map(l => l.transactionId === line.transactionId ? { ...l, amount: e.target.value } : l) })} /><small>Selected: {saved.sources.find(s => s.transactionId === line.transactionId)?.amount}</small></td><td><Input aria-label={`Tax for ${line.transactionId}`} disabled={!editable || busy} value={line.taxPercent} onChange={e => change({ ...draft, lines: draft.lines.map(l => l.transactionId === line.transactionId ? { ...l, taxPercent: e.target.value } : l) })} /></td></tr>)}</tbody></table></div>{totals && <div className="statement-preview-totals"><span>Before tax: {totals.net}</span><span>Tax: {totals.tax}</span><strong>Total: {draft.currency} {totals.total}</strong></div>}<div className="statement-dialog-footer"><div className="row-actions">{["draft", "failed"].includes(saved.state) && <Button variant="ghost" disabled={busy} onClick={() => void action(async () => { accept(await statementRequest<SavedInvoice>(`/created-invoices/${id}/discard`, { method: "POST" })); onSaved(); })}>Discard draft</Button>}{editable && <><Button variant="outline" disabled={busy || !dirty} onClick={() => void action(async () => { accept(await statementRequest<SavedInvoice>(`/created-invoices/${id}`, jsonRequest("PATCH", { revision: saved.revision, draft }))); onSaved(); })}>Save changes</Button><Button variant="outline" disabled={busy || dirty} onClick={() => void action(async () => { setPreview(await pdfBlob(`/created-invoices/${id}/preview`)); setPreviewRevision(saved.revision); })}><FileText size={15} />Preview PDF</Button></>}{busy && <Loader2 size={16} className="spin" />}</div>{editable && <Button disabled={busy || dirty} onClick={() => void action(async () => { accept(await statementRequest<SavedInvoice>(`/created-invoices/${id}/finalize`, jsonRequest("POST", { revision: saved.revision, confirmed: true }))); onSaved(); })}>Save final invoice</Button>}{["ready", "stale", "superseded", "cancelled"].includes(saved.state) && <a href={`/api/statements/created-invoices/${id}/file?download=1`} download>Download invoice PDF</a>}{["ready","stale","cancelled"].includes(saved.state)&&<Button disabled={busy} variant="outline" onClick={()=>{setDescription(saved.draft.lines[0]?.description??"");setGenerationChoices(emptyInvoiceGenerationChoice());setRegenerating(true);}}>Regenerate with approved template</Button>}</div>{regenerating&&<form onSubmit={e=>{e.preventDefault();void action(async()=>{const next=await statementRequest<SavedInvoice>(`/created-invoices/${id}/regenerate`,jsonRequest("POST",{requestId:crypto.randomUUID(),description,...(saved.draft.documentType === "sales_invoice" ? {generationOptions:validateInvoiceGenerationOptions(generationChoices)} : {})}));setId(next.id);accept(next);setRegenerating(false);onSaved();});}}>{saved.draft.documentType === "sales_invoice" && <InvoiceGenerationFields value={generationChoices} onChange={setGenerationChoices} disabled={busy}/>}<label>Replacement description<Textarea required maxLength={500} value={description} onChange={e=>setDescription(e.target.value)}/></label><SubmitButton busy={busy}>Save new version</SubmitButton></form>}<details><summary>Document version history</summary><ol>{versions.map(v=><li key={v.id}>{v.number} · {v.state} · {v.actor} · {new Date(v.createdAt).toLocaleString()}{v.file&&<> · <a href={`/api/statements/created-invoices/${v.id}/file`} target="_blank" rel="noreferrer">Original PDF</a></>}</li>)}</ol></details>{preview && <PdfPreview url={preview} onClose={() => setPreview("")} />}</StatementModal>;
}
