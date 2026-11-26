import { Router } from "express";
import { AuditLog, User } from "../db.js";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middleware/auth.js";

const router = Router();
router.use(requireAuth);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

router.get("/", requireRole("OWNER", "SUPER_ADMIN"), async (req, res) => {
  const { action, actor, entity, from, to, q } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const PAGE = 30;
  const filter: Record<string, any> = {};

  if (action) filter.action = String(action);
  if (entity) filter.entity = String(entity);
  if (actor) filter.actorId = String(actor);

  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(`${from}T00:00:00.000Z`);
    if (to) filter.createdAt.$lte = new Date(`${to}T23:59:59.999Z`);
  }

  if (q) {
    const regex = new RegExp(escapeRegex(String(q)), "i");
    filter.$or = [
      { action: regex },
      { entity: regex },
      { entityId: regex },
    ];
  }

  const [rows, count, users] = await Promise.all([
    AuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE)
      .limit(PAGE)
      .lean(),
    AuditLog.countDocuments(filter),
    User.find().select("_id name username").lean(),
  ]);

  const userMap = new Map(users.map((u) => [u._id.toString(), { name: u.name, username: u.username }]));

  const enriched = rows.map((r) => {
    const actor = userMap.get(String(r.actorId));
    return {
      id: r._id.toString(),
      action: r.action,
      entity: r.entity,
      entityId: r.entityId,
      details: r.details,
      actorName: actor?.name || "Unknown",
      actorUsername: actor?.username || "unknown",
      createdAt: r.createdAt,
    };
  });

  const actions = await AuditLog.distinct("action");
  const entities = await AuditLog.distinct("entity");
  const actors = users.map((u) => ({ id: u._id.toString(), name: u.name, username: u.username }));

  res.json({ rows: enriched, count, page, pages: Math.ceil(count / PAGE), actions, entities, actors });
});

export default router;
