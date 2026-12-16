import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Request, Response } from "express";

import { getPool } from "./db";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function credentialHash(credential: string): string {
  return createHash("sha256").update(credential).digest("hex");
}

export const installationCredentialPattern = /^[A-Za-z0-9_-]{43}$/;

export async function registerInstallation(): Promise<string> {
  const credential = randomBytes(32).toString("base64url");
  await getPool().query(
    "INSERT INTO recipe_installations (credential_hash, scope_key) VALUES ($1, $2)",
    [credentialHash(credential), `installation-${randomUUID()}`],
  );
  return credential;
}

export async function authenticateInstallation(
  request: Request,
): Promise<string> {
  const authorization = request.header("authorization");
  const credential = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  if (installationCredentialPattern.test(credential)) {
    const result = await getPool().query<{ scope_key: string }>(
      "SELECT scope_key FROM recipe_installations WHERE credential_hash = $1",
      [credentialHash(credential)],
    );
    if (result.rows[0]) return result.rows[0].scope_key;
  }
  throw new HttpError(401, "Installation authorization required");
}

let nextCleanupAt = 0;

// Use database counters so limits apply across concurrent server instances.
export async function enforceLimit(
  response: Response,
  bucket: string,
  max: number,
  seconds: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  if (now >= nextCleanupAt) {
    nextCleanupAt = now + 3600;
    await getPool()
      .query(
        "DELETE FROM recipe_request_limits WHERE window_start < NOW() - INTERVAL '1 day'",
      )
      .catch(() => {
        nextCleanupAt = now + 60;
      });
  }
  const windowStart = now - (now % seconds);
  const result = await getPool().query(
    `INSERT INTO recipe_request_limits (bucket, window_start, request_count)
     VALUES ($1, to_timestamp($2), 1)
     ON CONFLICT (bucket, window_start) DO UPDATE
     SET request_count = recipe_request_limits.request_count + 1
     WHERE recipe_request_limits.request_count < $3
     RETURNING request_count`,
    [bucket, windowStart, max],
  );
  if (!result.rowCount) {
    response.set("Retry-After", String(windowStart + seconds - now));
    throw new HttpError(429, "Too many requests");
  }
}
