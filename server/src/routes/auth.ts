import { Router } from "express";
import bcrypt from "bcryptjs";
import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import { User, AuditLog } from "../models/index.js";
import { signSession, requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { getRolePermissions, hasPermission } from "../access-control.js";
import { passwordSchema, zodMessage } from "../validation.js";

const router = Router();

const attempts = new Map<string, { n: number; first: number }>();
const WINDOW = 60 * 1000;

function tooMany(key: string) {
  const a = attempts.get(key);
  if (!a) return false;
  if (Date.now() - a.first > WINDOW) {
    attempts.delete(key);
    return false;
  }
  return a.n >= 5;
}

function fail(key: string) {
  const a = attempts.get(key);
  if (!a || Date.now() - a.first > WINDOW) attempts.set(key, { n: 1, first: Date.now() });
  else a.n++;
}

router.post("/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    res.status(400).json({ ok: false, message: "Enter your username and password." });
    return;
  }

  const key = String(username).trim().toLowerCase();
  const compactKey = key.replace(/\s+/g, "");
  if (tooMany(key)) {
    res.status(429).json({ ok: false, message: "Too many failed attempts. Please wait 1 minute." });
    return;
  }

  const orQuery: Record<string, string>[] = [{ username: key }, { email: key }];
  if (compactKey !== key) {
    orQuery.push({ username: compactKey });
  }
  const user = await User.findOne({ $or: orQuery });
  const valid = user && user.active && (await bcrypt.compare(String(password), user.passwordHash));
  if (!user || !valid) {
    fail(key);
    res.status(401).json({ ok: false, message: "Incorrect username or password." });
    return;
  }

  attempts.delete(key);

  if (user.twoFactorEnabled && user.totpSecret) {
    const { totpCode } = req.body;
    if (!totpCode) {
      res.json({ ok: false, requires2FA: true, message: "Enter your authenticator code." });
      return;
    }
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(user.totpSecret), digits: 6, period: 30 });
    const delta = totp.validate({ token: String(totpCode), window: 1 });
    if (delta === null) {
      res.status(401).json({ ok: false, requires2FA: true, message: "Invalid authenticator code." });
      return;
    }
  }

  const permissions = await getRolePermissions(user.role);
  const token = await signSession({
    uid: user.id || user._id.toString(),
    name: user.name,
    role: user.role,
    warehouses: user.warehouses,
  });
  res.json({
    ok: true,
    token,
    user: { name: user.name, role: user.role, mustChangePassword: user.mustChangePassword, permissions },
  });
});

router.post("/change-password", requireAuth, async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  if (!(await hasPermission(me.role, "account.changePassword"))) {
    res.status(403).json({ ok: false, message: "Password changes are disabled for your role." });
    return;
  }
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ ok: false, ...zodMessage(parsed.error) });
    return;
  }

  const user = await User.findById(me.uid);
  if (!user) {
    res.status(404).json({ ok: false, message: "User not found." });
    return;
  }

  if (!(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) {
    res.status(400).json({
      ok: false,
      message: "Your current password is incorrect.",
      fields: { currentPassword: "Incorrect password" },
    });
    return;
  }

  if (parsed.data.currentPassword === parsed.data.newPassword) {
    res.status(400).json({
      ok: false,
      message: "Choose a different password.",
      fields: { newPassword: "Must be different" },
    });
    return;
  }

  user.passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  user.mustChangePassword = false;
  await user.save();

  await AuditLog.create({
    actorId: me.uid,
    action: "PASSWORD_CHANGED",
    entity: "User",
    entityId: me.uid,
  });

  res.json({ ok: true, message: "Password updated." });
});

router.get("/2fa/status", requireAuth, async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const user = await User.findById(me.uid).select("twoFactorEnabled").lean();
  res.json({ ok: true, enabled: !!user?.twoFactorEnabled });
});

router.post("/2fa/setup", requireAuth, async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const user = await User.findById(me.uid);
  if (!user) { res.status(404).json({ ok: false, message: "User not found." }); return; }
  if (user.twoFactorEnabled) { res.status(400).json({ ok: false, message: "2FA is already enabled." }); return; }

  const secret = new OTPAuth.Secret({ size: 20 });
  const totp = new OTPAuth.TOTP({
    issuer: "Apollo Interfabs",
    label: user.username,
    secret,
    digits: 6,
    period: 30,
  });

  user.totpSecret = secret.base32;
  await user.save();

  const uri = totp.toString();
  const qrDataUrl = await QRCode.toDataURL(uri);

  res.json({ ok: true, qr: qrDataUrl, secret: secret.base32, uri });
});

router.post("/2fa/verify", requireAuth, async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const { code } = req.body;
  if (!code) { res.status(400).json({ ok: false, message: "Enter the 6-digit code." }); return; }

  const user = await User.findById(me.uid);
  if (!user || !user.totpSecret) { res.status(400).json({ ok: false, message: "Run setup first." }); return; }

  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(user.totpSecret), digits: 6, period: 30 });
  const delta = totp.validate({ token: String(code), window: 1 });
  if (delta === null) { res.status(400).json({ ok: false, message: "Invalid code. Try again." }); return; }

  user.twoFactorEnabled = true;
  await user.save();

  await AuditLog.create({ actorId: me.uid, action: "2FA_ENABLED", entity: "User", entityId: me.uid });

  res.json({ ok: true, message: "Two-factor authentication enabled." });
});

router.post("/2fa/disable", requireAuth, async (req, res) => {
  const me = (req as unknown as AuthenticatedRequest).user;
  const { password } = req.body;
  if (!password) { res.status(400).json({ ok: false, message: "Enter your password to disable 2FA." }); return; }

  const user = await User.findById(me.uid);
  if (!user) { res.status(404).json({ ok: false, message: "User not found." }); return; }
  if (!user.twoFactorEnabled) { res.status(400).json({ ok: false, message: "2FA is not enabled." }); return; }

  if (!(await bcrypt.compare(String(password), user.passwordHash))) {
    res.status(400).json({ ok: false, message: "Incorrect password." });
    return;
  }

  user.twoFactorEnabled = false;
  user.totpSecret = null;
  await user.save();

  await AuditLog.create({ actorId: me.uid, action: "2FA_DISABLED", entity: "User", entityId: me.uid });

  res.json({ ok: true, message: "Two-factor authentication disabled." });
});

export default router;
