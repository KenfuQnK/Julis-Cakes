/**
 * Presigned uploads to Neon Object Storage.
 *
 * The API server never proxies image bytes: it hands the client a short-lived
 * signed PUT URL and the client streams the file straight to the bucket. The
 * S3 credentials therefore stay server-side and out of the app bundle.
 */
import { randomUUID } from "node:crypto";

import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { HttpError } from "./access";
import type { RecipeRecord } from "./recipe.repository";

const UPLOAD_PREFIX = "uploads";
const SIGNED_URL_TTL_SECONDS = 300;
const DOWNLOAD_TTL_SECONDS = 24 * 60 * 60;
const CACHE_CONTROL = "private, max-age=300";

const EXTENSION_BY_CONTENT_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export const UPLOAD_CONTENT_TYPES = Object.keys(EXTENSION_BY_CONTENT_TYPE);

export interface UploadTicket {
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}

interface StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

let cachedClient: S3Client | undefined;

function readConfig(): StorageConfig | undefined {
  const endpoint = process.env.NEON_STORAGE_ENDPOINT;
  const region = process.env.NEON_STORAGE_REGION;
  const bucket = process.env.NEON_PRIVATE_UPLOAD_BUCKET;
  const accessKeyId = process.env.NEON_STORAGE_ACCESS_KEY_ID;
  const secretAccessKey = process.env.NEON_STORAGE_SECRET_ACCESS_KEY;
  if (
    !endpoint ||
    !region ||
    !bucket ||
    bucket === process.env.NEON_STORAGE_BUCKET ||
    !accessKeyId ||
    !secretAccessKey
  )
    return undefined;
  return {
    endpoint: endpoint.replace(/\/$/, ""),
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
  };
}

export function isStorageConfigured(): boolean {
  return Boolean(readConfig());
}

function getClient(config: StorageConfig): S3Client {
  if (cachedClient) return cachedClient;
  cachedClient = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // The device supplies the body after signing. The SDK cannot calculate a
    // checksum at this point and its default would sign the checksum of nothing.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // Required whenever the S3 client talks to a custom endpoint.
    forcePathStyle: true,
  });
  return cachedClient;
}

function downloadUrl(config: StorageConfig, key: string): Promise<string> {
  return getSignedUrl(
    getClient(config),
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
    }),
    { expiresIn: DOWNLOAD_TTL_SECONDS },
  );
}

function getPrivateKey(uri: string): string | undefined {
  const endpoint = process.env.NEON_STORAGE_ENDPOINT?.replace(/\/$/, "");
  const bucket = process.env.NEON_PRIVATE_UPLOAD_BUCKET;
  const prefix = `${endpoint}/${bucket}/`;
  if (!endpoint || !bucket) return undefined;
  try {
    const url = new URL(uri);
    const canonical = `${url.origin}${url.pathname}`;
    return canonical.startsWith(prefix)
      ? canonical.slice(prefix.length)
      : undefined;
  } catch {
    return undefined;
  }
}

function ownsKey(scopeKey: string, key: string): boolean {
  const prefix = `${UPLOAD_PREFIX}/${scopeKey}/`;
  return (
    key.startsWith(prefix) &&
    /^[a-f0-9-]{36}\.(jpg|png|webp)$/.test(key.slice(prefix.length))
  );
}

export function normalizeRecipeImage(scopeKey: string, uri: string): string {
  const key = getPrivateKey(uri);
  if (key === undefined) return uri;
  if (!ownsKey(scopeKey, key)) throw new HttpError(400, "Invalid recipe image");
  return uri.split(/[?#]/, 1)[0];
}

export async function signRecipeImages(
  scopeKey: string,
  recipes: RecipeRecord[],
): Promise<RecipeRecord[]> {
  const config = readConfig();
  const signedUrls = new Map<string, Promise<string>>();
  async function sign(uri: string | undefined): Promise<string | undefined> {
    if (!uri) return uri;
    const key = getPrivateKey(uri);
    if (key === undefined) return uri;
    if (!config || !ownsKey(scopeKey, key)) return undefined;
    let url = signedUrls.get(key);
    if (!url) {
      url = downloadUrl(config, key);
      signedUrls.set(key, url);
    }
    return url;
  }
  return Promise.all(
    recipes.map(async (recipe) => ({
      ...recipe,
      imageUri: await sign(recipe.imageUri),
      imageUris: (
        await Promise.all((recipe.imageUris ?? []).map((uri) => sign(uri)))
      ).filter((uri): uri is string => uri !== undefined),
      ingredients: await Promise.all(
        recipe.ingredients.map(async (item) => ({
          ...item,
          imageUri: await sign(item.imageUri),
        })),
      ),
      steps: await Promise.all(
        recipe.steps.map(async (item) => ({
          ...item,
          imageUri: await sign(item.imageUri),
        })),
      ),
    })),
  );
}

export async function createUploadTicket(
  scopeKey: string,
  contentType: string,
): Promise<UploadTicket> {
  const config = readConfig();
  if (!config) throw new Error("Object storage is not configured");

  const extension = EXTENSION_BY_CONTENT_TYPE[contentType];
  if (!extension) throw new Error("Invalid upload content type");

  const key = `${UPLOAD_PREFIX}/${scopeKey}/${randomUUID()}.${extension}`;
  // Both headers are part of the signature, so the client has to echo them back
  // on the PUT — they are returned alongside the URL for exactly that reason.
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": CACHE_CONTROL,
  };

  const uploadUrl = await getSignedUrl(
    getClient(config),
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ContentType: contentType,
      CacheControl: CACHE_CONTROL,
    }),
    {
      expiresIn: SIGNED_URL_TTL_SECONDS,
      signableHeaders: new Set(["content-type", "cache-control"]),
    },
  );

  return {
    uploadUrl,
    publicUrl: await downloadUrl(config, key),
    headers,
    expiresIn: SIGNED_URL_TTL_SECONDS,
  };
}
