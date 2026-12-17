import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Response } from "express";
import multer from "multer";
import { env } from "../config/env.js";
import { AppError } from "./errors.js";

export const UPLOAD_ROOT = path.resolve(process.cwd(), "uploads");
export const AVATAR_DIR = path.join(UPLOAD_ROOT, "avatars");
export const DOCUMENT_DIR = path.join(UPLOAD_ROOT, "student-documents");
/** Not exposed by the `/uploads` static handler. */
export const PRIVATE_UPLOAD_DIR = path.join(UPLOAD_ROOT, "private");
const PRIVATE_DOCUMENT_DIR = path.join(PRIVATE_UPLOAD_DIR, "student-documents");
export const PUBLIC_DOCUMENT_URL_PREFIX = "/uploads/student-documents/";
const PRIVATE_DOCUMENT_URL_PREFIX = "/uploads/private/student-documents/";
const S3_REF_PREFIX = "s3:";

const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
const DOCUMENT_EXT = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
]);
const DOCUMENT_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

function createS3Client() {
  if (env.STORAGE_DRIVER !== "s3") return null;
  return new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
    },
  });
}

const s3 = createS3Client();

export function isS3Configured() {
  return env.STORAGE_DRIVER === "s3" && Boolean(s3);
}

export function getStorageDriver() {
  return env.STORAGE_DRIVER;
}

export async function ensureLocalUploadDirs() {
  if (env.STORAGE_DRIVER !== "local") return;
  await fs.mkdir(AVATAR_DIR, { recursive: true });
  await fs.mkdir(DOCUMENT_DIR, { recursive: true });
  await fs.mkdir(PRIVATE_DOCUMENT_DIR, { recursive: true });
}

function buildAvatarFilename(originalName: string) {
  const ext = path.extname(originalName).toLowerCase() || ".jpg";
  const safeExt = ALLOWED_EXT.has(ext) ? ext : ".jpg";
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${safeExt}`;
}

function publicLocalPath(filename: string) {
  return `/uploads/avatars/${filename}`;
}

function publicS3Url(key: string) {
  if (env.S3_PUBLIC_BASE_URL) {
    return `${env.S3_PUBLIC_BASE_URL.replace(/\/$/, "")}/${key}`;
  }
  if (env.S3_ENDPOINT) {
    const base = env.S3_ENDPOINT.replace(/\/$/, "");
    if (env.S3_FORCE_PATH_STYLE) {
      return `${base}/${env.S3_BUCKET}/${key}`;
    }
    const host = new URL(base).host;
    return `https://${env.S3_BUCKET}.${host}/${key}`;
  }
  return `https://${env.S3_BUCKET}.s3.${env.S3_REGION}.amazonaws.com/${key}`;
}

/** Multer middleware — keeps file in memory so local disk or S3 can both consume it. */
export const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      cb(new Error("Only image files are allowed"));
      return;
    }
    cb(null, true);
  },
});

/** Multer middleware for student documents (images + PDF/Office, max 10MB). */
export const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!DOCUMENT_MIME.has(file.mimetype) && !DOCUMENT_EXT.has(ext)) {
      cb(new Error("Only image, PDF, or Office document files are allowed"));
      return;
    }
    cb(null, true);
  },
});

function buildDocumentFilename(originalName: string) {
  const ext = path.extname(originalName).toLowerCase() || ".bin";
  const safeExt = DOCUMENT_EXT.has(ext) ? ext : ".bin";
  return `${Date.now()}-${randomBytes(12).toString("hex")}${safeExt}`;
}

function publicLocalDocumentPath(filename: string) {
  return `/uploads/student-documents/${filename}`;
}

/**
 * Persist an uploaded document. Public uploads return a directly served URL;
 * private uploads return a storage reference that only `sendStoredDocument` can read.
 */
export async function persistDocumentUpload(
  file: Express.Multer.File,
  options: { private?: boolean } = {},
) {
  if (!file.buffer?.length) {
    throw new AppError(400, "Document file is required", "FILE_REQUIRED");
  }

  const filename = buildDocumentFilename(file.originalname);
  const key = options.private
    ? `private/student-documents/${filename}`
    : `student-documents/${filename}`;

  if (env.STORAGE_DRIVER === "s3") {
    if (!s3 || !env.S3_BUCKET) {
      throw new AppError(503, "S3 storage is not configured", "STORAGE_NOT_CONFIGURED");
    }

    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype || "application/octet-stream",
          CacheControl: options.private
            ? "private, no-store"
            : "public, max-age=31536000, immutable",
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "S3 upload failed";
      console.error(`[storage] S3 document upload failed: ${message}`);
      throw new AppError(502, "Failed to upload file to storage", "STORAGE_UPLOAD_FAILED");
    }

    return options.private ? `${S3_REF_PREFIX}${key}` : publicS3Url(key);
  }

  await ensureLocalUploadDirs();
  if (options.private) {
    await fs.writeFile(path.join(PRIVATE_DOCUMENT_DIR, filename), file.buffer);
    return `${PRIVATE_DOCUMENT_URL_PREFIX}${filename}`;
  }
  await fs.writeFile(path.join(DOCUMENT_DIR, filename), file.buffer);
  return publicLocalDocumentPath(filename);
}

/** Streams a stored document (local file, private S3 object, or external link) to the response. */
export async function sendStoredDocument(
  res: Response,
  fileUrl: string,
  options: { downloadName?: string; mimeType?: string | null } = {},
) {
  const disposition = options.downloadName
    ? `inline; filename="${options.downloadName.replace(/["\r\n]/g, "")}"`
    : "inline";
  res.setHeader("Cache-Control", "private, no-store");

  if (fileUrl.startsWith(S3_REF_PREFIX)) {
    if (!s3 || !env.S3_BUCKET) {
      throw new AppError(503, "S3 storage is not configured", "STORAGE_NOT_CONFIGURED");
    }
    const object = await s3.send(
      new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: fileUrl.slice(S3_REF_PREFIX.length) }),
    );
    res.setHeader("Content-Type", object.ContentType || options.mimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", disposition);
    (object.Body as Readable).pipe(res);
    return;
  }

  const localDir = fileUrl.startsWith(PRIVATE_DOCUMENT_URL_PREFIX)
    ? PRIVATE_DOCUMENT_DIR
    : fileUrl.startsWith(PUBLIC_DOCUMENT_URL_PREFIX)
      ? DOCUMENT_DIR
      : null;
  if (localDir) {
    const filePath = path.join(localDir, path.basename(fileUrl));
    try {
      await fs.access(filePath);
    } catch {
      throw new AppError(404, "File not found", "FILE_NOT_FOUND");
    }
    if (options.mimeType) res.type(options.mimeType);
    res.setHeader("Content-Disposition", disposition);
    res.sendFile(filePath);
    return;
  }

  if (/^https?:\/\//i.test(fileUrl)) {
    res.redirect(fileUrl);
    return;
  }
  throw new AppError(404, "File not found", "FILE_NOT_FOUND");
}

/** Persist an uploaded avatar and return the public URL stored on the user record. */
export async function persistAvatarUpload(file: Express.Multer.File) {
  if (!file.buffer?.length) {
    throw new AppError(400, "Image file is required", "FILE_REQUIRED");
  }

  const filename = buildAvatarFilename(file.originalname);
  const key = `avatars/${filename}`;

  if (env.STORAGE_DRIVER === "s3") {
    if (!s3 || !env.S3_BUCKET) {
      throw new AppError(503, "S3 storage is not configured", "STORAGE_NOT_CONFIGURED");
    }

    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype || "application/octet-stream",
          CacheControl: "public, max-age=31536000, immutable",
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "S3 upload failed";
      console.error(`[storage] S3 upload failed: ${message}`);
      throw new AppError(502, "Failed to upload file to storage", "STORAGE_UPLOAD_FAILED");
    }

    const url = publicS3Url(key);
    console.info(`[storage] Uploaded to S3 key=${key}`);
    return url;
  }

  await ensureLocalUploadDirs();
  await fs.writeFile(path.join(AVATAR_DIR, filename), file.buffer);
  return publicLocalPath(filename);
}

export async function verifyStorageConnection() {
  if (env.STORAGE_DRIVER === "local") {
    await ensureLocalUploadDirs();
    return { ok: true as const, driver: "local" as const, detail: AVATAR_DIR };
  }

  if (!s3 || !env.S3_BUCKET) {
    return { ok: false as const, driver: "s3" as const, reason: "S3 client is not configured" };
  }

  try {
    await s3.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    return {
      ok: true as const,
      driver: "s3" as const,
      detail: env.S3_PUBLIC_BASE_URL || `s3://${env.S3_BUCKET}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "S3 HeadBucket failed";
    return { ok: false as const, driver: "s3" as const, reason: message };
  }
}
