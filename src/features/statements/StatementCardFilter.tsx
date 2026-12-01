import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { StatementModal } from "./StatementUi";

export function StatementCardFilter({ labels, selected, onChange }: {
  labels: string[];
  selected: string[] | null;
  onChange: (selected: string[] | null) => void;
}) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [search, setSearch] = useState("");
  const options = [...labels, ""];
  const visible = options.filter(label => (label || "(Blanks)").toLowerCase().includes(search.trim().toLowerCase()));
  const summary = !selected ? "Cards: all" : !selected.length ? "Cards: none" :
    selected.length === 1 ? `Cards: ${selected[0] || "(Blanks)"}` : `Cards: ${selected.length} selected`;

  const apply = () => {
    if (!draft) return;
    onChange(draft.length === options.length && options.every(label => draft.includes(label)) ? null : draft);
    setDraft(null);
  };

  return <>
    <Button type="button" variant="outline" onClick={() => { setSearch(""); setDraft(selected ?? options); }}>
      {summary}<ChevronDown size={14} />
    </Button>
    {draft && <StatementModal title="Filter cards" onClose={() => setDraft(null)}>
      <Input type="search" aria-label="Search cards" placeholder="Search cards" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="row-actions">
        <Button type="button" variant="outline" size="sm" onClick={() => setDraft(options)}>Select all</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft([])}>Clear</Button>
      </div>
      <div className="statement-card-options" role="group" aria-label="Card labels">
        {visible.map(label => <label key={label}>
          <Checkbox aria-label={label || "(Blanks)"} checked={draft.includes(label)} onCheckedChange={checked => setDraft(current => {
            if (!current) return current;
            return checked ? [...new Set([...current, label])] : current.filter(item => item !== label);
          })} />
          {label || "(Blanks)"}
        </label>)}
        {!visible.length && <p className="muted">No matching card labels.</p>}
      </div>
      <div className="statement-dialog-footer">
        <Button type="button" variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
        <Button type="button" onClick={apply}>OK</Button>
      </div>
    </StatementModal>}
  </>;
}
