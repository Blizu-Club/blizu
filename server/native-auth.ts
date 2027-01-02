import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Store } from "./db.js";
import { now } from "./db.js";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const ACCESS_TTL_MS = 15 * 60_000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;

export type NativeTokenPair = {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  expiresIn: number;
};

function issuePair(store: Store, userId: string, familyId: string) {
  const accessToken = randomBytes(32).toString("base64url");
  const refreshToken = randomBytes(48).toString("base64url");
  const createdAt = now();
  store.run(
    "INSERT INTO native_access_tokens (tokenHash,familyId,userId,expiresAt,createdAt) VALUES (?,?,?,?,?)",
    digest(accessToken), familyId, userId, new Date(Date.now() + ACCESS_TTL_MS).toISOString(), createdAt,
  );
  store.run(
    "INSERT INTO native_refresh_tokens (tokenHash,familyId,userId,expiresAt,createdAt) VALUES (?,?,?,?,?)",
    digest(refreshToken), familyId, userId, new Date(Date.now() + REFRESH_TTL_MS).toISOString(), createdAt,
  );
  return { accessToken, refreshToken, tokenType: "Bearer" as const, expiresIn: ACCESS_TTL_MS / 1000 };
}

export function createNativeSession(store: Store, userId: string): NativeTokenPair {
  const restriction = store.get<{ reason: string }>(
    "SELECT reason FROM account_restrictions WHERE userId=?", userId,
  );
  if (restriction) throw new Error("ACCOUNT_RESTRICTED");
  const familyId = randomUUID();
  return store.transaction(() => {
    store.run(
      "INSERT INTO native_token_families (id,userId,createdAt) VALUES (?,?,?)",
      familyId, userId, now(),
    );
    return issuePair(store, userId, familyId);
  });
}

export function rotateNativeRefreshToken(store: Store, refreshToken: string): (NativeTokenPair & { userId: string }) | null {
  if (!/^[A-Za-z0-9_-]{64}$/.test(refreshToken)) return null;
  const tokenHash = digest(refreshToken);
  return store.transaction(() => {
    const current = store.get<{
      familyId: string; userId: string; expiresAt: string; usedAt: string | null;
      revokedAt: string | null; familyRevokedAt: string | null;
    }>(
      `SELECT r.familyId,r.userId,r.expiresAt,r.usedAt,r.revokedAt,f.revokedAt familyRevokedAt
       FROM native_refresh_tokens r JOIN native_token_families f ON f.id=r.familyId
       WHERE r.tokenHash=?`, tokenHash,
    );
    if (!current) return null;
    if (current.usedAt) {
      // A rotated refresh token was replayed: revoke every token in its family.
      store.run("UPDATE native_token_families SET revokedAt=? WHERE id=? AND revokedAt IS NULL", now(), current.familyId);
      return null;
    }
    if (current.revokedAt || current.familyRevokedAt || current.expiresAt <= now()) return null;
    const claimed = store.run(
      "UPDATE native_refresh_tokens SET usedAt=? WHERE tokenHash=? AND usedAt IS NULL AND revokedAt IS NULL",
      now(), tokenHash,
    );
    if (!claimed.changes) {
      store.run("UPDATE native_token_families SET revokedAt=? WHERE id=? AND revokedAt IS NULL", now(), current.familyId);
      return null;
    }
    store.run("DELETE FROM native_access_tokens WHERE familyId=? AND expiresAt<=?", current.familyId, now());
    return { ...issuePair(store, current.userId, current.familyId), userId: current.userId };
  });
}

export function findNativeAccessUserId(store: Store, accessToken: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(accessToken)) return null;
  return store.get<{ userId: string }>(
    `SELECT a.userId FROM native_access_tokens a
     JOIN native_token_families f ON f.id=a.familyId
     WHERE a.tokenHash=? AND a.expiresAt>? AND f.revokedAt IS NULL
       AND NOT EXISTS (SELECT 1 FROM account_restrictions ar WHERE ar.userId=a.userId)`,
    digest(accessToken), now(),
  )?.userId ?? null;
}

export function revokeNativeSession(store: Store, token: string): void {
  const tokenHash = digest(token);
  store.transaction(() => {
    const row = store.get<{ familyId: string }>(
      "SELECT familyId FROM native_refresh_tokens WHERE tokenHash=? UNION SELECT familyId FROM native_access_tokens WHERE tokenHash=? LIMIT 1",
      tokenHash, tokenHash,
    );
    if (row)
      store.run("UPDATE native_token_families SET revokedAt=? WHERE id=? AND revokedAt IS NULL", now(), row.familyId);
  });
}
