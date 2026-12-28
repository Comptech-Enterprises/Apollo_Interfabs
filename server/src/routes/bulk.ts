import express, { Router } from "express";
import ExcelJS from "exceljs";
import { Sku, StockIn, Sale, PriceChange, AuditLog, Notification, User, FabricType, withTransaction } from "../db.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { requirePermission, hasPermission } from "../access-control.js";

const router = Router();
router.use(requireAuth);

// ══════════════════════════════════════════════════════
//  SHARED CONSTANTS & HELPERS
// ══════════════════════════════════════════════════════

const MAX_ROWS = 2000;
const WAREHOUSES = ["Warehouse 1", "Warehouse 2", "Warehouse 3", "Warehouse 4"];
const UOM_LIST = ["METRES", "ROLL", "BOX", "PAIR", "PIECE", "BANDLE", "BORA"];
const METRE_PACK_UOMS = new Set(["rolls", "boxes", "bandles", "boras"]);

const UOM_ALIASES: Record<string, string> = {
  METRES: "metres", METRE: "metres", MTR: "metres", M: "metres",
  ROLL: "rolls", ROLLS: "rolls",
  BOX: "boxes", BOXES: "boxes",
  PAIR: "pairs", PAIRS: "pairs",
  PIECE: "pieces", PIECES: "pieces", PCS: "pieces", PC: "pieces",
  BANDLE: "bandles", BANDLES: "bandles", BUNDLE: "bandles", BUNDLES: "bandles",
  BORA: "boras", BORAS: "boras",
};

interface RowError { row: number; column: string; message: string; }

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as any;
    if (Array.isArray(o.richText)) return o.richText.map((t: any) => t.text).join("").trim();
    if ("result" in o && o.result !== undefined && o.result !== null) return cellText(o.result);
    if (typeof o.text === "string") return o.text.trim();
    if (o.error) return "";
    return "";
  }
  return String(v).trim();
}

function parseNumber(raw: string): number | null {
  const t = raw.replace(/,/g, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

function parseDate(v: ExcelJS.CellValue, raw: string): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  let m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let y: number, mo: number, d: number;
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else {
    m = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stylePlainHeader(ws: ExcelJS.Worksheet, headers: { header: string; key: string; width: number; note?: string }[]) {
  ws.columns = headers.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const head = ws.getRow(1);
  head.height = 32;
  head.eachCell((cell, col) => {
    const def = headers[col - 1];
    cell.font = { bold: true };
    cell.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    if (def?.note) cell.note = def.note;
  });
}

function addDataValidations(ws: ExcelJS.Worksheet, headers: { key: string; list?: string[]; required?: boolean; dateFormat?: boolean; textFormat?: boolean }[]) {
  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    headers.forEach((c, i) => {
      const cell = ws.getCell(r, i + 1);
      if (c.list) {
        cell.dataValidation = {
          type: "list",
          allowBlank: !c.required,
          formulae: [`"${c.list.join(",")}"`],
          showErrorMessage: true,
          errorTitle: "Invalid value",
          error: `Choose one of: ${c.list.join(", ")}`,
        };
      }
      if (c.dateFormat) cell.numFmt = "dd/mm/yyyy";
      if (c.textFormat) cell.numFmt = "@";
    });
  }
}

function addInstructionSheet(wb: ExcelJS.Workbook, lines: [string, string][]) {
  const info = wb.addWorksheet("Instructions");
  info.columns = [{ width: 28 }, { width: 100 }];
  lines.forEach(([a, b]) => {
    const row = info.addRow([a, b]);
    row.getCell(1).font = { bold: true };
    row.alignment = { vertical: "top", wrapText: true };
  });
}

async function readWorkbook(body: Buffer, sheetName: string, res: any): Promise<ExcelJS.Worksheet | null> {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    res.status(400).json({ ok: false, message: "No file received. Choose an .xlsx file." });
    return null;
  }
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(body as any);
  } catch {
    res.status(400).json({ ok: false, message: "Could not read the file. Upload an .xlsx file made from the template." });
    return null;
  }
  const ws = wb.getWorksheet(sheetName) ?? wb.worksheets[0];
  if (!ws) {
    res.status(400).json({ ok: false, message: "The file has no sheets." });
    return null;
  }
  return ws;
}

function matchColumns<T extends string>(
  ws: ExcelJS.Worksheet,
  columns: { key: T; header: string; required: boolean }[],
  res: any
): Map<T, number> | null {
  const colIndex = new Map<T, number>();
  ws.getRow(1).eachCell((cell, col) => {
    const name = cellText(cell.value).replace(/\*/g, "").trim().toUpperCase();
    const def = columns.find((c) => c.header.toUpperCase() === name);
    if (def) colIndex.set(def.key, col);
  });
  const missingCols = columns.filter((c) => c.required && !colIndex.has(c.key)).map((c) => c.header);
  if (missingCols.length > 0) {
    res.status(400).json({
      ok: false,
      message: `Template columns missing: ${missingCols.join(", ")}. Download a fresh template and copy your data into it.`,
    });
    return null;
  }
  return colIndex;
}

function sendValidationErrors(res: any, errors: RowError[], dataRows: number) {
  errors.sort((a, b) => a.row - b.row);
  res.status(400).json({
    ok: false,
    message: `Nothing was uploaded. ${new Set(errors.map((e) => e.row)).size} of ${dataRows} rows have problems. Fix them and upload again.`,
    totalRows: dataRows,
    errors,
  });
}

// ══════════════════════════════════════════════════════
//  1) BULK STOCK UPLOAD  (existing — template + upload)
// ══════════════════════════════════════════════════════

const STOCK_SHEET = "Stock Upload";

type StockColKey =
  | "code" | "fabricName" | "variant" | "warehouse" | "size" | "sizeUnit" | "uom" | "stock"
  | "metresPerUnit" | "packQty" | "packUnit" | "rate" | "netWeight" | "supplier" | "purchaseDate";

interface StockColumn { key: StockColKey; header: string; required: boolean; width: number; note: string; list?: string[]; dateFormat?: boolean; textFormat?: boolean; }

const STOCK_COLUMNS: StockColumn[] = [
  { key: "code", header: "UNIQUE CODE", required: true, width: 46, note: "Used exactly as typed as the item code and SKU code. Must be different for every row.", textFormat: true },
  { key: "fabricName", header: "ITEM NAME", required: true, width: 22, note: "Fabric type / item name, e.g. MICRO DOT. New names are added to Fabric Types automatically.", textFormat: true },
  { key: "variant", header: "ITEM COLOUR", required: false, width: 16, note: "Colour or variant. Leave blank if not applicable.", textFormat: true },
  { key: "warehouse", header: "WAREHOUSE", required: true, width: 14, note: "Warehouse 1, 2, 3 or 4.", list: WAREHOUSES },
  { key: "size", header: "SIZE", required: false, width: 10, note: "Number only, e.g. 40 or 10. The unit goes in SIZE UNIT." },
  { key: "sizeUnit", header: "SIZE UNIT", required: false, width: 12, note: "INCH or MM. Required when SIZE is filled.", list: ["INCH", "MM"] },
  { key: "uom", header: "UOM", required: true, width: 12, note: "Unit the stock is counted in.", list: UOM_LIST },
  { key: "stock", header: "CURRENT STOCK", required: true, width: 16, note: "Quantity in the UOM unit (e.g. 157 rolls, 24 boxes). Enter 0 to create the item without stock." },
  { key: "metresPerUnit", header: "METRES PER ROLL / BOX", required: false, width: 24, note: "Metres in ONE roll / box / bandle / bora. Required for ROLL. Total metres = CURRENT STOCK x this value. Leave blank for METRES, PAIR and PIECE." },
  { key: "packQty", header: "PAIRS / PCS PER PACK", required: false, width: 22, note: "Number only, e.g. 270 (pairs in one box) or 250 (pieces in one box)." },
  { key: "packUnit", header: "PACK UNIT", required: false, width: 12, note: "PAIR or PCS. Required when PAIRS / PCS PER PACK is filled.", list: ["PAIR", "PCS"] },
  { key: "rate", header: "RATE", required: false, width: 10, note: "Optional purchase rate per metre / per pair / per pcs." },
  { key: "netWeight", header: "NET WEIGHT (KG)", required: false, width: 16, note: "Optional." },
  { key: "supplier", header: "SUPPLIER NAME", required: false, width: 22, note: "Optional." },
  { key: "purchaseDate", header: "PURCHASE DATE", required: false, width: 16, note: "Optional. Use DD/MM/YYYY or YYYY-MM-DD.", dateFormat: true },
];

const headerLabel = (c: StockColumn) => (c.required ? `${c.header} *` : c.header);

async function buildStockTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(STOCK_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const headers = STOCK_COLUMNS.map((c) => ({ header: headerLabel(c), key: c.key, width: c.width, note: c.note }));
  stylePlainHeader(ws, headers);
  addDataValidations(ws, STOCK_COLUMNS);

  addInstructionSheet(wb, [
    ["How to use", "Fill one row per item on the 'Stock Upload' sheet, then upload the file in the portal (Purchases > Bulk upload)."],
    ["Required columns", "Columns marked * are required. The others are optional."],
    ["Rows with stock", "Rows with CURRENT STOCK above 0 are added to the SKU list and recorded as 'Opening stock' in the Purchase log. Supplier, purchase date and rate are not needed."],
    ["Rows with 0 stock", "The item is created in the SKU list only. No purchase is recorded."],
    ["Unique code", "UNIQUE CODE becomes the item code and SKU code exactly as typed. A code that already exists in the portal is rejected."],
    ["Rolls", "UOM = ROLL needs METRES PER ROLL / BOX. Example: 157 rolls of 95 m each. CURRENT STOCK = 157, METRES PER ROLL / BOX = 95 (total 14,915 m)."],
    ["Boxes with metres", "UOM = BOX with METRES PER ROLL / BOX filled keeps both figures: e.g. 1 box of 390 m. CURRENT STOCK = 1, METRES PER ROLL / BOX = 390."],
    ["Pairs / pieces in a box", "Use PAIRS / PCS PER PACK and PACK UNIT, e.g. 270 and PAIR for a box of 270 pairs."],
    ["Size", "SIZE is a number only. Put INCH or MM in SIZE UNIT."],
    ["Units", "UOM options: METRES, ROLL, BOX, PAIR, PIECE, BANDLE, BORA."],
    ["Errors", "If any row has a problem, nothing is uploaded. The portal lists the row, column and problem so you can fix the file and upload again."],
    ["Limit", `Up to ${MAX_ROWS} rows per upload.`],
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

interface ParsedStockRow {
  row: number; code: string; fabricName: string; variant: string; warehouse: string;
  size: number | null; sizeUnit: string | null; uom: string; stock: number; metresPerUnit: number | null;
  packQty: number | null; packUnit: string | null; rate: number | null; netWeight: number | null;
  supplier: string | null; purchaseDate: string | null;
}

router.get("/stock-template", requirePermission("purchases.create"), async (_req, res) => {
  const buf = await buildStockTemplate();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Apollo-Stock-Upload-Template.xlsx"');
  res.send(buf);
});

router.post(
  "/stock-upload",
  requirePermission("purchases.create"),
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const me = (req as unknown as AuthenticatedRequest).user;
    const ws = await readWorkbook(req.body, STOCK_SHEET, res);
    if (!ws) return;

    const colIndex = matchColumns(ws, STOCK_COLUMNS, res);
    if (!colIndex) return;

    const errors: RowError[] = [];
    const parsed: ParsedStockRow[] = [];
    const seenCodes = new Map<string, number>();
    const allowedWarehouses = me.warehouses && me.warehouses.length > 0 ? new Set(me.warehouses) : null;
    const today = new Date().toISOString().slice(0, 10);
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const raw = (key: StockColKey) => { const idx = colIndex.get(key); return idx ? row.getCell(idx).value : null; };
      const txt = (key: StockColKey) => cellText(raw(key));
      const hasAny = STOCK_COLUMNS.some((c) => txt(c.key) !== "");
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) { res.status(400).json({ ok: false, message: `Too many rows. Upload at most ${MAX_ROWS} rows at a time.` }); return; }

      const err = (column: StockColKey, message: string) =>
        errors.push({ row: r, column: STOCK_COLUMNS.find((c) => c.key === column)!.header, message });
      const before = errors.length;

      const code = txt("code").replace(/\s+/g, " ").trim();
      if (!code) err("code", "UNIQUE CODE is required");
      else if (code.length > 100) err("code", "UNIQUE CODE is too long (max 100 characters)");
      else {
        const k = code.toUpperCase();
        const prev = seenCodes.get(k);
        if (prev) err("code", `Duplicate UNIQUE CODE (also on row ${prev})`);
        else seenCodes.set(k, r);
      }

      const fabricName = txt("fabricName").replace(/\s+/g, " ").trim();
      if (!fabricName) err("fabricName", "ITEM NAME is required");
      else if (fabricName.length > 50) err("fabricName", "ITEM NAME is too long (max 50 characters)");

      let variant = txt("variant").replace(/\s+/g, " ").trim();
      if (variant.length > 50) err("variant", "ITEM COLOUR is too long (max 50 characters)");
      if (!variant) variant = "-";

      let warehouse = "";
      const whRaw = txt("warehouse");
      if (!whRaw) err("warehouse", "WAREHOUSE is required");
      else {
        const m = whRaw.match(/^(?:warehouse\s*)?([1-4])$/i);
        if (!m) err("warehouse", `"${whRaw}" is not a valid warehouse. Use Warehouse 1, 2, 3 or 4`);
        else {
          warehouse = `Warehouse ${m[1]}`;
          if (allowedWarehouses && !allowedWarehouses.has(warehouse)) err("warehouse", `You do not have access to ${warehouse}`);
        }
      }

      let size: number | null = null;
      const sizeRaw = txt("size");
      if (sizeRaw) { size = parseNumber(sizeRaw); if (size === null || size < 0) { err("size", `SIZE must be a number only (found "${sizeRaw}"). Put the unit in SIZE UNIT`); size = null; } }
      let sizeUnit: string | null = null;
      const sizeUnitRaw = txt("sizeUnit").toUpperCase();
      if (sizeUnitRaw) {
        if (sizeUnitRaw === "INCH" || sizeUnitRaw === "INCHES" || sizeUnitRaw === "IN") sizeUnit = "inch";
        else if (sizeUnitRaw === "MM") sizeUnit = "mm";
        else err("sizeUnit", `"${txt("sizeUnit")}" is not valid. Use INCH or MM`);
      }
      if (sizeRaw && !sizeUnitRaw) err("sizeUnit", "SIZE UNIT is required when SIZE is filled");

      let uom = "";
      const uomRaw = txt("uom");
      if (!uomRaw) err("uom", "UOM is required");
      else { uom = UOM_ALIASES[uomRaw.toUpperCase()] ?? ""; if (!uom) err("uom", `"${uomRaw}" is not a valid UOM. Use ${UOM_LIST.join(", ")}`); }

      let stock = 0;
      const stockRaw = txt("stock");
      if (stockRaw === "") err("stock", "CURRENT STOCK is required (enter 0 for no stock)");
      else {
        const n = parseNumber(stockRaw);
        if (n === null) err("stock", `CURRENT STOCK must be a number (found "${stockRaw}")`);
        else if (n < 0) err("stock", "CURRENT STOCK cannot be negative");
        else if (n > 99999999) err("stock", "CURRENT STOCK is too large");
        else if (Math.round(n * 100) / 100 !== n) err("stock", "CURRENT STOCK can have at most 2 decimal places");
        else stock = n;
      }

      let metresPerUnit: number | null = null;
      const mpuRaw = txt("metresPerUnit");
      if (mpuRaw) {
        const n = parseNumber(mpuRaw);
        if (n === null || n <= 0) err("metresPerUnit", `METRES PER ROLL / BOX must be a number above 0 (found "${mpuRaw}")`);
        else if (uom && !METRE_PACK_UOMS.has(uom)) err("metresPerUnit", "Only used for ROLL, BOX, BANDLE or BORA. Leave blank for this UOM");
        else metresPerUnit = n;
      } else if (uom === "rolls") err("metresPerUnit", "METRES PER ROLL / BOX is required for ROLL");

      let packQty: number | null = null;
      const packQtyRaw = txt("packQty");
      if (packQtyRaw) { const n = parseNumber(packQtyRaw); if (n === null || n <= 0) err("packQty", `PAIRS / PCS PER PACK must be a number only (found "${packQtyRaw}")`); else packQty = n; }
      let packUnit: string | null = null;
      const packUnitRaw = txt("packUnit").toUpperCase();
      if (packUnitRaw) {
        if (packUnitRaw === "PAIR" || packUnitRaw === "PAIRS") packUnit = "pair";
        else if (packUnitRaw === "PCS" || packUnitRaw === "PC" || packUnitRaw === "PIECE" || packUnitRaw === "PIECES") packUnit = "pcs";
        else err("packUnit", `"${txt("packUnit")}" is not valid. Use PAIR or PCS`);
      }
      if (packQtyRaw && !packUnitRaw) err("packUnit", "PACK UNIT is required when PAIRS / PCS PER PACK is filled");

      let rate: number | null = null;
      const rateRaw = txt("rate");
      if (rateRaw) { const n = parseNumber(rateRaw); if (n === null || n < 0 || n > 99999999) err("rate", `RATE must be a number (found "${rateRaw}")`); else rate = n; }

      let netWeight: number | null = null;
      const nwRaw = txt("netWeight");
      if (nwRaw) { const n = parseNumber(nwRaw); if (n === null || n < 0 || n > 99999999) err("netWeight", `NET WEIGHT must be a number (found "${nwRaw}")`); else netWeight = n; }

      const supplier = txt("supplier").replace(/\s+/g, " ").trim();
      if (supplier.length > 100) err("supplier", "SUPPLIER NAME is too long (max 100 characters)");

      let purchaseDate: string | null = null;
      const pdRaw = txt("purchaseDate");
      if (pdRaw) {
        purchaseDate = parseDate(raw("purchaseDate"), pdRaw);
        if (!purchaseDate) err("purchaseDate", `PURCHASE DATE "${pdRaw}" is not a valid date. Use DD/MM/YYYY`);
        else if (purchaseDate > today) { err("purchaseDate", "PURCHASE DATE cannot be in the future"); purchaseDate = null; }
      }

      if (errors.length === before) {
        parsed.push({ row: r, code, fabricName, variant, warehouse, size, sizeUnit, uom, stock, metresPerUnit, packQty, packUnit, rate, netWeight, supplier: supplier || null, purchaseDate });
      }
    }

    if (dataRows === 0) { res.status(400).json({ ok: false, message: "The file has no data rows. Fill the template and upload again." }); return; }

    const codes = [...seenCodes.keys()];
    if (codes.length > 0) {
      const existing = await Sku.find({ $or: [{ code: { $in: codes } }, { itemCode: { $in: codes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) } }] }).select("code itemCode").lean();
      const taken = new Set<string>();
      existing.forEach((s: any) => { taken.add(String(s.code).toUpperCase()); if (s.itemCode) taken.add(String(s.itemCode).toUpperCase()); });
      for (const [code, rowNo] of seenCodes) {
        if (taken.has(code) && !errors.some((e) => e.row === rowNo && e.column === "UNIQUE CODE")) {
          errors.push({ row: rowNo, column: "UNIQUE CODE", message: "This code already exists in the portal" });
        }
      }
    }

    if (errors.length > 0) { sendValidationErrors(res, errors, dataRows); return; }

    try {
      const result = await withTransaction(async (session) => {
        const fabricNames = [...new Set(parsed.map((p) => p.fabricName))];
        for (const name of fabricNames) {
          await FabricType.updateOne({ name: { $regex: new RegExp(`^${escapeRegex(name)}$`, "i") } }, { $setOnInsert: { name, active: true } }, { upsert: true, session: session || undefined });
        }

        const skuDocs = parsed.map((p) => {
          const packed = METRE_PACK_UOMS.has(p.uom) && p.metresPerUnit ? p.metresPerUnit : null;
          return {
            code: p.code, itemCode: p.code, fabricName: p.fabricName, fabricType: p.fabricName, variant: p.variant,
            uom: p.uom, sizeMtr: packed, sizeValue: p.size, sizeUnit: p.sizeUnit, sizeInch: p.sizeUnit === "inch" ? p.size : null,
            packQty: p.packQty, packUnit: p.packUnit, netWeight: p.netWeight, warehouse: p.warehouse,
            sellingPricePerMetre: 0, lowStockThreshold: 0, currentStock: packed ? p.stock * packed : p.stock, active: true, createdById: me.uid,
          };
        });
        const skus = await Sku.insertMany(skuDocs, { session: session || undefined });

        const stockIns = parsed.map((p, i) => ({ p, sku: skus[i] })).filter(({ p }) => p.stock > 0).map(({ p, sku }) => ({
          skuId: sku._id, supplierName: p.supplier, unitType: p.uom, quantity: p.stock,
          metresPerRoll: METRE_PACK_UOMS.has(p.uom) ? p.metresPerUnit : null,
          purchaseDate: p.purchaseDate ? new Date(`${p.purchaseDate}T00:00:00.000Z`) : null,
          costPricePerMetre: p.rate, qualityStatus: "APPROVED" as const, isOpeningStock: true, createdById: me.uid,
        }));
        if (stockIns.length > 0) await StockIn.insertMany(stockIns, { session: session || undefined });

        await AuditLog.create([{ actorId: me.uid, action: "BULK_STOCK_UPLOAD", entity: "Sku", entityId: "bulk", details: { skusCreated: skus.length, openingStockEntries: stockIns.length } }], { session: session || undefined });
        return { skus: skus.length, entries: stockIns.length };
      });

      const owners = await User.find({ role: { $in: ["OWNER", "SUPER_ADMIN"] }, active: true }).select("_id");
      if (owners.length > 0) {
        await Notification.insertMany(owners.map((o) => ({ userId: o._id, message: `Bulk upload: ${result.skus} SKUs created. Please set selling prices.`, link: "/skus" })));
      }

      res.status(201).json({ ok: true, message: `${result.skus} SKUs created, ${result.entries} opening stock entries recorded.`, created: result.skus, openingStockEntries: result.entries, totalRows: dataRows });
    } catch (e: any) {
      if (e?.code === 11000) { res.status(400).json({ ok: false, message: "A code in the file already exists in the portal. Nothing was uploaded." }); return; }
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

// ══════════════════════════════════════════════════════
//  2) BULK SALES  (template + upload)
// ══════════════════════════════════════════════════════

const SALES_SHEET = "Bulk Sales";
type SaleColKey = "skuCode" | "quantity" | "soldPrice" | "saleDate" | "buyerName";

interface SaleColumn { key: SaleColKey; header: string; required: boolean; width: number; note: string; dateFormat?: boolean; textFormat?: boolean; }

const SALE_COLUMNS: SaleColumn[] = [
  { key: "skuCode", header: "SKU CODE", required: true, width: 46, note: "Exact SKU code as shown in the portal. Case-insensitive.", textFormat: true },
  { key: "quantity", header: "QUANTITY (METRES)", required: true, width: 22, note: "Amount in metres to sell. Must not exceed available stock." },
  { key: "soldPrice", header: "SOLD PRICE / M", required: true, width: 20, note: "Price per metre at which this was sold (₹)." },
  { key: "saleDate", header: "SALE DATE", required: true, width: 16, note: "DD/MM/YYYY or YYYY-MM-DD. Cannot be in the future.", dateFormat: true },
  { key: "buyerName", header: "BUYER / COMPANY", required: true, width: 30, note: "Name of the buyer or company.", textFormat: true },
];

async function buildSalesTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(SALES_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const headers = SALE_COLUMNS.map((c) => ({ header: c.required ? `${c.header} *` : c.header, key: c.key, width: c.width, note: c.note }));
  stylePlainHeader(ws, headers);
  addDataValidations(ws, SALE_COLUMNS);

  addInstructionSheet(wb, [
    ["How to use", "Fill one row per sale on the 'Bulk Sales' sheet, then upload via Sales > Bulk upload."],
    ["All columns required", "Every column must be filled for each row."],
    ["SKU code", "Must match an existing, active SKU in the portal (case-insensitive)."],
    ["Quantity", "In metres. If the SKU uses rolls/boxes, enter the total metres (e.g. 2 rolls of 95 m = 190)."],
    ["Stock check", "Each sale row's quantity is checked against available stock. If any sale exceeds stock, nothing is uploaded."],
    ["Errors", "If any row has a problem, nothing is saved. Fix the file and upload again."],
    ["Limit", `Up to ${MAX_ROWS} rows per upload.`],
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

router.get("/sales-template", requirePermission("sales.create"), async (_req, res) => {
  const buf = await buildSalesTemplate();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Apollo-Bulk-Sales-Template.xlsx"');
  res.send(buf);
});

router.post(
  "/sales-upload",
  requirePermission("sales.create"),
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const me = (req as unknown as AuthenticatedRequest).user;
    const ws = await readWorkbook(req.body, SALES_SHEET, res);
    if (!ws) return;
    const colIndex = matchColumns(ws, SALE_COLUMNS, res);
    if (!colIndex) return;

    const errors: RowError[] = [];
    interface ParsedSale { row: number; skuCode: string; quantity: number; soldPrice: number; saleDate: string; buyerName: string; }
    const parsed: ParsedSale[] = [];
    const today = new Date().toISOString().slice(0, 10);
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const raw = (key: SaleColKey) => { const idx = colIndex.get(key); return idx ? row.getCell(idx).value : null; };
      const txt = (key: SaleColKey) => cellText(raw(key));
      const hasAny = SALE_COLUMNS.some((c) => txt(c.key) !== "");
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) { res.status(400).json({ ok: false, message: `Too many rows. Upload at most ${MAX_ROWS} rows.` }); return; }

      const err = (col: SaleColKey, msg: string) => errors.push({ row: r, column: SALE_COLUMNS.find((c) => c.key === col)!.header, message: msg });
      const before = errors.length;

      const skuCode = txt("skuCode").replace(/\s+/g, " ").trim();
      if (!skuCode) err("skuCode", "SKU CODE is required");
      else if (skuCode.length > 100) err("skuCode", "SKU CODE is too long");

      let quantity = 0;
      const qtyRaw = txt("quantity");
      if (!qtyRaw) err("quantity", "QUANTITY is required");
      else { const n = parseNumber(qtyRaw); if (n === null || n <= 0) err("quantity", `QUANTITY must be a number above 0 (found "${qtyRaw}")`); else if (n > 99999999) err("quantity", "QUANTITY is too large"); else quantity = n; }

      let soldPrice = 0;
      const spRaw = txt("soldPrice");
      if (!spRaw) err("soldPrice", "SOLD PRICE / M is required");
      else { const n = parseNumber(spRaw); if (n === null || n <= 0) err("soldPrice", `SOLD PRICE must be a number above 0 (found "${spRaw}")`); else if (n > 99999999) err("soldPrice", "SOLD PRICE is too large"); else soldPrice = n; }

      let saleDate = "";
      const sdRaw = txt("saleDate");
      if (!sdRaw) err("saleDate", "SALE DATE is required");
      else {
        const pd = parseDate(raw("saleDate"), sdRaw);
        if (!pd) err("saleDate", `"${sdRaw}" is not a valid date. Use DD/MM/YYYY`);
        else if (pd > today) { err("saleDate", "SALE DATE cannot be in the future"); }
        else saleDate = pd;
      }

      const buyerName = txt("buyerName").replace(/\s+/g, " ").trim();
      if (!buyerName) err("buyerName", "BUYER / COMPANY is required");
      else if (buyerName.length > 100) err("buyerName", "BUYER / COMPANY is too long (max 100 characters)");

      if (errors.length === before) parsed.push({ row: r, skuCode, quantity, soldPrice, saleDate, buyerName });
    }

    if (dataRows === 0) { res.status(400).json({ ok: false, message: "The file has no data rows." }); return; }

    // Resolve SKU codes and check stock
    const uniqueCodes = [...new Set(parsed.map((p) => p.skuCode.toUpperCase()))];
    const skuDocs = await Sku.find({ code: { $in: uniqueCodes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) }, active: true }).lean();
    const skuByCode = new Map<string, any>();
    skuDocs.forEach((s: any) => skuByCode.set(String(s.code).toUpperCase(), s));

    // Accumulate per-SKU sale totals to check aggregate stock
    const saleAccum = new Map<string, number>();
    for (const p of parsed) {
      const key = p.skuCode.toUpperCase();
      if (!skuByCode.has(key)) {
        errors.push({ row: p.row, column: "SKU CODE", message: `SKU "${p.skuCode}" not found or inactive` });
      } else {
        saleAccum.set(key, (saleAccum.get(key) ?? 0) + p.quantity);
      }
    }

    // Check aggregate stock
    for (const [code, totalQty] of saleAccum) {
      const sku = skuByCode.get(code);
      if (sku && totalQty > sku.currentStock) {
        const affectedRows = parsed.filter((p) => p.skuCode.toUpperCase() === code);
        for (const p of affectedRows) {
          errors.push({ row: p.row, column: "QUANTITY (METRES)", message: `Total sales for ${sku.code} (${totalQty} m) exceed available stock (${sku.currentStock} m)` });
        }
      }
    }

    if (errors.length > 0) { sendValidationErrors(res, errors, dataRows); return; }

    try {
      const result = await withTransaction(async (session) => {
        const saleDocs = [];
        const skuUpdates: { id: any; qty: number }[] = [];

        // Collect per-SKU decrements
        const decrements = new Map<string, number>();
        for (const p of parsed) {
          const sku = skuByCode.get(p.skuCode.toUpperCase())!;
          const skuId = String(sku._id);
          decrements.set(skuId, (decrements.get(skuId) ?? 0) + p.quantity);
          saleDocs.push({
            skuId: sku._id,
            quantityMetres: p.quantity,
            pricePerMetre: sku.sellingPricePerMetre,
            soldPricePerMetre: p.soldPrice,
            saleDate: new Date(`${p.saleDate}T00:00:00.000Z`),
            buyerName: p.buyerName,
            createdById: me.uid,
          });
        }

        for (const [skuId, qty] of decrements) {
          const upd = await Sku.findOneAndUpdate(
            { _id: skuId, active: true, currentStock: { $gte: qty } },
            { $inc: { currentStock: -qty } },
            { returnDocument: "after", session: session || null }
          );
          if (!upd) throw new Error(`Stock check failed for SKU during save. Nothing was saved.`);
          skuUpdates.push({ id: skuId, qty });
        }

        await Sale.insertMany(saleDocs, { session: session || undefined });

        await AuditLog.create([{
          actorId: me.uid, action: "BULK_SALES_UPLOAD", entity: "Sale", entityId: "bulk",
          details: { salesCreated: saleDocs.length, skusAffected: decrements.size },
        }], { session: session || undefined });

        return { sales: saleDocs.length, skus: decrements.size };
      });

      const owners = await User.find({ role: { $in: ["OWNER", "SUPER_ADMIN"] }, active: true }).select("_id");
      if (owners.length > 0) {
        await Notification.insertMany(owners.map((o) => ({
          userId: o._id,
          message: `Bulk sale: ${result.sales} sales recorded by ${me.name}.`,
          link: "/sales",
        })));
      }

      res.status(201).json({ ok: true, message: `${result.sales} sales recorded across ${result.skus} SKUs.`, salesCreated: result.sales, totalRows: dataRows });
    } catch (e: any) {
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

// ══════════════════════════════════════════════════════
//  3) BULK PURCHASE (Stock In)  (template + upload)
// ══════════════════════════════════════════════════════

const PURCHASE_SHEET = "Bulk Purchase";
type PurchaseColKey = "skuCode" | "supplier" | "unitType" | "quantity" | "metresPerUnit" | "costPrice" | "purchaseDate";

interface PurchaseColumn { key: PurchaseColKey; header: string; required: boolean; width: number; note: string; list?: string[]; dateFormat?: boolean; textFormat?: boolean; }

const PURCHASE_COLUMNS: PurchaseColumn[] = [
  { key: "skuCode", header: "SKU CODE", required: true, width: 46, note: "Exact SKU code as shown in the portal. Case-insensitive. SKU must already exist.", textFormat: true },
  { key: "supplier", header: "SUPPLIER NAME", required: true, width: 25, note: "Supplier name for this purchase." },
  { key: "unitType", header: "UNIT TYPE", required: true, width: 14, note: "Unit: METRES, ROLL, BOX, PAIR, PIECE, BANDLE, BORA.", list: UOM_LIST },
  { key: "quantity", header: "QUANTITY", required: true, width: 16, note: "Number of units purchased (e.g. 10 rolls, 500 metres)." },
  { key: "metresPerUnit", header: "METRES PER ROLL / BOX", required: false, width: 24, note: "Required for ROLL. Metres in one roll/box/bandle/bora. Total added to stock = QUANTITY x this." },
  { key: "costPrice", header: "COST PRICE / M", required: true, width: 18, note: "Cost price per metre (₹). Must be above 0." },
  { key: "purchaseDate", header: "PURCHASE DATE", required: true, width: 16, note: "DD/MM/YYYY or YYYY-MM-DD. Cannot be in the future.", dateFormat: true },
];

async function buildPurchaseTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(PURCHASE_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const headers = PURCHASE_COLUMNS.map((c) => ({ header: c.required ? `${c.header} *` : c.header, key: c.key, width: c.width, note: c.note }));
  stylePlainHeader(ws, headers);
  addDataValidations(ws, PURCHASE_COLUMNS);

  addInstructionSheet(wb, [
    ["How to use", "Fill one row per purchase on the 'Bulk Purchase' sheet, then upload via Purchases > Bulk purchase upload."],
    ["SKU code", "Must match an existing SKU. Use the exact code from the portal."],
    ["Unit type", "Must match the SKU's unit. ROLL requires METRES PER ROLL / BOX."],
    ["Quantity", "Number of units. For rolls, 10 rolls of 95 m each = QUANTITY 10, METRES PER ROLL / BOX 95. Stock increases by 10 × 95 = 950 m."],
    ["Quality", "All entries start as PENDING quality. Review them in the Purchase log."],
    ["Errors", "If any row has a problem, nothing is saved. Fix the file and upload again."],
    ["Limit", `Up to ${MAX_ROWS} rows per upload.`],
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

router.get("/purchase-template", requirePermission("purchases.create"), async (_req, res) => {
  const buf = await buildPurchaseTemplate();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Apollo-Bulk-Purchase-Template.xlsx"');
  res.send(buf);
});

router.post(
  "/purchase-upload",
  requirePermission("purchases.create"),
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const me = (req as unknown as AuthenticatedRequest).user;
    const ws = await readWorkbook(req.body, PURCHASE_SHEET, res);
    if (!ws) return;
    const colIndex = matchColumns(ws, PURCHASE_COLUMNS, res);
    if (!colIndex) return;

    const errors: RowError[] = [];
    interface ParsedPurchase { row: number; skuCode: string; supplier: string; unitType: string; quantity: number; metresPerUnit: number | null; costPrice: number; purchaseDate: string; }
    const parsed: ParsedPurchase[] = [];
    const today = new Date().toISOString().slice(0, 10);
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const raw = (key: PurchaseColKey) => { const idx = colIndex.get(key); return idx ? row.getCell(idx).value : null; };
      const txt = (key: PurchaseColKey) => cellText(raw(key));
      const hasAny = PURCHASE_COLUMNS.some((c) => txt(c.key) !== "");
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) { res.status(400).json({ ok: false, message: `Too many rows.` }); return; }

      const err = (col: PurchaseColKey, msg: string) => errors.push({ row: r, column: PURCHASE_COLUMNS.find((c) => c.key === col)!.header, message: msg });
      const before = errors.length;

      const skuCode = txt("skuCode").replace(/\s+/g, " ").trim();
      if (!skuCode) err("skuCode", "SKU CODE is required");

      const supplier = txt("supplier").replace(/\s+/g, " ").trim();
      if (!supplier) err("supplier", "SUPPLIER NAME is required");
      else if (supplier.length > 100) err("supplier", "SUPPLIER NAME is too long (max 100 characters)");

      let unitType = "";
      const utRaw = txt("unitType");
      if (!utRaw) err("unitType", "UNIT TYPE is required");
      else { unitType = UOM_ALIASES[utRaw.toUpperCase()] ?? ""; if (!unitType) err("unitType", `"${utRaw}" is not valid. Use ${UOM_LIST.join(", ")}`); }

      let quantity = 0;
      const qtyRaw = txt("quantity");
      if (!qtyRaw) err("quantity", "QUANTITY is required");
      else { const n = parseNumber(qtyRaw); if (n === null || n <= 0) err("quantity", `QUANTITY must be above 0 (found "${qtyRaw}")`); else if (n > 99999999) err("quantity", "QUANTITY is too large"); else quantity = n; }

      let metresPerUnit: number | null = null;
      const mpuRaw = txt("metresPerUnit");
      if (mpuRaw) {
        const n = parseNumber(mpuRaw);
        if (n === null || n <= 0) err("metresPerUnit", `METRES PER ROLL / BOX must be above 0 (found "${mpuRaw}")`);
        else if (unitType && !METRE_PACK_UOMS.has(unitType)) err("metresPerUnit", "Only for ROLL, BOX, BANDLE or BORA");
        else metresPerUnit = n;
      } else if (unitType === "rolls") err("metresPerUnit", "METRES PER ROLL / BOX is required for ROLL");

      let costPrice = 0;
      const cpRaw = txt("costPrice");
      if (!cpRaw) err("costPrice", "COST PRICE / M is required");
      else { const n = parseNumber(cpRaw); if (n === null || n <= 0) err("costPrice", `COST PRICE must be above 0 (found "${cpRaw}")`); else costPrice = n; }

      let purchaseDate = "";
      const pdRaw = txt("purchaseDate");
      if (!pdRaw) err("purchaseDate", "PURCHASE DATE is required");
      else {
        const pd = parseDate(raw("purchaseDate"), pdRaw);
        if (!pd) err("purchaseDate", `"${pdRaw}" is not a valid date`);
        else if (pd > today) err("purchaseDate", "PURCHASE DATE cannot be in the future");
        else purchaseDate = pd;
      }

      if (errors.length === before) parsed.push({ row: r, skuCode, supplier, unitType, quantity, metresPerUnit, costPrice, purchaseDate });
    }

    if (dataRows === 0) { res.status(400).json({ ok: false, message: "The file has no data rows." }); return; }

    // Resolve SKUs
    const uniqueCodes = [...new Set(parsed.map((p) => p.skuCode.toUpperCase()))];
    const skuDocs = await Sku.find({ code: { $in: uniqueCodes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) } }).lean();
    const skuByCode = new Map<string, any>();
    skuDocs.forEach((s: any) => skuByCode.set(String(s.code).toUpperCase(), s));

    for (const p of parsed) {
      if (!skuByCode.has(p.skuCode.toUpperCase())) {
        errors.push({ row: p.row, column: "SKU CODE", message: `SKU "${p.skuCode}" not found in the portal` });
      }
    }

    if (errors.length > 0) { sendValidationErrors(res, errors, dataRows); return; }

    try {
      const result = await withTransaction(async (session) => {
        const stockInDocs = [];
        const increments = new Map<string, number>();

        for (const p of parsed) {
          const sku = skuByCode.get(p.skuCode.toUpperCase())!;
          const metresPerRoll = METRE_PACK_UOMS.has(p.unitType) ? p.metresPerUnit : null;
          const stockDelta = metresPerRoll ? p.quantity * metresPerRoll : p.quantity;
          const skuId = String(sku._id);
          increments.set(skuId, (increments.get(skuId) ?? 0) + stockDelta);

          stockInDocs.push({
            skuId: sku._id, supplierName: p.supplier, unitType: p.unitType, quantity: p.quantity,
            metresPerRoll, purchaseDate: new Date(`${p.purchaseDate}T00:00:00.000Z`),
            costPricePerMetre: p.costPrice, qualityStatus: "PENDING" as const, isOpeningStock: false, createdById: me.uid,
          });
        }

        await StockIn.insertMany(stockInDocs, { session: session || undefined });

        for (const [skuId, delta] of increments) {
          await Sku.findByIdAndUpdate(skuId, { $inc: { currentStock: delta } }, { session: session || null });
        }

        await AuditLog.create([{
          actorId: me.uid, action: "BULK_PURCHASE_UPLOAD", entity: "StockIn", entityId: "bulk",
          details: { purchasesCreated: stockInDocs.length, skusAffected: increments.size },
        }], { session: session || undefined });

        return { purchases: stockInDocs.length, skus: increments.size };
      });

      const owners = await User.find({ role: { $in: ["OWNER", "SUPER_ADMIN"] }, active: true }).select("_id");
      if (owners.length > 0) {
        await Notification.insertMany(owners.map((o) => ({
          userId: o._id, message: `Bulk purchase: ${result.purchases} entries recorded by ${me.name}.`, link: "/purchases",
        })));
      }

      res.status(201).json({ ok: true, message: `${result.purchases} purchase entries recorded across ${result.skus} SKUs. Quality status: PENDING.`, purchasesCreated: result.purchases, totalRows: dataRows });
    } catch (e: any) {
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

// ══════════════════════════════════════════════════════
//  4) BULK PRICING  (template + upload)
// ══════════════════════════════════════════════════════

const PRICING_SHEET = "Bulk Pricing";
type PricingColKey = "skuCode" | "newPrice";

interface PricingColumn { key: PricingColKey; header: string; required: boolean; width: number; note: string; textFormat?: boolean; }

const PRICING_COLUMNS: PricingColumn[] = [
  { key: "skuCode", header: "SKU CODE", required: true, width: 46, note: "Exact SKU code. Case-insensitive.", textFormat: true },
  { key: "newPrice", header: "NEW SELLING PRICE / M", required: true, width: 26, note: "New selling price per metre (₹). Must be 0 or above." },
];

async function buildPricingTemplate(me: any): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(PRICING_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });

  const headers = PRICING_COLUMNS.map((c) => ({ header: `${c.header} *`, key: c.key, width: c.width, note: c.note }));
  // Add read-only reference columns
  const fullHeaders = [
    ...headers,
    { header: "ITEM NAME (reference)", key: "refName", width: 25, note: "Read-only: for your reference. Do not change." },
    { header: "CURRENT PRICE (reference)", key: "refPrice", width: 22, note: "Read-only: current selling price. Do not change." },
    { header: "WAREHOUSE (reference)", key: "refWarehouse", width: 16, note: "Read-only: warehouse. Do not change." },
  ];
  stylePlainHeader(ws, fullHeaders);
  addDataValidations(ws, PRICING_COLUMNS);

  // Pre-fill with existing SKUs
  const filter: Record<string, any> = { active: true };
  if (me.warehouses && me.warehouses.length > 0) filter.warehouse = { $in: me.warehouses };
  const skus = await Sku.find(filter).select("code fabricName sellingPricePerMetre warehouse").sort({ code: 1 }).lean();

  skus.forEach((s: any, i: number) => {
    const r = i + 2;
    ws.getCell(r, 1).value = s.code;
    ws.getCell(r, 1).numFmt = "@";
    ws.getCell(r, 2).value = s.sellingPricePerMetre || 0;
    ws.getCell(r, 3).value = s.fabricName;
    ws.getCell(r, 3).font = { color: { argb: "FF999999" } };
    ws.getCell(r, 4).value = s.sellingPricePerMetre || 0;
    ws.getCell(r, 4).font = { color: { argb: "FF999999" } };
    ws.getCell(r, 5).value = s.warehouse;
    ws.getCell(r, 5).font = { color: { argb: "FF999999" } };
  });

  addInstructionSheet(wb, [
    ["How to use", "The template is pre-filled with all active SKUs. Change the NEW SELLING PRICE / M column, then upload."],
    ["Partial updates", "Delete rows you don't want to update. Only rows with data are processed."],
    ["Grey columns", "ITEM NAME, CURRENT PRICE and WAREHOUSE are for reference only. The system ignores them."],
    ["Price 0", "Setting price to 0 means 'not set' — the item will show as unpriced."],
    ["Errors", "If any row has a problem, nothing is saved. Fix the file and upload again."],
    ["Permission", "Only users with the 'Edit Selling Price' permission can upload pricing changes."],
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

router.get("/pricing-template", requirePermission("inventory.editSellingPrice"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const buf = await buildPricingTemplate(me);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Apollo-Bulk-Pricing-Template.xlsx"');
  res.send(buf);
});

router.post(
  "/pricing-upload",
  requirePermission("inventory.editSellingPrice"),
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const me = (req as unknown as AuthenticatedRequest).user;
    const ws = await readWorkbook(req.body, PRICING_SHEET, res);
    if (!ws) return;
    const colIndex = matchColumns(ws, PRICING_COLUMNS, res);
    if (!colIndex) return;

    const errors: RowError[] = [];
    interface ParsedPrice { row: number; skuCode: string; newPrice: number; }
    const parsed: ParsedPrice[] = [];
    const seenCodes = new Map<string, number>();
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const txt = (key: PricingColKey) => { const idx = colIndex.get(key); return idx ? cellText(row.getCell(idx).value) : ""; };
      const hasAny = txt("skuCode") !== "" || txt("newPrice") !== "";
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) { res.status(400).json({ ok: false, message: `Too many rows.` }); return; }

      const err = (col: PricingColKey, msg: string) => errors.push({ row: r, column: PRICING_COLUMNS.find((c) => c.key === col)!.header, message: msg });
      const before = errors.length;

      const skuCode = txt("skuCode").replace(/\s+/g, " ").trim();
      if (!skuCode) err("skuCode", "SKU CODE is required");
      else {
        const k = skuCode.toUpperCase();
        const prev = seenCodes.get(k);
        if (prev) err("skuCode", `Duplicate SKU CODE (also on row ${prev})`);
        else seenCodes.set(k, r);
      }

      let newPrice = 0;
      const priceRaw = txt("newPrice");
      if (priceRaw === "") err("newPrice", "NEW SELLING PRICE is required");
      else {
        const n = parseNumber(priceRaw);
        if (n === null) err("newPrice", `NEW SELLING PRICE must be a number (found "${priceRaw}")`);
        else if (n < 0) err("newPrice", "NEW SELLING PRICE cannot be negative");
        else if (n > 99999999) err("newPrice", "NEW SELLING PRICE is too large");
        else if (Math.round(n * 100) / 100 !== n) err("newPrice", "Price can have at most 2 decimal places");
        else newPrice = n;
      }

      if (errors.length === before) parsed.push({ row: r, skuCode, newPrice });
    }

    if (dataRows === 0) { res.status(400).json({ ok: false, message: "The file has no data rows." }); return; }

    // Resolve SKUs
    const uniqueCodes = [...seenCodes.keys()];
    const skuDocs = await Sku.find({ code: { $in: uniqueCodes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) } }).select("code sellingPricePerMetre").lean();
    const skuByCode = new Map<string, any>();
    skuDocs.forEach((s: any) => skuByCode.set(String(s.code).toUpperCase(), s));

    for (const [code, rowNo] of seenCodes) {
      if (!skuByCode.has(code)) {
        errors.push({ row: rowNo, column: "SKU CODE", message: `SKU "${code}" not found in the portal` });
      }
    }

    if (errors.length > 0) { sendValidationErrors(res, errors, dataRows); return; }

    try {
      const result = await withTransaction(async (session) => {
        let updated = 0;
        let unchanged = 0;
        const priceChanges: any[] = [];

        for (const p of parsed) {
          const sku = skuByCode.get(p.skuCode.toUpperCase())!;
          const oldPrice = Number(sku.sellingPricePerMetre);
          if (oldPrice === p.newPrice) { unchanged++; continue; }

          await Sku.updateOne({ _id: sku._id }, { $set: { sellingPricePerMetre: p.newPrice } }, { session: session || undefined });
          priceChanges.push({ skuId: sku._id, oldPrice, newPrice: p.newPrice, changedById: me.uid });
          updated++;
        }

        if (priceChanges.length > 0) {
          await PriceChange.insertMany(priceChanges, { session: session || undefined });
        }

        await AuditLog.create([{
          actorId: me.uid, action: "BULK_PRICING_UPDATE", entity: "Sku", entityId: "bulk",
          details: { updated, unchanged, totalRows: parsed.length },
        }], { session: session || undefined });

        return { updated, unchanged };
      });

      res.status(200).json({ ok: true, message: `${result.updated} prices updated, ${result.unchanged} unchanged.`, updated: result.updated, unchanged: result.unchanged, totalRows: dataRows });
    } catch (e: any) {
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

// ══════════════════════════════════════════════════════
//  5) BULK ITEM MODIFICATION  (template + upload)
// ══════════════════════════════════════════════════════

const MODIFY_SHEET = "Bulk Modify";
type ModifyColKey = "skuCode" | "fabricName" | "variant" | "warehouse" | "lowStock" | "pattern" | "otherIdentifiers" | "netWeight" | "active";

interface ModifyColumn { key: ModifyColKey; header: string; required: boolean; width: number; note: string; list?: string[]; textFormat?: boolean; }

const MODIFY_COLUMNS: ModifyColumn[] = [
  { key: "skuCode", header: "SKU CODE", required: true, width: 46, note: "Exact SKU code. This identifies which item to change. Cannot be changed.", textFormat: true },
  { key: "fabricName", header: "ITEM NAME", required: false, width: 22, note: "Leave blank to keep current. Fill to change.", textFormat: true },
  { key: "variant", header: "ITEM COLOUR", required: false, width: 16, note: "Leave blank to keep current. Fill to change.", textFormat: true },
  { key: "warehouse", header: "WAREHOUSE", required: false, width: 14, note: "Leave blank to keep current. Fill to change.", list: WAREHOUSES },
  { key: "lowStock", header: "LOW STOCK THRESHOLD", required: false, width: 22, note: "Leave blank to keep current. 0 to turn off." },
  { key: "pattern", header: "PATTERN", required: false, width: 18, note: "Leave blank to keep current. Fill to change.", textFormat: true },
  { key: "otherIdentifiers", header: "OTHER IDENTIFIERS", required: false, width: 25, note: "Leave blank to keep current. Fill to change.", textFormat: true },
  { key: "netWeight", header: "NET WEIGHT (KG)", required: false, width: 16, note: "Leave blank to keep current. Fill to change." },
  { key: "active", header: "ACTIVE", required: false, width: 10, note: "YES or NO. Leave blank to keep current.", list: ["YES", "NO"] },
];

async function buildModifyTemplate(me: any): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(MODIFY_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const headers = MODIFY_COLUMNS.map((c) => ({ header: c.required ? `${c.header} *` : c.header, key: c.key, width: c.width, note: c.note }));
  stylePlainHeader(ws, headers);
  addDataValidations(ws, MODIFY_COLUMNS);

  // Pre-fill with existing SKUs
  const filter: Record<string, any> = {};
  if (me.warehouses && me.warehouses.length > 0) filter.warehouse = { $in: me.warehouses };
  const skus = await Sku.find(filter).select("code fabricName variant warehouse lowStockThreshold pattern otherIdentifiers netWeight active").sort({ code: 1 }).lean();

  skus.forEach((s: any, i: number) => {
    const r = i + 2;
    ws.getCell(r, 1).value = s.code;
    ws.getCell(r, 1).numFmt = "@";
    ws.getCell(r, 2).value = s.fabricName || "";
    ws.getCell(r, 3).value = s.variant || "";
    ws.getCell(r, 4).value = s.warehouse || "";
    ws.getCell(r, 5).value = s.lowStockThreshold || 0;
    ws.getCell(r, 6).value = s.pattern || "";
    ws.getCell(r, 7).value = s.otherIdentifiers || "";
    ws.getCell(r, 8).value = s.netWeight ?? "";
    ws.getCell(r, 9).value = s.active ? "YES" : "NO";
  });

  addInstructionSheet(wb, [
    ["How to use", "The template is pre-filled with all items. Change the fields you want to update, then upload."],
    ["SKU code", "SKU CODE identifies the item. It cannot be changed through this template."],
    ["Partial updates", "Only non-blank fields are updated. Leave a cell blank to keep the current value."],
    ["Delete rows", "Delete rows for items you don't want to change. Only rows with data are processed."],
    ["Active", "Set to NO to deactivate an item, YES to reactivate."],
    ["Errors", "If any row has a problem, nothing is saved."],
    ["Limit", `Up to ${MAX_ROWS} rows per upload.`],
  ]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

router.get("/modify-template", requirePermission("inventory.editSku"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const buf = await buildModifyTemplate(me);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="Apollo-Bulk-Modify-Template.xlsx"');
  res.send(buf);
});

router.post(
  "/modify-upload",
  requirePermission("inventory.editSku"),
  express.raw({ type: () => true, limit: "4mb" }),
  async (req, res) => {
    const me = (req as unknown as AuthenticatedRequest).user;
    const ws = await readWorkbook(req.body, MODIFY_SHEET, res);
    if (!ws) return;
    const colIndex = matchColumns(ws, MODIFY_COLUMNS, res);
    if (!colIndex) return;

    const canToggleStatus = await hasPermission(me.role, "inventory.toggleSkuStatus");
    const allowedWarehouses = me.warehouses && me.warehouses.length > 0 ? new Set(me.warehouses) : null;

    const errors: RowError[] = [];
    interface ParsedModify {
      row: number; skuCode: string;
      fabricName: string | null; variant: string | null; warehouse: string | null;
      lowStock: number | null; pattern: string | null; otherIdentifiers: string | null;
      netWeight: number | null; active: boolean | null;
    }
    const parsed: ParsedModify[] = [];
    const seenCodes = new Map<string, number>();
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const txt = (key: ModifyColKey) => { const idx = colIndex.get(key); return idx ? cellText(row.getCell(idx).value) : ""; };
      const hasAny = MODIFY_COLUMNS.some((c) => txt(c.key) !== "");
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) { res.status(400).json({ ok: false, message: `Too many rows.` }); return; }

      const err = (col: ModifyColKey, msg: string) => errors.push({ row: r, column: MODIFY_COLUMNS.find((c) => c.key === col)!.header, message: msg });
      const before = errors.length;

      const skuCode = txt("skuCode").replace(/\s+/g, " ").trim();
      if (!skuCode) { err("skuCode", "SKU CODE is required"); continue; }
      const k = skuCode.toUpperCase();
      const prev = seenCodes.get(k);
      if (prev) { err("skuCode", `Duplicate SKU CODE (also on row ${prev})`); continue; }
      seenCodes.set(k, r);

      let fabricName: string | null = null;
      const fnRaw = txt("fabricName").replace(/\s+/g, " ").trim();
      if (fnRaw) { if (fnRaw.length > 50) err("fabricName", "ITEM NAME is too long (max 50)"); else fabricName = fnRaw; }

      let variant: string | null = null;
      const vrRaw = txt("variant").replace(/\s+/g, " ").trim();
      if (vrRaw) { if (vrRaw.length > 50) err("variant", "ITEM COLOUR is too long (max 50)"); else variant = vrRaw; }

      let warehouse: string | null = null;
      const whRaw = txt("warehouse");
      if (whRaw) {
        const m = whRaw.match(/^(?:warehouse\s*)?([1-4])$/i);
        if (!m) err("warehouse", `"${whRaw}" is not valid. Use Warehouse 1, 2, 3 or 4`);
        else {
          warehouse = `Warehouse ${m[1]}`;
          if (allowedWarehouses && !allowedWarehouses.has(warehouse)) err("warehouse", `You do not have access to ${warehouse}`);
        }
      }

      let lowStock: number | null = null;
      const lsRaw = txt("lowStock");
      if (lsRaw) { const n = parseNumber(lsRaw); if (n === null || n < 0) err("lowStock", `LOW STOCK THRESHOLD must be a number >= 0 (found "${lsRaw}")`); else lowStock = n; }

      let pattern: string | null = null;
      const ptRaw = txt("pattern").replace(/\s+/g, " ").trim();
      if (ptRaw) { if (ptRaw.length > 50) err("pattern", "PATTERN is too long (max 50)"); else pattern = ptRaw; }

      let otherIdentifiers: string | null = null;
      const oiRaw = txt("otherIdentifiers").replace(/\s+/g, " ").trim();
      if (oiRaw) { if (oiRaw.length > 300) err("otherIdentifiers", "OTHER IDENTIFIERS is too long (max 300)"); else otherIdentifiers = oiRaw; }

      let netWeight: number | null = null;
      const nwRaw = txt("netWeight");
      if (nwRaw) { const n = parseNumber(nwRaw); if (n === null || n < 0) err("netWeight", `NET WEIGHT must be a number >= 0 (found "${nwRaw}")`); else netWeight = n; }

      let active: boolean | null = null;
      const acRaw = txt("active").toUpperCase();
      if (acRaw) {
        if (acRaw === "YES" || acRaw === "Y" || acRaw === "TRUE" || acRaw === "1") active = true;
        else if (acRaw === "NO" || acRaw === "N" || acRaw === "FALSE" || acRaw === "0") active = false;
        else err("active", `"${txt("active")}" is not valid. Use YES or NO`);

        if (active !== null && !canToggleStatus) err("active", "You do not have permission to change item active status");
      }

      // Check that at least one field is being changed
      const hasChange = fabricName !== null || variant !== null || warehouse !== null || lowStock !== null || pattern !== null || otherIdentifiers !== null || netWeight !== null || active !== null;
      if (!hasChange) err("skuCode", "No changes in this row. Fill at least one field besides SKU CODE.");

      if (errors.length === before) parsed.push({ row: r, skuCode, fabricName, variant, warehouse, lowStock, pattern, otherIdentifiers, netWeight, active });
    }

    if (dataRows === 0) { res.status(400).json({ ok: false, message: "The file has no data rows." }); return; }

    // Resolve SKUs
    const uniqueCodes = [...seenCodes.keys()];
    const skuDocs = await Sku.find({ code: { $in: uniqueCodes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) } }).select("code").lean();
    const skuByCode = new Map<string, any>();
    skuDocs.forEach((s: any) => skuByCode.set(String(s.code).toUpperCase(), s));

    for (const [code, rowNo] of seenCodes) {
      if (!skuByCode.has(code) && !errors.some((e) => e.row === rowNo)) {
        errors.push({ row: rowNo, column: "SKU CODE", message: `SKU "${code}" not found in the portal` });
      }
    }

    if (errors.length > 0) { sendValidationErrors(res, errors, dataRows); return; }

    try {
      const result = await withTransaction(async (session) => {
        let modified = 0;
        for (const p of parsed) {
          const sku = skuByCode.get(p.skuCode.toUpperCase())!;
          const $set: Record<string, any> = {};
          if (p.fabricName !== null) { $set.fabricName = p.fabricName; $set.fabricType = p.fabricName; }
          if (p.variant !== null) $set.variant = p.variant;
          if (p.warehouse !== null) $set.warehouse = p.warehouse;
          if (p.lowStock !== null) $set.lowStockThreshold = p.lowStock;
          if (p.pattern !== null) $set.pattern = p.pattern;
          if (p.otherIdentifiers !== null) $set.otherIdentifiers = p.otherIdentifiers;
          if (p.netWeight !== null) $set.netWeight = p.netWeight;
          if (p.active !== null) $set.active = p.active;

          await Sku.updateOne({ _id: sku._id }, { $set }, { session: session || undefined });
          modified++;
        }

        await AuditLog.create([{
          actorId: me.uid, action: "BULK_ITEM_MODIFY", entity: "Sku", entityId: "bulk",
          details: { itemsModified: modified },
        }], { session: session || undefined });

        return { modified };
      });

      res.status(200).json({ ok: true, message: `${result.modified} items updated.`, modified: result.modified, totalRows: dataRows });
    } catch (e: any) {
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

// ══════════════════════════════════════════════════════
//  6) EXPORT: Download current data as Excel
// ══════════════════════════════════════════════════════

router.get("/export-inventory", requirePermission("inventory.view"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const canViewPrices = await hasPermission(me.role, "inventory.viewPrices");

  const filter: Record<string, any> = {};
  if (me.warehouses && me.warehouses.length > 0) filter.warehouse = { $in: me.warehouses };

  const skus = await Sku.find(filter).sort({ code: 1 }).lean();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Inventory Export", { views: [{ state: "frozen", ySplit: 1 }] });

  const cols = [
    { header: "SKU CODE", key: "code", width: 46 },
    { header: "ITEM NAME", key: "fabricName", width: 22 },
    { header: "ITEM COLOUR", key: "variant", width: 16 },
    { header: "WAREHOUSE", key: "warehouse", width: 14 },
    { header: "UOM", key: "uom", width: 12 },
    { header: "CURRENT STOCK", key: "currentStock", width: 16 },
    { header: "METRES PER UNIT", key: "sizeMtr", width: 18 },
    { header: "NET WEIGHT (KG)", key: "netWeight", width: 16 },
    { header: "LOW STOCK THRESHOLD", key: "lowStockThreshold", width: 20 },
    { header: "PATTERN", key: "pattern", width: 18 },
    { header: "ACTIVE", key: "active", width: 10 },
    ...(canViewPrices ? [{ header: "SELLING PRICE / M", key: "sellingPricePerMetre", width: 20 }] : []),
  ];
  stylePlainHeader(ws, cols);

  skus.forEach((s: any) => {
    const uom = (s.uom ?? "metres").toLowerCase();
    const isMPU = METRE_PACK_UOMS.has(uom);
    const displayStock = isMPU && s.sizeMtr && s.sizeMtr > 0 ? s.currentStock / s.sizeMtr : s.currentStock;

    const row: Record<string, any> = {
      code: s.code,
      fabricName: s.fabricName,
      variant: s.variant,
      warehouse: s.warehouse,
      uom: (s.uom ?? "metres").toUpperCase(),
      currentStock: Math.round(displayStock * 100) / 100,
      sizeMtr: s.sizeMtr ?? "",
      netWeight: s.netWeight ?? "",
      lowStockThreshold: s.lowStockThreshold || 0,
      pattern: s.pattern || "",
      active: s.active ? "YES" : "NO",
    };
    if (canViewPrices) row.sellingPricePerMetre = s.sellingPricePerMetre || 0;
    ws.addRow(row);
  });

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="Apollo-Inventory-Export-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(buf);
});

export default router;
