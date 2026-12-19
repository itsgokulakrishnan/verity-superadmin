import "server-only";
import { GetObjectCommand, HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHash } from "node:crypto";
import net from "node:net";

let client: S3Client | undefined;

function getPrivateStorage(): { client: S3Client; bucket: string } {
  const accountId = process.env.VERITY_R2_ACCOUNT_ID;
  const accessKeyId = process.env.VERITY_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.VERITY_R2_SECRET_ACCESS_KEY;
  const bucket = process.env.VERITY_R2_PRIVATE_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("Private evidence storage is not configured.");
  }
  client ??= new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: "auto",
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { client, bucket };
}

export async function signPrivateEvidenceDownload(
  key: string,
  fileName: string,
): Promise<string> {
  if (process.env.VERITY_EVIDENCE_STORAGE_READY !== "true") {
    throw new Error("Evidence storage has not passed its deployment health check.");
  }
  const { client: storageClient, bucket } = getPrivateStorage();
  const safeName = fileName.replace(/[^A-Za-z0-9._ -]/g, "_").slice(0, 120) || "evidence";
  return getSignedUrl(
    storageClient,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: "application/octet-stream",
      ResponseContentDisposition: `attachment; filename="${safeName}"`,
      ResponseCacheControl: "private, no-store",
    }),
    { expiresIn: 60 },
  );
}

export async function verifyPrivateEvidenceHash(key: string, expectedHash: string): Promise<boolean> {
  if (process.env.VERITY_EVIDENCE_STORAGE_READY !== "true") {
    throw new Error("Evidence storage has not passed its deployment health check.");
  }
  const { client: storageClient, bucket } = getPrivateStorage();
  const result = await storageClient.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!result.Body) throw new Error("The evidence object is empty.");
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > 10 * 1024 * 1024) throw new Error("The stored evidence exceeds the upload limit.");
    hash.update(chunk);
  }
  return hash.digest("hex") === expectedHash;
}

export async function checkEvidenceStorageHealth(): Promise<boolean> {
  if (process.env.VERITY_EVIDENCE_STORAGE_READY !== "true") return false;
  const { client: storageClient, bucket: privateBucket } = getPrivateStorage();
  const publicBucket = process.env.VERITY_R2_PUBLIC_BUCKET;
  const host = process.env.VERITY_CLAMD_HOST;
  const port = Number(process.env.VERITY_CLAMD_PORT || 3310);
  if (!publicBucket || !host || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  await Promise.all([
    storageClient.send(new HeadBucketCommand({ Bucket: privateBucket })),
    storageClient.send(new HeadBucketCommand({ Bucket: publicBucket })),
  ]);
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let response = "";
    let settled = false;
    const finish = (healthy: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(healthy);
    };
    socket.setTimeout(3000, () => finish(false));
    socket.on("error", () => finish(false));
    socket.on("data", (chunk) => { response += chunk.toString("utf8"); });
    socket.on("end", () => finish(response.trim() === "PONG"));
    socket.on("connect", () => {
      socket.write(Buffer.from("zPING\0"));
      socket.end();
    });
  });
}
