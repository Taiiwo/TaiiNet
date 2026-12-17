import dns from "node:dns/promises";
import net from "node:net";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const a = parts[0] ?? 0;
    const b = parts[1] ?? 0;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true; // link-local
    if (lower.startsWith("::ffff:")) return isPrivateIp(lower.slice(7));
    return false;
  }
  return true;
}

/**
 * SSRF protection: verifies URL is public HTTPS, blocks internal hostnames,
 * resolves DNS and rejects private/loopback/link-local/metadata IP ranges.
 */
async function assertSafePublicHttpsUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Only https URLs are permitted");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in URL are not permitted");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("Only standard HTTPS port 443 is permitted");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    throw new Error("Private/internal hostnames are blocked");
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error("Private IP addresses are blocked");
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) {
    throw new Error("Could not resolve host");
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error("Target host resolves to a private/internal IP address");
    }
  }
  return parsed;
}

export interface ImportedSocialPost {
  id: string;
  platform: "bluesky" | "mastodon";
  text: string;
  createdAt: number;
  tags: string[];
  media: { url: string; mimeType: string; name: string }[];
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncate280(text: string): string {
  const clean = text.trim();
  if (clean.length <= 280) return clean;
  return `${clean.slice(0, 279).trimEnd()}…`;
}

function extractTagsFromText(text: string): string[] {
  const matches = text.match(/#([a-zA-Z0-9_-]{1,40})/g) ?? [];
  return Array.from(new Set(matches.map((m) => m.slice(1).toLowerCase()))).sort();
}

async function fetchBlueskyFeed(
  handleInput: string,
  limit: number,
): Promise<{
  profile: { displayName: string; handle: string; bio: string; avatarUrl?: string };
  posts: ImportedSocialPost[];
}> {
  const actor = handleInput.trim().replace(/^@+/, "");
  const [profRes, feedRes] = await Promise.all([
    fetch(
      `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`,
    ),
    fetch(
      `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&filter=posts_no_replies&limit=${Math.min(limit, 50)}`,
    ),
  ]);

  if (!profRes.ok) {
    throw new Error(`Bluesky account "@${actor}" not found (${profRes.status})`);
  }
  const prof = (await profRes.json()) as {
    displayName?: string;
    handle?: string;
    description?: string;
    avatar?: string;
  };
  const feedData = feedRes.ok
    ? ((await feedRes.json()) as { feed?: any[] })
    : { feed: [] };

  const posts: ImportedSocialPost[] = [];
  for (const item of feedData.feed ?? []) {
    // Skip reposts of other users
    if (item.reason?.$type?.includes("Repost")) continue;
    const post = item.post;
    const rec = post?.record;
    if (!post || !rec) continue;
    const text = truncate280(String(rec.text ?? ""));
    if (!text) continue;

    const media: { url: string; mimeType: string; name: string }[] = [];
    const embed = post.embed;
    if (embed?.images && Array.isArray(embed.images)) {
      for (let i = 0; i < embed.images.length; i++) {
        const imgUrl = embed.images[i]?.fullsize || embed.images[i]?.thumb;
        if (typeof imgUrl === "string") {
          media.push({
            url: imgUrl,
            mimeType: "image/jpeg",
            name: `bsky-${i + 1}.jpg`,
          });
        }
      }
    }

    const ts = rec.createdAt ? Date.parse(rec.createdAt) : Date.now();
    const cid = String(post.cid ?? Math.random().toString(36).slice(2));
    posts.push({
      id: cid.slice(0, 24),
      platform: "bluesky",
      text,
      createdAt: Number.isFinite(ts) ? ts : Date.now(),
      tags: extractTagsFromText(text),
      media: media.slice(0, 4),
    });
  }

  return {
    profile: {
      displayName: prof.displayName || actor,
      handle: prof.handle || actor,
      bio: (prof.description ?? "").slice(0, 200),
      avatarUrl: prof.avatar,
    },
    posts,
  };
}

async function fetchMastodonFeed(
  handleInput: string,
  limit: number,
): Promise<{
  profile: { displayName: string; handle: string; bio: string; avatarUrl?: string };
  posts: ImportedSocialPost[];
}> {
  const cleaned = handleInput.trim().replace(/^@+/, "");
  const parts = cleaned.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(
      'Enter a full Mastodon handle like "user@mastodon.social"',
    );
  }
  const [username, domain] = parts;
  if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(domain!)) {
    throw new Error(`Invalid Mastodon instance domain: "${domain}"`);
  }
  await assertSafePublicHttpsUrl(`https://${domain}/`);

  const lookupRes = await fetch(
    `https://${domain}/api/v1/accounts/lookup?acct=${encodeURIComponent(username!)}`,
    { redirect: "error" },
  );
  if (!lookupRes.ok) {
    throw new Error(
      `Mastodon account "@${username}@${domain}" not found (${lookupRes.status})`,
    );
  }
  const account = (await lookupRes.json()) as {
    id: string;
    username: string;
    display_name?: string;
    note?: string;
    avatar?: string;
  };

  const statusesRes = await fetch(
    `https://${domain}/api/v1/accounts/${encodeURIComponent(account.id)}/statuses?exclude_reblogs=true&exclude_replies=true&limit=${Math.min(limit, 40)}`,
    { redirect: "error" },
  );
  const statuses = statusesRes.ok
    ? ((await statusesRes.json()) as any[])
    : [];

  const posts: ImportedSocialPost[] = [];
  for (const st of statuses) {
    const text = truncate280(stripHtml(String(st.content ?? "")));
    if (!text) continue;
    const media: { url: string; mimeType: string; name: string }[] = [];
    if (Array.isArray(st.media_attachments)) {
      for (let i = 0; i < st.media_attachments.length; i++) {
        const m = st.media_attachments[i];
        const url = m?.url || m?.preview_url;
        if (typeof url !== "string") continue;
        const mimeType =
          m.type === "video" || m.type === "gifv"
            ? "video/mp4"
            : "image/jpeg";
        const ext = mimeType.startsWith("video/") ? "mp4" : "jpg";
        media.push({
          url,
          mimeType,
          name: `masto-${st.id}-${i + 1}.${ext}`,
        });
      }
    }
    const ts = st.created_at ? Date.parse(st.created_at) : Date.now();
    posts.push({
      id: String(st.id),
      platform: "mastodon",
      text,
      createdAt: Number.isFinite(ts) ? ts : Date.now(),
      tags: extractTagsFromText(text),
      media: media.slice(0, 4),
    });
  }

  return {
    profile: {
      displayName: account.display_name || account.username,
      handle: account.username,
      bio: stripHtml(account.note ?? "").slice(0, 200),
      avatarUrl: account.avatar,
    },
    posts,
  };
}

/**
 * GET /api/social-import?platform=bluesky|mastodon&handle=...&limit=20
 * Also supports `?mediaUrl=...` to proxy public CDN media bytes safely (avoiding CORS blocks).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mediaUrl = url.searchParams.get("mediaUrl");

  if (mediaUrl) {
    try {
      const parsed = await assertSafePublicHttpsUrl(mediaUrl);
      const res = await fetch(parsed.toString(), { redirect: "error" });
      if (!res.ok) {
        return NextResponse.json({ error: "Media fetch failed" }, { status: 502 });
      }
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      if (
        !contentType.startsWith("image/") &&
        !contentType.startsWith("video/") &&
        !contentType.startsWith("audio/")
      ) {
        return NextResponse.json(
          { error: "Only public image, video, or audio media URLs are allowed" },
          { status: 415 },
        );
      }
      const len = Number(res.headers.get("content-length") ?? "0");
      if (len > 8 * 1024 * 1024) {
        return NextResponse.json({ error: "Media exceeds 8 MB limit" }, { status: 413 });
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 8 * 1024 * 1024) {
        return NextResponse.json({ error: "Media exceeds 8 MB limit" }, { status: 413 });
      }
      return new Response(buf, {
        status: 200,
        headers: {
          "content-type": contentType,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Media proxy error" },
        { status: 400 },
      );
    }
  }

  const platform = url.searchParams.get("platform") ?? "bluesky";
  const handle = url.searchParams.get("handle") ?? "";
  const limit = Math.min(Number(url.searchParams.get("limit") ?? "20") || 20, 40);

  if (!handle.trim()) {
    return NextResponse.json({ error: "Handle is required" }, { status: 400 });
  }

  try {
    const result =
      platform === "mastodon"
        ? await fetchMastodonFeed(handle, limit)
        : await fetchBlueskyFeed(handle, limit);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Import failed" },
      { status: 400 },
    );
  }
}
