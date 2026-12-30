import React, { useState } from "react";
import { ArrowUp, Loader2, Sparkles } from "lucide-react";
import type { QAResponse, TranscriptSegment } from "../types/meeting";

interface MeetingQAProps {
  segments: TranscriptSegment[];
  transcript: string;
}

interface QAEntry {
  question: string;
  response: QAResponse;
}

const STARTER_QUESTIONS = [
  "What decisions were finalized?",
  "Who owns the upcoming deadlines?",
  "What open questions remain?",
];

export function MeetingQA({ segments, transcript }: MeetingQAProps) {
  const [question, setQuestion] = useState("");
  const [isAsking, setIsAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<QAEntry[]>([]);

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || isAsking) return;

    setIsAsking(true);
    setError(null);

    try {
      const res = await fetch("/api/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          segments,
          transcript,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Unable to answer that question.");
      }

      setHistory((prev) => [
        ...prev,
        {
          question: trimmed,
          response: {
            answer: data.answer || "No answer returned.",
            citations: Array.isArray(data.citations) ? data.citations : [],
            retrievalMode:
              data.retrievalMode === "semantic-embedding"
                ? "semantic-embedding"
                : data.retrievalMode === "hybrid-lexical"
                ? "hybrid-lexical"
                : undefined,
          },
        },
      ]);
      setQuestion("");
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to query the meeting transcript."
      );
    } finally {
      setIsAsking(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitQuestion(question);
  };

  return (
    <section
      id="qa"
      className="scroll-mt-20 pt-8 border-t border-neutral-200 dark:border-neutral-800"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
        <div>
          <h3 className="text-lg font-semibold text-[#0d0d0d] dark:text-[#ececec]">
            Ask the Meeting Transcript
          </h3>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
            Grounded answers with exact speaker and timestamp citations
          </p>
        </div>
      </div>

      {/* ChatGPT-style Conversation Thread */}
      {history.length > 0 && (
        <div className="mb-6 space-y-6">
          {history.map((entry, idx) => (
            <div key={idx} className="space-y-4">
              {/* User Message */}
              <div className="flex justify-end">
                <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl bg-[#f4f4f4] dark:bg-[#2f2f2f] px-4 py-2.5 text-sm text-[#0d0d0d] dark:text-[#ececec] leading-relaxed">
                  {entry.question}
                </div>
              </div>

              {/* Assistant Response */}
              <div className="flex items-start gap-3">
                <div
                  aria-hidden="true"
                  className="w-7 h-7 rounded-full border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2f2f2f] flex items-center justify-center text-[#0d0d0d] dark:text-[#ececec] shrink-0 mt-0.5"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                </div>
                <div className="flex-1 min-w-0 space-y-3">
                  <p className="text-sm sm:text-[15px] text-[#0d0d0d] dark:text-[#ececec] leading-relaxed whitespace-pre-line">
                    {entry.response.answer}
                  </p>

                  {entry.response.citations.length > 0 && (
                    <div className="pt-2.5 border-t border-neutral-200/80 dark:border-neutral-800 space-y-1.5">
                      <p className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                        Transcript references
                        {entry.response.retrievalMode && (
                          <span>
                            {" · "}
                            {entry.response.retrievalMode ===
                            "semantic-embedding"
                              ? "Semantic vector search"
                              : "Hybrid keyword search"}
                          </span>
                        )}
                      </p>
                      {entry.response.citations.map((cite, cIdx) => (
                        <p
                          key={cIdx}
                          className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed"
                        >
                          <span className="font-mono tabular-nums font-medium text-[#0d0d0d] dark:text-[#ececec]">
                            [{cite.timestamp}] {cite.speaker}:
                          </span>{" "}
                          &ldquo;{cite.quote}&rdquo;
                        </p>
                      ))}
                    </div>
                  )}
                  {entry.response.citations.length === 0 &&
                    entry.response.retrievalMode && (
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                        {entry.response.retrievalMode === "semantic-embedding"
                          ? "Retrieved via semantic vector search"
                          : "Retrieved via hybrid keyword search"}
                      </p>
                    )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Prompt Composer Bar */}
      <form
        onSubmit={handleFormSubmit}
        className="flex items-center gap-2 rounded-2xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2f2f2f] p-2 shadow-[0_1px_8px_rgba(0,0,0,0.04)] dark:shadow-none"
      >
        <input
          id="qa-question-input"
          type="text"
          value={question}
          disabled={isAsking}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask anything about this meeting..."
          aria-label="Ask a question about the meeting transcript"
          className="flex-1 h-9 bg-transparent px-3 text-sm text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={isAsking || !question.trim()}
          aria-label={isAsking ? "Searching transcript" : "Ask question"}
          className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:bg-neutral-200 dark:disabled:bg-neutral-700 disabled:text-neutral-400 dark:disabled:text-neutral-500 transition-colors shrink-0 cursor-pointer disabled:cursor-not-allowed"
        >
          {isAsking ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <ArrowUp className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </form>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-xs text-neutral-500 dark:text-neutral-400">
          Suggested:
        </span>
        {STARTER_QUESTIONS.map((starter) => (
          <button
            key={starter}
            type="button"
            disabled={isAsking}
            onClick={() => submitQuestion(starter)}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] text-xs text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-[#0d0d0d] dark:hover:text-white transition-colors cursor-pointer disabled:opacity-60"
          >
            {starter}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-3 text-xs text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
