/** @jest-environment node */

import { once } from "node:events";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { credentialHash, enforceLimit } from "./access";
import { getPool, runMigrations } from "./db";
import { app, initializeServer } from "./index";
import { seedRecipes } from "./recipe.repository";
import { seedRecipes as seedRecipeData } from "./seed-recipes";

const database = process.env.JULIS_TEST_DATABASE_URL;
const describeWithDatabase = database ? describe : describe.skip;

describeWithDatabase("Recipes API with PostgreSQL", () => {
  let server: Server;
  let baseUrl: string;
  let owner: string;
  let visitor: string;
  const recipe = {
    id: "integration-private-recipe",
    title: "Tarta privada de prueba",
    ingredients: [
      {
        id: "integration-private-ingredient",
        name: "Harina",
        amount: "1 taza",
      },
    ],
    steps: [{ id: "integration-private-step", description: "Batir." }],
    servings: 4,
  };

  function request(
    path: string,
    method = "GET",
    credential?: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) {
    return new Promise<{
      status: number;
      headers: import("node:http").IncomingHttpHeaders;
      json: () => unknown;
    }>((resolve, reject) => {
      const serialized = body === undefined ? undefined : JSON.stringify(body);
      const outgoing = httpRequest(
        `${baseUrl}/api${path}`,
        {
          method,
          headers: {
            ...extraHeaders,
            ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
            ...(serialized !== undefined
              ? {
                  "Content-Type": "application/json",
                  "Content-Length": Buffer.byteLength(serialized),
                }
              : {}),
          },
        },
        (incoming) => {
          let data = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            data += chunk;
          });
          incoming.on("error", reject);
          incoming.on("end", () =>
            resolve({
              status: incoming.statusCode ?? 0,
              headers: incoming.headers,
              json: () => JSON.parse(data) as unknown,
            }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.end(serialized);
    });
  }

  type Page = { recipes: { id: string }[]; nextCursor: string | null };

  async function enroll() {
    const response = await request("/installations", "POST");
    expect(response.status).toBe(201);
    return ((await response.json()) as { credential: string }).credential;
  }

  beforeAll(async () => {
    const url = new URL(database!);
    if (
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.pathname !== "/julis_cakes_test"
    ) {
      throw new Error("Use an isolated local julis_cakes_test database.");
    }
    process.env.DATABASE_URL = database;
    delete process.env.OPENAI_API_KEY;
    await Promise.all([runMigrations(), initializeServer()]);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    [owner, visitor] = await Promise.all([enroll(), enroll()]);
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await getPool().end();
  });

  it("applies each migration once, even with concurrent startup", async () => {
    const applied = await getPool().query(
      "SELECT * FROM recipe_schema_migrations ORDER BY filename",
    );
    await Promise.all([runMigrations(), runMigrations()]);
    expect(
      (
        await getPool().query(
          "SELECT * FROM recipe_schema_migrations ORDER BY filename",
        )
      ).rows,
    ).toEqual(applied.rows);
    expect(applied.rows.length).toBeGreaterThanOrEqual(3);

    const catalog = () =>
      getPool().query(
        "SELECT id, updated_at FROM recipes WHERE NOT is_user_created ORDER BY id",
      );
    const original = await catalog();
    expect(original.rows.length).toBeGreaterThan(0);
    await Promise.all([
      seedRecipes(
        seedRecipeData.map((item) => ({ ...item, isFavorite: false })),
      ),
      seedRecipes(
        seedRecipeData.map((item) => ({ ...item, isFavorite: false })),
      ),
    ]);
    expect((await catalog()).rows).toEqual(original.rows);
  });

  it("requires the verified credential and keeps private data isolated", async () => {
    expect(
      (
        await request("/recipes", "GET", undefined, undefined, {
          "x-julis-client-id": "old-collection",
        })
      ).status,
    ).toBe(401);
    expect((await request("/recipes", "GET", "a".repeat(43))).status).toBe(401);
    expect((await request("/recipes", "POST", owner, recipe)).status).toBe(201);
    expect((await request("/recipes", "POST", owner, recipe)).status).toBe(201);
    const privatePath = `/recipes/${recipe.id}`;
    expect(
      (
        await request("/recipes", "POST", visitor, {
          ...recipe,
          ingredients: [],
        })
      ).status,
    ).toBe(409);
    expect((await request(privatePath, "PATCH", visitor, recipe)).status).toBe(
      404,
    );
    expect((await request(privatePath, "DELETE", visitor)).status).toBe(404);
    expect(
      (
        await request(`${privatePath}/favorite`, "PUT", visitor, {
          isFavorite: true,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(`${privatePath}/favorite`, "PUT", owner, {
          isFavorite: true,
        })
      ).status,
    ).toBe(200);
    const ownPage = (await request("/recipes", "GET", owner)).json() as Page;
    const visitorPage = (
      await request("/recipes", "GET", visitor)
    ).json() as Page;
    expect(ownPage.recipes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: recipe.id,
          isFavorite: true,
          ingredients: [expect.objectContaining(recipe.ingredients[0])],
        }),
      ]),
    );
    expect(visitorPage.recipes).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: recipe.id })]),
    );
    expect(
      (
        await request(privatePath, "PATCH", owner, {
          ...recipe,
          title: "Tarta editada",
        })
      ).status,
    ).toBe(200);
    expect((await request(privatePath, "DELETE", owner)).status).toBe(204);
  });

  it("rejects malformed or out-of-range data and reports invalid cursors", async () => {
    for (const invalid of [
      { servings: "abc" },
      { totalTimeMinutes: 0 },
      { servings: 3.5 },
      { category: "other" },
      { title: "a".repeat(251) },
    ]) {
      expect(
        (await request("/recipes", "POST", owner, { ...recipe, ...invalid }))
          .status,
      ).toBe(400);
    }
    expect(
      (await request("/recipes?cursor=invalid", "GET", owner)).status,
    ).toBe(400);
  });

  it("returns pages in a stable order even when recipes have the same timestamp", async () => {
    const result = await getPool().query<{ scope_key: string }>(
      "SELECT scope_key FROM recipe_installations WHERE credential_hash = $1",
      [credentialHash(owner)],
    );
    const scope = result.rows[0].scope_key;
    const prefix = `page-${scope}`;
    try {
      await getPool().query(
        `INSERT INTO recipes (id, title, created_at, is_user_created, created_by_scope)
        SELECT $2 || i, 'Receta', '2100-01-01 09:00:00.123456+00', TRUE, $1 FROM generate_series(1, 60) AS i`,
        [scope, prefix],
      );
      const first = (await request("/recipes", "GET", owner)).json() as Page;
      expect(first.recipes).toHaveLength(50);
      expect(first.nextCursor).toBeTruthy();
      const last = first.recipes.at(-1)!;
      await getPool().query(
        "DELETE FROM recipes WHERE id = $1 AND created_by_scope = $2",
        [last.id, scope],
      );
      const second = (
        await request(
          `/recipes?cursor=${encodeURIComponent(first.nextCursor!)}`,
          "GET",
          owner,
        )
      ).json() as Page;
      const ids = [...first.recipes, ...second.recipes].map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.filter((id) => id.startsWith(prefix))).toHaveLength(60);
    } finally {
      await getPool().query(
        "DELETE FROM recipes WHERE created_by_scope = $1 AND id LIKE 'page-%'",
        [scope],
      );
    }
  });

  it("uses temporary photo links and never signs another collection's photo", async () => {
    process.env.NEON_STORAGE_ENDPOINT = "http://127.0.0.1:19090";
    process.env.NEON_STORAGE_REGION = "us-east-1";
    process.env.NEON_STORAGE_BUCKET = "catalogue";
    process.env.NEON_PRIVATE_UPLOAD_BUCKET = "private-uploads";
    process.env.NEON_STORAGE_ACCESS_KEY_ID = "test-access";
    process.env.NEON_STORAGE_SECRET_ACCESS_KEY = "test-secret";

    const response = await request("/uploads/sign", "POST", owner, {
      contentType: "image/jpeg",
    });
    expect(response.status).toBe(200);
    const ticket = response.json() as { uploadUrl: string; publicUrl: string };
    const upload = new URL(ticket.uploadUrl);
    const download = new URL(ticket.publicUrl);
    expect(upload.pathname).toBe(download.pathname);
    expect(upload.pathname.startsWith("/private-uploads/")).toBe(true);
    expect(upload.searchParams.get("X-Amz-SignedHeaders")).toContain(
      "content-type",
    );
    expect(upload.searchParams.has("x-amz-checksum-crc32")).toBe(false);
    expect(download.searchParams.has("X-Amz-Signature")).toBe(true);
    expect(
      (
        await request("/recipes", "POST", visitor, {
          ...recipe,
          imageUri: ticket.publicUrl,
        })
      ).status,
    ).toBe(400);
  });

  it("blocks unlisted web origins and rejects requests exceeding the quota", async () => {
    expect(
      (
        await request("/recipes", "GET", owner, undefined, {
          Origin: "https://unlisted.example",
        })
      ).headers["access-control-allow-origin"],
    ).toBeUndefined();
    const response = { set: jest.fn() } as unknown as Parameters<
      typeof enforceLimit
    >[0];
    const bucket = `test:${owner.slice(0, 10)}`;
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => enforceLimit(response, bucket, 2, 3600)),
    );
    expect(
      outcomes.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(2);
    expect(
      outcomes.filter((result) => result.status === "rejected"),
    ).toHaveLength(3);
    expect(response.set).toHaveBeenCalledWith(
      "Retry-After",
      expect.any(String),
    );
  });
});
