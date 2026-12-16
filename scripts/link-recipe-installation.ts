import "dotenv/config";

import {
  credentialHash,
  installationCredentialPattern,
} from "../server/access";
import { getPool, runMigrations, withTransaction } from "../server/db";

async function linkInstallation() {
  const credential = process.env.JULIS_INSTALLATION_CREDENTIAL ?? "";
  const legacyScope = process.argv[2] ?? "";
  if (
    !installationCredentialPattern.test(credential) ||
    !/^[A-Za-z0-9._-]{7,160}$/.test(legacyScope) ||
    legacyScope.startsWith("installation-")
  ) {
    throw new Error(
      "Provide an installation credential and the verified legacy collection ID.",
    );
  }

  await runMigrations();
  await withTransaction(async (client) => {
    const hash = credentialHash(credential);
    const result = await client.query<{ scope_key: string }>(
      "SELECT scope_key FROM recipe_installations WHERE credential_hash = $1 FOR UPDATE",
      [hash],
    );
    const scope = result.rows[0]?.scope_key;
    if (scope === legacyScope) return;
    if (!scope?.startsWith("installation-"))
      throw new Error("The new installation is missing or already linked.");
    const collections = await client.query<{
      legacy_exists: boolean;
      new_in_use: boolean;
    }>(
      `SELECT
         (EXISTS (SELECT 1 FROM recipes WHERE created_by_scope = $1 AND is_user_created)
          OR EXISTS (SELECT 1 FROM recipe_favorites WHERE scope_key = $1)) AS legacy_exists,
         (EXISTS (SELECT 1 FROM recipes WHERE created_by_scope = $2 AND is_user_created)
          OR EXISTS (SELECT 1 FROM recipe_favorites WHERE scope_key = $2)) AS new_in_use`,
      [legacyScope, scope],
    );
    if (!collections.rows[0].legacy_exists)
      throw new Error(
        "The verified legacy collection contains no recipes or favorites.",
      );
    if (collections.rows[0].new_in_use)
      throw new Error(
        "Use a fresh installation to avoid hiding its existing collection.",
      );
    await client.query(
      "UPDATE recipe_installations SET scope_key = $1 WHERE credential_hash = $2",
      [legacyScope, hash],
    );
  });
  console.log("The verified collection is now linked.");
}

linkInstallation()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Could not link the collection.",
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    if (process.env.DATABASE_URL)
      await getPool()
        .end()
        .catch(() => undefined);
  });
