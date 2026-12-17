import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { apiSkus } from "@/lib/api";
import { formatMetres, formatStock, stockColor } from "@/lib/format";
import { AccessDenied, PageHeader } from "@/components/ui";
import { TableSkeleton } from "@/components/TableSkeleton";

type Draft = { id: string; perRoll: string; rolls: string; total: string };
type Field = Exclude<keyof Draft, "id">;

const FIELDS: { key: Field; label: string }[] = [
  { key: "perRoll", label: "Metres per roll" },
  { key: "rolls", label: "Rolls" },
  { key: "total", label: "Total metres" },
];

const round2 = (n: number) => Math.round(n * 100) / 100;

function rollCount(total: number, perRoll: number): number | null {
  return perRoll > 0 ? round2(total / perRoll) : null;
}

// Total metres is what gets saved as stock. Rolls is derived from it, so only
// typing in "Rolls" changes the total; changing metres per roll never does.
function updateDraft(draft: Draft, key: Field, value: string): Draft {
  const next = { ...draft, [key]: value };
  const perRoll = Number(next.perRoll);
  if (key === "rolls") {
    if (value !== "" && perRoll > 0) next.total = String(round2(Number(value) * perRoll));
  } else {
    const rolls = next.total === "" ? null : rollCount(Number(next.total), perRoll);
    next.rolls = rolls === null ? "" : String(rolls);
  }
  return next;
}

export function CurrentStockPage() {
  const { can, defaultRoute } = useAuth();
  const hasAccess = can("inventory.view");
  const canViewDetails = can("inventory.viewDetails");
  const canEdit = can("inventory.editSku");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [skus, setSkus] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [warehouseFilter, setWarehouseFilter] = useState("");

  useEffect(() => {
    if (!hasAccess) return;
    apiSkus
      .list()
      .then((d) => {
        const list = Array.isArray(d) ? d : (d as any).items ?? [];
        setSkus(list.filter((s: any) => s.active));
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [hasAccess]);

  const warehouses = useMemo(() => {
    const set = new Set(skus.map((s) => s.warehouse).filter(Boolean));
    return Array.from(set).sort();
  }, [skus]);

  const filtered = useMemo(() => {
    let list = skus;
    if (warehouseFilter) list = list.filter((s) => s.warehouse === warehouseFilter);
    if (search.trim()) {
      const tokens = search.trim().toLowerCase().split(/\s+/);
      list = list.filter((s) => {
        const hay = `${s.code} ${s.fabricName ?? ""} ${s.fabricType ?? ""} ${s.variant ?? ""} ${s.warehouse ?? ""}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }
    return list;
  }, [skus, search, warehouseFilter]);

  const totalStock = useMemo(() => filtered.reduce((sum, s) => sum + Number(s.currentStock), 0), [filtered]);

  const startEdit = (s: any) => {
    const perRoll = Number(s.sizeMtr) || 0;
    const rolls = rollCount(Number(s.currentStock), perRoll);
    setDraft({
      id: s.id,
      perRoll: perRoll ? String(perRoll) : "",
      rolls: rolls === null ? "" : String(rolls),
      total: String(s.currentStock),
    });
  };

  const save = async () => {
    if (!draft) return;
    const total = Number(draft.total);
    const perRoll = draft.perRoll === "" ? undefined : Number(draft.perRoll);
    if (draft.total === "" || !(total >= 0)) return void toast.error("Enter total metres (0 or more).");
    if (perRoll !== undefined && !(perRoll > 0)) return void toast.error("Metres per roll must be more than 0.");
    setSaving(true);
    try {
      await apiSkus.adjustStock(draft.id, total, perRoll);
      setSkus((list) =>
        list.map((s) => (s.id === draft.id ? { ...s, currentStock: total, sizeMtr: perRoll ?? s.sizeMtr } : s))
      );
      setDraft(null);
      toast.success("Stock updated.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update stock.");
    } finally {
      setSaving(false);
    }
  };

  const draftInput = (key: Field, label: string) => (
    <input
      type="number"
      min="0"
      step="any"
      inputMode="decimal"
      aria-label={label}
      className="input w-28 text-right"
      value={draft?.[key] ?? ""}
      disabled={saving || (key === "rolls" && !(Number(draft?.perRoll) > 0))}
      onChange={(e) => setDraft((d) => d && updateDraft(d, key, e.target.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );

  const editButtons = (s: any) =>
    draft?.id === s.id ? (
      <div className="flex justify-end gap-3 text-sm font-semibold">
        <button type="button" onClick={save} disabled={saving} className="text-red-700 hover:underline">
          {saving ? "Saving..." : "Save"}
        </button>
        <button type="button" onClick={() => setDraft(null)} disabled={saving} className="text-slate-500 hover:underline">
          Cancel
        </button>
      </div>
    ) : (
      <button
        type="button"
        onClick={() => startEdit(s)}
        disabled={saving}
        className="text-sm font-semibold text-red-700 hover:underline"
      >
        Edit
      </button>
    );

  const display = (s: any) => {
    const perRoll = Number(s.sizeMtr) || 0;
    const rolls = rollCount(Number(s.currentStock), perRoll);
    return {
      perRoll: perRoll ? formatMetres(perRoll) : "—",
      rolls: rolls === null ? "—" : rolls.toLocaleString("en-IN"),
    };
  };

  if (!hasAccess) return <AccessDenied fallbackTo={defaultRoute} />;

  return (
    <>
      <PageHeader title="Current Stock" />

      <div className="card mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex-1">
          <label htmlFor="stockSearch" className="mb-1 block text-sm font-medium text-slate-700">Search</label>
          <input
            id="stockSearch"
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="SKU code, fabric, variant..."
            className="input"
            autoComplete="off"
          />
        </div>
        <div className="sm:w-48">
          <label htmlFor="whFilter" className="mb-1 block text-sm font-medium text-slate-700">Warehouse</label>
          <select
            id="whFilter"
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            className="input"
          >
            <option value="">All warehouses</option>
            {warehouses.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <TableSkeleton cols={7} />
      ) : filtered.length === 0 ? (
        <div className="card text-center py-10 text-slate-500">No SKUs found.</div>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between text-sm text-slate-600">
            <span>{filtered.length} SKU{filtered.length !== 1 ? "s" : ""}</span>
            <span className="font-semibold">Total: {formatMetres(totalStock)}</span>
          </div>

          <div className="hidden md:block overflow-x-auto rounded-xl border border-red-100/90 bg-white/95 shadow-xs shadow-red-500/5">
            <table className="w-full">
              <thead className="border-b border-red-100 bg-red-50/50">
                <tr>
                  <th className="th">SKU Code</th>
                  <th className="th">Fabric</th>
                  <th className="th">Variant</th>
                  <th className="th">Warehouse</th>
                  <th className="th text-right">Metres per Roll</th>
                  <th className="th text-right">Rolls</th>
                  <th className="th text-right">Boxes</th>
                  <th className="th text-right">Pairs</th>
                  <th className="th text-right">Total Metres</th>
                  {canEdit && <th className="th text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((s) => {
                  const sc = stockColor(Number(s.currentStock));
                  const editing = draft?.id === s.id;
                  const shown = display(s);
                  return (
                    <tr key={s.id}>
                      <td className="td font-mono font-semibold">
                        {canViewDetails ? (
                          <Link to={`/skus/${s.id}`} className="text-red-700 hover:underline">{s.code}</Link>
                        ) : (
                          s.code
                        )}
                      </td>
                      <td className="td">{s.fabricType}</td>
                      <td className="td">{s.variant}</td>
                      <td className="td">{s.warehouse}</td>
                      <td className="td text-right">{editing ? draftInput("perRoll", "Metres per roll") : shown.perRoll}</td>
                      <td className="td text-right">{editing ? draftInput("rolls", "Rolls") : shown.rolls}</td>
                      <td className="td text-right">{s.uom === "boxes" ? s.currentStock : "—"}</td>
                      <td className="td text-right">{s.uom === "pairs" ? s.currentStock : "—"}</td>
                      <td className="td text-right">
                        {editing ? (
                          draftInput("total", "Total metres")
                        ) : (
                          <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${sc.badge}`}>
                            {formatStock(s.currentStock, s.uom, s.sizeMtr)}
                          </span>
                        )}
                      </td>
                      {canEdit && <td className="td text-right">{editButtons(s)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="space-y-2 md:hidden">
            {filtered.map((s) => {
              const sc = stockColor(Number(s.currentStock));
              return (
                <li key={s.id} className={`card ${sc.card}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      {canViewDetails ? (
                        <Link to={`/skus/${s.id}`} className={`font-mono font-bold ${sc.code}`}>{s.code}</Link>
                      ) : (
                        <span className={`font-mono font-bold ${sc.code}`}>{s.code}</span>
                      )}
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ${sc.badge}`}>
                      {formatStock(s.currentStock, s.uom, s.sizeMtr)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {s.fabricType} · {s.variant} · {s.warehouse}
                  </p>
                  {draft?.id === s.id ? (
                    <div className="mt-3 space-y-2">
                      {FIELDS.map((f) => (
                        <div key={f.key} className="flex items-center justify-between gap-2 text-sm text-slate-700">
                          <span>{f.label}</span>
                          {draftInput(f.key, f.label)}
                        </div>
                      ))}
                      {editButtons(s)}
                    </div>
                  ) : (
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-600">
                      <span>
                        Per roll: {display(s).perRoll} · Rolls: {display(s).rolls}
                        {s.uom === "boxes" ? ` · Boxes: ${s.currentStock}` : ""}
                        {s.uom === "pairs" ? ` · Pairs: ${s.currentStock}` : ""}
                      </span>
                      {canEdit && editButtons(s)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
