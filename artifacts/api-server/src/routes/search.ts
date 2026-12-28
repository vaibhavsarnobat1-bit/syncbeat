import { Router, type IRouter } from "express";
import YouTubeImport from "youtube-sr";
// @ts-ignore — ytsr is a CJS module without bundled types
import ytsr from "ytsr";

// The bundle wraps this CJS package, so `YouTubeImport.search` is unreachable and the
// real object sits on `.default` — that bug alone made every search return nothing.
const YouTube: any = (YouTubeImport as any)?.default ?? YouTubeImport;

const router: IRouter = Router();

// ── Artist name expansion & common spelling correction ──────────────────────
const ARTIST_MAPPING: Record<string, string> = {
  "arijit": "Arijit Singh",
  "arijeet": "Arijit Singh",
  "arjit": "Arijit Singh",
  "jubin": "Jubin Nautiyal",
  "neha": "Neha Kakkar",
  "darshan": "Darshan Raval",
  "atif": "Atif Aslam",
  "shreya": "Shreya Ghoshal",
  "sonu": "Sonu Nigam",
  "rahat": "Rahat Fateh Ali Khan",
  "honey": "Yo Yo Honey Singh",
  "honey singh": "Yo Yo Honey Singh",
  "yoyo": "Yo Yo Honey Singh",
  "yo yo": "Yo Yo Honey Singh",
  "hony": "Yo Yo Honey Singh",
  "honysingh": "Yo Yo Honey Singh",
  "yoyohoneysingh": "Yo Yo Honey Singh",
  "badshah": "Badshah",
  "badsha": "Badshah",
  "diljit": "Diljit Dosanjh",
  "daljit": "Diljit Dosanjh",
  "ap dhillon": "AP Dhillon",
  "karan aujla": "Karan Aujla",
  "sidhu": "Sidhu Moose Wala",
  "lata": "Lata Mangeshkar",
  "asha": "Asha Bhosle",
  "kishore": "Kishore Kumar",
  "rafi": "Mohammed Rafi",
  "udit": "Udit Narayan",
  "kumar sanu": "Kumar Sanu",
  "ed sheeran": "Ed Sheeran",
  "taylor": "Taylor Swift",
  "justin": "Justin Bieber",
  "bruno": "Bruno Mars",
  "eminem": "Eminem",
  "drake": "Drake",
  "coldplay": "Coldplay",
  "billie": "Billie Eilish",
  "dua lipa": "Dua Lipa",
  "arjun": "Arjun Kanungo",
  "raftaar": "Raftaar",
  "divine": "DIVINE",
  "nucleya": "Nucleya",
  "prateek": "Prateek Kuhad",
  "sunidhi": "Sunidhi Chauhan",
  "sundhi": "Sunidhi Chauhan",
  "chouhan": "Sunidhi Chauhan",
  "shankar": "Shankar Mahadevan",
  "mohit": "Mohit Chauhan",
  "lucky ali": "Lucky Ali",
  "shaan": "Shaan",
  "anuv": "Anuv Jain",
  "mc stan": "MC Stan",
  "talwinder": "Talwiinder",
  "talwiinder": "Talwiinder",
  // Popular actors → their hit songs
  "srk": "Shah Rukh Khan",
  "shahrukh": "Shah Rukh Khan",
  "shah rukh": "Shah Rukh Khan",
  "salman": "Salman Khan",
  "hrithik": "Hrithik Roshan",
  "ranbir": "Ranbir Kapoor",
  "ranveer": "Ranveer Singh",
  "akshay": "Akshay Kumar",
  "tiger": "Tiger Shroff",
  "emraan": "Emraan Hashmi",
  "imran hashmi": "Emraan Hashmi",
  "allu arjun": "Allu Arjun",
  "prabhas": "Prabhas",
  "vijay": "Thalapathy Vijay",
  "alia": "Alia Bhatt",
  "deepika": "Deepika Padukone",
  "katrina": "Katrina Kaif",
  "shraddha": "Shraddha Kapoor",
};

// Simple Levenshtein distance for spelling-mistake correction (e.g. "arjeit" → "arijit", "honny" → "honey")
function editDistance(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}

function findFuzzyArtist(lower: string): { key: string; fullName: string } | null {
  const compact = lower.replace(/\s+/g, "");
  // 1. Exact key match first
  for (const [key, fullName] of Object.entries(ARTIST_MAPPING)) {
    if (lower === key || compact === key.replace(/\s+/g, "")) {
      return { key, fullName };
    }
  }
  // 2. Fuzzy single-word / full-query match for typos (distance <= 2)
  const words = lower.split(/\s+/);
  for (const [key, fullName] of Object.entries(ARTIST_MAPPING)) {
    const keyCompact = key.replace(/\s+/g, "");
    const maxDist = keyCompact.length >= 6 ? 2 : 1;
    if (keyCompact.length >= 4 && editDistance(compact, keyCompact) <= maxDist) {
      return { key, fullName };
    }
    if (words.length <= 2) {
      for (const w of words) {
        if (w.length >= 4 && editDistance(w, keyCompact) <= maxDist) {
          return { key, fullName };
        }
      }
    }
  }
  return null;
}

// Detect Devanagari (Hindi) script
function isHindi(q: string): boolean {
  return /[\u0900-\u097F]/.test(q);
}

// Build a smart search query (embed-safe: avoid forcing "official video" which triggers label 150 embed bans)
function buildQuery(q: string): string {
  const lower = q.toLowerCase().trim();

  // Language queries → playlists
  if (/^(hindi|hindi songs?|all hindi songs?)$/.test(lower)) return "best hindi hit songs 2024 2025 songs";
  if (/^(marathi|marathi songs?|all marathi songs?)$/.test(lower)) return "best marathi hit songs 2024 songs";
  if (/^(english|english songs?|pop songs?)$/.test(lower)) return "latest english pop hits 2024 2025 songs";
  if (/^(punjabi|punjabi songs?|all punjabi songs?)$/.test(lower)) return "latest punjabi hit songs 2024 2025 songs";
  if (/^(bhojpuri|bhojpuri songs?)$/.test(lower)) return "superhit bhojpuri songs 2024 songs";

  // Artist/actor mapping: ONLY replace the whole query when the user typed the artist/actor alone.
  // If they also typed a song title (e.g. "Kesariya Arijit Singh" or "Brown Rang Honey Singh"),
  // KEEP the song title intact so search returns the exact song instead of generic hits!
  const fuzzy = findFuzzyArtist(lower);
  if (fuzzy) {
    const wordCount = lower.split(/\s+/).length;
    const keyWords = fuzzy.key.split(/\s+/).length;
    if (wordCount <= keyWords) {
      return `${fuzzy.fullName} hit songs`;
    }
    return q.replace(new RegExp(fuzzy.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), fuzzy.fullName) + " song";
  }

  // Hindi Devanagari query
  if (isHindi(q)) return `${q} latest songs`;

  // Short query (1-3 words) without song keywords → treat as music search
  const keywords = ["song","lyrics","feat","ft.","remix","official","video","audio","full","cover","#"];
  const isSpecific = keywords.some(k => lower.includes(k));
  const wordCount = q.trim().split(/\s+/).length;
  if (!isSpecific && wordCount <= 3) return `${q} songs`;

  return q;
}

// ── Parse a ytsr item into our standard shape ──────────────────────────────
function parseItem(item: any) {
  if (!item || item.type !== "video") return null;
  const videoId = item.id || "";
  if (!videoId || !item.title) return null;
  return {
    videoId,
    title: item.title as string,
    thumbnail:
      (item.thumbnails && item.thumbnails[0]?.url) ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: parseDuration(item.duration),
    channel: item.author?.name ?? "",
  };
}

function parseDuration(dur: string | null | undefined): number {
  if (!dur) return 0;
  const parts = dur.split(":").map(Number);
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

const BAD_WORDS = ["jukebox", "nonstop", "audiobox", "1 hour", "2 hours", "3 hours", "full album", "all songs collection"];

// ── Direct YouTube search-page reader (no library, no API key) ─────────────
// Both youtube-sr and ytsr get blocked on some hosts, which silently emptied
// every search in production. YouTube's plain results page still answers.
const YT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Why the last search came back empty — surfaced with `?debug=1`. */
export const lastSearchDebug: Record<string, unknown> = {};

function extractBalancedJson(source: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

function collectVideoRenderers(node: any, out: any[], limit: number): void {
  if (!node || out.length >= limit) return;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out, limit);
    return;
  }
  if (typeof node !== "object") return;
  if (node.videoRenderer && node.videoRenderer.videoId) {
    out.push(node.videoRenderer);
    return;
  }
  for (const key of Object.keys(node)) collectVideoRenderers(node[key], out, limit);
}

function clockToMs(text?: string): number {
  if (!text) return 0;
  const parts = text.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

// Official YouTube Data API v3 — used only when YOUTUBE_API_KEY is configured.
// It is the one source that keeps working when youtube.com blocks the server host.
async function searchYouTubeApi(query: string, limit: number) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return [];
  try {
    const url = new URL("https://www.googleapis.com/youtube/v3/search");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("type", "video");
    url.searchParams.set("maxResults", String(Math.min(Math.max(limit, 1), 25)));
    url.searchParams.set("q", query);
    url.searchParams.set("key", key);
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    lastSearchDebug.apiStatus = res.status;
    if (!res.ok) return [];
    const data: any = await res.json();
    return (data.items || [])
      .map((i: any) => ({
        videoId: String(i?.id?.videoId || ""),
        title: String(i?.snippet?.title || ""),
        thumbnail: String(i?.snippet?.thumbnails?.high?.url || i?.snippet?.thumbnails?.default?.url || ""),
        duration: 0,
        channel: String(i?.snippet?.channelTitle || ""),
      }))
      .filter((v: any) => v.videoId && v.title);
  } catch (err) {
    lastSearchDebug.apiError = err instanceof Error ? err.message : String(err);
    return [];
  }
}

// Innertube POST endpoint: no consent/redirect hop, so it works on hosts where the
// results page bounces (server hosts get stuck in YouTube's consent redirect loop).
async function searchInnertube(query: string, limit: number) {
  const res = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": YT_UA,
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: "SOCS=CAI; CONSENT=YES+cb",
      "X-Youtube-Client-Name": "1",
      "X-Youtube-Client-Version": "2.20240101.00.00",
    },
    body: JSON.stringify({
      context: {
        client: { clientName: "WEB", clientVersion: "2.20240101.00.00", hl: "en", gl: "US" },
      },
      query,
    }),
    signal: AbortSignal.timeout(9000),
  });
  lastSearchDebug.innertubeStatus = res.status;
  if (!res.ok) return [];
  const data: any = await res.json();
  const renderers: any[] = [];
  collectVideoRenderers(data, renderers, limit * 2);
  return renderers
    .map((v) => {
      const thumbs = v.thumbnail?.thumbnails || [];
      return {
        videoId: String(v.videoId || ""),
        title: v.title?.runs?.[0]?.text || v.title?.simpleText || "",
        thumbnail: thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        duration: clockToMs(v.lengthText?.simpleText),
        channel: v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "",
      };
    })
    .filter((v) => v.videoId && v.title);
}

async function searchYouTubeHtml(query: string, limit: number) {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%3D%3D&hl=en&gl=US`;
  const res = await fetch(url, {
    headers: {
      "User-Agent": YT_UA,
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: "SOCS=CAI; CONSENT=YES+cb",
    },
    signal: AbortSignal.timeout(8000),
  });
  lastSearchDebug.htmlStatus = res.status;
  if (!res.ok) return [];
  const html = await res.text();
  lastSearchDebug.htmlBytes = html.length;
  const marker = html.indexOf("ytInitialData");
  lastSearchDebug.hasInitialData = marker >= 0;
  if (marker < 0) return [];
  const braceStart = html.indexOf("{", marker);
  if (braceStart < 0) return [];
  const raw = extractBalancedJson(html, braceStart);
  if (!raw) return [];

  const data = JSON.parse(raw);
  const renderers: any[] = [];
  collectVideoRenderers(data, renderers, limit * 2);
  lastSearchDebug.parsedVideos = renderers.length;

  return renderers
    .map((v) => {
      const thumbs = v.thumbnail?.thumbnails || [];
      return {
        videoId: String(v.videoId || ""),
        title: v.title?.runs?.[0]?.text || v.title?.simpleText || "",
        thumbnail:
          thumbs[thumbs.length - 1]?.url || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
        duration: clockToMs(v.lengthText?.simpleText),
        channel:
          v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "",
      };
    })
    .filter((v) => v.videoId && v.title);
}

async function searchYT(query: string, limit = 15) {
  // 0. Innertube POST — no consent redirects, works from server hosts.
  try {
    const tube = await searchInnertube(query, limit * 2);
    const parsed = tube
      .filter((v) => {
        if (v.duration > 480000) return false;
        return !BAD_WORDS.some((w) => v.title.toLowerCase().includes(w));
      })
      .slice(0, limit);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch (err) {
    lastSearchDebug.innertubeError = err instanceof Error ? err.message : String(err);
  }

  // 0. Fast path: YouTube's own results page. The innertube libraries below get
  // blocked on some hosts, which is what emptied every search in production.
  try {
    const scraped = await searchYouTubeHtml(query, limit * 2);
    const parsed = scraped
      .filter((v) => {
        if (v.duration > 480000) return false;
        return !BAD_WORDS.some((w) => v.title.toLowerCase().includes(w));
      })
      .slice(0, limit);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch (err) {
    lastSearchDebug.pageError = err instanceof Error ? err.message : String(err);
    console.warn("[Search] direct page search failed:", err);
  }

  // 0b. Official API when a key is configured (most reliable hosted option).
  try {
    const api = await searchYouTubeApi(query, limit * 2);
    const parsed = api
      .filter((v: any) => !BAD_WORDS.some((w) => v.title.toLowerCase().includes(w)))
      .slice(0, limit);
    if (parsed.length > 0) {
      return parsed;
    }
  } catch (err) {
    lastSearchDebug.apiError = err instanceof Error ? err.message : String(err);
  }

  // 1. Primary engine: youtube-sr (fastest, uses YouTube innertube API, handles typos)
  try {
    const srResults = await YouTube.search(query, {
      limit: limit * 2,
      type: "video",
      safeSearch: false,
    });

    if (srResults && srResults.length > 0) {
      const parsed = srResults
        .filter((v: any) => {
          if (!v || !v.id || !v.title) return false;
          // Filter out videos longer than 8 minutes (compilations/jukeboxes)
          if (v.duration && (v.duration <= 0 || v.duration > 480000)) return false;
          const lower = v.title.toLowerCase();
          if (BAD_WORDS.some((w) => lower.includes(w))) return false;
          return true;
        })
        .slice(0, limit)
        .map((v: any) => ({
          videoId: v.id!,
          title: v.title!,
          thumbnail: v.thumbnail?.url || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
          duration: v.duration || 0,
          channel: v.channel?.name || "",
        }));

      if (parsed.length > 0) {
        return parsed;
      }
    }
  } catch (err) {
    lastSearchDebug.srError = err instanceof Error ? err.message : String(err);
    console.warn("[Search] youtube-sr failed, attempting ytsr fallback:", err);
  }

  // 2. Fallback engine: direct ytsr without getFilters (resilient against DOM changes)
  try {
    const results = await ytsr(query, { limit: limit * 2, gl: "IN", hl: "en" });
    const parsed = (results.items as any[])
      .map(parseItem)
      .filter((item) => {
        if (!item || item.duration <= 0 || item.duration > 480000) return false;
        const lowerTitle = item.title.toLowerCase();
        if (BAD_WORDS.some((w) => lowerTitle.includes(w))) return false;
        return true;
      })
      .slice(0, limit) as {
        videoId: string; title: string; thumbnail: string; duration: number; channel: string;
      }[];

    if (parsed.length > 0) {
      return parsed;
    }
  } catch (err) {
    lastSearchDebug.ytsrError = err instanceof Error ? err.message : String(err);
    console.warn("[Search] ytsr fallback failed:", err);
  }

  return [];
}

// ── GET /api/search?q= ─────────────────────────────────────────────────────
router.get("/", async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) { res.status(400).json({ error: "Query required" }); return; }

  try {
    // Smart fuzzy query → raw text → "<q> song" → "<q> official audio":
    // ensures songs, singers, actors, and spelling mistakes always return results.
    const smart = buildQuery(q);
    const candidates = Array.from(new Set([smart, q, `${q} song`, `${q} hindi song`]));
    let videos: { videoId: string; title: string; thumbnail: string; duration: number; channel: string }[] = [];
    for (const candidate of candidates) {
      videos = await searchYT(candidate, 15);
      if (videos.length > 0) break;
    }
    res.json({
      results: videos,
      correctedQuery: smart !== q && smart !== `${q} songs` ? smart : undefined,
      ...(req.query.debug === "1" ? { debug: lastSearchDebug } : {}),
    });
  } catch (err) {
    console.error("YouTube search error:", err);
    res.json({ results: [] });
  }
});

// ── GET /api/search/trending ───────────────────────────────────────────────
router.get("/trending", async (_req, res) => {
  try {
    const videos = await searchYT("trending bollywood single hit songs 2025", 12);
    res.json({ results: videos });
  } catch {
    res.json({ results: [] });
  }
});

// ── GET /api/search/insta-trending ────────────────────────────────────────
// Returns 4 batches of 4 songs — each batch from a different themed query
// so songs are always fresh/available and embed-safe (no restricted VEVO videos)
router.get("/insta-trending", async (_req, res) => {
  // Randomize a little bit so refreshing fetches different themes
  // Using specific famous artists ensures we get single songs with safe embedding
  const ALL_QUERIES = [
    { query: "Ed Sheeran popular pop hit songs", badge: "🌍 Global" },
    { query: "Arijit Singh latest romantic hit songs lyrics", badge: "🔥 #1 Reels" },
    { query: "Justin Bieber pop hit songs", badge: "✨ Pop" },
    { query: "Diljit Dosanjh latest hit songs lyrics", badge: "🎵 Hot" },
    { query: "The Weeknd pop hit songs", badge: "🎧 Chill" },
    { query: "Darshan Raval emotional hit songs audio", badge: "🥺 Feels" },
    { query: "Dua Lipa dance pop hit songs", badge: "💃 Trend" },
    { query: "Karan Aujla trending punjabi hit songs", badge: "📈 Viral" },
    { query: "Alan Walker famous electronic songs", badge: "🔥 Trend" },
    { query: "Selena Gomez pop hit songs", badge: "❤️ Pop" },
    { query: "Shreya Ghoshal beautiful melody songs", badge: "❤️ Love" },
    { query: "Charlie Puth famous hit songs", badge: "✨ Hits" },
  ];
  // Shuffle and pick 6 themes (was 4). One failing theme no longer leaves the tab
  // with a single 4-song batch: the batch is deduped globally and padded client-side.
  const BATCH_QUERIES = [...ALL_QUERIES].sort(() => 0.5 - Math.random()).slice(0, 6);

  try {
    const seen = new Set<string>();
    const batchResults = await Promise.all(
      BATCH_QUERIES.map(async ({ query, badge }) => {
        try {
          const songs = await searchYT(query, 8);
          const picks: Array<{ videoId: string; title: string; thumbnail: string; duration: number; channel: string; badge: string }> = [];
          for (const s of songs) {
            if (!s.videoId || seen.has(s.videoId)) continue;
            seen.add(s.videoId);
            picks.push({ ...s, badge });
            if (picks.length >= 4) break;
          }
          return picks;
        } catch {
          return [];
        }
      })
    );
    // Filter out empty batches
    const batches = batchResults.filter(b => b.length > 0);
    res.json({ batches });
  } catch {
    res.json({ batches: [] });
  }
});

// ── GET /api/search/fallback?title=&exclude= ─────────────────────────────
// Automatic Recovery: When YouTube triggers Error 150/101 (Embedding Restricted by Owner),
// this automatically searches for a clean, playable audio or lyrical version!
router.get("/fallback", async (req, res) => {
  const rawTitle = String(req.query.title || "").trim();
  const excludeId = String(req.query.exclude || "").trim();
  if (!rawTitle) {
    res.json({ results: [] });
    return;
  }

  try {
    // Clean up title: remove "(Official Video)", "[4K]", channel tags etc.
    const cleanTitle = rawTitle
      .replace(/\|.*$/g, "")
      .replace(/\[.*?\]/g, "")
      .replace(/\(.*?(official|video|4k|hd|music video|lyric).*?\)/gi, "")
      .replace(/official\s+video/gi, "")
      .replace(/music\s+video/gi, "")
      .trim();

    // Query for lyrical/audio versions which virtually NEVER have embed restrictions
    const query = `${cleanTitle} audio lyrics`;
    const videos = await searchYT(query, 8);
    // Exclude the restricted videoId
    const filtered = videos.filter((v: any) => v.videoId !== excludeId);
    res.json({ results: filtered });
  } catch (err) {
    console.error("Fallback search error:", err);
    res.json({ results: [] });
  }
});

// ── GET /api/search/related?title= ────────────────────────────────────────
router.get("/related", async (req, res) => {
  const title = String(req.query.title || "").trim();
  if (!title) { res.json({ results: [] }); return; }
  try {
    const keywords = title.replace(/\(.*?\)/g, "").split(/[\s|–-]+/).slice(0, 3).join(" ");
    const videos = await searchYT(`${keywords} songs`, 10);
    res.json({ results: videos });
  } catch (err) {
    console.error("Related search error:", err);
    res.json({ results: [] });
  }
});

export default router;
