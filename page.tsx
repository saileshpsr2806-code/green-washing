export default function Method() {
  return (
    <section className="card">
      <div className="eyebrow">TRANSPARENT SCORING FRAMEWORK</div>
      <h1>How Greenwashing Detector works</h1>
      <ol>
        <li><strong>Read the report.</strong> PDF text is extracted page by page in the browser. The original PDF is not uploaded to the analysis API. Scanned/image-only PDFs are not supported by the current extraction flow.</li>
        <li><strong>Extract claims and metrics.</strong> The existing Groq-first / Gemini-fallback extraction process identifies targets, commitments, achievements and quantitative metrics, retaining the exact quotation and page reference.</li>
        <li><strong>Validate extraction (code).</strong> Each extracted quotation is matched against the PDF text. Claims or metrics whose quotation cannot be located are dropped and counted. This is the extraction-quality gate, not a credibility verdict.</li>
        <li><strong>Check against the report's own metrics.</strong> The existing independent Groq-first / Gemini-fallback judging process compares each claim with the metrics extracted from the same report and cites metric IDs. A supported verdict without a valid metric citation is downgraded to Partial.</li>
        <li><strong>Research the public web (Serper).</strong> For each claim the server runs short Google searches through the Serper API: one for the claim itself and one looking for controversies, violations or penalties on the same topic. If Serper is not configured, runs out of credits or fails, Tavily&apos;s free tier and then DuckDuckGo are used instead. The top result pages, including PDF reports, are downloaded and the sentences that best match the claim are copied out verbatim. Every link shown comes from an actual search result; models cannot add URLs.</li>
        <li><strong>Assess external evidence.</strong> The existing Groq-first / Gemini-fallback assessment evaluates the retrieved evidence against the claim. It checks reporting year, metric, unit, baseline, geography and organisational boundary. A company disclosure is identified as company evidence, not independent assurance.</li>
        <li><strong>Reconcile and score.</strong> The internal and external checks generate a suggested final verdict. If either reliable check finds a material contradiction, the suggestion is Contradicted. Supported requires both checks to support the claim. Mixed evidence becomes Partial. If both checks lack support, the suggestion is Unsupported. An unavailable search does not automatically downgrade the internal verdict.</li>
        <li><strong>Human review.</strong> A reviewer can change the final verdict for every claim and add a note explaining the decision. The overall score recalculates immediately from the reviewer-selected verdicts. Review changes currently remain in the active browser session and are not saved to a database.</li>
      </ol>

      <h2>Verdict order and score</h2>
      <table>
        <thead><tr><th>Verdict</th><th>Base score</th><th>Interpretation</th></tr></thead>
        <tbody>
          <tr><td><strong>Supported</strong></td><td>100</td><td>Evidence directly supports the material claim.</td></tr>
          <tr><td><strong>Partial</strong></td><td>60</td><td>Evidence supports only part of the claim or has a scope, year, unit or baseline mismatch.</td></tr>
          <tr><td><strong>Unsupported</strong></td><td>25</td><td>Insufficient relevant evidence. This does not mean the claim is false.</td></tr>
          <tr><td><strong>Contradicted</strong></td><td>0</td><td>Reliable evidence materially conflicts with the claim.</td></tr>
        </tbody>
      </table>
      <p>The existing specificity deductions are retained: targets lose 6 points for each missing number, year or baseline; other claim types lose 6 points if they have no number. The final score is the average of the final claim scores, after human overrides.</p>

      <h2>Comparison table explained</h2>
      <ul>
        <li><strong>Extraction check:</strong> confirms that the quotation and page reference exist in the uploaded PDF.</li>
        <li><strong>Report metric check:</strong> shows the internal verdict, reason and cited metric values/quotations.</li>
        <li><strong>Website check:</strong> shows the external verdict, reasoning, source link, publisher, source category and the relevant evidence sentence.</li>
        <li><strong>Human-in-the-loop:</strong> allows the reviewer to retain or change the final verdict, document the rationale and immediately update the score.</li>
      </ul>

      <h2>Important limitations</h2>
      <ul>
        <li>Web search may miss paywalled, regional, poorly indexed or differently worded disclosures. No search result is not proof that a claim is false.</li>
        <li>Source sentences are AI-generated evidence summaries, not guaranteed verbatim quotations. Open the original source before accepting a material finding.</li>
        <li>Company-published reports can corroborate what a company disclosed but do not constitute independent assurance.</li>
        <li>Search and AI assessment are not an audit opinion. Check the source date, reporting boundary, methodology and assurance status.</li>
        <li>Quote matching can fail on table-heavy or image-based PDF pages, so some valid claims may be dropped.</li>
        <li>Large reports and many claims can take time and use more API quota. The current application retains its existing report-text and claim-count limits.</li>
      </ul>
    </section>
  );
}
