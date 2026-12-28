import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { apiStock, apiSkus, apiBulk } from "@/lib/api";
import { BulkUploadButtons, BulkErrorPanel, type BulkReport } from "@/components/BulkUpload";
import { formatDate, formatMetres, formatPrice, formatStock } from "@/lib/format";
import { AccessDenied, EmptyState, PageHeader } from "@/components/ui";
import { VoidedBadge } from "@/components/bits";
import { VoidButton } from "@/components/VoidButton";
import { TableSkeleton } from "@/components/TableSkeleton";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import {
  InfiniteScrollSentinel,
  InfiniteScrollSpinner,
  InfiniteScrollEnd,
  BackToTopButton,
} from "@/components/InfiniteScroll";

export function SalesLogPage() {
  const { can, defaultRoute } = useAuth();
  const hasAccess = can("modules.sales") && can("sales.view");
  const canCreateSale = can("sales.create");
  const canVoidSale = can("sales.void");
  const canViewSkuDetails = can("inventory.viewDetails");
  const [skus, setSkus] = useState<any[]>([]);
  const [filters, setFilters] = useState({ sku: "", buyer: "", from: "", to: "" });
  const [skuSearch, setSkuSearch] = useState("");
  const [showSkuDrop, setShowSkuDrop] = useState(false);
  const [skuHighlight, setSkuHighlight] = useState(-1);
  const skuWrapRef = useRef<HTMLDivElement>(null);
  const skuInputRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<{ rows: any[]; count: number; page: number; pages: number }>({
    rows: [],
    count: 0,
    page: 1,
    pages: 1,
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const isFetchingRef = useRef(false);
  const [bulkReport, setBulkReport] = useState<BulkReport | null>(null);

  useEffect(() => {
    if (!hasAccess) return;
    apiSkus.list().then((d) => setSkus(Array.isArray(d) ? d : (d as any).items ?? [])).catch(console.error);
  }, [hasAccess]);

  useEffect(() => {
    function h(e: MouseEvent) {
      if (skuWrapRef.current && !skuWrapRef.current.contains(e.target as Node)) setShowSkuDrop(false);
    }
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  const skuSuggestions = useMemo(() => {
    const tokens = skuSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return skus.slice(0, 20);
    return skus.filter((s) => {
      const hay = `${s.code} ${s.fabricName ?? ""} ${s.fabricType ?? ""} ${s.variant ?? ""} ${s.warehouse ?? ""}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [skus, skuSearch]);

  const loadSales = (p = 1, f = filters, append = false) => {
    if (!hasAccess || isFetchingRef.current) return;
    isFetchingRef.current = true;
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }

    apiStock
      .getSales({
        sku: f.sku || undefined,
        buyer: f.buyer || undefined,
        from: f.from || undefined,
        to: f.to || undefined,
        page: p,
      })
      .then((res) => {
        setData((prev) => ({
          ...res,
          rows: append ? [...prev.rows, ...res.rows] : res.rows,
        }));
      })
      .catch(console.error)
      .finally(() => {
        setLoading(false);
        setLoadingMore(false);
        isFetchingRef.current = false;
      });
  };

  useEffect(() => {
    loadSales(1, filters, false);
  }, [hasAccess]);

  const hasMore = data.page < data.pages;

  const handleLoadMore = useCallback(() => {
    if (data.page < data.pages && !isFetchingRef.current) {
      loadSales(data.page + 1, filters, true);
    }
  }, [data.page, data.pages, filters, hasAccess]);

  const { sentinelRef, showScrollTop, scrollToTop } = useInfiniteScroll({
    hasMore,
    isLoading: loading || loadingMore,
    onLoadMore: handleLoadMore,
    rootMargin: "300px",
  });

  if (!hasAccess) {
    return <AccessDenied fallbackTo={defaultRoute} />;
  }

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadSales(1, filters, false);
  };

  const handleReset = () => {
    const empty = { sku: "", buyer: "", from: "", to: "" };
    setFilters(empty);
    loadSales(1, empty, false);
  };

  const filtered = Boolean(filters.sku || filters.buyer || filters.from || filters.to);

  return (
    <>
      <PageHeader
        title="Sales log"
        actions={
          canCreateSale ? (
            <div className="flex flex-wrap gap-2">
              <BulkUploadButtons
                onUploaded={() => loadSales(1, filters, false)}
                onReport={setBulkReport}
                templateDownload={apiBulk.downloadSalesTemplate}
                templateFilename="Apollo-Bulk-Sales-Template.xlsx"
                uploadFn={apiBulk.uploadSales}
                downloadLabel="Sales template"
                uploadLabel="Bulk sales upload"
              />
              <Link to="/sales/new" className="btn-primary">
                Record sale
              </Link>
            </div>
          ) : null
        }
      />
      {bulkReport && <BulkErrorPanel report={bulkReport} onClose={() => setBulkReport(null)} />}
      <form onSubmit={handleFilterSubmit} role="search" className="card mb-4 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div ref={skuWrapRef} className="relative">
          <label htmlFor="skuFilter" className="mb-1 block text-sm font-medium text-slate-700">SKU / Fabric</label>
          <div className="relative">
            <svg className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" />
            </svg>
            <input
              ref={skuInputRef}
              id="skuFilter"
              type="text"
              value={skuSearch}
              onChange={(e) => {
                setSkuSearch(e.target.value);
                if (filters.sku) setFilters((f) => ({ ...f, sku: "" }));
                setSkuHighlight(-1);
                setShowSkuDrop(true);
              }}
              onFocus={() => { if (!filters.sku) setShowSkuDrop(true); }}
              onKeyDown={(e) => {
                if (!showSkuDrop || skuSuggestions.length === 0) return;
                if (e.key === "ArrowDown") { e.preventDefault(); setSkuHighlight((i) => Math.min(i + 1, skuSuggestions.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setSkuHighlight((i) => Math.max(i - 1, 0)); }
                else if (e.key === "Enter") {
                  e.preventDefault();
                  const pick = skuHighlight >= 0 ? skuSuggestions[skuHighlight] : skuSuggestions.length === 1 ? skuSuggestions[0] : null;
                  if (pick) { setFilters((f) => ({ ...f, sku: pick.id })); setSkuSearch(pick.code); setShowSkuDrop(false); setSkuHighlight(-1); }
                } else if (e.key === "Escape") setShowSkuDrop(false);
              }}
              placeholder="Search SKU..."
              maxLength={100}
              autoComplete="off"
              className="input pl-9 pr-8"
            />
            {(skuSearch || filters.sku) && (
              <button type="button" onClick={() => { setSkuSearch(""); setFilters((f) => ({ ...f, sku: "" })); setShowSkuDrop(false); skuInputRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-600 cursor-pointer" aria-label="Clear">
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            )}
          </div>
          {showSkuDrop && !filters.sku && (
            <div className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
              {skuSuggestions.length > 0 ? (
                <ul>
                  {skuSuggestions.map((s, i) => (
                    <li key={s.id} onMouseDown={() => { setFilters((f) => ({ ...f, sku: s.id })); setSkuSearch(s.code); setShowSkuDrop(false); setSkuHighlight(-1); }} onMouseEnter={() => setSkuHighlight(i)} className={`cursor-pointer px-3 py-2 text-sm ${i === skuHighlight ? "bg-red-50" : "hover:bg-slate-50"} ${i > 0 ? "border-t border-slate-100" : ""}`}>
                      <span className="font-mono font-bold text-slate-900">{s.code}</span>
                      <span className="ml-1.5 text-slate-600">{s.fabricName} ({s.variant})</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="px-3 py-2 text-sm text-slate-500">No match</div>
              )}
            </div>
          )}
        </div>
        <div>
          <label htmlFor="buyer" className="mb-1 block text-sm font-medium text-slate-700">Buyer</label>
          <input
            id="buyer"
            name="buyer"
            value={filters.buyer}
            onChange={(e) => setFilters((f) => ({ ...f, buyer: e.target.value }))}
            maxLength={100}
            placeholder="Filter by buyer"
            className="input"
          />
        </div>
        <div>
          <label htmlFor="from" className="mb-1 block text-sm font-medium text-slate-700">From</label>
          <input
            id="from"
            name="from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))}
            className="input"
          />
        </div>
        <div>
          <label htmlFor="to" className="mb-1 block text-sm font-medium text-slate-700">To</label>
          <input
            id="to"
            name="to"
            type="date"
            value={filters.to}
            onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))}
            className="input"
          />
        </div>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-1">
          <button type="submit" className="btn-primary flex-1 cursor-pointer">Filter</button>
          {filtered && (
            <button type="button" onClick={handleReset} className="btn-secondary cursor-pointer">
              Clear
            </button>
          )}
        </div>
      </form>

      {loading && data.rows.length === 0 ? (
        <TableSkeleton cols={canVoidSale ? 7 : 6} />
      ) : data.rows.length === 0 ? (
        <EmptyState
          title={filtered ? "No sales match your filters" : "No sales recorded yet"}
          body={filtered ? "Try different filters." : "Sales will appear here once they are recorded."}
        />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-red-100/90 bg-white/95 shadow-xs shadow-red-500/5 md:block">
            <table className="w-full min-w-[760px]">
              <thead className="border-b border-red-100 bg-red-50/50">
                <tr>
                  <th className="th">Date</th>
                  <th className="th">SKU</th>
                  <th className="th text-right">Quantity</th>
                  <th className="th text-right">Sale Price</th>
                  <th className="th text-right">Sold Price</th>
                  <th className="th pl-6">Buyer</th>
                  {canVoidSale && <th className="th text-right"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.rows.map((r) => {
                  const bg = r.voidedAt
                    ? ""
                    : r.soldPricePerMetre < r.pricePerMetre
                    ? "bg-red-50/80 hover:bg-red-100/60"
                    : r.soldPricePerMetre > r.pricePerMetre
                    ? "bg-emerald-50/70 hover:bg-emerald-100/60"
                    : "hover:bg-red-50/40";
                  return (
                    <tr
                      key={r.id}
                      className={`${r.voidedAt ? "text-slate-400 line-through decoration-slate-300" : ""} ${bg}`}
                    >
                      <td className="td whitespace-nowrap text-slate-600">{formatDate(r.saleDate)}</td>
                      <td className="td font-mono font-semibold text-red-700">
                        {canViewSkuDetails ? (
                          <Link to={`/skus/${r.skuId}`} className="hover:underline">
                            {r.sku?.code ?? "—"}
                          </Link>
                        ) : (
                          <span>{r.sku?.code ?? "—"}</span>
                        )}
                      </td>
                      <td className="td text-right font-mono whitespace-nowrap">{formatStock(r.quantityMetres, r.sku?.uom, r.sku?.sizeMtr)}</td>
                      <td className="td text-right font-mono whitespace-nowrap">{formatPrice(r.pricePerMetre)}</td>
                      <td className="td text-right font-mono font-semibold whitespace-nowrap">{formatPrice(r.soldPricePerMetre)}</td>
                      <td className="td pl-6">{r.buyerName ?? "-"}</td>
                      {canVoidSale && (
                        <td className="td text-right">
                          {r.voidedAt ? (
                            <VoidedBadge />
                          ) : (
                            <VoidButton
                              id={r.id}
                              kind="sale"
                              label={`${r.sku?.code ?? "Sale"}, ${formatStock(r.quantityMetres, r.sku?.uom, r.sku?.sizeMtr)}`}
                              onSuccess={() => loadSales()}
                            />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="space-y-3 md:hidden">
            {data.rows.map((r) => {
              const bg = r.voidedAt
                ? ""
                : r.soldPricePerMetre < r.pricePerMetre
                ? "bg-red-50 border-red-200"
                : r.soldPricePerMetre > r.pricePerMetre
                ? "bg-green-50 border-green-200"
                : "";
              return (
                <li
                  key={r.id}
                  className={`card hover:shadow-md hover:-translate-y-0.5 ${r.voidedAt ? "opacity-60" : ""} ${bg}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    {canViewSkuDetails ? (
                      <Link to={`/skus/${r.skuId}`} className="break-all font-mono font-bold text-brand-700">
                        {r.sku?.code ?? "—"}
                      </Link>
                    ) : (
                      <span className="break-all font-mono font-bold text-slate-900">
                        {r.sku?.code ?? "—"}
                      </span>
                    )}
                    <span className="shrink-0 text-sm text-slate-600">{formatDate(r.saleDate)}</span>
                  </div>
                  <p className="mt-1 text-sm">
                    {formatStock(r.quantityMetres, r.sku?.uom, r.sku?.sizeMtr)} — Sale: {formatPrice(r.pricePerMetre)}/m, Sold: {formatPrice(r.soldPricePerMetre)}/m
                  </p>
                  <p className="break-words text-sm text-slate-600">Buyer: {r.buyerName ?? "-"}</p>
                  <div className="mt-3">
                    {r.voidedAt ? (
                      <VoidedBadge />
                    ) : canVoidSale ? (
                      <VoidButton
                        id={r.id}
                        kind="sale"
                        label={`${r.sku?.code ?? "Sale"}, ${formatStock(r.quantityMetres, r.sku?.uom, r.sku?.sizeMtr)}`}
                        onSuccess={() => loadSales()}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          <InfiniteScrollSentinel innerRef={sentinelRef} />
          {loadingMore && <InfiniteScrollSpinner label="Loading more sales records..." />}
          {!hasMore && data.rows.length > 0 && (
            <InfiniteScrollEnd count={data.count} label="sales records" onScrollTop={scrollToTop} />
          )}

          <BackToTopButton visible={showScrollTop} onClick={scrollToTop} />
        </>
      )}
    </>
  );
}
