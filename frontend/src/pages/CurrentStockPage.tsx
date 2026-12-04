import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { apiSkus } from "@/lib/api";
import { formatMetres, stockColor } from "@/lib/format";
import { AccessDenied, PageHeader } from "@/components/ui";
import { TableSkeleton } from "@/components/TableSkeleton";

export function CurrentStockPage() {
  const { can, defaultRoute } = useAuth();
  const hasAccess = can("inventory.view");
  const canViewDetails = can("inventory.viewDetails");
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
        <TableSkeleton cols={4} />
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
                  <th className="th text-right">Current Stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((s) => {
                  const sc = stockColor(Number(s.currentStock));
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
                      <td className="td text-right">
                        <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${sc.badge}`}>
                          {formatMetres(s.currentStock)}
                        </span>
                      </td>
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
                      {formatMetres(s.currentStock)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {s.fabricType} · {s.variant} · {s.warehouse}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
