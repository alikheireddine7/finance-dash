import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatementCardFilter } from "./StatementCardFilter";
import { SelectField } from "./StatementUi";

export const statementQueueStatuses = [
  { value: "pending", label: "Pending" }, { value: "requested", label: "Requested" },
  { value: "forgotten", label: "Forgotten" }, { value: "completed", label: "Completed" },
  { value: "done", label: "Done" }, { value: "active", label: "Not forgotten" },
  { value: "all", label: "All" }, { value: "reconciled", label: "Checked" },
  { value: "ai_generated", label: "AI generated" }, { value: "unresolved", label: "Unresolved" },
];

export interface StatementQueueFilterValues {
  pdf: string;
  address: string;
  status?: string;
  visibility: string;
  from: string;
  to: string;
  cards: string[] | null;
}

export function StatementQueueFilters({ values, cardLabels, onApply }: {
  values: StatementQueueFilterValues;
  cardLabels: string[];
  onApply: (filters: StatementQueueFilterValues) => void;
}) {
  const [draft, setDraft] = useState(values);
  const update = <K extends keyof StatementQueueFilterValues>(field: K, value: StatementQueueFilterValues[K]) =>
    setDraft(current => ({ ...current, [field]: value }));

  return <form className="statement-queue-filters" aria-label="Transaction filters" onSubmit={event => { event.preventDefault(); onApply(draft); }}>
    <SelectField label="PDF" value={draft.pdf} onChange={value => update("pdf", value)} options={[{ value: "all", label: "All" }, { value: "yes", label: "Has PDF" }, { value: "no", label: "No PDF" }]} />
    <SelectField label="Address" value={draft.address} onChange={value => update("address", value)} options={[{ value: "all", label: "All" }, { value: "yes", label: "Has address" }, { value: "no", label: "Missing address" }]} />
    {draft.status !== undefined && <SelectField label="Status" value={draft.status} onChange={value => update("status", value)} options={statementQueueStatuses} />}
    <SelectField label="Hidden" value={draft.visibility} onChange={value => update("visibility", value)} options={[{ value: "visible", label: "Visible only" }, { value: "all", label: "Show hidden" }, { value: "hidden", label: "Hidden only" }]} />
    <label>From<Input type="date" value={draft.from} max={draft.to || undefined} onChange={event => update("from", event.target.value)} /></label>
    <label>To<Input type="date" value={draft.to} min={draft.from || undefined} onChange={event => update("to", event.target.value)} /></label>
    <StatementCardFilter labels={cardLabels} selected={draft.cards} onChange={value => update("cards", value)} />
    <Button type="submit">Apply</Button>
  </form>;
}
