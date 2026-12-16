import "dotenv/config";

import cors from "cors";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";

import { getPool, runMigrations } from "./db";
import {
  createRecipe,
  deleteRecipe,
  getRecipePage,
  seedRecipes,
  setFavorite,
  updateRecipe,
} from "./recipe.repository";
import { seedRecipes as seedRecipeData } from "./seed-recipes";
import { createLogger } from "../src/utils/logger";
import {
  authenticateInstallation,
  enforceLimit,
  HttpError,
  registerInstallation,
} from "./access";
import { getRecipeInput } from "./recipe-input";
import { askCookingAssistant, type ChatMessage } from "./ai.service";
import {
  createUploadTicket,
  isStorageConfigured,
  signRecipeImages,
  UPLOAD_CONTENT_TYPES,
} from "./storage";

const log = createLogger("RecipesAPI");
const app = express();

const corsOptions: cors.CorsOptionsDelegate<Request> = (request, callback) => {
  const origin = request.header("origin");
  const allowlist = (process.env.JULIS_CORS_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim());
  let matchesHost = false;
  try {
    const url = new URL(origin ?? "");
    const host = request.header("host");
    matchesHost =
      (/^https?:$/.test(url.protocol) && url.host === host) ||
      (process.env.NODE_ENV !== "production" &&
        /^https?:$/.test(url.protocol) &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  } catch {
    // Native and same-origin requests may omit Origin.
  }
  callback(null, {
    origin: Boolean(origin && (matchesHost || allowlist.includes(origin))),
  });
};
app.use(cors(corsOptions));
app.use(express.json({ limit: "2mb" }));

function getAssistantInput(body: unknown): {
  message: string;
  history: ChatMessage[];
} {
  if (!body || typeof body !== "object")
    throw new HttpError(400, "Invalid assistant payload");
  const payload = body as { message?: unknown; history?: unknown };
  const message =
    typeof payload.message === "string" ? payload.message.trim() : "";
  if (!message || message.length > 2_000)
    throw new HttpError(400, "Invalid assistant message");
  const history = Array.isArray(payload.history)
    ? payload.history
        .filter(
          (item): item is ChatMessage =>
            Boolean(item) &&
            typeof item === "object" &&
            ((item as ChatMessage).role === "user" ||
              (item as ChatMessage).role === "assistant") &&
            typeof (item as ChatMessage).content === "string" &&
            (item as ChatMessage).content.length <= 2_000,
        )
        .slice(-8)
    : [];
  return { message, history };
}

function getUploadContentType(body: unknown): string {
  const contentType =
    body && typeof body === "object"
      ? (body as { contentType?: unknown }).contentType
      : undefined;
  if (
    typeof contentType !== "string" ||
    !UPLOAD_CONTENT_TYPES.includes(contentType)
  )
    throw new HttpError(
      400,
      `Invalid upload content type, expected one of ${UPLOAD_CONTENT_TYPES.join(", ")}`,
    );
  return contentType;
}

app.get("/health", async (_request, response, next) => {
  try {
    await getPool().query("SELECT 1");
    response.json({ ok: true, service: "julis-cakes-recipes-api" });
  } catch (error) {
    next(error);
  }
});

app.use("/api", (_request, response, next) => {
  response.set("Cache-Control", "private, no-store");
  next();
});

app.post("/api/installations", async (_request, response) => {
  await enforceLimit(response, "installations", 250, 300);
  const credential = await registerInstallation();
  response.status(201).json({ credential });
});

app.use("/api", async (request, response, next) => {
  response.locals.scopeKey = await authenticateInstallation(request);
  next();
});

app.get("/api/recipes", async (request, response) => {
  const scopeKey: string = response.locals.scopeKey;
  const cursor = request.query.cursor;
  if (cursor !== undefined && typeof cursor !== "string") {
    throw new HttpError(400, "Invalid recipe cursor");
  }
  const page = await getRecipePage(scopeKey, cursor);
  response.json({
    ...page,
    recipes: await signRecipeImages(scopeKey, page.recipes),
  });
});

app.post("/api/recipes", async (request, response) => {
  const scopeKey: string = response.locals.scopeKey;
  await createRecipe(scopeKey, getRecipeInput(request.body, scopeKey));
  response.status(201).json({ ok: true });
});

app.patch("/api/recipes/:id", async (request, response) => {
  const scopeKey: string = response.locals.scopeKey;
  await updateRecipe(
    scopeKey,
    getRecipeInput(request.body, scopeKey, request.params.id),
  );
  response.json({ ok: true });
});

app.delete("/api/recipes/:id", async (request, response) => {
  await deleteRecipe(response.locals.scopeKey, request.params.id);
  response.status(204).send();
});

app.put("/api/recipes/:id/favorite", async (request, response) => {
  const isFavorite: unknown = request.body?.isFavorite;
  if (typeof isFavorite !== "boolean")
    throw new HttpError(400, "Invalid favorite");
  await setFavorite(response.locals.scopeKey, request.params.id, isFavorite);
  response.json({ ok: true });
});

app.post("/api/uploads/sign", async (request, response) => {
  if (!isStorageConfigured())
    throw new HttpError(503, "Image uploads are not available");
  const contentType = getUploadContentType(request.body);
  const scopeKey: string = response.locals.scopeKey;
  await enforceLimit(response, `uploads:${scopeKey}`, 30, 600);
  await enforceLimit(response, "uploads:global", 600, 3600);
  response.json(await createUploadTicket(scopeKey, contentType));
});

app.post("/api/assistant", async (request, response) => {
  const input = getAssistantInput(request.body);
  const scopeKey: string = response.locals.scopeKey;
  await enforceLimit(response, `assistant:${scopeKey}`, 15, 600);
  await enforceLimit(response, "assistant:global", 300, 3600);
  const { recipes } = await getRecipePage(scopeKey, undefined, { limit: 20 });
  const normalized = input.message.toLocaleLowerCase("es");
  if (
    !recipes.some((recipe) =>
      normalized.includes(recipe.title.toLocaleLowerCase("es")),
    )
  ) {
    const matched = await getRecipePage(scopeKey, undefined, {
      limit: 1,
      mention: input.message,
    });
    recipes.push(...matched.recipes);
  }
  const result = await askCookingAssistant(
    input.message,
    input.history,
    recipes,
  );
  log.info("Cooking assistant replied", { provider: result.provider });
  response.json(result);
});

app.use(
  (
    error: unknown,
    _request: Request,
    response: Response,
    _next: NextFunction,
  ) => {
    const parserStatus =
      error && typeof error === "object" && "status" in error
        ? error.status
        : undefined;
    const databaseCode =
      error && typeof error === "object" && "code" in error
        ? error.code
        : undefined;
    const status =
      error instanceof HttpError
        ? error.status
        : parserStatus === 400 || parserStatus === 413
          ? parserStatus
          : databaseCode === "23505"
            ? 409
            : 500;
    if (status >= 500)
      log.error("Request failed", {
        status,
        errorType: error instanceof Error ? error.name : typeof error,
      });
    response.status(status).json({ error: "Request failed" });
  },
);

let initializationPromise: Promise<void> | undefined;

export function initializeServer(): Promise<void> {
  initializationPromise ??= (async () => {
    await runMigrations();
    await seedRecipes(
      seedRecipeData.map((recipe) => ({ ...recipe, isFavorite: false })),
    );
  })().catch((error: unknown) => {
    initializationPromise = undefined;
    throw error;
  });
  return initializationPromise;
}

export async function startServer(): Promise<void> {
  await initializeServer();
  const port = Number(process.env.PORT ?? 8791);
  app.listen(port, () => log.info("Recipes API listening", { port }));
}

if (process.env.NODE_ENV !== "test" && process.env.VERCEL !== "1") {
  startServer().catch((error) => {
    log.error("Could not start Recipes API", {
      message: error instanceof Error ? error.message : "unknown",
    });
    process.exitCode = 1;
  });
}

export { app };
