import type { CleanEnquiry } from "../shared/validation.mts";
import type { CustomerReport } from "../shared/client-report.mts";
import { decryptPii, encryptPii } from "../shared/pii-vault.mts";
import { FirestoreError, firestoreClientFromEnv, type FirestoreClientOptions, type FirestoreDocument, type FirestoreValue } from "./firestore.ts";
import type { CloudflareWorkerEnv, IntakeFields, StoredEnquiry, StoredReport } from "./types.ts";

const ENQUIRY_COLLECTION = "website_enquiries";
const REPORT_COLLECTION = "client_audit_reports";
const RATE_COLLECTION = "request_rate_limits";
const INTAKE_FIELDS: (keyof IntakeFields)[] = [
  "name", "businessName", "websiteUrl", "email", "phone", "service", "message",
  "consentGiven", "consentTextVersion", "consentTimestamp", "formType", "source",
];

export interface EnquiryPage {
  items: StoredEnquiry[];
  nextCursor: string | null;
  hasMore: boolean;
}

export class FirestoreEnquiryPiiReadError extends Error {
  constructor() {
    super("Stored Firestore enquiry PII could not be decrypted or parsed");
    this.name = "FirestoreEnquiryPiiReadError";
  }
}

export interface PrivateDataStore {
  saveDeliveredEnquiry(enquiry: CleanEnquiry, receivedAt: string, id: string): Promise<void>;
  listEnquiries(cursor: [string, string] | null, pageSize: number): Promise<EnquiryPage>;
  deleteEnquiries(ids: string[]): Promise<number>;
  createReport(key: string, report: CustomerReport, expiresAt: string, createdAt: string): Promise<boolean>;
  getReport(key: string): Promise<StoredReport | null>;
  deleteReport(key: string): Promise<boolean>;
  deleteExpiredReports(now: string): Promise<number>;
  incrementRateLimit(key: string, windowStart: number, expiresAt: number): Promise<number>;
  deleteExpiredRateLimits(now: number): Promise<number>;
}

const encodeCursor = (record: StoredEnquiry): string =>
  Buffer.from(JSON.stringify([record.receivedAt, record.id]), "utf8").toString("base64url");

const toFields = (enquiry: CleanEnquiry): IntakeFields => {
  const source = enquiry as unknown as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const key of INTAKE_FIELDS) fields[key] = source[key];
  return fields as unknown as IntakeFields;
};

const stringField = (document: FirestoreDocument, field: string): string | null => {
  const value = document.fields?.[field]?.stringValue;
  return typeof value === "string" ? value : null;
};

const integerField = (document: FirestoreDocument, field: string): number | null => {
  const value = document.fields?.[field]?.integerValue;
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
};

const reportIdFromKey = (key: string): string | null => {
  const match = /^reports\/([a-f0-9]{64})$/.exec(key);
  return match?.[1] ?? null;
};

const queryDocuments = async (
  store: FirestoreRestClientLike,
  collection: string,
  orderField: string,
  value: FirestoreValue,
  limit: number,
): Promise<FirestoreDocument[]> => store.runQuery({
  from: [{ collectionId: collection }],
  where: { fieldFilter: { field: { fieldPath: orderField }, op: "LESS_THAN_OR_EQUAL", value } },
  orderBy: [{ field: { fieldPath: orderField }, direction: "ASCENDING" }],
  limit,
});

interface FirestoreRestClientLike {
  documentName(collection: string, id: string): string;
  getDocument(collection: string, id: string): Promise<FirestoreDocument | null>;
  patchDocument(collection: string, id: string, fields: Record<string, FirestoreValue>, exists?: boolean): Promise<FirestoreDocument>;
  deleteDocument(collection: string, id: string): Promise<boolean>;
  runQuery(structuredQuery: Record<string, unknown>): Promise<FirestoreDocument[]>;
  commit(writes: unknown[]): Promise<void>;
}

export class FirestoreDataStore implements PrivateDataStore {
  private readonly env: Pick<CloudflareWorkerEnv, "FIRESTORE_PROJECT_ID" | "GOOGLE_FIRESTORE_SERVICE_ACCOUNT_JSON" | "CRM_PII_ENCRYPTION_KEYRING_JSON" | "CRM_PII_ACTIVE_ENCRYPTION_KEY_ID">;
  private readonly options: FirestoreClientOptions;
  private firestore: FirestoreRestClientLike | null = null;

  constructor(
    env: Pick<CloudflareWorkerEnv, "FIRESTORE_PROJECT_ID" | "GOOGLE_FIRESTORE_SERVICE_ACCOUNT_JSON" | "CRM_PII_ENCRYPTION_KEYRING_JSON" | "CRM_PII_ACTIVE_ENCRYPTION_KEY_ID">,
    options: FirestoreClientOptions = {},
  ) {
    this.env = env;
    this.options = options;
  }

  private client(): FirestoreRestClientLike {
    if (!this.firestore) this.firestore = firestoreClientFromEnv(this.env, this.options);
    return this.firestore;
  }

  async saveDeliveredEnquiry(enquiry: CleanEnquiry, receivedAt: string, id: string): Promise<void> {
    const fields = toFields(enquiry);
    const fieldsJson = await encryptPii(this.env, { tenantId: "straight-up-digital", entityType: "website_enquiry", entityId: id }, JSON.stringify(fields));
    await this.client().patchDocument(ENQUIRY_COLLECTION, id, {
      id: { stringValue: id },
      receivedAt: { stringValue: receivedAt },
      sortKey: { stringValue: `${receivedAt}|${id}` },
      fieldsJson: { stringValue: fieldsJson },
    }, false);
  }

  async listEnquiries(cursor: [string, string] | null, pageSize: number): Promise<EnquiryPage> {
    const limit = Math.max(1, Math.min(100, Math.floor(pageSize)));
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId: ENQUIRY_COLLECTION }],
      orderBy: [{ field: { fieldPath: "sortKey" }, direction: "ASCENDING" }],
      limit: limit + 1,
    };
    if (cursor) {
      structuredQuery.startAt = {
        values: [{ stringValue: `${cursor[0]}|${cursor[1]}` }],
        inclusive: false,
      };
    }
    const documents = await this.client().runQuery(structuredQuery);
    const hasMore = documents.length > limit;
    const selected = documents.slice(0, limit);
    const items: StoredEnquiry[] = [];
    for (const document of selected) {
      let id: string | null;
      let receivedAt: string | null;
      let rawFields: string | null;
      try {
        id = stringField(document, "id");
        receivedAt = stringField(document, "receivedAt");
        rawFields = stringField(document, "fieldsJson");
        if (!id || !receivedAt || !rawFields) throw new Error("Stored enquiry metadata or ciphertext is missing");
        const plaintext = await decryptPii(this.env, { tenantId: "straight-up-digital", entityType: "website_enquiry", entityId: id }, rawFields);
        const fields: unknown = JSON.parse(plaintext);
        if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Stored enquiry payload is invalid");
        items.push({ id, receivedAt, fields: fields as IntakeFields });
      } catch {
        throw new FirestoreEnquiryPiiReadError();
      }
    }
    const last = items[items.length - 1];
    return { items, nextCursor: last ? encodeCursor(last) : null, hasMore };
  }

  async deleteEnquiries(ids: string[]): Promise<number> {
    const uniqueIds = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    if (!uniqueIds.length) return 0;
    const client = this.client();
    await client.commit(uniqueIds.map((id) => ({ delete: client.documentName(ENQUIRY_COLLECTION, id) })));
    return uniqueIds.length;
  }

  async createReport(key: string, report: CustomerReport, expiresAt: string, createdAt: string): Promise<boolean> {
    const id = reportIdFromKey(key);
    if (!id) throw new FirestoreError(0, "configuration");
    const ciphertext = await encryptPii(this.env, { tenantId: "straight-up-digital", entityType: "report_file", entityId: id }, JSON.stringify(report));
    try {
      await this.client().patchDocument(REPORT_COLLECTION, id, {
        reportJson: { stringValue: ciphertext },
        createdAt: { stringValue: createdAt },
        expiresAt: { stringValue: expiresAt },
      }, false);
      return true;
    } catch (error) {
      const existing = await this.client().getDocument(REPORT_COLLECTION, id);
      if (existing) return false;
      throw error;
    }
  }

  async getReport(key: string): Promise<StoredReport | null> {
    const id = reportIdFromKey(key);
    if (!id) return null;
    const document = await this.client().getDocument(REPORT_COLLECTION, id);
    if (!document) return null;
    const reportCiphertext = stringField(document, "reportJson");
    const expiresAt = stringField(document, "expiresAt");
    if (!reportCiphertext || !expiresAt) throw new Error("Stored report ciphertext or expiry metadata is missing");
    try {
      const plaintext = await decryptPii(this.env, { tenantId: "straight-up-digital", entityType: "report_file", entityId: id }, reportCiphertext);
      return { report: JSON.parse(plaintext) as CustomerReport, expiresAt };
    } catch {
      throw new Error("Stored report PII could not be decrypted or parsed");
    }
  }

  async deleteReport(key: string): Promise<boolean> {
    const id = reportIdFromKey(key);
    if (!id) return false;
    return this.client().deleteDocument(REPORT_COLLECTION, id);
  }

  async deleteExpiredReports(now: string): Promise<number> {
    return this.deleteExpired(REPORT_COLLECTION, "expiresAt", { stringValue: now });
  }

  async incrementRateLimit(key: string, windowStart: number, expiresAt: number): Promise<number> {
    if (!/^[a-f0-9]{64}$/.test(key) || !Number.isSafeInteger(windowStart) || windowStart < 0 || !Number.isSafeInteger(expiresAt) || expiresAt < 0) {
      throw new FirestoreError(0, "configuration");
    }
    const client = this.client();
    const id = `rate_${key}_${windowStart}`;
    let current = await client.getDocument(RATE_COLLECTION, id);
    if (!current) {
      try {
        await client.patchDocument(RATE_COLLECTION, id, {
          count: { integerValue: "1" },
          windowStart: { integerValue: String(windowStart) },
          expiresAt: { integerValue: String(expiresAt) },
        }, false);
        return 1;
      } catch (error) {
        current = await client.getDocument(RATE_COLLECTION, id);
        if (!current) throw error;
        // A concurrent first request created the bucket; count this request atomically below.
      }
    }
    await client.commit([{
      transform: {
        document: client.documentName(RATE_COLLECTION, id),
        fieldTransforms: [{ fieldPath: "count", increment: { integerValue: "1" } }],
      },
    }]);
    const updated = await client.getDocument(RATE_COLLECTION, id);
    const count = updated ? integerField(updated, "count") : null;
    if (count === null) throw new FirestoreError(0, "read");
    return count;
  }

  async deleteExpiredRateLimits(now: number): Promise<number> {
    if (!Number.isSafeInteger(now) || now < 0) throw new FirestoreError(0, "configuration");
    return this.deleteExpired(RATE_COLLECTION, "expiresAt", { integerValue: String(now) });
  }

  private async deleteExpired(collection: string, field: string, value: FirestoreValue): Promise<number> {
    const batchSize = 450;
    const maxBatchesPerRun = 10;
    let deleted = 0;
    for (let batch = 0; batch < maxBatchesPerRun; batch += 1) {
      const documents = await queryDocuments(this.client(), collection, field, value, batchSize);
      if (!documents.length) break;
      const names = documents.map((document) => document.name).filter((name): name is string => typeof name === "string");
      if (!names.length) break;
      await this.client().commit(names.map((name) => ({ delete: name })));
      deleted += names.length;
      if (names.length < batchSize) break;
    }
    return deleted;
  }
}

export const hashRateKey = async (secret: string, route: string, ip: string): Promise<string> => {
  const bytes = new TextEncoder().encode(`${secret}\u0000${route}\u0000${ip}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

export const decodeCursor = (value: string): [string, string] | null => {
  if (!value || value.length > 512) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
      const receivedAt = Date.parse(parsed[0]);
      if (Number.isFinite(receivedAt) && parsed[1].length <= 80) return [parsed[0], parsed[1]];
    }
  } catch {
    // Invalid cursors are reported to the caller, not interpreted as the first page.
  }
  return null;
};

export const createReportKey = async (token: string): Promise<string> => `reports/${await sha256Hex(token)}`;

export const sha256Hex = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};
