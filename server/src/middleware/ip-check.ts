import type { Request, Response, NextFunction } from "express";
import { WhitelistedIP, User } from "../db.js";
import { verifySession } from "./auth.js";

let cachedIPs: string[] = [];
let lastFetch = 0;
const CACHE_TTL = 30_000;

async function getWhitelistedIPs(): Promise<string[]> {
  if (Date.now() - lastFetch < CACHE_TTL && cachedIPs.length > 0) return cachedIPs;
  const entries = await WhitelistedIP.find({ active: true }).select("ip").lean();
  cachedIPs = entries.map((e) => e.ip);
  lastFetch = Date.now();
  return cachedIPs;
}

function extractIP(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  let ip = forwarded ? String(forwarded).split(",")[0].trim() : req.socket.remoteAddress || "";
  if (ip === "::1" || ip === "::ffff:127.0.0.1") ip = "127.0.0.1";
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip;
}

const OWNER_ROLE = "OWNER";

async function isOwnerRequest(req: Request): Promise<boolean> {
  try {
    // Sign-in attempt: look the account up by the submitted username.
    if (req.method === "POST" && (req.path === "/auth/login" || req.path === "/" || req.path === "")) {
      const key = String(req.body?.username ?? "").trim().toLowerCase();
      if (!key) return false;
      const compact = key.replace(/\s+/g, "");
      const user = await User.findOne({
        $or: [{ username: key }, { email: key }, { username: compact }],
      })
        .select("role active")
        .lean();
      return !!user && user.active && user.role === OWNER_ROLE;
    }

    // Everything else: signed-in owner (role re-checked in the database).
    const header = req.headers.authorization;
    const session = await verifySession(header?.startsWith("Bearer ") ? header.slice(7) : undefined);
    if (!session) return false;
    const user = await User.findById(session.uid).select("role active").lean();
    return !!user && user.active && user.role === OWNER_ROLE;
  } catch {
    return false;
  }
}

export async function ipWhitelistCheck(req: Request, res: Response, next: NextFunction) {
  if (req.method === "OPTIONS") { next(); return; }
  const allowedIPs = await getWhitelistedIPs();

  if (allowedIPs.length === 0) {
    next();
    return;
  }

  const clientIP = extractIP(req);

  if (clientIP === "127.0.0.1" || clientIP === "localhost") {
    next();
    return;
  }

  if (allowedIPs.includes(clientIP)) {
    next();
    return;
  }

  // Owners are exempt from the IP whitelist. A blocked IP gets the same 403 for
  // every non-owner (or unknown) account, so it learns nothing beyond which
  // usernames are owners.
  if (await isOwnerRequest(req)) {
    next();
    return;
  }

  console.warn(`[IP-BLOCK] Denied request from ${clientIP} to ${req.method} ${req.path}`);
  res.status(403).json({ ok: false, message: `Access denied. Your IP (${clientIP}) is not authorised.` });
}

export function clearIPCache() {
  cachedIPs = [];
  lastFetch = 0;
}
