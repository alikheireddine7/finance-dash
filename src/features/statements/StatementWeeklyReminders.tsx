import { useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { statementReminderTimeZone, statementReminderWeekdays } from "../../../shared/statementReminderSchedule";
import { statementAccounts, statementContext, type StatementBootstrap } from "../../../shared/statements";
import { ErrorMessage, SelectField, StatementModal, SubmitButton, jsonRequest, statementRequest } from "./StatementUi";

type Notice = { _id: string; message: string; dueAt: number; readAt?: number };
const beirutDateTime = new Intl.DateTimeFormat(undefined, {
  timeZone: statementReminderTimeZone, dateStyle: "medium", timeStyle: "short",
});

export function StatementNotificationBell({ revision, onManage }: { revision: number; onManage: () => void }) {
  const [rows, setRows] = useState<Notice[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false), [refresh, setRefresh] = useState(0);
  const [reading, setReading] = useState<string>();
  const unread = rows.filter(row => row.readAt === undefined).length;
  useEffect(() => {
    let request: AbortController | undefined;
    const load = async () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const latest = await statementRequest<Notice[]>("/notifications?due=1", { signal: controller.signal });
        if (!controller.signal.aborted) { setRows(latest); setError(""); }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Notifications could not be loaded");
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    window.addEventListener("focus", load);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", load); request?.abort(); };
  }, [open, refresh, revision]);

  const markRead = async (id: string) => {
    setReading(id);
    setError("");
    try {
      await statementRequest(`/notifications/${id}`, { method: "POST" });
      setRows(rows => rows.map(row => row._id === id ? { ...row, readAt: Date.now() } : row));
      setRefresh(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Notification could not be marked as read");
    } finally {
      setReading(undefined);
    }
  };

  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger render={<Button variant="ghost" size="icon" />} className="statement-bell"
      aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}>
      <Bell size={18} aria-hidden="true" />
      {unread > 0 && <span aria-hidden="true">{unread}</span>}
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner className="statement-bell-positioner" align="end" sideOffset={8} collisionPadding={12}>
      <Popover.Popup className="statement-bell-popup">
        <div className="statement-bell-heading">
          <Popover.Title>Notifications</Popover.Title>
          <Button variant="ghost" size="sm" onClick={() => { setOpen(false); onManage(); }}>Manage reminders</Button>
        </div>
        <ErrorMessage error={error} />
        {!rows.length && !error && <p>No notifications yet.</p>}
        {rows.length > 0 && <ul>{rows.map(row => <li key={row._id}>
          <div><strong>{row.message}</strong><time dateTime={new Date(row.dueAt).toISOString()}>{beirutDateTime.format(row.dueAt)} · Beirut</time></div>
          {row.readAt === undefined && <Button variant="outline" size="sm" disabled={Boolean(reading)} onClick={() => void markRead(row._id)}>Mark as read</Button>}
        </li>)}</ul>}
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

type Reminder = {
  id: string; companyId: string; financialAccountId?: string; message: string;
  weekday: number; time: string; active: boolean; nextDueAt?: number; revision: number;
};
type Workspace = { id: string; name: string; companyId: string; financialAccountId?: string };

export function StatementWeeklyReminders({ company, access, revision }: { company: string; access: StatementBootstrap; revision: number }) {
  const [rows, setRows] = useState<Reminder[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const [editor, setEditor] = useState<Reminder | "new" | null>(null);
  const workspaces: Workspace[] = [
    ...access.companies.filter(row => row.id !== "lovemedo" || statementAccounts.every(account => access.accountIds.includes(account.id)))
      .map(row => ({ ...row, companyId: row.id })),
    ...access.accounts.map(row => ({ ...row, financialAccountId: row.id })),
  ];
  const current = statementContext(company);
  const visible = rows.filter(row => (!current.companyId || row.companyId === current.companyId) &&
    (!current.financialAccountId || row.financialAccountId === current.financialAccountId));

  useEffect(() => {
    const request = new AbortController();
    void statementRequest<Reminder[]>("/weekly-reminders", { signal: request.signal })
      .then(rows => { if (!request.signal.aborted) { setRows(rows); setError(""); } })
      .catch(error => { if (!request.signal.aborted) setError(error.message); });
    return () => request.abort();
  }, [revision, refresh]);

  async function toggleReminder(row: Reminder) {
    setBusy(true);
    setError("");
    try {
      await statementRequest("/weekly-reminders", jsonRequest("POST", { ...row, active: !row.active }));
      setRefresh(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Weekly reminder could not be updated");
    } finally {
      setBusy(false);
    }
  }

  return <section className="statement-panel" aria-label="Weekly reminders">
    <div className="statement-section-heading"><h2>Weekly reminders</h2>
      <Button disabled={busy || !workspaces.length} size="sm" onClick={() => setEditor("new")}>Add weekly reminder</Button>
    </div>
    <ErrorMessage error={error} />
    {!visible.length && !error && <p className="statement-panel-empty">No weekly reminders in this workspace.</p>}
    {visible.length > 0 && <ul className="statement-weekly-list">{visible.map(row => <li key={row.id}>
      <div><strong>{row.message}</strong>
        <small>{workspaces.find(workspace => workspace.id === (row.financialAccountId || row.companyId))?.name} · {statementReminderWeekdays[row.weekday - 1]} {row.time} Beirut{!row.active && " · Paused"}</small>
      </div>
      <div className="row-actions">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditor(row)}>Edit</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void toggleReminder(row)}>{row.active ? "Pause" : "Resume"}</Button>
      </div>
    </li>)}</ul>}
    {editor && <WeeklyReminderEditor workspaces={workspaces} initialWorkspace={company} reminder={editor === "new" ? undefined : editor}
      onClose={() => setEditor(null)} onSaved={() => { setEditor(null); setRefresh(value => value + 1); }} />}
  </section>;
}

function WeeklyReminderEditor({ workspaces, initialWorkspace, reminder, onClose, onSaved }: {
  workspaces: Workspace[]; initialWorkspace: string; reminder?: Reminder; onClose: () => void; onSaved: () => void;
}) {
  const [workspace, setWorkspace] = useState(reminder?.financialAccountId || reminder?.companyId ||
    (workspaces.some(row => row.id === initialWorkspace) ? initialWorkspace : workspaces[0]?.id ?? ""));
  const [weekday, setWeekday] = useState(String(reminder?.weekday ?? 1));
  const [time, setTime] = useState(reminder?.time ?? "09:00");
  const [message, setMessage] = useState(reminder?.message ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const scope = workspaces.find(row => row.id === workspace);
  return <StatementModal title={reminder ? "Edit weekly reminder" : "Add weekly reminder"} busy={busy} onClose={onClose}>
    <form onSubmit={async event => {
      event.preventDefault();
      if (!scope) return;
      setBusy(true);
      setError("");
      try {
        await statementRequest("/weekly-reminders", jsonRequest("POST", {
          id: reminder?.id, revision: reminder?.revision, companyId: scope.companyId, financialAccountId: scope.financialAccountId,
          weekday: Number(weekday), time, message, active: reminder?.active ?? true,
        }));
        onSaved();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Weekly reminder could not be saved");
      } finally {
        setBusy(false);
      }
    }}>
      <div className="statement-fields">
        <SelectField label="Workspace" value={workspace} options={workspaces.map(row => ({ value: row.id, label: row.name }))} onChange={setWorkspace} disabled={Boolean(reminder) || busy} />
        <SelectField label="Day" value={weekday} options={statementReminderWeekdays.map((label, index) => ({ value: String(index + 1), label }))} onChange={setWeekday} disabled={busy} />
        <label>Time (Beirut)<Input required type="time" value={time} disabled={busy} onChange={event => setTime(event.target.value)} /></label>
        <label className="statement-field-full">Reminder message<Textarea aria-label="Reminder message" required maxLength={500} value={message} disabled={busy} onChange={event => setMessage(event.target.value)} /></label>
      </div>
      <ErrorMessage error={error} />
      <div className="statement-dialog-footer"><SubmitButton busy={busy} disabled={!scope || !message.trim()}>Save weekly reminder</SubmitButton></div>
    </form>
  </StatementModal>;
}
