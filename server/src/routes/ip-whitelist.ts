import { Router } from "express";
import { WhitelistedIP, AuditLog } from "../db.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";
import { clearIPCache } from "../middleware/ip-check.js";

const router = Router();
router.use(requireAuth);

router.get("/", requireRole("OWNER", "SUPER_ADMIN"), async (_req, res) => {
  const ips = await WhitelistedIP.find().sort({ createdAt: -1 }).lean();
  res.json(ips.map((ip) => ({
    id: ip._id.toString(),
    ip: ip.ip,
    label: ip.label,
    active: ip.active,
    createdAt: ip.createdAt,
  })));
});

router.post("/", requireRole("OWNER", "SUPER_ADMIN"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const { ip, label } = req.body;
  if (!ip || !label) {
    res.status(400).json({ ok: false, message: "IP address and label are required." });
    return;
  }

  const trimmedIp = String(ip).trim();
  const exists = await WhitelistedIP.findOne({ ip: trimmedIp });
  if (exists) {
    res.status(400).json({ ok: false, message: "This IP is already whitelisted." });
    return;
  }

  const entry = await WhitelistedIP.create({
    ip: trimmedIp,
    label: String(label).trim(),
    addedById: me.uid,
    active: true,
  });

  await AuditLog.create({
    actorId: me.uid,
    action: "IP_WHITELISTED",
    entity: "WhitelistedIP",
    entityId: entry._id.toString(),
    details: { ip: trimmedIp, label: String(label).trim() },
  });

  clearIPCache();
  res.json({ ok: true, message: "IP whitelisted." });
});

router.patch("/:id/active", requireRole("OWNER", "SUPER_ADMIN"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const { active } = req.body;
  const entry = await WhitelistedIP.findById(req.params.id);
  if (!entry) { res.status(404).json({ ok: false, message: "Not found." }); return; }

  entry.active = Boolean(active);
  await entry.save();

  await AuditLog.create({
    actorId: me.uid,
    action: active ? "IP_ACTIVATED" : "IP_DEACTIVATED",
    entity: "WhitelistedIP",
    entityId: entry._id.toString(),
    details: { ip: entry.ip, label: entry.label },
  });

  clearIPCache();
  res.json({ ok: true, message: active ? "IP activated." : "IP deactivated." });
});

router.delete("/:id", requireRole("OWNER", "SUPER_ADMIN"), async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const entry = await WhitelistedIP.findById(req.params.id);
  if (!entry) { res.status(404).json({ ok: false, message: "Not found." }); return; }

  const { ip, label } = entry;
  await entry.deleteOne();

  await AuditLog.create({
    actorId: me.uid,
    action: "IP_REMOVED",
    entity: "WhitelistedIP",
    entityId: req.params.id,
    details: { ip, label },
  });

  clearIPCache();
  res.json({ ok: true, message: "IP removed." });
});

export default router;
