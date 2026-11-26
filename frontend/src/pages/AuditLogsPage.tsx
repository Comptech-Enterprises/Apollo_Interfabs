import React, { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { PageHeader } from "@/components/ui";

type LogEntry = {
  id: string;
  action: string;
  entity: string;
  entityId: string;
  details: any;
  actorName: string;
  actorUsername: string;
  createdAt: string;
};

type Actor = { id: string; name: string; username: string };

type LogsResponse = {
  rows: LogEntry[];
  count: number;
  page: number;
  pages: number;
  actions: string[];
  entities: string[];
  actors: Actor[];
};

function timeAgo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function fullDate(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) +
    " at " + d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
}

function dateLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
}

function actionIcon(action: string) {
  if (action.includes("VOID") || action.includes("DELETE")) return { icon: "✕", bg: "bg-red-100 text-red-600" };
  if (action.includes("CREATE") || action.includes("CREATED")) return { icon: "+", bg: "bg-green-100 text-green-600" };
  if (action.includes("UPDATE") || action.includes("CHANGED") || action.includes("QUALITY")) return { icon: "✎", bg: "bg-blue-100 text-blue-600" };
  if (action.includes("RESET")) return { icon: "↻", bg: "bg-amber-100 text-amber-600" };
  if (action.includes("TOGGLE") || action.includes("DEACTIVAT") || action.includes("ACTIVAT")) return { icon: "⇄", bg: "bg-purple-100 text-purple-600" };
  if (action.includes("LOGIN") || action.includes("PASSWORD")) return { icon: "🔑", bg: "bg-slate-100 text-slate-600" };
  if (action.includes("PERMISSION") || action.includes("ACCESS")) return { icon: "🛡", bg: "bg-indigo-100 text-indigo-600" };
  return { icon: "•", bg: "bg-slate-100 text-slate-600" };
}

function describeAction(log: LogEntry) {
  const a = log.action;
  const e = log.entity;

  if (a === "USER_CREATED") return `created a new user`;
  if (a === "PASSWORD_RESET") return `reset password for a user`;
  if (a === "USER_TOGGLED") return `toggled user active status`;
  if (a === "PASSWORD_CHANGED") return `changed their password`;
  if (a === "SALE_VOIDED") return `voided a sale`;
  if (a === "STOCKIN_VOIDED") return `voided a purchase entry`;
  if (a === "STOCKIN_QUALITY_UPDATED") return `updated quality status on a purchase`;
  if (a === "SKU_CREATED") return `created a new SKU`;
  if (a === "SKU_UPDATED") return `updated a SKU`;
  if (a === "SKU_TOGGLED") return `toggled SKU active status`;
  if (a === "PRICE_CHANGED") return `changed selling price`;
  if (a === "PERMISSIONS_UPDATED") return `updated role permissions`;
  if (a === "PERMISSIONS_RESET") return `reset role permissions to defaults`;

  return `performed ${a.replace(/_/g, " ").toLowerCase()} on ${e}`;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2 text-xs">
      <span className="text-slate-400 min-w-[80px]">{label}</span>
      <span className="text-slate-600 font-mono">{value}</span>
    </div>
  );
}

function LogDetails({ details, action }: { details: any; action: string }) {
  if (!details) return null;
  const entries: [string, string][] = [];

  if (action === "SALE_VOIDED" || action === "STOCKIN_VOIDED") {
    if (details.reason) entries.push(["Reason", details.reason]);
  } else if (action === "STOCKIN_QUALITY_UPDATED") {
    if (details.previous) entries.push(["From", details.previous]);
    if (details.current) entries.push(["To", details.current]);
    if (details.notes) entries.push(["Notes", details.notes]);
  } else if (action === "PRICE_CHANGED") {
    if (details.oldPrice !== undefined) entries.push(["Old price", `₹${details.oldPrice}`]);
    if (details.newPrice !== undefined) entries.push(["New price", `₹${details.newPrice}`]);
  } else if (action === "PERMISSIONS_UPDATED") {
    if (details.role) entries.push(["Role", details.role]);
    if (details.changedCount !== undefined) entries.push(["Changes", `${details.changedCount} permission(s)`]);
  } else {
    for (const [k, v] of Object.entries(details)) {
      if (v !== null && v !== undefined && typeof v !== "object") {
        entries.push([k, String(v)]);
      }
    }
  }

  if (entries.length === 0) return null;

  return (
    <div className="mt-2 rounded-lg bg-slate-50 border border-slate-100 p-2.5 space-y-1">
      {entries.map(([k, v]) => <DetailRow key={k} label={k} value={v} />)}
    </div>
  );
}

export function AuditLogsPage() {
  const [data, setData] = useState<LogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState("");
  const [entityFilter, setEntityFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = () => {
    setLoading(true);
    const params = new URLSearchParams();
    params.set("page", String(page));
    if (actionFilter) params.set("action", actionFilter);
    if (entityFilter) params.set("entity", entityFilter);
    if (actorFilter) params.set("actor", actorFilter);
    if (search) params.set("q", search);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    apiFetch<LogsResponse>(`/audit-logs?${params}`)
      .then(setData)
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(load, [page, actionFilter, entityFilter, actorFilter]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    load();
  };

  const clearFilters = () => {
    setActionFilter("");
    setEntityFilter("");
    setActorFilter("");
    setSearch("");
    setFrom("");
    setTo("");
    setPage(1);
  };

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const grouped: { label: string; logs: LogEntry[] }[] = [];
  if (data) {
    let currentLabel = "";
    for (const log of data.rows) {
      const label = dateLabel(log.createdAt);
      if (label !== currentLabel) {
        grouped.push({ label, logs: [] });
        currentLabel = label;
      }
      grouped[grouped.length - 1].logs.push(log);
    }
  }

  const hasFilters = actionFilter || entityFilter || actorFilter || search || from || to;

  return (
    <>
      <PageHeader title="Activity Logs" />

      <div className="mb-4">
        <form onSubmit={handleSearch} className="flex flex-wrap gap-2 items-end">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search logs..."
            className="input text-sm w-48"
            autoComplete="off"
          />
          <select
            value={actionFilter}
            onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}
            className="input text-sm w-40"
          >
            <option value="">All actions</option>
            {data?.actions.map((a) => (
              <option key={a} value={a}>{a.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}</option>
            ))}
          </select>
          <select
            value={entityFilter}
            onChange={(e) => { setEntityFilter(e.target.value); setPage(1); }}
            className="input text-sm w-36"
          >
            <option value="">All entities</option>
            {data?.entities.map((e) => <option key={e} value={e}>{e}</option>)}
          </select>
          <select
            value={actorFilter}
            onChange={(e) => { setActorFilter(e.target.value); setPage(1); }}
            className="input text-sm w-40"
          >
            <option value="">All users</option>
            {data?.actors.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.username})</option>)}
          </select>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input text-sm w-36" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input text-sm w-36" />
          <button type="submit" className="btn-primary px-3 py-2 text-xs cursor-pointer">Filter</button>
          {hasFilters && (
            <button type="button" onClick={clearFilters} className="btn-secondary px-3 py-2 text-xs cursor-pointer">Clear</button>
          )}
        </form>
      </div>

      {loading ? (
        <div className="py-16 text-center text-sm text-slate-500">Loading logs...</div>
      ) : !data || data.rows.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-500">No activity logs found.</div>
      ) : (
        <div className="space-y-6">
          {grouped.map((group) => (
            <div key={group.label}>
              <div className="sticky top-0 z-10 mb-2">
                <span className="inline-block rounded-full bg-slate-200/80 px-3 py-1 text-xs font-semibold text-slate-600 backdrop-blur">
                  {group.label}
                </span>
              </div>
              <div className="space-y-1">
                {group.logs.map((log) => {
                  const { icon, bg } = actionIcon(log.action);
                  const isExpanded = expanded.has(log.id);
                  const hasDetails = log.details && Object.keys(log.details).length > 0;
                  return (
                    <div
                      key={log.id}
                      className={`group flex gap-3 rounded-xl px-3 py-2.5 transition-colors ${
                        hasDetails ? "cursor-pointer hover:bg-slate-50" : ""
                      } ${isExpanded ? "bg-slate-50" : ""}`}
                      onClick={() => hasDetails && toggleExpand(log.id)}
                    >
                      <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${bg}`}>
                        {icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-semibold text-slate-800">{log.actorName}</span>
                          <span className="text-slate-500"> {describeAction(log)}</span>
                        </p>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                          <span>{timeAgo(log.createdAt)}</span>
                          <span>·</span>
                          <span className="font-mono">{log.entity} {log.entityId.slice(0, 8)}</span>
                          {hasDetails && (
                            <>
                              <span>·</span>
                              <span className="text-slate-400 group-hover:text-slate-600">
                                {isExpanded ? "▾ less" : "▸ details"}
                              </span>
                            </>
                          )}
                        </div>
                        {isExpanded && <LogDetails details={log.details} action={log.action} />}
                      </div>
                      <div className="shrink-0 text-[11px] text-slate-300 mt-1 hidden sm:block" title={fullDate(log.createdAt)}>
                        {new Date(log.createdAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {data && data.pages > 1 && (
        <div className="mt-6 flex items-center justify-between text-sm text-slate-600">
          <span>{data.count} log{data.count !== 1 ? "s" : ""}</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Previous
            </button>
            <span className="text-xs text-slate-500">Page {data.page} of {data.pages}</span>
            <button
              onClick={() => setPage((p) => Math.min(data.pages, p + 1))}
              disabled={page >= data.pages}
              className="btn-secondary px-3 py-1.5 text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </>
  );
}
