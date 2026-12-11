# Greenwashing Detector

Greenwashing Detector analyses a text-based BRSR or sustainability-report PDF, extracts ESG claims and metrics, validates quotations against the PDF, checks claims against metrics disclosed in the same report, researches external evidence using OpenAI web search, and provides a human-reviewable final score.

## Workflow

1. Extract PDF text in the browser.
2. Extract claims, commitments, targets, achievements and metrics using the existing Groq-first / Gemini-fallback workflow.
3. Validate every extracted quotation and page reference against the PDF text.
4. Check claims against metrics from the same report using the existing Groq-first / Gemini-fallback judging workflow.
5. Use the OpenAI Responses API `web_search` tool to search company websites, annual reports, sustainability reports, BRSR disclosures, regulatory filings, government sources and credible independent sources.
6. Validate displayed URLs against URLs returned by OpenAI web-search source metadata or URL-citation annotations.
7. Use the existing Groq-first / Gemini-fallback assessment process to assess the grounded external evidence.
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
| `OPENAI_API_KEY` | Yes for website research | OpenAI API key for Responses API web search |
| `OPENAI_WEB_MODEL` | Optional | Web-search-capable model; defaults to `gpt-6.2-astra` |
| `GROQ_API_KEY` | Existing | Primary extraction and assessment model |
| `GROQ_MODEL` | Existing | Groq extraction model |
| `GROQ_JUDGE_MODEL` | Existing | Groq judging model |
| `GEMINI_API_KEY` | Existing fallback | Gemini fallback for extraction and assessment |
| `GEMINI_MODEL` | Optional | Gemini fallback model |

The app uses direct HTTPS requests to OpenAI's Responses API, so no additional OpenAI SDK dependency is required.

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
- Evidence sentences are AI-generated summaries, not guaranteed verbatim quotations. Open the linked original source before accepting a material finding.
- Company sources are not independent assurance.
- This application is decision support, not an audit opinion.
