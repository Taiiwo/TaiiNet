import { utf8ToBytes } from "./canonical.ts";
import type { TaiiEvent } from "./event.ts";

/**
 * Tagged binary wire framing shared by WebRTC DataChannels and WebSockets.
 * Format: [1-byte FrameType][payload bytes]
 * Keeps Negentropy sync frames raw binary (zero base64 overhead) and prepares
 * cleanly for Phase 2 encrypted envelopes & chunked binary blobs.
 */

export const FrameType = {
  Hello: 0x01,
  Subscribe: 0x02,
  Unsubscribe: 0x03,
  Event: 0x04,
  NegOpen: 0x05,
  NegMsg: 0x06,
  NegClose: 0x07,
  FetchEvents: 0x08,
  EventsBatch: 0x09,
  Signal: 0x0a,
  PeerList: 0x0b,
  Ping: 0x0c,
  Pong: 0x0d,
  Error: 0x0e,
  BlobFetch: 0x0f,
  BlobChunk: 0x10,
  BlobNotFound: 0x11,
  Ephemeral: 0x12,
} as const;

export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export type WireFrame =
  | {
      type: typeof FrameType.Hello;
      peerId: string;
      pubkey: string;
      role: "client" | "server";
      version: 1;
      /** Optional rolling-window lower bound timestamp advertised by bounded-storage nodes */
      windowFloor?: number;
    }
  | { type: typeof FrameType.Subscribe; topics: string[] }
  | { type: typeof FrameType.Unsubscribe; topics: string[] }
  | { type: typeof FrameType.Event; event: TaiiEvent }
  | { type: typeof FrameType.NegOpen; topic: string; data: Uint8Array; since?: number }
  | { type: typeof FrameType.NegMsg; topic: string; data: Uint8Array }
  | { type: typeof FrameType.NegClose; topic: string }
  | { type: typeof FrameType.FetchEvents; topic: string; ids: string[] }
  | { type: typeof FrameType.EventsBatch; topic: string; events: TaiiEvent[] }
  | {
      type: typeof FrameType.Signal;
      to: string;
      from?: string;
      topic: string;
      signal: unknown;
    }
  | { type: typeof FrameType.PeerList; topic: string; peers: string[] }
  | { type: typeof FrameType.Ping; ts: number }
  | { type: typeof FrameType.Pong; ts: number }
  | { type: typeof FrameType.Error; code: string; message: string }
  | { type: typeof FrameType.BlobFetch; hash: string }
  | { type: typeof FrameType.BlobChunk; hash: string; data: Uint8Array }
  | { type: typeof FrameType.BlobNotFound; hash: string }
  | {
      type: typeof FrameType.Ephemeral;
      id: string;
      topic: string;
      from: string;
      pubkey: string;
      to?: string;
      payload: unknown;
      ts: number;
      /** Ed25519 signature over canonical ephemeral fields (prevents impersonation) */
      sig?: string;
    };

const textDecoder = new TextDecoder();

function encodeJsonFrame(type: FrameType, obj: unknown): Uint8Array {
  const jsonBytes = utf8ToBytes(JSON.stringify(obj));
  const out = new Uint8Array(1 + jsonBytes.length);
  out[0] = type;
  out.set(jsonBytes, 1);
  return out;
}

function encodeTopicBinaryFrame(
  type: FrameType,
  topic: string,
  data?: Uint8Array,
): Uint8Array {
  const topicBytes = utf8ToBytes(topic);
  if (topicBytes.length > 0xffff) {
    throw new RangeError("Topic length exceeds 65535 bytes");
  }
  const dataLen = data?.byteLength ?? 0;
  const out = new Uint8Array(1 + 2 + topicBytes.length + dataLen);
  out[0] = type;
  out[1] = (topicBytes.length >>> 8) & 0xff;
  out[2] = topicBytes.length & 0xff;
  out.set(topicBytes, 3);
  if (data && dataLen > 0) {
    out.set(data, 3 + topicBytes.length);
  }
  return out;
}

export function encodeFrame(frame: WireFrame): Uint8Array {
  switch (frame.type) {
    case FrameType.Hello:
      return encodeJsonFrame(FrameType.Hello, {
        peerId: frame.peerId,
        pubkey: frame.pubkey,
        role: frame.role,
        version: frame.version,
        ...(frame.windowFloor !== undefined ? { windowFloor: frame.windowFloor } : {}),
      });
    case FrameType.Subscribe:
      return encodeJsonFrame(FrameType.Subscribe, { topics: frame.topics });
    case FrameType.Unsubscribe:
      return encodeJsonFrame(FrameType.Unsubscribe, { topics: frame.topics });
    case FrameType.Event:
      return encodeJsonFrame(FrameType.Event, frame.event);
    case FrameType.NegOpen: {
      // Prefix 8-byte big-endian float64 `since` timestamp (0 if unbounded)
      const topicBytes = utf8ToBytes(frame.topic);
      const out = new Uint8Array(1 + 2 + topicBytes.length + 8 + frame.data.byteLength);
      out[0] = FrameType.NegOpen;
      out[1] = (topicBytes.length >>> 8) & 0xff;
      out[2] = topicBytes.length & 0xff;
      out.set(topicBytes, 3);
      new DataView(out.buffer).setFloat64(3 + topicBytes.length, frame.since ?? 0, false);
      out.set(frame.data, 3 + topicBytes.length + 8);
      return out;
    }
    case FrameType.NegMsg:
      return encodeTopicBinaryFrame(FrameType.NegMsg, frame.topic, frame.data);
    case FrameType.NegClose:
      return encodeTopicBinaryFrame(FrameType.NegClose, frame.topic);
    case FrameType.FetchEvents:
      return encodeJsonFrame(FrameType.FetchEvents, {
        topic: frame.topic,
        ids: frame.ids,
      });
    case FrameType.EventsBatch:
      return encodeJsonFrame(FrameType.EventsBatch, {
        topic: frame.topic,
        events: frame.events,
      });
    case FrameType.Signal:
      return encodeJsonFrame(FrameType.Signal, {
        to: frame.to,
        ...(frame.from !== undefined ? { from: frame.from } : {}),
        topic: frame.topic,
        signal: frame.signal,
      });
    case FrameType.PeerList:
      return encodeJsonFrame(FrameType.PeerList, {
        topic: frame.topic,
        peers: frame.peers,
      });
    case FrameType.Ping:
    case FrameType.Pong: {
      const out = new Uint8Array(9);
      out[0] = frame.type;
      new DataView(out.buffer).setFloat64(1, frame.ts, false);
      return out;
    }
    case FrameType.Error:
      return encodeJsonFrame(FrameType.Error, {
        code: frame.code,
        message: frame.message,
      });
    case FrameType.BlobFetch:
      return encodeJsonFrame(FrameType.BlobFetch, { hash: frame.hash });
    case FrameType.BlobChunk:
      return encodeTopicBinaryFrame(FrameType.BlobChunk, frame.hash, frame.data);
    case FrameType.BlobNotFound:
      return encodeJsonFrame(FrameType.BlobNotFound, { hash: frame.hash });
    case FrameType.Ephemeral:
      return encodeJsonFrame(FrameType.Ephemeral, {
        id: frame.id,
        topic: frame.topic,
        from: frame.from,
        pubkey: frame.pubkey,
        ...(frame.to !== undefined ? { to: frame.to } : {}),
        payload: frame.payload,
        ts: frame.ts,
        ...(frame.sig !== undefined ? { sig: frame.sig } : {}),
      });
  }
}

export function decodeFrame(raw: Uint8Array | ArrayBuffer): WireFrame {
  const buf = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (buf.byteLength < 1) {
    throw new Error("Empty wire frame");
  }
  const type = buf[0] as FrameType;
  const body = buf.subarray(1);

  switch (type) {
    case FrameType.Hello: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, ...data };
    }
    case FrameType.Subscribe: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, topics: data.topics };
    }
    case FrameType.Unsubscribe: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, topics: data.topics };
    }
    case FrameType.Event: {
      const event = JSON.parse(textDecoder.decode(body)) as TaiiEvent;
      return { type, event };
    }
    case FrameType.NegOpen: {
      if (body.byteLength < 10) throw new Error("Truncated NegOpen frame");
      const topicLen = (body[0]! << 8) | body[1]!;
      if (body.byteLength < 2 + topicLen + 8) throw new Error("Truncated NegOpen topic/since");
      const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
      const since = new DataView(body.buffer, body.byteOffset + 2 + topicLen, 8).getFloat64(0, false);
      const data = body.slice(2 + topicLen + 8);
      return { type, topic, data, ...(since > 0 ? { since } : {}) };
    }
    case FrameType.NegMsg: {
      if (body.byteLength < 2) throw new Error("Truncated Negentropy frame");
      const topicLen = (body[0]! << 8) | body[1]!;
      if (body.byteLength < 2 + topicLen) throw new Error("Truncated topic in Negentropy frame");
      const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
      const data = body.slice(2 + topicLen);
      return { type, topic, data };
    }
    case FrameType.NegClose: {
      if (body.byteLength < 2) throw new Error("Truncated NegClose frame");
      const topicLen = (body[0]! << 8) | body[1]!;
      const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
      return { type, topic };
    }
    case FrameType.FetchEvents: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, topic: data.topic, ids: data.ids };
    }
    case FrameType.EventsBatch: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, topic: data.topic, events: data.events };
    }
    case FrameType.Signal: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, ...data };
    }
    case FrameType.PeerList: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, topic: data.topic, peers: data.peers };
    }
    case FrameType.Ping:
    case FrameType.Pong: {
      if (body.byteLength < 8) throw new Error("Truncated ping/pong frame");
      const ts = new DataView(body.buffer, body.byteOffset, 8).getFloat64(0, false);
      return { type, ts };
    }
    case FrameType.Error: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, code: data.code, message: data.message };
    }
    case FrameType.BlobFetch: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, hash: data.hash };
    }
    case FrameType.BlobChunk: {
      if (body.byteLength < 2) throw new Error("Truncated BlobChunk frame");
      const hashLen = (body[0]! << 8) | body[1]!;
      if (body.byteLength < 2 + hashLen) throw new Error("Truncated BlobChunk hash");
      const hash = textDecoder.decode(body.subarray(2, 2 + hashLen));
      const data = body.slice(2 + hashLen);
      return { type, hash, data };
    }
    case FrameType.BlobNotFound: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, hash: data.hash };
    }
    case FrameType.Ephemeral: {
      const data = JSON.parse(textDecoder.decode(body));
      return { type, ...data };
    }
    default:
      throw new Error(`Unknown wire frame type: 0x${(type as number).toString(16)}`);
  }
}
