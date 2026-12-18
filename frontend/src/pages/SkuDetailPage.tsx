import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { apiSkus } from "@/lib/api";
import { formatDate, formatDateTime, formatMetres, formatPrice, formatStock, isLowStock } from "@/lib/format";
import { AccessDenied, PageHeader } from "@/components/ui";
import { ActiveBadge, LowStockBadge, VoidedBadge } from "@/components/bits";
import { SkuActiveToggle } from "@/components/SkuActiveToggle";
import { CardSkeleton } from "@/components/TableSkeleton";
import { VoidButton } from "@/components/VoidButton";

function InlineStockEdit({
  skuId,
  currentStock,
  uom,
  sizeMtr,
  canEdit,
  onSaved,
}: {
  skuId: string;
  currentStock: number;
  uom?: string;
  sizeMtr?: number;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(String(currentStock));
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    const num = parseFloat(value);
    if (isNaN(num) || num < 0) { toast.error("Enter a valid stock value."); return; }
    setSaving(true);
    try {
      await apiSkus.adjustStock(skuId, num);
      toast.success("Stock updated.");
      setEditing(false);
      onSaved();
    } catch (err: any) {
      toast.error(err.message || "Failed to update stock.");
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <div>
        <dt className="text-slate-500">In stock</dt>
        <dd className="text-lg font-bold text-slate-900 flex items-center gap-2">
          {formatStock(currentStock, uom, sizeMtr)}
          {uom && uom.toLowerCase() !== "metres" && sizeMtr && sizeMtr > 0 && (
            <span className="text-sm font-normal text-slate-500">({formatMetres(currentStock)})</span>
          )}
          {canEdit && (
            <button
              onClick={() => { setValue(String(currentStock)); setEditing(true); }}
              className="text-slate-400 hover:text-red-600 cursor-pointer"
              title="Edit stock"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path d="M2.695 14.763l-1.262 3.154a.5.5 0 00.65.65l3.155-1.262a4 4 0 001.343-.885L17.5 5.5a2.121 2.121 0 00-3-3L3.58 13.42a4 4 0 00-.885 1.343z" />
              </svg>
            </button>
          )}
        </dd>
      </div>
    );
  }

  return (
    <div>
      <dt className="text-slate-500">In stock</dt>
      <dd className="flex items-center gap-2 mt-1">
        <input
          type="number"
          min="0"
          step="0.01"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") handleSave(); if (e.key === "Escape") setEditing(false); }}
          className="input w-28 text-sm py-1"
          autoFocus
          disabled={saving}
        />
        <button onClick={handleSave} disabled={saving} className="text-xs font-medium text-green-600 hover:text-green-800 cursor-pointer">
          {saving ? "..." : "Save"}
        </button>
        <button onClick={() => setEditing(false)} disabled={saving} className="text-xs font-medium text-slate-500 hover:text-slate-700 cursor-pointer">
          Cancel
        </button>
      </dd>
    </div>
  );
}

export function SkuDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { can, defaultRoute } = useAuth();
  const hasAccess = can("inventory.viewDetails");
  const canRecordPurchase = can("purchases.create");
  const canEditSku = can("inventory.editSku");
  const canToggleStatus = can("inventory.toggleSkuStatus");
  const canViewPrices = can("inventory.viewPrices");
  const canViewPriceHistory = can("inventory.viewPriceHistory");
  const canViewPurchases = can("purchases.view");
  const canViewCostPrice = can("purchases.viewCostPrice");
  const canVoidPurchase = can("purchases.void");
  const canViewSales = can("sales.view");
  const canVoidSale = can("sales.void");

  const [sku, setSku] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = () => {
    if (!id || !hasAccess) return;
    setLoading(true);
    apiSkus
      .get(id)
      .then(setSku)
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, [id, hasAccess]);

  if (!hasAccess) {
    return <AccessDenied fallbackTo={defaultRoute} />;
  }

  if (loading) {
    return <div className="mx-auto max-w-2xl"><CardSkeleton /></div>;
  }

  if (!sku) {
    return (
      <div className="card text-center py-12">
        <h2 className="text-lg font-bold text-slate-800">SKU not found</h2>
        <Link to="/skus" className="btn-secondary mt-4 inline-block">
          Back to SKUs
        </Link>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title={sku.code}
        actions={
          <>
            {canRecordPurchase && (
              <Link to={`/stock-in/new?sku=${sku.id}`} className="btn-primary">
                Record stock in
              </Link>
            )}
            {canEditSku && (
              <Link to={`/skus/${sku.id}/edit`} className="btn-secondary">
                Edit
              </Link>
            )}
            {canToggleStatus && (
              <SkuActiveToggle id={sku.id} active={sku.active} onToggle={() => loadData()} />
            )}
          </>
        }
      />

      <div className="card mb-6">
        <div className="mb-3 flex flex-wrap gap-2">
          <ActiveBadge active={sku.active} />
          {isLowStock(sku.currentStock, sku.lowStockThreshold) && <LowStockBadge />}
        </div>
        <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <InlineStockEdit
            skuId={sku.id}
            currentStock={sku.currentStock}
            uom={sku.uom}
            sizeMtr={sku.sizeMtr}
            canEdit={canEditSku}
            onSaved={loadData}
          />
          {canViewPrices && sku.sellingPricePerMetre !== undefined && (
            <div>
              <dt className="text-slate-500">Selling price / m</dt>
              <dd className="text-lg font-bold text-slate-900">
                {Number(sku.sellingPricePerMetre) > 0 ? (
                  formatPrice(sku.sellingPricePerMetre)
                ) : (
                  <span className="text-slate-400 italic text-sm font-medium">Not set</span>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt className="text-slate-500">Low stock at</dt>
            <dd className="text-lg font-bold text-slate-900">
              {Number(sku.lowStockThreshold) > 0 ? formatStock(sku.lowStockThreshold, sku.uom, sku.sizeMtr) : "Off"}
            </dd>
          </div>
          {Number(sku.netWeight) > 0 && (
            <div>
              <dt className="text-slate-500">Net weight</dt>
              <dd className="text-lg font-bold text-slate-900">{Number(sku.netWeight).toLocaleString("en-IN")} kg</dd>
            </div>
          )}
          {Number(sku.sizeValue) > 0 && (
            <div>
              <dt className="text-slate-500">Size</dt>
              <dd className="text-lg font-bold text-slate-900">
                {Number(sku.sizeValue)} {String(sku.sizeUnit ?? "").toLowerCase()}
              </dd>
            </div>
          )}
          {Number(sku.packQty) > 0 && (
            <div>
              <dt className="text-slate-500">Per pack</dt>
              <dd className="text-lg font-bold text-slate-900">
                {Number(sku.packQty)} {String(sku.packUnit ?? "").toLowerCase()}
              </dd>
            </div>
          )}
          {sku.otherIdentifiers && (
            <div className="min-w-0">
              <dt className="text-slate-500">Other identifiers</dt>
              <dd className="break-words text-slate-800">{sku.otherIdentifiers}</dd>
            </div>
          )}
        </dl>
      </div>

      {canViewPurchases && (
        <>
          <h2 className="mb-2 text-lg font-bold text-slate-900">Purchase history</h2>
          {!sku.stockIns || sku.stockIns.length === 0 ? (
            <p className="card mb-6 text-sm text-slate-600">No stock has been recorded for this SKU yet.</p>
          ) : (
            <ul className="mb-6 space-y-2">
              {sku.stockIns.map((p: any) => (
                <li
                  key={p.id}
                  className={`card flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
                    p.voidedAt ? "opacity-60" : ""
                  }`}
                >
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-slate-900">
                      {formatDate(p.purchaseDate ?? p.createdAt)} - {formatStock(p.quantity ?? p.quantityMetres, p.unitType)} {p.voidedAt && <VoidedBadge />}
                    </p>
                    <p className="break-words text-slate-600">
                      Supplier: {p.supplierName || (p.isOpeningStock ? "Opening stock" : "—")}
                      {canViewCostPrice && p.costPricePerMetre != null
                        ? ` - Cost: ${formatPrice(p.costPricePerMetre)}/m`
                        : ""}
                    </p>
                    {p.voidedAt && (
                      <p className="text-xs text-slate-500">
                        Voided {formatDateTime(p.voidedAt)}: {p.voidReason}
                      </p>
                    )}
                  </div>
                  {canVoidPurchase && !p.voidedAt && (
                    <VoidButton
                      id={p.id}
                      kind="stockin"
                      label={`${formatDate(p.purchaseDate ?? p.createdAt)}, ${formatStock(p.quantity ?? p.quantityMetres, p.unitType)} from ${p.supplierName || "opening stock"}`}
                      onSuccess={loadData}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {canViewSales && (
        <>
          <h2 className="mb-2 text-lg font-bold text-slate-900">Recent sales</h2>
          {!sku.sales || sku.sales.length === 0 ? (
            <p className="card mb-6 text-sm text-slate-600">No sales for this SKU yet.</p>
          ) : (
            <ul className="mb-6 space-y-2">
              {sku.sales.map((x: any) => (
                <li
                  key={x.id}
                  className={`card flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between ${
                    x.voidedAt ? "opacity-60" : ""
                  }`}
                >
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold text-slate-900">
                      {formatDate(x.saleDate)} - {formatMetres(x.quantityMetres)} at {formatPrice(x.pricePerMetre)}/m{" "}
                      {x.voidedAt && <VoidedBadge />}
                    </p>
                    <p className="break-words text-slate-600">Buyer: {x.buyerName ?? "-"}</p>
                    {x.voidedAt && (
                      <p className="text-xs text-slate-500">
                        Voided {formatDateTime(x.voidedAt)}: {x.voidReason}
                      </p>
                    )}
                  </div>
                  {canVoidSale && !x.voidedAt && (
                    <VoidButton
                      id={x.id}
                      kind="sale"
                      label={`${formatDate(x.saleDate)}, ${formatMetres(x.quantityMetres)}`}
                      onSuccess={loadData}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {canViewPriceHistory && sku.prices && sku.prices.length > 0 && (
        <>
          <h2 className="mb-2 text-lg font-bold text-slate-900">Selling price history</h2>
          <ul className="card divide-y divide-slate-100 text-sm">
            {sku.prices.map((p: any) => (
              <li key={p.id} className="flex justify-between gap-3 py-2 first:pt-0 last:pb-0">
                <span className="text-slate-600">{formatDateTime(p.changedAt)}</span>
                <span className="text-slate-900">
                  {p.oldPrice ? `${formatPrice(p.oldPrice)} -> ` : "Set to "}
                  <strong>{formatPrice(p.newPrice)}</strong>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
