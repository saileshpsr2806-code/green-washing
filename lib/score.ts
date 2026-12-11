export type Claim = {
  id: string;
  text: string;
  quote: string;
  page: number;
  topic: string;
  kind: "target" | "commitment" | "achievement";
};

export type Metric = {
  id: string;
  label: string;
  value: string;
  unit: string;
  year: string;
  quote: string;
  page: number;
};

// Keep this exact order across the API, dashboard and human-review control.
export type Verdict = "supported" | "partial" | "unsupported" | "contradicted";
export const VERDICT_ORDER: Verdict[] = [
  "supported",
  "partial",
  "unsupported",
  "contradicted"
];

export type Judged = {
  claimId: string;
  verdict: Verdict;
  metricIds: string[];
  reason: string;
};

export type WebSource = {
  url: string;
  title: string;
  publisher: string;
  publishedDate?: string;
  evidenceSentence?: string;
  sourceType?: "company" | "regulator_government" | "independent" | "other";
};

export type WebCheck = {
  claimId: string;
  verdict: Verdict;
  reason: string;
  evidence: string;
  sources: WebSource[];
  searchQueries?: string[];
  /** Search engines that supplied the sources, e.g. "Serper (Google)". */
  searchProviders?: string[];
  searchFailed?: boolean;
};

export type HumanReview = {
  verdict: Verdict;
  note: string;
  reviewed: boolean;
};

export function specificity(c: Pick<Claim, "text" | "quote" | "kind">) {
  const t = `${c.text} ${c.quote}`;
  return {
    number: /\d/.test(t),
    year: /\b(19|20)\d{2}\b/.test(t),
    baseline: /baseline|base year|compared (to|with)|versus|\bvs\b|\bfrom (fy|fiscal|19|20)\w*/i.test(t)
  };
}

// Existing score scale retained: supported 100, partial 60, unsupported 25, contradicted 0.
const BASE: Record<Verdict, number> = {
  supported: 100,
  partial: 60,
  unsupported: 25,
  contradicted: 0
};

export function claimScore(c: Claim, verdict: Verdict): number {
  const s = specificity(c);
  const missing = c.kind === "target"
    ? [s.number, s.year, s.baseline].filter((x) => !x).length
    : [s.number].filter((x) => !x).length;
  return Math.max(0, BASE[verdict] - missing * 6);
}

/**
 * Reconciles the internal metric check and external web check into a suggested
 * decision. A human reviewer can override this result in the dashboard.
 * Missing external evidence alone is never treated as a contradiction.
 */
export function combinedVerdict(
  internal?: Verdict,
  external?: Verdict
): Verdict {
  if (!internal) return external ?? "unsupported";
  if (!external) return internal;
  if (internal === "contradicted" || external === "contradicted") return "contradicted";
  if (internal === "supported" && external === "supported") return "supported";
  if (internal === "unsupported" && external === "unsupported") return "unsupported";
  return "partial";
}

export function overall(scores: number[]) {
  if (!scores.length) return null;
  const score = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const band = score >= 75 ? "Credible" : score >= 50 ? "Mixed" : "High greenwashing risk";
  return { score, band };
}
