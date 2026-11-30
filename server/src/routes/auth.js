import { Router } from "express";
import crypto from "node:crypto";
import { query } from "../db.js";

const router = Router();
const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function secret() {
  return process.env.JWT_SECRET || "change-this-jwt-secret";
}

function hashPassword(password) {
  return crypto.pbkdf2Sync(password, "university-ems", 100000, 32, "sha256").toString("hex");
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes("$")) {
    return false;
  }
  const [, iterations, salt, digest] = stored.split("$");
  const candidate = crypto.pbkdf2Sync(password, salt, Number(iterations), 32, "sha256");
  return crypto.timingSafeEqual(candidate, Buffer.from(digest, "hex"));
}

function base64Url(value) {
  return Buffer.from(value).toString("base64url");
}

function signAccessToken(user) {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({
    sub: String(user.id),
    username: user.username,
    role: user.role,
    exp: Math.floor(Date.now() / 1000) + ACCESS_TTL_SECONDS,
  }));
  const signature = crypto.createHmac("sha256", secret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function hashRefreshToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function createRefreshToken(userId) {
  const token = crypto.randomBytes(48).toString("base64url");
  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '30 days')`,
    [userId, hashRefreshToken(token)]
  );
  return token;
}

router.post("/login", async (req, res, next) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required." });
    }

    const result = await query(
      `SELECT id, username, email, password_hash, role, is_active
       FROM users
       WHERE username = $1`,
      [username]
    );
    const user = result.rows[0];
    if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: "Invalid username or password." });
    }

    await query("UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1", [user.id]);
    res.json({
      accessToken: signAccessToken(user),
      refreshToken: await createRefreshToken(user.id),
      user: { id: user.id, username: user.username, name: user.username, role: user.role },
    });
  } catch (err) {
    next(err);
  }
});

router.post("/refresh", async (req, res, next) => {
  try {
    const refreshToken = req.body.refreshToken;
    if (!refreshToken) {
      return res.status(400).json({ error: "Refresh token is required." });
    }

    const tokenHash = hashRefreshToken(refreshToken);
    const stored = await query(
      `SELECT rt.id, rt.user_id, u.username, u.role, u.is_active
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1
         AND rt.revoked_at IS NULL
         AND rt.expires_at > NOW()`,
      [tokenHash]
    );
    const record = stored.rows[0];
    if (!record || !record.is_active) {
      return res.status(401).json({ error: "Refresh token is invalid or expired." });
    }

    await query("UPDATE refresh_tokens SET revoked_at = NOW() WHERE id = $1", [record.id]);
    res.json({
      accessToken: signAccessToken(record),
      refreshToken: await createRefreshToken(record.user_id),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/logout", async (req, res, next) => {
  try {
    const refreshToken = req.body.refreshToken;
    if (refreshToken) {
      await query(
        "UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
        [hashRefreshToken(refreshToken)]
      );
    }
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

export default router;
