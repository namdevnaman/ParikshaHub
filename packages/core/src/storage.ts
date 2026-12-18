import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { env } from "./env";

let client: S3Client | null = null;
let bucketReady = false;

export function s3(): S3Client {
  if (!client) {
    client = new S3Client({
      region: env().S3_REGION,
      endpoint: env().S3_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: env().S3_ACCESS_KEY,
        secretAccessKey: env().S3_SECRET_KEY,
      },
    });
  }
  return client;
}

export function bucket(): string {
  return env().S3_BUCKET;
}

export async function ensureBucket(): Promise<void> {
  if (bucketReady) return;
  try {
    await s3().send(new HeadBucketCommand({ Bucket: bucket() }));
  } catch {
    try {
      await s3().send(new CreateBucketCommand({ Bucket: bucket() }));
    } catch (err) {
      const code = (err as Error).name;
      if (code !== "BucketAlreadyOwnedByYou" && code !== "BucketAlreadyExists") {
        throw err;
      }
    }
  }
  bucketReady = true;
}

export async function putObject(
  key: string,
  body: Buffer | string,
  contentType = "application/octet-stream",
): Promise<void> {
  await ensureBucket();
  await s3().send(
    new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }),
  );
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const res = await s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  if (!res.Body) throw new Error(`Object ${key} has no body`);
  return Buffer.from(await res.Body.transformToByteArray());
}

export async function objectStream(key: string) {
  return s3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
}

export async function createMultipart(key: string, contentType: string) {
  await ensureBucket();
  const res = await s3().send(
    new CreateMultipartUploadCommand({ Bucket: bucket(), Key: key, ContentType: contentType }),
  );
  if (!res.UploadId) throw new Error("S3 did not return an upload id");
  return res.UploadId;
}

export async function uploadPart(
  key: string,
  uploadId: string,
  partNumber: number,
  body: Buffer,
): Promise<string> {
  const res = await s3().send(
    new UploadPartCommand({
      Bucket: bucket(),
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber,
      Body: body,
    }),
  );
  return res.ETag || "";
}

export async function listParts(key: string, uploadId: string) {
  const res = await s3().send(
    new ListPartsCommand({ Bucket: bucket(), Key: key, UploadId: uploadId }),
  );
  return (res.Parts || []).map((p) => ({
    partNumber: p.PartNumber || 0,
    etag: p.ETag || "",
    size: p.Size || 0,
  }));
}

export async function completeMultipart(
  key: string,
  uploadId: string,
  parts: { partNumber: number; etag: string }[],
): Promise<void> {
  await s3().send(
    new CompleteMultipartUploadCommand({
      Bucket: bucket(),
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: parts
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
      },
    }),
  );
}

export async function abortMultipart(key: string, uploadId: string): Promise<void> {
  await s3().send(
    new AbortMultipartUploadCommand({ Bucket: bucket(), Key: key, UploadId: uploadId }),
  );
}
