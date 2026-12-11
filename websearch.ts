/**
 * Web research for claim verification.
 *
 * Search providers are tried in this order, skipping any without a key:
 * 1. Serper (Google results, SERPER_API_KEY) is the main search engine.
 * 2. Tavily (free tier, TAVILY_API_KEY) is the first fallback.
 * 3. DuckDuckGo (no key) is the last fallback. Its HTML endpoint is used, with
 *    the "lite" endpoint as a second try.
 * SEARCH_PROVIDER can move one provider to the front of the list.
 *
 * The top result pages (HTML or PDF) are downloaded and the sentences most
 *    relevant to the claim are pulled out verbatim, so the judge model sees real
 *    source text rather than a model-written summary.
 *
 * Every URL shown to the user comes from an actual search result, so no URL can
 * be invented by a model.
 */
import type { Claim, WebSource } from "@/lib/score";

export type SearchHit = { url: string; title: string; snippet: string; publishedDate?: string };
export type SearchProvider = "serper" | "tavily" | "duckduckgo";
export const PROVIDER_LABEL: Record<SearchProvider, string> = {
  serper: "Serper (Google)",
  tavily: "Tavily",
  duckduckgo: "DuckDuckGo"
};

export type Research = {
  summary: string;
  sources: WebSource[];
  queries: string[];
  providers: SearchProvider[];
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const env = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

class RateLimitError extends Error {}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", deg: "°", sup2: "²", sub2: "₂"
};

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(Number(dec)))
    .replace(/&([a-z0-9]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

function safeChar(code: number) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return " ";
  }
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Turns an HTML page into readable text, dropping scripts, styles and page chrome. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|td|th|br)\s*>|<br\s*\/?>/gi, "\n");
  return decodeEntities(body.replace(/<[^>]+>/g, " "))
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

const STOP = new Set(
  ("the a an and or of to in on for by with at from as is are was were be been this that these those our we its it " +
   "has have had will shall would can could into over per than more most all any each such their which who also " +
   "company limited ltd report reported year years fy financial towards toward across through within")
    .split(" ")
);

function keywords(text: string): string[] {
  return [...new Set(
    text.toLowerCase().replace(/[^a-z0-9.%\s-]/g, " ").split(/\s+/)
      .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
      .filter((w) => w.length >= 3 && !STOP.has(w))
  )];
}

function numbersIn(text: string): string[] {
  return [...new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, "")))]
    .filter((n) => n.length >= 2 || Number(n) > 0);
}

/** Picks the sentences in a page that best match the claim. Returns verbatim text. */
export function bestSentences(pageText: string, claim: Claim, company: string, max = 2): string[] {
  const claimWords = keywords(`${claim.text} ${claim.topic}`);
  const claimNumbers = numbersIn(`${claim.text} ${claim.quote}`);
  const companyWords = keywords(company).slice(0, 3);
  if (!claimWords.length) return [];

  const sentences = pageText
    .split(/(?<=[.!?])\s+(?=[A-Z0-9“"(])|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 40 && s.length <= 600);

  const scored = sentences.map((sentence) => {
    const lower = sentence.toLowerCase();
    let score = 0;
    for (const word of claimWords) if (lower.includes(word)) score += 1;
    const sentenceNumbers = new Set(numbersIn(sentence));
    for (const n of claimNumbers) if (sentenceNumbers.has(n)) score += /^(19|20)\d{2}$/.test(n) ? 1.5 : 3;
    for (const word of companyWords) if (lower.includes(word)) score += 0.5;
    if (/\d/.test(sentence)) score += 0.5;
    return { sentence, score };
  });

  const threshold = Math.max(2.5, Math.min(5, claimWords.length * 0.35));
  return scored
    .filter((s) => s.score >= threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((s) => s.sentence);
}

/* ------------------------------------------------------------------ */
/* DuckDuckGo                                                          */
/* ------------------------------------------------------------------ */

let lastDdgCall = 0;
let ddgBlockedUntil = 0;
let ddgQueue: Promise<void> = Promise.resolve();

/** DuckDuckGo blocks bursts, so all DDG calls in this server instance are spaced out. */
function ddgSlot(): Promise<void> {
  const gap = env("DDG_MIN_INTERVAL_MS", 1500);
  const next = ddgQueue.then(async () => {
    const delay = lastDdgCall + gap + Math.random() * 500 - Date.now();
    if (delay > 0) await wait(delay);
    lastDdgCall = Date.now();
  });
  ddgQueue = next.catch(() => undefined);
  return next;
}

function isBlockPage(status: number, html: string) {
  const lower = html.slice(0, 20000).toLowerCase();
  return (
    status === 202 || status === 403 || status === 429 ||
    lower.includes("anomaly-modal") ||
    lower.includes("/anomaly.js") ||
    lower.includes("unfortunately, bots use duckduckgo") ||
    lower.includes('id="challenge-form"')
  );
}

function resolveDdgUrl(href: string): string | null {
  const raw = decodeEntities(href.trim());
  try {
    const url = new URL(raw.startsWith("//") ? `https:${raw}` : raw, "https://duckduckgo.com");
    if (url.hostname.endsWith("duckduckgo.com")) {
      const target = url.searchParams.get("uddg");
      if (!target) return null; // ads (y.js) and internal links
      return /^https?:\/\//i.test(target) ? target : null;
    }
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function parseDdgHtml(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const block of blocks) {
    if (/result--ad\b|badge--ad/i.test(block.slice(0, 600))) continue;
    const link = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
      || /<a[^>]+href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const url = resolveDdgUrl(link[1]);
    if (!url) continue;
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block);
    hits.push({ url, title: stripTags(link[2]), snippet: snippet ? stripTags(snippet[1]) : "" });
  }
  return hits;
}

export function parseDdgLite(html: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const linkRe = /<a[^>]*class=['"]result-link['"][^>]*>[\s\S]*?<\/a>/gi;
  const snippetRe = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;
  const links = [...html.matchAll(linkRe)].map((m) => m[0]);
  const snippets = [...html.matchAll(snippetRe)].map((m) => stripTags(m[1]));
  links.forEach((anchor, i) => {
    const href = /href=['"]([^'"]+)['"]/i.exec(anchor)?.[1];
    const url = href ? resolveDdgUrl(href) : null;
    if (!url) return;
    hits.push({ url, title: stripTags(anchor), snippet: snippets[i] ?? "" });
  });
  return hits;
}

async function ddgRequest(endpoint: string, query: string) {
  await ddgSlot();
  const region = process.env.DDG_REGION || "in-en";
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Accept": "text/html,application/xhtml+xml",
      "Accept-Language": "en-IN,en;q=0.9",
      "Content-Type": "application/x-www-form-urlencoded",
      "Referer": endpoint
    },
    body: new URLSearchParams({ q: query, kl: region, b: "" }).toString(),
    signal: AbortSignal.timeout(12000)
  });
  const html = await res.text();
  if (isBlockPage(res.status, html)) throw new RateLimitError(`DuckDuckGo rate-limited the request (HTTP ${res.status}).`);
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  return html;
}

export async function duckDuckGoSearch(query: string, max = 8): Promise<SearchHit[]> {
  if (Date.now() < ddgBlockedUntil) throw new RateLimitError("DuckDuckGo is cooling down after a rate limit.");
  try {
    const hits = parseDdgHtml(await ddgRequest("https://html.duckduckgo.com/html/", query));
    if (hits.length) return hits.slice(0, max);
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
  }
  // Second attempt on the lighter endpoint after a short pause.
  await wait(2500);
  try {
    return parseDdgLite(await ddgRequest("https://lite.duckduckgo.com/lite/", query)).slice(0, max);
  } catch (error) {
    if (error instanceof RateLimitError) ddgBlockedUntil = Date.now() + 30000;
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* Serper (Google results, main provider)                              */
/* ------------------------------------------------------------------ */

let serperDisabledReason = "";
let serperDisabledUntil = 0;

export async function serperSearch(query: string, max = 10): Promise<SearchHit[]> {
  const key = process.env.SERPER_API_KEY;
  if (!key) throw new Error("SERPER_API_KEY is not set");
  if (serperDisabledReason && Date.now() < serperDisabledUntil) throw new Error(serperDisabledReason);
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-KEY": key },
      body: JSON.stringify({
        q: query,
        gl: process.env.SERPER_COUNTRY || "in",
        hl: "en",
        num: max
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (res.status === 429 && attempt === 0) { await wait(2000); continue; }
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200);
      // A bad key or exhausted credits will not fix itself mid-run, so pause Serper for 10 minutes.
      if (res.status === 401 || res.status === 403 || /credit/i.test(detail)) {
        serperDisabledUntil = Date.now() + 10 * 60 * 1000;
        serperDisabledReason = `Serper unavailable (HTTP ${res.status}: ${detail}). Check SERPER_API_KEY and remaining credits.`;
        throw new Error(serperDisabledReason);
      }
      throw new Error(`Serper ${res.status}: ${detail}`);
    }
    const data = await res.json() as {
      organic?: Array<{ link?: string; title?: string; snippet?: string; date?: string }>;
    };
    return (data.organic ?? [])
      .filter((r) => r.link && /^https?:\/\//i.test(r.link))
      .map((r) => ({ url: r.link!, title: r.title || r.link!, snippet: r.snippet || "", publishedDate: r.date }));
  }
  throw new Error("Serper rate limit");
}

/* ------------------------------------------------------------------ */
/* Tavily (free-tier fallback)                                         */
/* ------------------------------------------------------------------ */

export async function tavilySearch(query: string, max = 8): Promise<SearchHit[]> {
  const key = process.env.TAVILY_API_KEY;
  if (!key) throw new Error("TAVILY_API_KEY is not set");
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, search_depth: "basic", max_results: max }),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json() as { results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }> };
  return (data.results ?? [])
    .filter((r) => r.url && /^https?:\/\//i.test(r.url))
    .map((r) => ({ url: r.url!, title: r.title || r.url!, snippet: r.content || "", publishedDate: r.published_date }));
}

const DEFAULT_ORDER: SearchProvider[] = ["serper", "tavily", "duckduckgo"];
const KEY_FOR: Partial<Record<SearchProvider, string>> = { serper: "SERPER_API_KEY", tavily: "TAVILY_API_KEY" };

/** Providers that will be tried, in order. Providers whose key is missing are left out. */
export function providerOrder(): SearchProvider[] {
  const preferred = (process.env.SEARCH_PROVIDER || "").toLowerCase() as SearchProvider;
  const order = DEFAULT_ORDER.includes(preferred)
    ? [preferred, ...DEFAULT_ORDER.filter((p) => p !== preferred)]
    : DEFAULT_ORDER;
  return order.filter((p) => !KEY_FOR[p] || process.env[KEY_FOR[p]!]);
}

/** Tries each provider in turn until one returns results. */
export async function search(query: string): Promise<{ hits: SearchHit[]; provider: SearchProvider }> {
  const order = providerOrder();
  const errors: string[] = [];
  for (const provider of order) {
    try {
      const hits = provider === "serper"
        ? await serperSearch(query)
        : provider === "tavily"
          ? await tavilySearch(query)
          : await duckDuckGoSearch(query);
      if (hits.length) return { hits, provider };
      errors.push(`${PROVIDER_LABEL[provider]}: no results`);
    } catch (error) {
      errors.push(`${PROVIDER_LABEL[provider]}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (errors.every((e) => e.endsWith("no results"))) return { hits: [], provider: order[0] };
  throw new Error(errors.join(" | "));
}

/* ------------------------------------------------------------------ */
/* Page fetching                                                       */
/* ------------------------------------------------------------------ */

function isPublicHost(url: URL) {
  const host = url.hostname.toLowerCase();
  return !(
    host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith("[") || /^\d+$/.test(host)
  );
}

/** Downloads a result page and returns its readable text, or "" if it cannot be read in time. */
export async function fetchPageText(rawUrl: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol) || !isPublicHost(url)) return "";

  const maxPdfBytes = env("WEB_MAX_PDF_MB", 8) * 1024 * 1024;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "Accept": "text/html,application/pdf;q=0.9,*/*;q=0.5", "Accept-Language": "en-IN,en;q=0.9" },
      redirect: "follow",
      signal: AbortSignal.timeout(env("WEB_PAGE_TIMEOUT_MS", 9000))
    });
    if (!res.ok) return "";
    const type = (res.headers.get("content-type") || "").toLowerCase();
    const length = Number(res.headers.get("content-length") || 0);

    if (type.includes("pdf") || /\.pdf($|\?)/i.test(url.pathname)) {
      if (length > maxPdfBytes) return "";
      const buffer = new Uint8Array(await res.arrayBuffer());
      if (buffer.byteLength > maxPdfBytes) return "";
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(buffer);
      const { text } = await extractText(pdf, { mergePages: true });
      return String(text).slice(0, 1_500_000);
    }
    if (!type.includes("html") && !type.includes("text")) return "";
    return htmlToText((await res.text()).slice(0, 2_000_000));
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Source classification                                               */
/* ------------------------------------------------------------------ */

const REGULATOR = /(\.gov(\.[a-z]{2})?$|\.gov\.in$|\.nic\.in$|sebi\.gov\.in|bseindia\.com|nseindia\.com|mca\.gov\.in|cpcb\.nic\.in|rbi\.org\.in|europa\.eu|sec\.gov)$/i;
const INDEPENDENT = /(reuters\.com|bloomberg\.com|economictimes\.indiatimes\.com|livemint\.com|business-standard\.com|thehindu(businessline)?\.com|financialexpress\.com|moneycontrol\.com|downtoearth\.org\.in|cseindia\.org|cdp\.net|sciencebasedtargets\.org|msci\.com|sustainalytics\.com|crisil\.com|icra\.in|careratings\.com|ft\.com|theguardian\.com|mongabay\.com|scroll\.in|thewire\.in|indianexpress\.com|hindustantimes\.com|timesofindia\.indiatimes\.com|ndtv\.com|wri\.org|carbonmarketwatch\.org|influencemap\.org|business-humanrights\.org|greenpeace\.org|climateactiontracker\.org)$/i;

export function publisherFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Web source";
  }
}

function classify(url: string, company: string): WebSource["sourceType"] {
  const host = publisherFromUrl(url).toLowerCase();
  if (REGULATOR.test(host)) return "regulator_government";
  const brand = keywords(company).filter((w) => !/^(india|indian|group|industries|international|global|private|public|corporation|enterprises)$/.test(w));
  if (brand.length && host.replace(/[^a-z0-9]/g, "").includes(brand[0].replace(/[^a-z0-9]/g, ""))) return "company";
  if (INDEPENDENT.test(host)) return "independent";
  return "other";
}

/* ------------------------------------------------------------------ */
/* Claim research                                                      */
/* ------------------------------------------------------------------ */

function shorten(text: string, maxWords: number) {
  const words = text.replace(/[^A-Za-z0-9.%\s-]/g, " ").split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((w) => /\d/.test(w) || (w.length >= 3 && !STOP.has(w.toLowerCase())));
  return [...new Set(words)].slice(0, maxWords).join(" ");
}

/** "Acme Steel Limited" -> "Acme Steel", so news articles that drop the suffix still match. */
function searchName(company: string) {
  return company
    .replace(/"/g, "")
    .replace(/\b(limited|ltd\.?|pvt\.?|private|inc\.?|plc|corporation|corp\.?|co\.)\s*$/gi, "")
    .replace(/\b(limited|ltd\.?|pvt\.?|private)\s*$/gi, "")
    .trim();
}

export function buildQueries(company: string, claim: Claim): string[] {
  const cleaned = company && company !== "Unknown company" ? searchName(company) : "";
  const name = cleaned ? `"${cleaned}"` : "";
  const year = /\b(?:19|20)\d{2}\b/.exec(`${claim.text} ${claim.quote}`)?.[0] || "";
  const topic = shorten(claim.topic, 4);
  const queries = [
    `${name} ${shorten(claim.text, 10)}`,
    `${name} ${topic} controversy OR violation OR penalty OR criticism`,
    `${name} ${topic} BRSR OR sustainability report ${year}`
  ].map((q) => q.replace(/\s+/g, " ").trim().slice(0, 120));
  const count = Math.min(3, Math.max(1, env("WEB_QUERIES_PER_CLAIM", 2)));
  return [...new Set(queries)].slice(0, count);
}

export async function researchClaim(company: string, claim: Claim): Promise<Research> {
  const queries = buildQueries(company, claim);
  const providers = new Set<SearchProvider>();
  const hitsByUrl = new Map<string, SearchHit & { rank: number }>();
  const errors: string[] = [];

  for (const query of queries) {
    try {
      const { hits, provider } = await search(query);
      providers.add(provider);
      hits.forEach((hit, i) => {
        const key = hit.url.replace(/#.*$/, "").replace(/\/$/, "");
        const existing = hitsByUrl.get(key);
        if (!existing || existing.rank > i) hitsByUrl.set(key, { ...hit, rank: existing ? Math.min(existing.rank, i) : i });
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  if (!hitsByUrl.size && errors.length) throw new Error(errors[0]);

  // Skip pages that rarely contain evidence and rank the rest by search position.
  const candidates = [...hitsByUrl.values()]
    .filter((hit) => !/(youtube\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|linkedin\.com\/(?!pulse))/i.test(hit.url))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 8);

  const pagesToRead = env("WEB_PAGES_PER_CLAIM", 4);
  const texts = await Promise.all(candidates.slice(0, pagesToRead).map((hit) => fetchPageText(hit.url)));

  const sources: WebSource[] = candidates.map((hit, i) => {
    const pageText = texts[i] || "";
    const excerpts = pageText ? bestSentences(pageText, claim, company) : [];
    const snippetOnly = !excerpts.length;
    return {
      url: hit.url,
      title: hit.title || publisherFromUrl(hit.url),
      publisher: publisherFromUrl(hit.url),
      publishedDate: hit.publishedDate,
      evidenceSentence: snippetOnly
        ? (hit.snippet ? `Search snippet: ${hit.snippet}` : undefined)
        : `Page excerpt: “${excerpts.join(" … ")}”`,
      sourceType: classify(hit.url, company)
    };
  }).filter((s) => s.evidenceSentence);

  const withExcerpts = sources.filter((s) => s.evidenceSentence?.startsWith("Page excerpt")).length;
  const summary = sources.length
    ? `${sources.length} search results collected via ${[...providers].map((p) => PROVIDER_LABEL[p]).join(" + ")}; ${withExcerpts} page(s) contained sentences matching the claim. Excerpts are verbatim page text; snippets are the search engine's own preview text.`
    : "The search returned no results relevant to this claim.";

  return { summary, sources: sources.slice(0, 7), queries, providers: [...providers] };
}
