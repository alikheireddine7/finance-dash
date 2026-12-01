import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorMessage, statementRequest } from "./StatementUi";

type ContactReference = { _id: string; fileName: string };

export function ContactReferences({ id, canOpen = true }: { id: string; canOpen?: boolean }) {
  const [rows, setRows] = useState<ContactReference[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [replacing, setReplacing] = useState<ContactReference | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const path = `/address-book/${id}/references`;

  useEffect(() => {
    const request = new AbortController();
    void statementRequest<ContactReference[]>(path, { signal: request.signal })
      .then(setRows)
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  }, [path, revision]);

  const selectReference = (reference: ContactReference | null) => {
    setReplacing(reference);
    setFile(null);
    setError("");
    if (input.current) input.current.value = "";
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.set("file", file);
      if (replacing) form.set("replaceId", replacing._id);
      await statementRequest(path, { method: "POST", body: form });
      selectReference(null);
      setRevision(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Reference upload failed");
    } finally {
      setBusy(false);
    }
  };

  return <section className="statement-contact-references" aria-label="Reference documents">
    <h3>Reference documents</h3>
    <ul>{rows.map(reference => <li key={reference._id} className="row-actions">
      {canOpen ? <a href={`/api/statements/contact-references/${reference._id}`} target="_blank" rel="noreferrer">{reference.fileName}</a> : <span>{reference.fileName}</span>}
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { selectReference(reference); input.current?.focus(); }}>Replace<span className="sr-only"> {reference.fileName}</span></Button>
    </li>)}</ul>
    {replacing && <p>Replacing {replacing.fileName}</p>}
    <div className="row-actions">
      <Input ref={input} aria-label="Reference PDF or image" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={busy} onChange={event => setFile(event.target.files?.[0] ?? null)} />
      <Button type="button" variant="outline" disabled={!file || busy} onClick={() => void save()}>{replacing ? "Save replacement" : "Attach reference"}</Button>
      {replacing && <Button type="button" variant="ghost" disabled={busy} onClick={() => selectReference(null)}>Cancel replacement</Button>}
    </div>
    <ErrorMessage error={error} />
  </section>;
}
