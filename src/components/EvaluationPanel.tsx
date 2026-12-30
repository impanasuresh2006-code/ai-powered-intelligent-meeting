import { useState } from "react";
import { BarChart3, ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import type { EvaluationMetrics } from "../types/meeting";

interface EvaluationPanelProps {
  transcript: string;
  summaryText: string;
  savedMetrics?: EvaluationMetrics;
  onSaveMetrics: (metrics: EvaluationMetrics) => void;
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function EvaluationPanel({
  transcript,
  summaryText,
  savedMetrics,
  onSaveMetrics,
}: EvaluationPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(Boolean(savedMetrics));
  const [referenceTranscript, setReferenceTranscript] = useState("");
  const [referenceSummary, setReferenceSummary] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRunEvaluation = async () => {
    const refT = referenceTranscript.trim();
    const refS = referenceSummary.trim();
    if (!refT && !refS) {
      setError(
        "Paste a reference transcript and/or reference summary to compute evaluation metrics."
      );
      return;
    }

    setIsRunning(true);
    setError(null);

    try {
      const response = await fetch("/api/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referenceTranscript: refT || undefined,
          hypothesisTranscript: refT ? transcript : undefined,
          referenceSummary: refS || undefined,
          hypothesisSummary: refS ? summaryText : undefined,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || "Evaluation failed. Please try again.");
      }

      onSaveMetrics(data as EvaluationMetrics);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to calculate evaluation metrics."
      );
    } finally {
      setIsRunning(false);
    }
  };

  const hasMetrics =
    savedMetrics &&
    (savedMetrics.wer ||
      savedMetrics.cer ||
      savedMetrics.rouge1 ||
      savedMetrics.rouge2 ||
      savedMetrics.rougeL ||
      savedMetrics.semanticSimilarity !== undefined);

  return (
    <section
      id="evaluation"
      className="scroll-mt-20 pt-8 border-t border-neutral-200 dark:border-neutral-800"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-[#0d0d0d] dark:text-[#ececec] flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-neutral-500 dark:text-neutral-400" aria-hidden="true" />
            <span>Quality Evaluation Lab</span>
          </h3>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            Measure transcript accuracy (WER, CER) and summary quality (ROUGE-1/2/L, semantic embedding similarity) against ground truth
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#1a1a1a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {isOpen ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
              Hide Lab
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
              Open Lab
            </>
          )}
        </button>
      </div>

      {isOpen && (
        <div className="mt-5 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label
                htmlFor="eval-ref-transcript"
                className="block text-xs font-medium text-neutral-700 dark:text-neutral-300"
              >
                Reference Transcript (for WER / CER)
              </label>
              <textarea
                id="eval-ref-transcript"
                rows={4}
                value={referenceTranscript}
                onChange={(e) => setReferenceTranscript(e.target.value)}
                placeholder="Paste the human-verified transcript here to compare against the generated transcript..."
                className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-xs sm:text-sm text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-neutral-400 dark:focus:ring-neutral-500 leading-relaxed"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="eval-ref-summary"
                className="block text-xs font-medium text-neutral-700 dark:text-neutral-300"
              >
                Reference Summary (for ROUGE / Semantic Similarity)
              </label>
              <textarea
                id="eval-ref-summary"
                rows={4}
                value={referenceSummary}
                onChange={(e) => setReferenceSummary(e.target.value)}
                placeholder="Paste the reference summary here to compute ROUGE-1/2/L and embedding similarity..."
                className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-xs sm:text-sm text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-neutral-400 dark:focus:ring-neutral-500 leading-relaxed"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
              Compares against the current meeting&apos;s generated transcript and summary (detailed + short).
            </p>
            <button
              type="button"
              onClick={handleRunEvaluation}
              disabled={isRunning || (!referenceTranscript.trim() && !referenceSummary.trim())}
              className="inline-flex items-center gap-1.5 h-8 px-4 rounded-lg bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              {isRunning ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Evaluating...
                </>
              ) : (
                "Compute Metrics"
              )}
            </button>
          </div>

          {error && (
            <p className="text-xs text-red-600 dark:text-red-400" role="alert">
              {error}
            </p>
          )}

          {hasMetrics && savedMetrics && (
            <div className="space-y-4 pt-3 border-t border-neutral-100 dark:border-neutral-800/80">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {savedMetrics.wer && (
                  <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-[#1a1a1a] p-3.5">
                    <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                      Word Error Rate (WER)
                    </p>
                    <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0d0d0d] dark:text-[#ececec]">
                      {formatPct(savedMetrics.wer.rate)}
                    </p>
                    <p className="mt-1 text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                      Acc {formatPct(savedMetrics.wer.accuracy)} · S{savedMetrics.wer.substitutions}/I{savedMetrics.wer.insertions}/D{savedMetrics.wer.deletions}
                    </p>
                  </div>
                )}

                {savedMetrics.cer && (
                  <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-[#1a1a1a] p-3.5">
                    <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                      Char Error Rate (CER)
                    </p>
                    <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0d0d0d] dark:text-[#ececec]">
                      {formatPct(savedMetrics.cer.rate)}
                    </p>
                    <p className="mt-1 text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                      {savedMetrics.cer.referenceChars.toLocaleString()} ref chars
                    </p>
                  </div>
                )}

                {savedMetrics.rougeL && (
                  <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-[#1a1a1a] p-3.5">
                    <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                      ROUGE-L F1
                    </p>
                    <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0d0d0d] dark:text-[#ececec]">
                      {savedMetrics.rougeL.f1.toFixed(3)}
                    </p>
                    <p className="mt-1 text-[11px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                      P {savedMetrics.rougeL.precision.toFixed(2)} · R {savedMetrics.rougeL.recall.toFixed(2)}
                    </p>
                  </div>
                )}

                {savedMetrics.semanticSimilarity !== undefined &&
                  savedMetrics.semanticSimilarity !== null && (
                    <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-[#1a1a1a] p-3.5">
                      <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                        Semantic Similarity
                      </p>
                      <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-[#0d0d0d] dark:text-[#ececec]">
                        {savedMetrics.semanticSimilarity.toFixed(3)}
                      </p>
                      <p className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                        Embedding cosine score
                      </p>
                    </div>
                  )}
              </div>

              {(savedMetrics.rouge1 || savedMetrics.rouge2 || savedMetrics.rougeL) && (
                <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#1a1a1a] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                        <th className="py-2 pl-4 pr-4">Metric</th>
                        <th className="py-2 pr-4 font-mono">Precision</th>
                        <th className="py-2 pr-4 font-mono">Recall</th>
                        <th className="py-2 pr-4 font-mono">F1 Score</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-200/80 dark:divide-neutral-800 text-xs font-mono tabular-nums">
                      {(
                        [
                          ["ROUGE-1 (Unigram)", savedMetrics.rouge1],
                          ["ROUGE-2 (Bigram)", savedMetrics.rouge2],
                          ["ROUGE-L (LCS)", savedMetrics.rougeL],
                        ] as const
                      ).map(
                        ([label, row]) =>
                          row && (
                            <tr key={label}>
                              <td className="py-2 pl-4 pr-4 font-sans font-medium text-[#0d0d0d] dark:text-[#ececec]">
                                {label}
                              </td>
                              <td className="py-2 pr-4 text-neutral-600 dark:text-neutral-300">
                                {row.precision.toFixed(4)}
                              </td>
                              <td className="py-2 pr-4 text-neutral-600 dark:text-neutral-300">
                                {row.recall.toFixed(4)}
                              </td>
                              <td className="py-2 pr-4 font-semibold text-[#0d0d0d] dark:text-[#ececec]">
                                {row.f1.toFixed(4)}
                              </td>
                            </tr>
                          )
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                Evaluated {new Date(savedMetrics.evaluatedAt).toLocaleString()}
                {savedMetrics.wer &&
                  ` · ${savedMetrics.wer.referenceWords} ref words vs ${savedMetrics.wer.hypothesisWords} hyp words`}
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
