import {
  StorageObjectTooLargeError,
  type DownloadSigningOptions,
  type SignedRequest,
  type StorageDriver,
  type UploadSigningOptions,
} from "./types";
import { presignUrl, signRequestHeaders, uriEncode, type Credentials } from "./sigv4";
import type { CredentialsProvider } from "./instanceCredentials";

export interface S3DriverOptions {
  /** Endpoint origin, for example `https://s3.eu-west-1.amazonaws.com` or a MinIO URL. */
  endpoint: string;
  /**
   * Optional origin that browsers can reach, used only for the signed links
   * handed out (signUpload, signDownload). The signature covers that host.
   * Server-side calls keep using `endpoint`. Unset means links use `endpoint`.
   */
  publicEndpoint?: string;
  region: string;
  bucket: string;
  /** A fixed key; or leave both out and give `credentialsProvider` (e.g. the server's role). */
  accessKeyId?: string;
  secretAccessKey?: string;
  credentialsProvider?: CredentialsProvider;
  /** Path-style (`endpoint/bucket/key`) when true or unset; false is virtual-hosted style (bucket in the host, as on Amazon S3). */
  forcePathStyle?: boolean;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

/** Production driver for any S3-compatible object store. */
export class S3Driver implements StorageDriver {
  readonly name = "s3" as const;
  private readonly fixed: Credentials | null;
  private readonly now: () => Date;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: S3DriverOptions) {
    if (options.accessKeyId && options.secretAccessKey) {
      this.fixed = { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey, region: options.region, service: "s3" };
    } else if (options.credentialsProvider) {
      this.fixed = null;
    } else {
      throw new Error("The S3 driver needs a key (accessKeyId and secretAccessKey) or a credentials provider.");
    }
    this.now = options.now ?? (() => new Date());
    this.doFetch = options.fetchImpl ?? fetch;
  }

  /** The credentials to sign with now: the fixed key, or fresh ones from the provider. */
  private async credentials(): Promise<Credentials> {
    if (this.fixed) return this.fixed;
    const c = await this.options.credentialsProvider!();
    return { ...c, region: this.options.region, service: "s3" };
  }

  private objectUrl(key: string, base: string = this.options.endpoint): string {
    const endpoint = new URL(base);
    const encodedKey = uriEncode(key, false);
    if (this.options.forcePathStyle ?? true) {
      return `${endpoint.origin}/${this.options.bucket}/${encodedKey}`;
    }
    return `${endpoint.protocol}//${this.options.bucket}.${endpoint.host}/${encodedKey}`;
  }

  async putObject(key: string, body: Buffer, options: { contentType: string }): Promise<void> {
    const url = this.objectUrl(key);
    const headers = signRequestHeaders({
      method: "PUT",
      url,
      credentials: await this.credentials(),
      body,
      headers: { "content-type": options.contentType },
      now: this.now(),
    });
    const res = await this.doFetch(url, { method: "PUT", headers, body: new Uint8Array(body) });
    if (!res.ok) throw new Error(`S3 PUT failed with ${res.status}.`);
  }

  async getObject(key: string, maxBytes: number): Promise<Buffer> {
    const url = this.objectUrl(key);
    const headers = signRequestHeaders({ method: "GET", url, credentials: await this.credentials(), now: this.now() });
    const res = await this.doFetch(url, { method: "GET", headers });
    if (!res.ok) throw new Error(`S3 GET failed with ${res.status}.`);
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > maxBytes) throw new StorageObjectTooLargeError(maxBytes);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > maxBytes) throw new StorageObjectTooLargeError(maxBytes);
    return data;
  }

  async headObject(key: string): Promise<{ size: number } | null> {
    const url = this.objectUrl(key);
    const headers = signRequestHeaders({ method: "HEAD", url, credentials: await this.credentials(), now: this.now() });
    const res = await this.doFetch(url, { method: "HEAD", headers });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`S3 HEAD failed with ${res.status}.`);
    return { size: Number(res.headers.get("content-length") ?? "0") };
  }

  async deleteObject(key: string): Promise<void> {
    const url = this.objectUrl(key);
    const headers = signRequestHeaders({ method: "DELETE", url, credentials: await this.credentials(), now: this.now() });
    const res = await this.doFetch(url, { method: "DELETE", headers });
    if (!res.ok && res.status !== 404) throw new Error(`S3 DELETE failed with ${res.status}.`);
  }

  async signUpload(key: string, options: UploadSigningOptions): Promise<SignedRequest> {
    const now = this.now();
    const url = presignUrl({
      method: "PUT",
      url: this.objectUrl(key, this.options.publicEndpoint ?? this.options.endpoint),
      credentials: await this.credentials(),
      expiresInSeconds: options.expiresInSeconds,
      now,
      signedHeaders: { "content-type": options.contentType },
    });
    return {
      url,
      method: "PUT",
      headers: { "Content-Type": options.contentType },
      expiresAt: new Date(now.getTime() + options.expiresInSeconds * 1000),
    };
  }

  async signDownload(key: string, options: DownloadSigningOptions): Promise<SignedRequest> {
    const now = this.now();
    const safeName = options.fileName.replace(/["\\\r\n]/g, "_");
    const url = presignUrl({
      method: "GET",
      url: this.objectUrl(key, this.options.publicEndpoint ?? this.options.endpoint),
      credentials: await this.credentials(),
      expiresInSeconds: options.expiresInSeconds,
      now,
      query: {
        "response-content-disposition": `${options.disposition}; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        "response-content-type": options.contentType,
      },
    });
    return {
      url,
      method: "GET",
      headers: {},
      expiresAt: new Date(now.getTime() + options.expiresInSeconds * 1000),
    };
  }
}
