import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { apiStock, apiFabricTypes, apiCheckItemCode } from "@/lib/api";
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
  const [metresPerRoll, setMetresPerRoll] = useState("");
  const [netWeight, setNetWeight] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [costPricePerMetre, setCostPricePerMetre] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(todayIST());
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const navigate = useNavigate();

  useEffect(() => {
    if (!canCreatePurchase) return;
    apiFabricTypes.list()
      .then((ftData) => setFabricTypes(ftData))
      .catch(console.error);
  }, [canCreatePurchase]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (fabricTypeRef.current && !fabricTypeRef.current.contains(e.target as Node)) {
        setShowFabricDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredFabricTypes = useMemo(() => {
    const q = fabricTypeSearch.trim().toLowerCase();
    if (!q) return fabricTypes;
    return fabricTypes.filter((ft) => ft.name.toLowerCase().includes(q));
  }, [fabricTypes, fabricTypeSearch]);

  const isNewFabricType = fabricTypeSearch.trim() !== "" &&
    !fabricTypes.some((ft) => ft.name.toLowerCase() === fabricTypeSearch.trim().toLowerCase());

  const checkCode = async (code: string, v: string = variant) => {
    if (!code.trim() || !canCreatePurchase) return;
    setCodeStatus("checking");
    try {
      const res = await apiCheckItemCode(code.trim(), v.trim());
      setCodeStatus(res.available ? "available" : "taken");
    } catch {
      setCodeStatus("idle");
    }
  };

  useEffect(() => {
    if (!canCreatePurchase) return;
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
      let res = await apiCheckItemCode(code, variant.trim());
      let attempts = 0;
      while (!res.available && attempts < 5) {
        code = generateItemCode();
        res = await apiCheckItemCode(code, variant.trim());
        attempts++;
      }
      setItemCode(code);
      setCodeStatus(res.available ? "available" : "taken");
    } catch {
      setCodeStatus("idle");
    }
  };

  const variantCode = variant.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const variantInItemCode =
    variantCode !== "" &&
    new RegExp(`(^|-)${variantCode}(-|$)`).test(itemCode.toUpperCase().replace(/[^A-Z0-9]+/g, "-"));
  const skuCodePreview =
    itemCode && variant
      ? [itemCode.toUpperCase(), variantInItemCode ? null : variantCode, quantity || "0"].filter((x) => x !== null).join("-")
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
    if (quantity.trim() === "" || !Number.isFinite(qty) || qty < 0) errs.quantity = "Enter valid quantity (0 or more)";
    const mpr = Number(metresPerRoll);
    if (unitType === "rolls" && (metresPerRoll.trim() === "" || !Number.isFinite(mpr) || mpr <= 0)) {
      errs.metresPerRoll = "Enter metres per roll";
    }
    if (netWeight.trim() !== "" && (!Number.isFinite(Number(netWeight)) || Number(netWeight) < 0)) errs.netWeight = "Enter valid weight";
    const cost = Number(costPricePerMetre);
    if (!cost || cost <= 0) errs.costPricePerMetre = "Enter valid cost price";
    if (codeStatus === "taken") errs.itemCode = "Item code already in use. Regenerate.";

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
      if (unitType === "rolls") payload.metresPerRoll = mpr;
      if (netWeight.trim() !== "") payload.netWeight = Number(netWeight);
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
          <div className="grid gap-4 sm:grid-cols-2">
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

            <Field label="Variant" name="variant" error={errors.variant}>
              <input
                id="variant"
                value={variant}
                onChange={(e) => {
                  setVariant(e.target.value);
                  if (codeStatus === "taken") setCodeStatus("idle");
                }}
                onBlur={() => checkCode(itemCode, variant)}
                maxLength={50}
                autoComplete="off"
                placeholder="e.g. White, Black, Red"
                className="input"
              />
            </Field>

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
                min="0"
                max="99999999"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="e.g. 500"
                required
                className="input"
              />
            </Field>

            {unitType === "rolls" && (
              <Field
                label="Metres per roll"
                name="metresPerRoll"
                error={errors.metresPerRoll}
                hint={
                  Number(quantity) > 0 && Number(metresPerRoll) > 0
                    ? `Total: ${Number(quantity)} × ${Number(metresPerRoll)} = ${(Number(quantity) * Number(metresPerRoll)).toLocaleString("en-IN")} m`
                    : undefined
                }
              >
                <input
                  id="metresPerRoll"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="99999999"
                  inputMode="decimal"
                  value={metresPerRoll}
                  onChange={(e) => setMetresPerRoll(e.target.value)}
                  placeholder="e.g. 95"
                  className="input"
                />
              </Field>
            )}

            <Field label="Net weight (kg, optional)" name="netWeight" error={errors.netWeight}>
              <input
                id="netWeight"
                type="number"
                step="0.01"
                min="0"
                max="99999999"
                inputMode="decimal"
                value={netWeight}
                onChange={(e) => setNetWeight(e.target.value)}
                placeholder="e.g. 12.5"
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

          {skuCodePreview && (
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
