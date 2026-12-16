import { extractHashtags } from "./schema";

export interface ParsedTweet {
  id: string;
  text: string;
  createdAt: number;
  tags: string[];
  isReply: boolean;
  isRetweet: boolean;
  mediaHints: string[];
}

export interface TweetParseResult {
  tweets: ParsedTweet[];
  skippedInvalid: number;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function truncateForTaiiNet(text: string, maxLen = 280): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Strips Twitter archive wrapper (`window.YTD.tweets.part0 = [...]`) and parses
 * official Twitter/X `tweets.js`, `tweet.js`, or plain JSON tweet exports.
 */
export function parseTwitterArchiveText(rawText: string): TweetParseResult {
  const cleaned = rawText
    .trim()
    .replace(/^\uFEFF/, "")
    .replace(/^window\.YTD\.[a-zA-Z0-9_.]+\s*=\s*/, "")
    .replace(/;\s*$/, "");

  const parsed = JSON.parse(cleaned) as unknown;
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as Record<string, unknown>).tweets)
      ? ((parsed as Record<string, unknown>).tweets as unknown[])
      : [];

  if (!Array.isArray(list)) {
    throw new Error("Expected a Twitter tweets.js or JSON array of tweets");
  }

  const tweets: ParsedTweet[] = [];
  let skippedInvalid = 0;
  const seenIds = new Set<string>();

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== "object") {
      skippedInvalid++;
      continue;
    }

    const obj =
      "tweet" in entry &&
      typeof (entry as Record<string, unknown>).tweet === "object" &&
      (entry as Record<string, unknown>).tweet !== null
        ? ((entry as Record<string, unknown>).tweet as Record<string, unknown>)
        : (entry as Record<string, unknown>);

    const rawTextField =
      typeof obj.full_text === "string"
        ? obj.full_text
        : typeof obj.text === "string"
          ? obj.text
          : "";

    if (!rawTextField.trim()) {
      skippedInvalid++;
      continue;
    }

    const id =
      typeof obj.id_str === "string" && obj.id_str
        ? obj.id_str
        : typeof obj.id === "string" || typeof obj.id === "number"
          ? String(obj.id)
          : `idx-${i}`;

    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const decodedText = decodeHtmlEntities(rawTextField);
    const isRetweet =
      decodedText.startsWith("RT @") || Boolean(obj.retweeted_status);
    const isReply =
      Boolean(obj.in_reply_to_status_id_str) ||
      Boolean(obj.in_reply_to_status_id);

    const parsedDate =
      typeof obj.created_at === "string" ? Date.parse(obj.created_at) : NaN;
    const createdAt =
      Number.isFinite(parsedDate) && parsedDate > 0
        ? Math.floor(parsedDate)
        : Date.now() - (list.length - i) * 1000;

    // Extract hashtags from both Twitter entities and inline text
    const tagSet = new Set<string>(extractHashtags(decodedText));
    const mediaHints: string[] = [];

    const entities = obj.entities as Record<string, unknown> | undefined;
    if (entities && Array.isArray(entities.hashtags)) {
      for (const h of entities.hashtags) {
        if (h && typeof h === "object" && typeof (h as any).text === "string") {
          const cleanTag = String((h as any).text).toLowerCase().trim();
          if (cleanTag) tagSet.add(cleanTag);
        }
      }
    }

    const extEntities = obj.extended_entities as
      | Record<string, unknown>
      | undefined;
    const mediaSources = [
      ...(Array.isArray(extEntities?.media) ? extEntities.media : []),
      ...(Array.isArray(entities?.media) ? entities.media : []),
    ];
    for (const m of mediaSources) {
      if (m && typeof m === "object") {
        const mediaUrl =
          typeof (m as any).media_url_https === "string"
            ? String((m as any).media_url_https)
            : typeof (m as any).media_url === "string"
              ? String((m as any).media_url)
              : "";
        if (mediaUrl) {
          const base = mediaUrl.split("/").pop();
          if (base && !mediaHints.includes(base)) mediaHints.push(base);
        }
      }
    }

    const finalText = truncateForTaiiNet(decodedText, 280);
    if (!finalText) {
      skippedInvalid++;
      continue;
    }

    tweets.push({
      id,
      text: finalText,
      createdAt,
      tags: Array.from(tagSet).sort(),
      isReply,
      isRetweet,
      mediaHints,
    });
  }

  // Chronological oldest -> newest so timelines & rolling windows retain newest cleanly
  tweets.sort((a, b) => a.createdAt - b.createdAt);

  return { tweets, skippedInvalid };
}

/**
 * Matches uploaded media files from Twitter's `data/tweets_media/` folder
 * (named `<tweetId>-<mediaFilename>`) to a parsed tweet.
 */
export function matchArchiveMediaFiles(
  tweet: ParsedTweet,
  mediaFiles: readonly File[],
): File[] {
  if (mediaFiles.length === 0) return [];
  const prefix = `${tweet.id}-`;
  const matched: File[] = [];
  for (const file of mediaFiles) {
    const baseName = file.name.split(/[\\/]/).pop() ?? file.name;
    if (baseName.startsWith(prefix)) {
      matched.push(file);
    } else if (
      tweet.mediaHints.some((hint) => baseName.endsWith(hint))
    ) {
      matched.push(file);
    }
  }
  return matched.slice(0, 4);
}
