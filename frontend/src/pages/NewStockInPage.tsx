import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { apiStock, apiSkus, apiFabricTypes, apiCheckItemCode } from "@/lib/api";
import { formatMetres } from "@/lib/format";
import { todayIST } from "@/lib/validation";
import { AccessDenied, Field, PageHeader, SubmitButton } from "@/components/ui";

function generateItemCode(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function NewStockInPage() {
  const { can, defaultRoute } = useAuth();
  const canCreatePurchase = can("purchases.create");
  const [searchParams] = useSearchParams();
  const initialSkuParam = searchParams.get("sku") || "";

  const [allSkus, setAllSkus] = useState<any[]>([]);
  const [skusLoading, setSkusLoading] = useState(true);
  const [selectedSku, setSelectedSku] = useState<any | null>(null);
  const [skuSearch, setSkuSearch] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);

  const [itemCode, setItemCode] = useState(generateItemCode());
  const [codeStatus, setCodeStatus] = useState<"idle" | "checking" | "available" | "taken">("idle");
  const [fabricTypes, setFabricTypes] = useState<any[]>([]);
  const [fabricType, setFabricType] = useState("");
  const [fabricTypeSearch, setFabricTypeSearch] = useState("");
  const [showFabricDropdown, setShowFabricDropdown] = useState(false);
  const [ftHighlight, setFtHighlight] = useState(-1);
  const fabricTypeRef = useRef<HTMLDivElement>(null);
  const [variant, setVariant] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [unitType, setUnitType] = useState("metres");
  const [quantity, setQuantity] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [costPricePerMetre, setCostPricePerMetre] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(todayIST());
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const navigate = useNavigate();

  const wrapperRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!canCreatePurchase) return;
    setSkusLoading(true);
    Promise.all([apiSkus.list(), apiFabricTypes.list()])
      .then(([skuData, ftData]) => {
        const active = (Array.isArray(skuData) ? skuData : (skuData as any).items ?? []).filter((s: any) => s.active);
        setAllSkus(active);
        setFabricTypes(ftData);
        if (initialSkuParam) {
          const found = active.find((s: any) => s.id === initialSkuParam);
          if (found) prefillFromSku(found);
        }
      })
      .catch(console.error)
      .finally(() => setSkusLoading(false));
  }, [canCreatePurchase]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
      if (fabricTypeRef.current && !fabricTypeRef.current.contains(e.target as Node)) {
        setShowFabricDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const suggestions = useMemo(() => {
    const tokens = skuSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return allSkus.slice(0, 20);
    return allSkus.filter((s) => {
      const haystack = `${s.code} ${s.fabricName ?? ""} ${s.fabricType ?? ""} ${s.variant ?? ""} ${s.pattern ?? ""} ${s.otherIdentifiers ?? ""} ${s.warehouse ?? ""}`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [allSkus, skuSearch]);

  const filteredFabricTypes = useMemo(() => {
    const q = fabricTypeSearch.trim().toLowerCase();
    if (!q) return fabricTypes;
    return fabricTypes.filter((ft) => ft.name.toLowerCase().includes(q));
  }, [fabricTypes, fabricTypeSearch]);

  const isNewFabricType = fabricTypeSearch.trim() !== "" &&
    !fabricTypes.some((ft) => ft.name.toLowerCase() === fabricTypeSearch.trim().toLowerCase());

  const prefillFromSku = (s: any) => {
    setSelectedSku(s);
    setSkuSearch(s.code);
    setItemCode(s.itemCode || s.code?.split("-")[0] || "");
    setFabricType(s.fabricType || "");
    setFabricTypeSearch(s.fabricType || "");
    setVariant(s.variant || "");
    setWarehouse(s.warehouse || "");
    setCodeStatus("idle");
    setShowSuggestions(false);
    setHighlightIndex(-1);
  };

  const handleSelectSku = (s: any) => {
    prefillFromSku(s);
    if (errors.skuSearch) setErrors((prev) => ({ ...prev, skuSearch: "" }));
  };

  const handleClearSku = () => {
    setSelectedSku(null);
    setSkuSearch("");
    setItemCode(generateItemCode());
    setFabricType("");
    setFabricTypeSearch("");
    setVariant("");
    setWarehouse("");
    setCodeStatus("idle");
    setShowSuggestions(false);
    setHighlightIndex(-1);
    searchInputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!showSuggestions || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (highlightIndex >= 0 && suggestions[highlightIndex]) {
        handleSelectSku(suggestions[highlightIndex]);
      } else if (suggestions.length === 1) {
        handleSelectSku(suggestions[0]);
      }
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
    }
  };

  const checkCode = async (code: string) => {
    if (!code.trim() || !canCreatePurchase) return;
    setCodeStatus("checking");
    try {
      const res = await apiCheckItemCode(code.trim());
      setCodeStatus(res.available ? "available" : "taken");
    } catch {
      setCodeStatus("idle");
    }
  };

  useEffect(() => {
    if (!canCreatePurchase || selectedSku || initialSkuParam) return;
    checkCode(itemCode);
  }, [canCreatePurchase]);

  if (!canCreatePurchase) {
    return <AccessDenied fallbackTo={defaultRoute} />;
  }

  const handleRegenerate = async () => {
    let code = generateItemCode();
    setItemCode(code);
    setCodeStatus("checking");
    try {
      let res = await apiCheckItemCode(code);
      let attempts = 0;
      while (!res.available && attempts < 5) {
        code = generateItemCode();
        res = await apiCheckItemCode(code);
        attempts++;
      }
      setItemCode(code);
      setCodeStatus(res.available ? "available" : "taken");
    } catch {
      setCodeStatus("idle");
    }
  };

  const skuCodePreview =
    itemCode && variant
      ? `${itemCode.toUpperCase()}-${variant.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/(^-|-$)/g, "")}-${quantity || "0"}`
      : "";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const effectiveFabricType = fabricType || fabricTypeSearch.trim();
    if (!itemCode.trim()) errs.itemCode = "Enter item code";
    if (!effectiveFabricType) errs.fabricType = "Enter or select fabric type";
    if (!variant.trim()) errs.variant = "Enter variant";
    if (!warehouse) errs.warehouse = "Select warehouse";
    if (!supplierName.trim()) errs.supplierName = "Enter supplier name";
    const qty = Number(quantity);
    if (!qty || qty <= 0) errs.quantity = "Enter valid quantity";
    const cost = Number(costPricePerMetre);
    if (!cost || cost <= 0) errs.costPricePerMetre = "Enter valid cost price";
    if (!selectedSku && codeStatus === "taken") errs.itemCode = "Item code already in use. Regenerate.";

    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      return;
    }

    setLoading(true);
    setErrors({});
    try {
      let resolvedFabricType = effectiveFabricType;
      const existsInList = fabricTypes.some((ft) => ft.name.toLowerCase() === resolvedFabricType.toLowerCase());
      if (!existsInList && resolvedFabricType) {
        const created = await apiFabricTypes.create(resolvedFabricType);
        resolvedFabricType = created.fabricType.name;
        setFabricTypes((prev) => [...prev, created.fabricType]);
      }
      const payload: any = {
        itemCode: itemCode.trim().toUpperCase(),
        fabricType: resolvedFabricType,
        variant: variant.trim(),
        warehouse,
        supplierName: supplierName.trim(),
        unitType,
        quantity: qty,
        costPricePerMetre: cost,
        purchaseDate,
      };
      if (selectedSku) payload.existingSkuId = selectedSku.id;
      const res = await apiStock.recordStockIn(payload);
      toast.success(res.message);
      navigate(can("modules.purchases") && can("purchases.view") ? "/purchases" : defaultRoute);
    } catch (err: any) {
      if (err.fields) setErrors(err.fields);
      toast.error(err.message || "Failed to record purchase");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <PageHeader title="Record Purchase" />
      <div className="mx-auto max-w-2xl">
        <form onSubmit={handleSubmit} className="card space-y-4" noValidate>
          <Field
            label="Select existing SKU (optional)"
            name="skuSearch"
            hint={selectedSku ? `${selectedSku.fabricType} · ${selectedSku.variant} · ${selectedSku.warehouse} · Stock: ${formatMetres(selectedSku.currentStock)}` : "Search to add stock to an existing SKU, or leave empty to create new."}
          >
            <div ref={wrapperRef} className="relative">
              <svg
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" />
              </svg>
              <input
                ref={searchInputRef}
                id="skuSearch"
                type="text"
                value={skuSearch}
                onChange={(e) => {
                  const val = e.target.value;
                  setSkuSearch(val);
                  if (selectedSku) setSelectedSku(null);
                  setHighlightIndex(-1);
                  setShowSuggestions(true);
                }}
                onFocus={() => {
                  if (!selectedSku) setShowSuggestions(true);
                }}
                onKeyDown={handleKeyDown}
                placeholder="Search SKU code, fabric, variant..."
                maxLength={100}
                className="input pl-10 pr-9"
                autoComplete="off"
                disabled={skusLoading}
              />
              {(skuSearch || selectedSku) && (
                <button
                  type="button"
                  onClick={handleClearSku}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
                  aria-label="Clear SKU"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}

              {showSuggestions && !selectedSku && (
                <div className="absolute z-30 mt-2 max-h-72 w-full overflow-auto rounded-2xl border border-slate-200 bg-white shadow-xl">
                  {suggestions.length > 0 ? (
                    <ul>
                      {suggestions.map((s, i) => (
                        <li
                          key={s.id}
                          onMouseDown={() => handleSelectSku(s)}
                          onMouseEnter={() => setHighlightIndex(i)}
                          className={`cursor-pointer transition-all duration-150 ${
                            i === highlightIndex ? "bg-red-50" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className={`px-4 py-3 ${i > 0 ? "border-t border-slate-100" : ""}`}>
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <span className="font-mono font-bold text-slate-900">{s.code}</span>
                                {s.fabricName && <span className="ml-2 text-sm text-slate-600">{s.fabricName}</span>}
                              </div>
                              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">
                                {formatMetres(s.currentStock)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-slate-500">
                              {s.fabricType} · {s.variant}{s.pattern ? ` · ${s.pattern}` : ""} · {s.warehouse}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="px-4 py-3 text-sm text-slate-500">
                      No SKUs match &ldquo;{skuSearch}&rdquo;
                    </div>
                  )}
                </div>
              )}
            </div>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            {!selectedSku && (
              <Field
                label="Item code"
                name="itemCode"
                error={errors.itemCode}
                hint={
                  codeStatus === "checking"
                    ? "Checking..."
                    : codeStatus === "available"
                    ? "Available"
                    : codeStatus === "taken"
                    ? "Already in use"
                    : undefined
                }
              >
                <div className="flex gap-2">
                  <input
                    id="itemCode"
                    value={itemCode}
                    onChange={(e) => {
                      setItemCode(e.target.value.toUpperCase());
                      setCodeStatus("idle");
                    }}
                    onBlur={() => checkCode(itemCode)}
                    maxLength={40}
                    autoComplete="off"
                    placeholder="e.g. A3X9K1"
                    className={`input flex-1 font-mono uppercase ${
                      codeStatus === "taken" ? "border-red-500" : codeStatus === "available" ? "border-green-500" : ""
                    }`}
                  />
                  <button
                    type="button"
                    onClick={handleRegenerate}
                    className="btn-secondary px-3 py-2 text-sm whitespace-nowrap cursor-pointer rounded-lg border border-slate-300 hover:bg-slate-50"
                  >
                    Regenerate
                  </button>
                </div>
              </Field>
            )}

            {!selectedSku && (
              <Field label="Fabric type" name="fabricType" error={errors.fabricType}>
                <div ref={fabricTypeRef} className="relative">
                  <input
                    id="fabricType"
                    type="text"
                    value={fabricTypeSearch}
                    onChange={(e) => {
                      setFabricTypeSearch(e.target.value);
                      setFabricType("");
                      setShowFabricDropdown(true);
                      setFtHighlight(-1);
                    }}
                    onFocus={() => setShowFabricDropdown(true)}
                    onKeyDown={(e) => {
                      if (!showFabricDropdown) return;
                      const items = filteredFabricTypes;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setFtHighlight((i) => Math.min(i + 1, items.length - (isNewFabricType ? 0 : 1)));
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setFtHighlight((i) => Math.max(i - 1, 0));
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        if (ftHighlight >= 0 && ftHighlight < items.length) {
                          setFabricType(items[ftHighlight].name);
                          setFabricTypeSearch(items[ftHighlight].name);
                          setShowFabricDropdown(false);
                        } else if (isNewFabricType && ftHighlight === items.length) {
                          setFabricType(fabricTypeSearch.trim());
                          setShowFabricDropdown(false);
                        }
                      } else if (e.key === "Escape") {
                        setShowFabricDropdown(false);
                      }
                    }}
                    placeholder="Search or type new fabric type"
                    autoComplete="off"
                    className="input"
                  />
                  {showFabricDropdown && (filteredFabricTypes.length > 0 || isNewFabricType) && (
                    <div className="absolute z-30 mt-1 max-h-48 w-full overflow-auto rounded-xl border border-slate-200 bg-white shadow-lg">
                      <ul>
                        {filteredFabricTypes.map((ft, i) => (
                          <li
                            key={ft.id || ft._id}
                            onMouseDown={() => {
                              setFabricType(ft.name);
                              setFabricTypeSearch(ft.name);
                              setShowFabricDropdown(false);
                            }}
                            onMouseEnter={() => setFtHighlight(i)}
                            className={`cursor-pointer px-4 py-2 text-sm ${
                              i === ftHighlight ? "bg-red-50" : "hover:bg-slate-50"
                            } ${i > 0 ? "border-t border-slate-100" : ""}`}
                          >
                            {ft.name}
                          </li>
                        ))}
                        {isNewFabricType && (
                          <li
                            onMouseDown={() => {
                              setFabricType(fabricTypeSearch.trim());
                              setShowFabricDropdown(false);
                            }}
                            onMouseEnter={() => setFtHighlight(filteredFabricTypes.length)}
                            className={`cursor-pointer px-4 py-2 text-sm border-t border-slate-100 ${
                              ftHighlight === filteredFabricTypes.length ? "bg-red-50" : "hover:bg-slate-50"
                            }`}
                          >
                            <span className="text-red-600 font-medium">+ Add &ldquo;{fabricTypeSearch.trim()}&rdquo;</span>
                          </li>
                        )}
                      </ul>
                    </div>
                  )}
                </div>
              </Field>
            )}

            {!selectedSku && (
              <Field label="Variant" name="variant" error={errors.variant}>
                <input
                  id="variant"
                  value={variant}
                  onChange={(e) => setVariant(e.target.value)}
                  maxLength={50}
                  autoComplete="off"
                  placeholder="e.g. White, Black, Red"
                  className="input"
                />
              </Field>
            )}

            {!selectedSku && (
              <Field label="Warehouse" name="warehouse" error={errors.warehouse}>
                <select
                  id="warehouse"
                  value={warehouse}
                  onChange={(e) => setWarehouse(e.target.value)}
                  className="input"
                >
                  <option value="">Select warehouse</option>
                  <option value="Warehouse 1">Warehouse 1</option>
                  <option value="Warehouse 2">Warehouse 2</option>
                  <option value="Warehouse 3">Warehouse 3</option>
                  <option value="Warehouse 4">Warehouse 4</option>
                </select>
              </Field>
            )}

            <Field label="Supplier name" name="supplierName" error={errors.supplierName}>
              <input
                id="supplierName"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                maxLength={100}
                autoComplete="off"
                placeholder="e.g. Vardhman Textiles"
                className="input"
              />
            </Field>

            <Field label="Cost price per metre (₹)" name="costPricePerMetre" error={errors.costPricePerMetre}>
              <input
                id="costPricePerMetre"
                type="number"
                step="0.01"
                min="0.01"
                max="99999999"
                inputMode="decimal"
                value={costPricePerMetre}
                onChange={(e) => setCostPricePerMetre(e.target.value)}
                placeholder="e.g. 185.00"
                required
                className="input"
              />
            </Field>

            <Field label="Unit type" name="unitType">
              <select
                id="unitType"
                value={unitType}
                onChange={(e) => setUnitType(e.target.value)}
                className="input"
              >
                <option value="metres">Metres</option>
                <option value="rolls">Rolls</option>
                <option value="boxes">Boxes</option>
                <option value="pairs">Pairs</option>
              </select>
            </Field>

            <Field label="Quantity" name="quantity" error={errors.quantity}>
              <input
                id="quantity"
                type="number"
                step="0.01"
                min="0.01"
                max="99999999"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="e.g. 500"
                required
                className="input"
              />
            </Field>

            <Field label="Purchase date" name="purchaseDate" error={errors.purchaseDate}>
              <input
                id="purchaseDate"
                type="date"
                value={purchaseDate}
                max={todayIST()}
                onChange={(e) => setPurchaseDate(e.target.value)}
                required
                className="input"
              />
            </Field>
          </div>

          {!selectedSku && skuCodePreview && (
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
              <p className="text-xs text-slate-500 mb-1">SKU code preview</p>
              <p className="font-mono font-bold text-sm text-slate-800">{skuCodePreview}</p>
            </div>
          )}

          <SubmitButton loading={loading} className="btn-primary w-full cursor-pointer">
            Record purchase
          </SubmitButton>
        </form>
      </div>
    </>
  );
}
