# Greenwashing Detector

Greenwashing Detector analyses a text-based BRSR or sustainability-report PDF, extracts ESG claims and metrics, validates quotations against the PDF, checks claims against metrics disclosed in the same report, researches external evidence with Google search via the Serper API, and provides a human-reviewable final score.

## Workflow

1. Extract PDF text in the browser.
2. Extract claims, commitments, targets, achievements and metrics using the existing Groq-first / Gemini-fallback workflow.
3. Validate every extracted quotation and page reference against the PDF text.
4. Check claims against metrics from the same report using the existing Groq-first / Gemini-fallback judging workflow.
5. Search Google for each claim through the Serper API: one query for the claim itself and one for controversies, violations or penalties on the same topic. If Serper is not configured, runs out of credits or fails, the app falls back to Tavily (if `TAVILY_API_KEY` is set) and then to DuckDuckGo (no key needed).
6. Download the top result pages (HTML and PDF) and copy out the sentences that best match the claim, verbatim. Every displayed URL comes from an actual search result, so no model can invent a link.
7. Use the existing Groq-first / Gemini-fallback assessment process to assess the external evidence.
8. Reconcile the internal and external verdicts into a suggested final decision. A human reviewer can change each final verdict and add a note; the score updates immediately.

## Verdicts and score

The application uses this exact verdict order:

1. Supported — 100 base points
2. Partial — 60 base points
3. Unsupported — 25 base points
4. Contradicted — 0 base points

The existing specificity deductions are retained: targets lose 6 points for each missing number, year or baseline; other claim types lose 6 points if they have no number. The overall score is the average of the final claim scores after human overrides.

An unsupported claim means evidence is insufficient; it is not proof that the claim is false. A failed web-search request is treated as unavailable and does not automatically downgrade the internal report-only verdict.

## Environment variables

Configure these in Vercel Project Settings → Environment Variables. Do not expose API keys in client-side code.

| Variable | Required | Purpose |
|---|---|---|
| `SERPER_API_KEY` | Yes for Google search | Serper API key from serper.dev; the main web-search provider |
| `SERPER_COUNTRY` | Optional | Google country code for Serper results, default `in` |
| `TAVILY_API_KEY` | Optional | First fallback search provider (1,000 free searches/month) |
| `SEARCH_PROVIDER` | Optional | `serper` (default), `tavily` or `duckduckgo` to move that provider to the front |
| `WEB_QUERIES_PER_CLAIM` | Optional | 1–3, default 2. The third query targets BRSR/sustainability reports |
| `WEB_PAGES_PER_CLAIM` | Optional | Result pages downloaded per claim, default 4 |
| `DDG_MIN_INTERVAL_MS` | Optional | Gap between DuckDuckGo fallback requests, default 1500 |
| `DDG_REGION` | Optional | DuckDuckGo fallback region, default `in-en` |
| `GROQ_API_KEY` | Existing | Primary extraction and assessment model |
| `GROQ_MODEL` | Existing | Groq extraction model |
| `GROQ_JUDGE_MODEL` | Existing | Groq judging model |
| `GEMINI_API_KEY` | Existing fallback | Gemini fallback for extraction and assessment |
| `GEMINI_MODEL` | Optional | Gemini fallback model |

Web search order: Serper → Tavily → DuckDuckGo. A provider without a key is skipped, so the app still runs with no search keys at all (DuckDuckGo only), but Serper gives the most reliable results. Serper is called with plain HTTPS requests, so no extra SDK is needed. If Serper reports an invalid key or no remaining credits, the app stops calling it for the rest of the run and uses the fallbacks. DuckDuckGo has no official API and throttles automated traffic from cloud servers, so it is kept only as the last resort.

Search usage: each claim uses `WEB_QUERIES_PER_CLAIM` searches (default 2), so a report with 40 claims uses about 80 Serper queries.

The judge route sets `maxDuration = 300` because slow, polite searching takes longer than 60 seconds for a full report. Web research stops starting new claims about 40 seconds before that limit so the response still returns.

## Local development

```bash
npm install
cp .env.example .env.local
npm run dev
```

Add real keys to `.env.local` for local testing. Never commit `.env.local`.

## Deploying to Vercel

1. Replace the project files with this project version.
2. Add the environment variables listed above in Vercel.
3. Redeploy.
4. Test with a small text-based BRSR PDF first and inspect the Vercel function logs if a provider call fails.

## Human review

Reviewer overrides and notes currently live in React/browser state for the active session. They affect the visible overall score immediately but are not persisted to a database or exported as a formal audit record. A future persistence/export feature would be needed for durable review history.

## Important limitations

- Scanned/image-only PDFs are not supported by the current text extraction path.
- Large reports retain the existing text/chunk limits; later pages may be truncated when those limits are reached.
- Search can miss paywalled or poorly indexed sources.
- If every search provider fails for a claim (for example, Serper credits run out and DuckDuckGo rate-limits the server), the claim is marked "Search unavailable" and keeps its internal verdict.
- Very large PDFs (over 8 MB by default) and pages that need JavaScript are not read; their search snippet is used instead.
- "Page excerpt" evidence is copied verbatim from the page; "Search snippet" evidence is only the search engine's preview. Open the linked original source before accepting a material finding.
- Company sources are not independent assurance.
- This application is decision support, not an audit opinion.
