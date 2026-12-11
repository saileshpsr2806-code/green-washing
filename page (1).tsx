"use client";

import { useMemo, useState } from "react";
import { findQuote, norm } from "@/lib/verify";
import { buildChunks } from "@/lib/chunk";
import {
  Claim,
  Judged,
  Metric,
  Verdict,
  WebCheck,
  claimScore,
  combinedVerdict,
  overall,
  specificity,
  VERDICT_ORDER
} from "@/lib/score";

type Extract = {
  company: string;
  claims: Claim[];
  metrics: Metric[];
  dropped: { claims: number; metrics: number };
  pages: number;
  truncated: boolean;
  chunks: number;
  failedChunks: number;
  via: Record<string, number>;
};
type Part = { company?: string; claims?: Claim[]; metrics?: Metric[]; via: string };

async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Server error ${response.status}: ${text.slice(0, 180)}. Check the API route and Vercel function logs.`);
  }
  if (!response.ok) throw new Error(json.error || `Request failed (${response.status})`);
  return json;
}

const fmt = (values: Record<string, number>) =>
  Object.entries(values).map(([key, count]) => `${key} ${count}`).join(", ");

const verdictLabel: Record<Verdict, string> = {
  supported: "Supported",
  partial: "Partial",
  unsupported: "Unsupported",
  contradicted: "Contradicted"
};

const sourceTypeLabel: Record<string, string> = {
  company: "Company disclosure",
  regulator_government: "Regulator / government",
  independent: "Independent source",
  other: "Other source"
};

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<"idle" | "read" | "extract" | "judge" | "done">("idle");
  const [error, setError] = useState("");
  const [data, setData] = useState<Extract | null>(null);
  const [judged, setJudged] = useState<Record<string, Judged>>({});
  const [over, setOver] = useState<Record<string, Verdict>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState("");
  const [judgeVia, setJudgeVia] = useState<Record<string, number>>({});
  const [webVia, setWebVia] = useState<Record<string, number>>({});
  const [webChecks, setWebChecks] = useState<Record<string, WebCheck>>({});

  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    setError("");
    setData(null);
    setJudged({});
    setOver({});
    setReviewNotes({});
    setJudgeVia({});
    setWebVia({});
    setWebChecks({});
    setProgress("");
    setStep("read");

    try {
      const { extractText, getDocumentProxy } = await import("unpdf");
      const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = text as string[];
      if (pages.reduce((total, page) => total + page.length, 0) < 500) {
        throw new Error("No readable text found. The PDF may be scanned images. Use a text-based PDF.");
      }

      const { chunks, truncated } = buildChunks(pages);
      setStep("extract");
      const parts: Part[] = [];
      let done = 0;
      let failed = 0;
      let firstError = "";
      let next = 0;

      await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, async () => {
        while (next < chunks.length) {
          const index = next++;
          try {
            parts[index] = await post("/api/extract", { text: chunks[index] });
          } catch (err) {
            failed++;
            firstError ||= err instanceof Error ? err.message : "Extraction failed";
          }
          done++;
          setProgress(`Part ${done} of ${chunks.length} read.`);
        }
      }));

      const successfulParts = parts.filter(Boolean);
      if (!successfulParts.length) throw new Error(firstError || "Extraction failed");

      // Extraction gate: every accepted claim and metric must quote text found in the PDF.
      const normalisedPages = pages.map(norm);
      const claims: Claim[] = [];
      const metrics: Metric[] = [];
      const via: Record<string, number> = {};
      const seenClaims = new Set<string>();
      const seenMetrics = new Set<string>();
      let droppedClaims = 0;
      let droppedMetrics = 0;
      let company = "";

      for (const part of successfulParts) {
        via[part.via] = (via[part.via] ?? 0) + 1;
        company ||= part.company ?? "";

        for (const claim of Array.isArray(part.claims) ? part.claims : []) {
          const page = findQuote(claim.quote, normalisedPages, Number(claim.page));
          if (!page) {
            droppedClaims++;
            continue;
          }
          const key = norm(claim.quote);
          if (seenClaims.has(key)) continue;
          seenClaims.add(key);
          claims.push({
            id: `c${claims.length + 1}`,
            text: String(claim.text ?? ""),
            quote: String(claim.quote),
            page,
            topic: String(claim.topic ?? "Other"),
            kind: (["target", "commitment", "achievement"].includes(claim.kind)
              ? claim.kind
              : "commitment") as Claim["kind"]
          });
        }

        for (const metric of Array.isArray(part.metrics) ? part.metrics : []) {
          const page = findQuote(metric.quote, normalisedPages, Number(metric.page));
          if (!page) {
            droppedMetrics++;
            continue;
          }
          const key = norm(metric.quote);
          if (seenMetrics.has(key)) continue;
          seenMetrics.add(key);
          metrics.push({
            id: `m${metrics.length + 1}`,
            label: String(metric.label ?? ""),
            value: String(metric.value ?? ""),
            unit: String(metric.unit ?? ""),
            year: String(metric.year ?? ""),
            quote: String(metric.quote),
            page
          });
        }
      }

      const extracted: Extract = {
        company: company || "Unknown company",
        claims: claims.slice(0, 45),
        metrics: metrics.slice(0, 80),
        dropped: { claims: droppedClaims, metrics: droppedMetrics },
        pages: pages.length,
        truncated,
        chunks: chunks.length,
        failedChunks: failed,
        via
      };
      setData(extracted);
      setStep("judge");

      const result = await post("/api/judge", {
        company: extracted.company,
        claims: extracted.claims,
        metrics: extracted.metrics
      });

      const internalMap: Record<string, Judged> = {};
      for (const item of result.verdicts as Judged[]) internalMap[item.claimId] = item;
      setJudged(internalMap);
      setJudgeVia(result.via ?? {});
      setWebVia(result.webVia && typeof result.webVia === "object" ? result.webVia : {});

      const externalMap: Record<string, WebCheck> = {};
      for (const check of (result.webChecks ?? []) as WebCheck[]) externalMap[check.claimId] = check;
      setWebChecks(externalMap);
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setStep("idle");
    }
  }

  const metricById = (id: string) => data?.metrics.find((metric) => metric.id === id);
  const finalVerdict = (claim: Claim): Verdict => {
    const internal = judged[claim.id]?.verdict;
    const webResult = webChecks[claim.id];
    const external = webResult?.searchFailed ? undefined : webResult?.verdict;
    return over[claim.id] ?? combinedVerdict(internal, external);
  };

  const summary = useMemo(() => {
    if (!data || step !== "done") return null;
    return overall(data.claims.map((claim) => claimScore(claim, finalVerdict(claim))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, judged, webChecks, over, step]);

  const busy = step === "read" || step === "extract" || step === "judge";
  const reviewedCount = Object.keys(over).length;

  return (
    <>
      <section className="card hero-card">
        <div className="eyebrow">BRSR · ESG CLAIM VERIFICATION</div>
        <h1>Do the claims match the evidence?</h1>
        <p>
          Upload a BRSR or sustainability report. Greenwashing Detector extracts claims and metrics,
          checks every quotation against the PDF, compares claims with the report&apos;s own metrics,
          researches public evidence with Google search (via Serper), and lets a human reviewer make the final call.
        </p>
        <form onSubmit={run} className="upload-form">
          <label htmlFor="pdf">Report PDF</label>
          <input id="pdf" type="file" accept="application/pdf" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          <button type="submit" disabled={!file || busy}>{busy ? "Analysing..." : "Analyse report"}</button>
        </form>
        <p className="note">Decision-support tool. AI findings and web sources require human review. API keys must be configured in Vercel Environment Variables; never put them in browser code.</p>
      </section>

      <div role="status" aria-live="polite" className="status">
        {step === "read" && "Reading the PDF in your browser. Large files may take longer."}
        {step === "extract" && `Stage 1: extracting claims and metrics. ${progress}`}
        {step === "judge" && "Stages 2–3: checking report metrics and researching public sources."}
      </div>
      {error && <div role="alert" className="error">{error}</div>}

      {data && (
        <>
          <section className="card">
            <div className="section-heading">
              <div>
                <div className="eyebrow">ANALYSIS SUMMARY</div>
                <h2>{data.company}</h2>
              </div>
              <span className="status-pill">{step === "done" ? "Analysis complete" : "Analysis running"}</span>
            </div>
            <p className="note">
              {data.pages} pages read · {data.claims.length} claims retained · {data.metrics.length} metrics retained.
              {" "}{data.dropped.claims + data.dropped.metrics} items dropped because their quoted text could not be located in the PDF.
              {data.truncated && " The report exceeded the current text-processing limit; later pages may not have been analysed."}
            </p>
            <p className="note">
              Extraction: {data.chunks} parts ({fmt(data.via)}){data.failedChunks > 0 && `; ${data.failedChunks} failed`}.
              {Object.keys(judgeVia).length > 0 && ` Internal judge: ${fmt(judgeVia)}.`}
              {" "}External research: {Object.keys(webVia).length > 0 ? `${fmt(webVia)} claims` : "Serper (Google) search, with Tavily and DuckDuckGo as fallbacks"}, with verbatim page excerpts; evidence assessment: existing Groq-first / Gemini-fallback process.
            </p>
            {data.claims.length < 5 && <p className="warn">Few claims were found. Treat the score with caution and inspect the extraction results.</p>}

            {summary && (
              <div className="score-panel">
                <div>
                  <div className="eyebrow">FINAL ESG CREDIBILITY SCORE</div>
                  <div className="score-number">{summary.score}<span>/100</span></div>
                  <strong>{summary.band}</strong>
                </div>
                <div className="score-side-note">
                  <p>Calculated using the final claim verdict after internal checking, external evidence review and any human overrides.</p>
                  <p className="note">Supported 100 · Partial 60 · Unsupported 25 · Contradicted 0, with the existing specificity deductions retained.</p>
                  <p className="note">Human-reviewed decisions: {reviewedCount} of {data.claims.length}.</p>
                </div>
              </div>
            )}
          </section>

          <section className="card">
            <h2>Extracted report metrics</h2>
            <p className="note">These are the metrics used in the internal report-only check.</p>
            <details>
              <summary>View all {data.metrics.length} extracted metrics</summary>
              <ul>{data.metrics.map((metric) => <li key={metric.id}><strong>{metric.label}: {metric.value} {metric.unit} {metric.year}</strong> <span className="note">(page {metric.page})</span><p className="note">&ldquo;{metric.quote}&rdquo;</p></li>)}</ul>
            </details>
          </section>

          <section className="card">
            <div className="eyebrow">CLAIM-BY-CLAIM AUDIT TRAIL</div>
            <h2>Evidence comparison and human review</h2>
            <p className="note">The table follows the full workflow: PDF extraction validation → internal metric check → external website check → human-reviewed final decision. Change the final verdict or add a reviewer note; the overall score updates immediately.</p>
            <div className="legend">
              {VERDICT_ORDER.map((verdict) => <span key={verdict} className={`chip v-${verdict}`}>{verdictLabel[verdict]}</span>)}
            </div>
            <div className="scroll">
              <table className="audit-table">
                <caption>Extraction, report metrics, website evidence and human decision</caption>
                <thead>
                  <tr>
                    <th>Claim extracted from report</th>
                    <th>1. Extraction check</th>
                    <th>2. Check with report metrics</th>
                    <th>3. Website check – source and evidence sentence</th>
                    <th>4. Human-in-the-loop final decision</th>
                  </tr>
                </thead>
                <tbody>
                  {data.claims.map((claim) => {
                    const spec = specificity(claim);
                    const internal = judged[claim.id];
                    const external = webChecks[claim.id];
                    const selected = finalVerdict(claim);
                    const wasOverridden = over[claim.id] !== undefined;
                    return (
                      <tr key={claim.id}>
                        <td className="claim-cell">
                          <strong>{claim.text}</strong>
                          <blockquote>&ldquo;{claim.quote}&rdquo;</blockquote>
                          <span className="note">Page {claim.page} · {claim.topic} · {claim.kind}</span>
                          <div className="specificity-row">
                            <span className={spec.number ? "chip ok" : "chip no"}>Number</span>
                            <span className={spec.year ? "chip ok" : "chip no"}>Year</span>
                            {claim.kind === "target" && <span className={spec.baseline ? "chip ok" : "chip no"}>Baseline</span>}
                          </div>
                        </td>

                        <td>
                          <span className="chip ok">Exact quote found</span>
                          <p className="note">The quoted text was matched against the uploaded PDF and its page number was checked.</p>
                        </td>

                        <td>
                          {internal ? (
                            <>
                              <span className={`chip v-${internal.verdict}`}>{verdictLabel[internal.verdict]}</span>
                              <p>{internal.reason}</p>
                              {internal.metricIds.length > 0 ? internal.metricIds.map((id) => {
                                const metric = metricById(id);
                                return metric ? (
                                  <div className="evidence-box" key={id}>
                                    <strong>{metric.label}: {metric.value} {metric.unit} {metric.year}</strong>
                                    <p className="note">&ldquo;{metric.quote}&rdquo;</p>
                                    <span className="note">Report page {metric.page} · Metric ID {metric.id}</span>
                                  </div>
                                ) : null;
                              }) : <p className="note">No report metric was cited for this claim.</p>}
                            </>
                          ) : <span className="note">Waiting for internal check...</span>}
                        </td>

                        <td>
                          {external ? (
                            <>
                              {external.searchFailed ? <span className="chip">Search unavailable</span> : <span className={`chip v-${external.verdict}`}>{verdictLabel[external.verdict]}</span>}
                              <p>{external.reason}</p>
                              {external.evidence && <p className="evidence-sentence"><strong>Overall evidence:</strong> {external.evidence}</p>}
                              {external.sources.length > 0 ? (
                                <ul className="source-list">
                                  {external.sources.map((source) => (
                                    <li key={source.url}>
                                      <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title || source.publisher}</a>
                                      <div className="source-meta">{source.publisher} · {sourceTypeLabel[source.sourceType || "other"]}{source.publishedDate ? ` · ${source.publishedDate}` : ""}</div>
                                      {source.evidenceSentence && <p className="evidence-sentence">{source.evidenceSentence}</p>}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="note">No traceable source was returned. Unsupported here means external evidence was not found; it does not prove the claim is false.</p>
                              )}
                              {external.searchQueries && external.searchQueries.length > 0 && (
                                <details className="query-details"><summary>Search queries used{external.searchProviders?.length ? ` (${external.searchProviders.join(", ")})` : ""}</summary><ul>{external.searchQueries.map((query, index) => <li key={index}>{query}</li>)}</ul></details>
                              )}
                            </>
                          ) : <span className="note">Waiting for website research...</span>}
                        </td>

                        <td className="human-cell">
                          <span className={`chip v-${selected}`}>Final: {verdictLabel[selected]}</span>
                          <label htmlFor={`review-${claim.id}`}>Reviewer decision</label>
                          <select
                            id={`review-${claim.id}`}
                            aria-label={`Final human-reviewed verdict for ${claim.id}`}
                            value={selected}
                            onChange={(event) => setOver((previous) => ({ ...previous, [claim.id]: event.target.value as Verdict }))}
                          >
                            {VERDICT_ORDER.map((verdict) => <option key={verdict} value={verdict}>{verdictLabel[verdict]}</option>)}
                          </select>
                          <label htmlFor={`note-${claim.id}`}>Reviewer note</label>
                          <textarea
                            id={`note-${claim.id}`}
                            rows={3}
                            value={reviewNotes[claim.id] ?? ""}
                            onChange={(event) => setReviewNotes((previous) => ({ ...previous, [claim.id]: event.target.value }))}
                            placeholder="Why are you retaining or changing this verdict?"
                          />
                          {wasOverridden ? <span className="review-state">Human decision applied · score updated</span> : <span className="note">Suggested decision from both checks. You can change it.</span>}
                          <button type="button" className="secondary-button" onClick={() => setOver((previous) => { const next = { ...previous }; delete next[claim.id]; return next; })} disabled={!wasOverridden}>Reset to suggested</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>


        </>
      )}
    </>
  );
}
