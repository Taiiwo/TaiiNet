import {
  compareEventOrder,
  type NegentropyItem,
  type TaiiEvent,
  verifyEvent,
} from "@taiinet/core";
import type { SignalRecord, VercelBackendStore } from "./types.ts";

const PEER_TTL_MS = 45_000;
const SIGNAL_TTL_SEC = 45;

export interface UpstashStoreOptions {
  url: string;
  token: string;
  maxEvents?: number;
  prefix?: string;
}

/**
 * Free-tier-aware Upstash Redis / Vercel KV rolling-window store.
 * Uses Upstash's `/pipeline` HTTP REST endpoint (zero native sockets, works in
 * Vercel Serverless & Edge Functions) and automatically evicts oldest events
 * beyond `maxEvents`, advancing `windowFloor` so evicted history stays in the
 * P2P browser/seeder archive without causing re-upload storms.
 */
export class UpstashVercelStore implements VercelBackendStore {
  readonly backend = "upstash" as const;
  readonly maxEvents: number;
  private readonly url: string;
  private readonly token: string;
  private readonly prefix: string;

  constructor(opts: UpstashStoreOptions) {
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.maxEvents = opts.maxEvents ?? 2500;
    this.prefix = opts.prefix ?? "taiinet:";
  }

  private async pipeline(commands: unknown[][]): Promise<any[]> {
    if (commands.length === 0) return [];
    const res = await fetch(`${this.url}/pipeline`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(commands),
    });
    if (!res.ok) {
      throw new Error(`Upstash REST pipeline failed (${res.status})`);
    }
    const payload = (await res.json()) as { result: any; error?: string }[];
    return payload.map((item) => {
      if (item.error) throw new Error(`Upstash command error: ${item.error}`);
      return item.result;
    });
  }

  private key(name: string): string {
    return `${this.prefix}${name}`;
  }

  async getWindowFloor(): Promise<number> {
    const [raw] = await this.pipeline([["GET", this.key("window_floor")]]);
    return raw ? Number(raw) || 0 : 0;
  }

  async countEvents(): Promise<number> {
    const [cnt] = await this.pipeline([["ZCARD", this.key("events:order")]]);
    return Number(cnt) || 0;
  }

  async putEvents(
    events: readonly TaiiEvent[],
  ): Promise<{ inserted: number; windowFloor: number }> {
    const windowFloor = await this.getWindowFloor();
    const valid: TaiiEvent[] = [];
    for (const raw of events) {
      const check = verifyEvent(raw);
      if (!check.ok) continue;
      if (windowFloor > 0 && check.event.createdAt < windowFloor) continue;
      valid.push(check.event);
    }

    if (valid.length === 0) {
      return { inserted: 0, windowFloor };
    }

    const now = Date.now();
    const cmds: unknown[][] = [];
    for (const ev of valid) {
      cmds.push(["SET", this.key(`event:${ev.id}`), JSON.stringify(ev), "NX"]);
      cmds.push(["ZADD", this.key("events:order"), ev.createdAt, ev.id]);
      cmds.push(["ZADD", this.key("events:received"), now, ev.id]);
      for (const topic of ev.indexes) {
        cmds.push(["ZADD", this.key(`topic:${topic}`), ev.createdAt, ev.id]);
      }
    }
    cmds.push(["ZCARD", this.key("events:order")]);

    const results = await this.pipeline(cmds);
    let inserted = 0;
    let cursor = 0;
    for (const ev of valid) {
      if (results[cursor] === "OK") inserted++;
      cursor += 3 + ev.indexes.length;
    }

    const totalCount = Number(results[results.length - 1]) || 0;
    let nextFloor = windowFloor;

    if (totalCount > this.maxEvents) {
      nextFloor = await this.trimRollingWindow(totalCount - this.maxEvents, windowFloor);
    }

    return { inserted, windowFloor: nextFloor };
  }

  private async trimRollingWindow(
    excess: number,
    currentFloor: number,
  ): Promise<number> {
    const trimCount = Math.min(excess, 200);
    const [oldestWithScores] = await this.pipeline([
      ["ZRANGE", this.key("events:order"), 0, trimCount - 1, "WITHSCORES"],
    ]);
    if (!Array.isArray(oldestWithScores) || oldestWithScores.length === 0) {
      return currentFloor;
    }

    const victimIds: string[] = [];
    let newFloor = currentFloor;
    for (let i = 0; i < oldestWithScores.length; i += 2) {
      victimIds.push(String(oldestWithScores[i]));
      const score = Number(oldestWithScores[i + 1]) || 0;
      if (score > newFloor) newFloor = score;
    }

    const victimEvents = await this.getEventsByIds(victimIds);
    const delCmds: unknown[][] = [];
    for (const id of victimIds) {
      delCmds.push(["DEL", this.key(`event:${id}`)]);
      delCmds.push(["ZREM", this.key("events:order"), id]);
      delCmds.push(["ZREM", this.key("events:received"), id]);
    }
    for (const ev of victimEvents) {
      for (const topic of ev.indexes) {
        delCmds.push(["ZREM", this.key(`topic:${topic}`), ev.id]);
      }
    }
    if (newFloor > currentFloor) {
      delCmds.push(["SET", this.key("window_floor"), String(newFloor)]);
    }
    await this.pipeline(delCmds);
    return newFloor;
  }

  async getEventsByIds(ids: readonly string[]): Promise<TaiiEvent[]> {
    if (ids.length === 0) return [];
    const cmds = ids.map((id) => ["GET", this.key(`event:${id}`)]);
    const rows = await this.pipeline(cmds);
    const out: TaiiEvent[] = [];
    for (const raw of rows) {
      if (typeof raw === "string") {
        try {
          out.push(JSON.parse(raw) as TaiiEvent);
        } catch {}
      }
    }
    return out;
  }

  async getTopicNegentropyItems(
    topic: string,
    sinceTs = 0,
  ): Promise<NegentropyItem[]> {
    const minScore = sinceTs > 0 ? sinceTs : "-inf";
    const [rows] = await this.pipeline([
      ["ZRANGEBYSCORE", this.key(`topic:${topic}`), minScore, "+inf", "WITHSCORES"],
    ]);
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const items: NegentropyItem[] = [];
    for (let i = 0; i < rows.length; i += 2) {
      items.push({
        id: String(rows[i]),
        timestamp: Number(rows[i + 1]) || 0,
      });
    }
    return items.sort((a, b) =>
      compareEventOrder(
        { createdAt: a.timestamp, id: a.id },
        { createdAt: b.timestamp, id: b.id },
      ),
    );
  }

  async getRecentTopicEvents(
    topics: readonly string[],
    sinceTs: number,
    limit = 100,
  ): Promise<TaiiEvent[]> {
    if (topics.length === 0) return [];
    const minScore = sinceTs > 0 ? sinceTs : "-inf";
    const [recentIds] = await this.pipeline([
      [
        "ZRANGEBYSCORE",
        this.key("events:received"),
        minScore,
        "+inf",
        "LIMIT",
        0,
        limit * 2,
      ],
    ]);
    if (!Array.isArray(recentIds) || recentIds.length === 0) return [];
    const events = await this.getEventsByIds(recentIds.map(String));
    const topicSet = new Set(topics);
    return events
      .filter(
        (ev) => topicSet.has("*") || ev.indexes.some((t) => topicSet.has(t)),
      )
      .slice(-limit);
  }

  async subscribePeer(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    return this.updateAndFetchPeers(peerId, topics);
  }

  async unsubscribePeer(peerId: string, topics: readonly string[]): Promise<void> {
    if (topics.length === 0) return;
    await this.pipeline(
      topics.map((t) => ["ZREM", this.key(`peers:${t}`), peerId]),
    );
  }

  async getPeerLists(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    return this.updateAndFetchPeers(peerId, topics);
  }

  private async updateAndFetchPeers(
    peerId: string,
    topics: readonly string[],
  ): Promise<Record<string, string[]>> {
    if (topics.length === 0) return {};
    const now = Date.now();
    const exp = now + PEER_TTL_MS;
    const cmds: unknown[][] = [];
    for (const t of topics) {
      const k = this.key(`peers:${t}`);
      cmds.push(["ZREMRANGEBYSCORE", k, "-inf", now]);
      cmds.push(["ZADD", k, exp, peerId]);
      cmds.push(["ZRANGE", k, 0, 20]);
      cmds.push(["EXPIRE", k, 120]);
    }
    const results = await this.pipeline(cmds);
    const peerLists: Record<string, string[]> = {};
    for (let i = 0; i < topics.length; i++) {
      const rawPeers = results[i * 4 + 2];
      const peers = Array.isArray(rawPeers)
        ? (rawPeers as string[]).filter((p) => p !== peerId).slice(0, 16)
        : [];
      peerLists[topics[i]!] = peers;
    }
    return peerLists;
  }

  async pushSignal(signal: SignalRecord): Promise<void> {
    const k = this.key(`signals:${signal.to}`);
    await this.pipeline([
      ["RPUSH", k, JSON.stringify(signal)],
      ["LTRIM", k, -64, -1],
      ["EXPIRE", k, SIGNAL_TTL_SEC],
    ]);
  }

  async drainSignals(peerId: string): Promise<SignalRecord[]> {
    const k = this.key(`signals:${peerId}`);
    const [items] = await this.pipeline([
      ["LRANGE", k, 0, -1],
      ["DEL", k],
    ]);
    if (!Array.isArray(items)) return [];
    const out: SignalRecord[] = [];
    for (const raw of items) {
      try {
        out.push(JSON.parse(String(raw)) as SignalRecord);
      } catch {}
    }
    return out;
  }
}
