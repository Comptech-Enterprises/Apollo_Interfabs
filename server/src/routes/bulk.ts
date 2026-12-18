import express, { Router } from "express";
import ExcelJS from "exceljs";
import { Sku, StockIn, AuditLog, Notification, User, FabricType, withTransaction } from "../db.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { requirePermission } from "../access-control.js";

const router = Router();
router.use(requireAuth);

const SHEET_NAME = "Stock Upload";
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

type ColKey =
  | "code" | "fabricName" | "variant" | "warehouse" | "size" | "sizeUnit" | "uom" | "stock"
  | "metresPerUnit" | "packQty" | "packUnit" | "rate" | "netWeight" | "supplier" | "purchaseDate";

interface Column {
  key: ColKey;
  header: string;
  required: boolean;
  width: number;
  note: string;
  list?: string[];
}

const COLUMNS: Column[] = [
  { key: "code", header: "UNIQUE CODE", required: true, width: 46, note: "Used exactly as typed as the item code and SKU code. Must be different for every row." },
  { key: "fabricName", header: "ITEM NAME", required: true, width: 22, note: "Fabric type / item name, e.g. MICRO DOT. New names are added to Fabric Types automatically." },
  { key: "variant", header: "ITEM COLOUR", required: false, width: 16, note: "Colour or variant. Leave blank if not applicable." },
  { key: "warehouse", header: "WAREHOUSE", required: true, width: 14, note: "Warehouse 1, 2, 3 or 4." , list: WAREHOUSES },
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
  { key: "purchaseDate", header: "PURCHASE DATE", required: false, width: 16, note: "Optional. Use DD/MM/YYYY or YYYY-MM-DD." },
];

const headerLabel = (c: Column) => (c.required ? `${c.header} *` : c.header);

async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: headerLabel(c), key: c.key, width: c.width }));

  const head = ws.getRow(1);
  head.height = 32;
  head.eachCell((cell, col) => {
    const def = COLUMNS[col - 1];
    cell.font = { bold: true };
    cell.border = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.note = def.note;
  });

  for (let r = 2; r <= MAX_ROWS + 1; r++) {
    COLUMNS.forEach((c, i) => {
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
      if (c.key === "purchaseDate") cell.numFmt = "dd/mm/yyyy";
      if (c.key === "code" || c.key === "fabricName" || c.key === "variant") cell.numFmt = "@";
    });
  }

  const info = wb.addWorksheet("Instructions");
  info.columns = [{ width: 28 }, { width: 100 }];
  const lines: [string, string][] = [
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
  ];
  lines.forEach(([a, b]) => {
    const row = info.addRow([a, b]);
    row.getCell(1).font = { bold: true };
    row.alignment = { vertical: "top", wrapText: true };
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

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

interface RowError {
  row: number;
  column: string;
  message: string;
}

interface ParsedRow {
  row: number;
  code: string;
  fabricName: string;
  variant: string;
  warehouse: string;
  size: number | null;
  sizeUnit: string | null;
  uom: string;
  stock: number;
  metresPerUnit: number | null;
  packQty: number | null;
  packUnit: string | null;
  rate: number | null;
  netWeight: number | null;
  supplier: string | null;
  purchaseDate: string | null;
}

router.get("/stock-template", requirePermission("purchases.create"), async (_req, res) => {
  const buf = await buildTemplate();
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
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ ok: false, message: "No file received. Choose an .xlsx file." });
      return;
    }

    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(body as any);
    } catch {
      res.status(400).json({ ok: false, message: "Could not read the file. Upload an .xlsx file made from the template." });
      return;
    }
    const ws = wb.getWorksheet(SHEET_NAME) ?? wb.worksheets[0];
    if (!ws) {
      res.status(400).json({ ok: false, message: "The file has no sheets." });
      return;
    }

    const colIndex = new Map<ColKey, number>();
    ws.getRow(1).eachCell((cell, col) => {
      const name = cellText(cell.value).replace(/\*/g, "").trim().toUpperCase();
      const def = COLUMNS.find((c) => c.header === name);
      if (def) colIndex.set(def.key, col);
    });
    const missingCols = COLUMNS.filter((c) => c.required && !colIndex.has(c.key)).map((c) => c.header);
    if (missingCols.length > 0) {
      res.status(400).json({
        ok: false,
        message: `Template columns missing: ${missingCols.join(", ")}. Download a fresh template and copy your data into it.`,
      });
      return;
    }

    const errors: RowError[] = [];
    const parsed: ParsedRow[] = [];
    const seenCodes = new Map<string, number>();
    const allowedWarehouses = me.warehouses && me.warehouses.length > 0 ? new Set(me.warehouses) : null;
    const today = new Date().toISOString().slice(0, 10);
    let dataRows = 0;

    for (let r = 2; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const raw = (key: ColKey) => {
        const idx = colIndex.get(key);
        return idx ? row.getCell(idx).value : null;
      };
      const txt = (key: ColKey) => cellText(raw(key));
      const hasAny = COLUMNS.some((c) => txt(c.key) !== "");
      if (!hasAny) continue;
      dataRows++;
      if (dataRows > MAX_ROWS) {
        res.status(400).json({ ok: false, message: `Too many rows. Upload at most ${MAX_ROWS} rows at a time.` });
        return;
      }

      const err = (column: ColKey, message: string) =>
        errors.push({ row: r, column: COLUMNS.find((c) => c.key === column)!.header, message });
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
          if (allowedWarehouses && !allowedWarehouses.has(warehouse)) {
            err("warehouse", `You do not have access to ${warehouse}`);
          }
        }
      }

      let size: number | null = null;
      const sizeRaw = txt("size");
      if (sizeRaw) {
        size = parseNumber(sizeRaw);
        if (size === null || size < 0) {
          err("size", `SIZE must be a number only (found "${sizeRaw}"). Put the unit in SIZE UNIT`);
          size = null;
        }
      }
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
      else {
        uom = UOM_ALIASES[uomRaw.toUpperCase()] ?? "";
        if (!uom) err("uom", `"${uomRaw}" is not a valid UOM. Use ${UOM_LIST.join(", ")}`);
      }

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
      } else if (uom === "rolls") {
        err("metresPerUnit", "METRES PER ROLL / BOX is required for ROLL");
      }

      let packQty: number | null = null;
      const packQtyRaw = txt("packQty");
      if (packQtyRaw) {
        const n = parseNumber(packQtyRaw);
        if (n === null || n <= 0) err("packQty", `PAIRS / PCS PER PACK must be a number only (found "${packQtyRaw}")`);
        else packQty = n;
      }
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
      if (rateRaw) {
        const n = parseNumber(rateRaw);
        if (n === null || n < 0 || n > 99999999) err("rate", `RATE must be a number (found "${rateRaw}")`);
        else rate = n;
      }

      let netWeight: number | null = null;
      const nwRaw = txt("netWeight");
      if (nwRaw) {
        const n = parseNumber(nwRaw);
        if (n === null || n < 0 || n > 99999999) err("netWeight", `NET WEIGHT must be a number (found "${nwRaw}")`);
        else netWeight = n;
      }

      const supplier = txt("supplier").replace(/\s+/g, " ").trim();
      if (supplier.length > 100) err("supplier", "SUPPLIER NAME is too long (max 100 characters)");

      let purchaseDate: string | null = null;
      const pdRaw = txt("purchaseDate");
      if (pdRaw) {
        purchaseDate = parseDate(raw("purchaseDate"), pdRaw);
        if (!purchaseDate) err("purchaseDate", `PURCHASE DATE "${pdRaw}" is not a valid date. Use DD/MM/YYYY`);
        else if (purchaseDate > today) {
          err("purchaseDate", "PURCHASE DATE cannot be in the future");
          purchaseDate = null;
        }
      }

      if (errors.length === before) {
        parsed.push({
          row: r, code, fabricName, variant, warehouse, size, sizeUnit, uom, stock, metresPerUnit,
          packQty, packUnit, rate, netWeight, supplier: supplier || null, purchaseDate,
        });
      }
    }

    if (dataRows === 0) {
      res.status(400).json({ ok: false, message: "The file has no data rows. Fill the template and upload again." });
      return;
    }

    // Codes that already exist in the portal
    const codes = [...seenCodes.keys()];
    if (codes.length > 0) {
      const existing = await Sku.find({
        $or: [
          { code: { $in: codes } },
          { itemCode: { $in: codes.map((c) => new RegExp(`^${escapeRegex(c)}$`, "i")) } },
        ],
      })
        .select("code itemCode")
        .lean();
      const taken = new Set<string>();
      existing.forEach((s: any) => {
        taken.add(String(s.code).toUpperCase());
        if (s.itemCode) taken.add(String(s.itemCode).toUpperCase());
      });
      for (const [code, rowNo] of seenCodes) {
        if (taken.has(code) && !errors.some((e) => e.row === rowNo && e.column === "UNIQUE CODE")) {
          errors.push({ row: rowNo, column: "UNIQUE CODE", message: "This code already exists in the portal" });
        }
      }
    }

    if (errors.length > 0) {
      errors.sort((a, b) => a.row - b.row);
      res.status(400).json({
        ok: false,
        message: `Nothing was uploaded. ${new Set(errors.map((e) => e.row)).size} of ${dataRows} rows have problems. Fix them and upload again.`,
        totalRows: dataRows,
        errors,
      });
      return;
    }

    try {
      const result = await withTransaction(async (session) => {
        const fabricNames = [...new Set(parsed.map((p) => p.fabricName))];
        for (const name of fabricNames) {
          await FabricType.updateOne(
            { name: { $regex: new RegExp(`^${escapeRegex(name)}$`, "i") } },
            { $setOnInsert: { name, active: true } },
            { upsert: true, session: session || undefined }
          );
        }

        const skuDocs = parsed.map((p) => {
          const packed = METRE_PACK_UOMS.has(p.uom) && p.metresPerUnit ? p.metresPerUnit : null;
          return {
            code: p.code,
            itemCode: p.code,
            fabricName: p.fabricName,
            fabricType: p.fabricName,
            variant: p.variant,
            uom: p.uom,
            sizeMtr: packed,
            sizeValue: p.size,
            sizeUnit: p.sizeUnit,
            sizeInch: p.sizeUnit === "inch" ? p.size : null,
            packQty: p.packQty,
            packUnit: p.packUnit,
            netWeight: p.netWeight,
            warehouse: p.warehouse,
            sellingPricePerMetre: 0,
            lowStockThreshold: 0,
            currentStock: packed ? p.stock * packed : p.stock,
            active: true,
            createdById: me.uid,
          };
        });
        const skus = await Sku.insertMany(skuDocs, { session: session || undefined });

        const stockIns = parsed
          .map((p, i) => ({ p, sku: skus[i] }))
          .filter(({ p }) => p.stock > 0)
          .map(({ p, sku }) => ({
            skuId: sku._id,
            supplierName: p.supplier,
            unitType: p.uom,
            quantity: p.stock,
            metresPerRoll: METRE_PACK_UOMS.has(p.uom) ? p.metresPerUnit : null,
            purchaseDate: p.purchaseDate ? new Date(`${p.purchaseDate}T00:00:00.000Z`) : null,
            costPricePerMetre: p.rate,
            qualityStatus: "APPROVED" as const,
            isOpeningStock: true,
            createdById: me.uid,
          }));
        if (stockIns.length > 0) {
          await StockIn.insertMany(stockIns, { session: session || undefined });
        }

        await AuditLog.create(
          [
            {
              actorId: me.uid,
              action: "BULK_STOCK_UPLOAD",
              entity: "Sku",
              entityId: "bulk",
              details: { skusCreated: skus.length, openingStockEntries: stockIns.length },
            },
          ],
          { session: session || undefined }
        );
        return { skus: skus.length, entries: stockIns.length };
      });

      const owners = await User.find({ role: { $in: ["OWNER", "SUPER_ADMIN"] }, active: true }).select("_id");
      if (owners.length > 0) {
        await Notification.insertMany(
          owners.map((o) => ({
            userId: o._id,
            message: `Bulk upload: ${result.skus} SKUs created. Please set selling prices.`,
            link: "/skus",
          }))
        );
      }

      res.status(201).json({
        ok: true,
        message: `${result.skus} SKUs created, ${result.entries} opening stock entries recorded.`,
        created: result.skus,
        openingStockEntries: result.entries,
        totalRows: dataRows,
      });
    } catch (e: any) {
      if (e?.code === 11000) {
        res.status(400).json({ ok: false, message: "A code in the file already exists in the portal. Nothing was uploaded." });
        return;
      }
      res.status(500).json({ ok: false, message: e?.message || "Upload failed. Nothing was saved." });
    }
  }
);

export default router;
