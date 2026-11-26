import type { Request, Response, NextFunction } from "express";
import { WhitelistedIP } from "../db.js";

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

export async function ipWhitelistCheck(req: Request, res: Response, next: NextFunction) {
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

  res.status(403).json({ ok: false, message: "Access denied. Your IP is not authorised." });
}

export function clearIPCache() {
  cachedIPs = [];
  lastFetch = 0;
}
