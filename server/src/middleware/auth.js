import crypto from "node:crypto";

function base64UrlDecode(value) {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Authentication required." });
  }

  const token = header.slice(7);
  const parts = token.split(".");
  if (parts.length !== 3) {
    return res.status(401).json({ error: "Invalid access token." });
  }

  const secret = process.env.JWT_SECRET || "change-this-jwt-secret";
  const signature = crypto.createHmac("sha256", secret)
    .update(`${parts[0]}.${parts[1]}`)
    .digest("base64url");

  try {
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(parts[2]))) {
      return res.status(401).json({ error: "Invalid access token." });
    }
    const payload = base64UrlDecode(parts[1]);
    if (!payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) {
      return res.status(401).json({ error: "Access token expired." });
    }
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: "Invalid access token." });
  }
}
