import {
  canonicalJson,
  type Identity,
  utf8ToBytes,
} from "@taiinet/core";
import {
  base64UrlDecode,
  base64UrlEncode,
  deriveOpaqueTopicId,
  generateSymmetricKey,
  signBytes,
  verifyBytes,
} from "./keys.ts";

export interface SerializedEpochKeyRing {
  groupId: string;
  /** Stable opaque topic routed on relays/blind seeders */
  topicId: string;
  /** Highest known epoch number */
  currentEpoch: number;
  /** Map of epoch number (as string) -> base64url 32-byte symmetric key */
  keys: Record<string, string>;
}

export interface SignedInviteTokenPayload {
  v: 1;
  kind: "space" | "group" | "stage";
  targetId: string;
  name: string;
  inviterPubkey: string;
  createdAt: number;
  expiresAt?: number;
  relays?: string[];
  /** Optional cryptographic keyring snapshot (respecting READ_MESSAGE_HISTORY!) */
  keyring?: SerializedEpochKeyRing;
  /** Optional extra channel keyrings for private server channels */
  channelKeyrings?: Record<string, SerializedEpochKeyRing>;
}

export interface SignedInviteToken {
  payload: SignedInviteTokenPayload;
  sig: string;
}

/**
 * Manages rotating epoch symmetric keys for Private Servers, Restricted Channels,
 * Encrypted Group Chats, and Invite-Only Stages.
 *
 * - Rotating the epoch on member kick/leave guarantees kicked users CANNOT decrypt
 *   any message sent in `epoch + 1` or later (even with full access to blind seeders).
 * - Sharing only `[currentEpoch]` (omitting historical epochs) cryptographically
 *   enforces `READ_MESSAGE_HISTORY = false` for newly joined members!
 */
export class EpochKeyRing {
  readonly groupId: string;
  readonly topicId: string;
  private currentEpoch: number;
  private readonly keys = new Map<number, Uint8Array>();

  constructor(opts: {
    groupId: string;
    topicId: string;
    currentEpoch: number;
    keys: Map<number, Uint8Array>;
  }) {
    this.groupId = opts.groupId;
    this.topicId = opts.topicId;
    this.currentEpoch = opts.currentEpoch;
    for (const [ep, key] of opts.keys.entries()) {
      this.keys.set(ep, new Uint8Array(key));
    }
  }

  static create(groupId: string): EpochKeyRing {
    const initialKey = generateSymmetricKey();
    // Derive a stable opaque topicId from a fresh root secret so blind seeders
    // can sync across epochs under one opaque topic without learning groupId.
    const topicSeed = generateSymmetricKey();
    const topicId = deriveOpaqueTopicId(topicSeed, `taiinet-group-topic:${groupId}`);
    const keys = new Map<number, Uint8Array>([[0, initialKey]]);
    return new EpochKeyRing({
      groupId,
      topicId,
      currentEpoch: 0,
      keys,
    });
  }

  static fromJSON(data: SerializedEpochKeyRing): EpochKeyRing {
    const keys = new Map<number, Uint8Array>();
    for (const [epStr, b64] of Object.entries(data.keys)) {
      const ep = Number(epStr);
      if (Number.isInteger(ep) && ep >= 0) {
        keys.set(ep, base64UrlDecode(b64));
      }
    }
    return new EpochKeyRing({
      groupId: data.groupId,
      topicId: data.topicId,
      currentEpoch: data.currentEpoch,
      keys,
    });
  }

  getCurrentEpoch(): number {
    return this.currentEpoch;
  }

  getCurrentKey(): Uint8Array {
    const k = this.keys.get(this.currentEpoch);
    if (!k) {
      throw new Error(`Current epoch ${this.currentEpoch} key missing`);
    }
    return k;
  }

  getKey(epoch: number): Uint8Array | undefined {
    return this.keys.get(epoch);
  }

  hasEpoch(epoch: number): boolean {
    return this.keys.has(epoch);
  }

  /**
   * Advances to `currentEpoch + 1` with a cryptographically independent key.
   * Call whenever a member is kicked, banned, or leaves a private group/server.
   */
  rotate(): { epoch: number; key: Uint8Array } {
    const nextEpoch = this.currentEpoch + 1;
    const nextKey = generateSymmetricKey();
    this.keys.set(nextEpoch, nextKey);
    this.currentEpoch = nextEpoch;
    return { epoch: nextEpoch, key: nextKey };
  }

  /**
   * Merges newly received epoch keys (e.g. from an authorized epoch rotation broadcast).
   */
  merge(incoming: SerializedEpochKeyRing): void {
    if (incoming.groupId !== this.groupId) {
      throw new Error("Cannot merge keyring with mismatched groupId");
    }
    for (const [epStr, b64] of Object.entries(incoming.keys)) {
      const ep = Number(epStr);
      if (!Number.isInteger(ep) || ep < 0) continue;
      if (!this.keys.has(ep)) {
        this.keys.set(ep, base64UrlDecode(b64));
      }
      if (ep > this.currentEpoch) {
        this.currentEpoch = ep;
      }
    }
  }

  /**
   * Exports keyring for storage or member onboarding.
   * - `includeHistory = true`: shares all epochs `0..currentEpoch` (can read past messages)
   * - `includeHistory = false`: shares ONLY `currentEpoch` (cannot decrypt messages before join!)
   */
  exportForMember(includeHistory: boolean): SerializedEpochKeyRing {
    const exported: Record<string, string> = {};
    if (includeHistory) {
      for (const [ep, k] of this.keys.entries()) {
        exported[String(ep)] = base64UrlEncode(k);
      }
    } else {
      const cur = this.getCurrentKey();
      exported[String(this.currentEpoch)] = base64UrlEncode(cur);
    }
    return {
      groupId: this.groupId,
      topicId: this.topicId,
      currentEpoch: this.currentEpoch,
      keys: exported,
    };
  }

  toJSON(): SerializedEpochKeyRing {
    return this.exportForMember(true);
  }
}

const INVITE_PREFIX = "taii-inv1:";

/**
 * Creates a signed, self-contained invite token (`taii-inv1:...`) for Private Servers,
 * Encrypted Group Chats, or Invite-Only Global Stages.
 */
export function createInviteToken(
  inviterIdentity: Identity,
  payload: Omit<SignedInviteTokenPayload, "v" | "inviterPubkey" | "createdAt"> & {
    createdAt?: number;
  },
): string {
  const fullPayload: SignedInviteTokenPayload = {
    v: 1,
    inviterPubkey: inviterIdentity.pubkey,
    createdAt: payload.createdAt ?? Date.now(),
    ...payload,
  };
  const canonical = utf8ToBytes(canonicalJson(fullPayload));
  const sig = signBytes(inviterIdentity, canonical);
  const tokenObj: SignedInviteToken = { payload: fullPayload, sig };
  return INVITE_PREFIX + base64UrlEncode(utf8ToBytes(JSON.stringify(tokenObj)));
}

/**
 * Decodes and verifies a `taii-inv1:...` invite token's Ed25519 signature and expiry.
 */
export function verifyInviteToken(
  token: string,
  now = Date.now(),
): SignedInviteTokenPayload {
  const trimmed = token.trim();
  if (!trimmed.startsWith(INVITE_PREFIX)) {
    throw new Error("Invalid invite token format (expected taii-inv1:...)");
  }
  const raw = base64UrlDecode(trimmed.slice(INVITE_PREFIX.length));
  const parsed = JSON.parse(new TextDecoder().decode(raw)) as SignedInviteToken;
  if (!parsed?.payload || typeof parsed.sig !== "string") {
    throw new Error("Malformed invite token");
  }
  const canonical = utf8ToBytes(canonicalJson(parsed.payload));
  if (!verifyBytes(parsed.payload.inviterPubkey, canonical, parsed.sig)) {
    throw new Error("Invite token signature verification failed");
  }
  if (
    parsed.payload.expiresAt !== undefined &&
    now > parsed.payload.expiresAt
  ) {
    throw new Error("Invite token has expired");
  }
  return parsed.payload;
}
