import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { Platform } from "react-native";

import type { Recipe } from "@/src/types/recipe";
import { createLogger } from "@/src/utils/logger";

const INSTALLATION_KEY = "@julis_cakes_installation_credential";
const log = createLogger("RecipesAPIClient");
let installationCredential: Promise<string> | undefined;

async function loadInstallationCredential(): Promise<string> {
  const stored = await AsyncStorage.getItem(INSTALLATION_KEY);
  if (stored) return stored;

  const response = await fetch(`${getApiBaseUrl()}/api/installations`, {
    method: "POST",
  });
  if (!response.ok)
    throw new Error(`Recipes API request failed (${response.status})`);
  const result = (await response.json()) as { credential?: string };
  if (!result.credential || !/^[A-Za-z0-9_-]{43}$/.test(result.credential)) {
    throw new Error("Unable to register this installation");
  }
  await AsyncStorage.setItem(INSTALLATION_KEY, result.credential);
  return result.credential;
}

function getInstallationCredential(): Promise<string> {
  installationCredential ??= (
    Platform.OS === "web" && typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(INSTALLATION_KEY, loadInstallationCredential)
      : loadInstallationCredential()
  ).catch((error: unknown) => {
    installationCredential = undefined;
    throw error;
  });
  return installationCredential;
}

/**
 * On a physical device "localhost" is the phone itself, so the LAN address of
 * the machine running the API is the only thing that works. Expo already knows
 * it — the dev server it connected to lives on that same machine — so its host
 * is reused instead of asking every developer to hardcode an IP.
 */
function getDevServerHost(): string | undefined {
  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants.expoGoConfig as { debuggerHost?: string } | undefined)
      ?.debuggerHost;
  const host = hostUri?.split("/")[0]?.split(":")[0];
  return host && host !== "localhost" && host !== "127.0.0.1"
    ? host
    : undefined;
}

export function getApiBaseUrl(): string {
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL;
  if (configuredUrl) return configuredUrl.replace(/\/$/, "");

  // Production web is served by Vercel's API routes on the same origin.
  // In local web development, keep using the Express API on its own port.
  if (Platform.OS === "web" && !__DEV__) return "";

  const port = process.env.EXPO_PUBLIC_API_PORT ?? "8791";
  const host =
    getDevServerHost() ??
    (Platform.OS === "android" ? "10.0.2.2" : "localhost");
  return `http://${host}:${port}`;
}

export async function requestApi<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const credential = await getInstallationCredential();
  const url = `${getApiBaseUrl()}${path}`;
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
        Authorization: `Bearer ${credential}`,
      },
    });

    if (!response.ok)
      throw new Error(`Recipes API request failed (${response.status})`);
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  } catch (error) {
    log.error("Recipe API request failed", {
      path,
      message: error instanceof Error ? error.message : "unknown",
    });
    throw error instanceof Error
      ? error
      : new Error(`Unable to connect to the recipes API at ${url}`);
  }
}

export async function fetchRecipes(): Promise<Recipe[]> {
  const recipes: Recipe[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    const page: { recipes: Recipe[]; nextCursor: string | null } =
      await requestApi(`/api/recipes${query}`);
    recipes.push(...page.recipes);
    cursor = page.nextCursor;
  } while (cursor);
  return recipes;
}

export async function createRecipe(recipe: Recipe): Promise<void> {
  await requestApi("/api/recipes", {
    method: "POST",
    body: JSON.stringify(recipe),
  });
}

export async function updateRecipe(recipe: Recipe): Promise<void> {
  await requestApi(`/api/recipes/${encodeURIComponent(recipe.id)}`, {
    method: "PATCH",
    body: JSON.stringify(recipe),
  });
}

export async function deleteRecipe(recipeId: string): Promise<void> {
  await requestApi(`/api/recipes/${encodeURIComponent(recipeId)}`, {
    method: "DELETE",
  });
}

export async function setFavorite(
  recipeId: string,
  isFavorite: boolean,
): Promise<void> {
  await requestApi(`/api/recipes/${encodeURIComponent(recipeId)}/favorite`, {
    method: "PUT",
    body: JSON.stringify({ isFavorite }),
  });
}
