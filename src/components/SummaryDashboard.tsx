import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Globe,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import type {
  ActionItem,
  EvaluationMetrics,
  MeetingAnalysisResult,
  MeetingSentiment,
  MeetingSummary,
  TranscriptSegment,
} from "../types/meeting";
import { formatFileSize } from "./UploadDropzone";
import { MeetingQA } from "./MeetingQA";
import { EvaluationPanel } from "./EvaluationPanel";
import { SUMMARY_LANGUAGE_PRESETS } from "../utils/languages";

interface SummaryDashboardProps {
  result: MeetingAnalysisResult;
  onUpdateResult: (updated: MeetingAnalysisResult) => void;
  forceExpandTranscriptTick?: number;
}

function formatTranscript(segments: TranscriptSegment[]): string {
  return segments
    .map((seg) => `[${seg.timestamp}] ${seg.speaker}: ${seg.text}`)
    .join("\n");
}

function buildSummaryText(result: MeetingAnalysisResult): string {
  const {
    summary,
    sentiment,
    fileName,
    title,
    detectedLanguage,
    summaryLanguage,
    processedAt,
  } = result;
  const lines: string[] = [
    "AI-POWERED MEETING SUMMARY",
    "==========================",
    `Meeting: ${title || fileName}`,
    `Source File: ${fileName}`,
    `Spoken Language: ${detectedLanguage}`,
    `Summary Language: ${summaryLanguage || "English"}`,
    `Generated: ${processedAt}`,
    "",
    "SHORT EXECUTIVE SUMMARY",
    "-----------------------",
    summary.shortSummary,
    "",
    "DETAILED SUMMARY",
    "----------------",
    summary.detailedSummary,
    "",
    "KEY DISCUSSION POINTS",
    "---------------------",
    ...(summary.keyPoints.length > 0
      ? summary.keyPoints.map((p) => `- ${p}`)
      : ["None recorded."]),
    "",
    "DECISIONS MADE",
    "--------------",
    ...(summary.decisions.length > 0
      ? summary.decisions.map((d) => `- ${d}`)
      : ["None recorded."]),
    "",
    "ACTION ITEMS",
    "------------",
    ...(summary.actionItems.length > 0
      ? summary.actionItems.map(
          (item, i) =>
            `${i + 1}. ${item.task}\n   Owner: ${item.owner} | Deadline: ${item.deadline}`
        )
      : ["None recorded."]),
    "",
  ];

  if (sentiment && sentiment.overallTone && sentiment.overallTone !== "Disabled") {
    lines.push(
      "SENTIMENT & SPEAKER DYNAMICS",
      "----------------------------",
      `Overall Tone: ${sentiment.overallTone}`,
      ...(sentiment.summary ? [sentiment.summary] : []),
      ...(sentiment.speakerSentiments || []).map(
        (sp) => `- ${sp.speaker} (${sp.tone}): ${sp.note}`
      ),
      ""
    );
  }

  lines.push(
    "UNRESOLVED QUESTIONS",
    "--------------------",
    ...(summary.unresolvedQuestions.length > 0
      ? summary.unresolvedQuestions.map((q) => `- ${q}`)
      : ["None recorded."]),
    "",
    "NEXT STEPS",
    "----------",
    ...(summary.nextSteps.length > 0
      ? summary.nextSteps.map((n) => `- ${n}`)
      : ["None recorded."]),
    ""
  );
  return lines.join("\n");
}

function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function formatDurationShort(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function formatProcessingTime(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function SummaryDashboard({
  result,
  onUpdateResult,
  forceExpandTranscriptTick = 0,
}: SummaryDashboardProps) {
  const [summaryMode, setSummaryMode] = useState<"short" | "detailed">("short");
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(
    result.title || result.fileName
  );
  const [isEditingMinutes, setIsEditingMinutes] = useState(false);
  const [isEditingTranscript, setIsEditingTranscript] = useState(false);
  const [isTranscriptOpen, setIsTranscriptOpen] = useState(true);

  const [translateSelect, setTranslateSelect] = useState<string>("Hindi");
  const [customTargetLang, setCustomTargetLang] = useState<string>("");
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  useEffect(() => {
    setTitleDraft(result.title || result.fileName);
    setIsEditingTitle(false);
    setTranslateError(null);
  }, [result.id, result.title, result.fileName]);

  useEffect(() => {
    if (forceExpandTranscriptTick > 0) {
      setIsTranscriptOpen(true);
    }
  }, [forceExpandTranscriptTick]);

  const [copied, setCopied] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingDocx, setIsExportingDocx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [speakerDrafts, setSpeakerDrafts] = useState<Record<string, string>>({});
  const [highlightedSegmentId, setHighlightedSegmentId] = useState<
    string | null
  >(null);

  const {
    summary,
    sentiment,
    segments,
    transcript,
    fileName,
    fileSize,
    detectedLanguage,
    summaryLanguage = "English",
    noiseReduced,
    audioExtracted,
    processingMs,
    chunkCount,
    durationSeconds,
    evaluation,
    processedAt,
    translations = {},
  } = result;

  const cachedLanguages = useMemo(() => {
    const keys = new Set<string>(Object.keys(translations));
    if (summaryLanguage) keys.add(summaryLanguage);
    return Array.from(keys);
  }, [translations, summaryLanguage]);

  const uniqueSpeakers = useMemo(() => {
    const seen = new Set<string>();
    for (const seg of segments) {
      if (seg.speaker) seen.add(seg.speaker);
    }
    return Array.from(seen);
  }, [segments]);

  const speakerTurnCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const seg of segments) {
      counts[seg.speaker] = (counts[seg.speaker] || 0) + 1;
    }
    return counts;
  }, [segments]);

  const speakerParticipation = useMemo(() => {
    const wordMap: Record<string, number> = {};
    const turnMap: Record<string, number> = {};
    let totalWords = 0;

    for (const seg of segments) {
      const sp = seg.speaker || "Speaker 1";
      const words = seg.text.split(/\s+/).filter(Boolean).length;
      wordMap[sp] = (wordMap[sp] || 0) + words;
      turnMap[sp] = (turnMap[sp] || 0) + 1;
      totalWords += words;
    }

    return Object.keys(wordMap)
      .map((speaker) => ({
        speaker,
        turns: turnMap[speaker] || 0,
        words: wordMap[speaker] || 0,
        share: totalWords > 0 ? (wordMap[speaker] / totalWords) * 100 : 0,
      }))
      .sort((a, b) => b.words - a.words);
  }, [segments]);

  useEffect(() => {
    const nextDrafts: Record<string, string> = {};
    for (const sp of uniqueSpeakers) {
      nextDrafts[sp] = sp;
    }
    setSpeakerDrafts(nextDrafts);
  }, [uniqueSpeakers]);

  const baseName =
    fileName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_") ||
    "meeting";
  const wordCount = transcript.split(/\s+/).filter(Boolean).length;

  const handleSaveTitle = () => {
    const trimmed = titleDraft.trim() || fileName;
    setIsEditingTitle(false);
    if (trimmed !== (result.title || fileName)) {
      onUpdateResult({
        ...result,
        title: trimmed,
      });
    }
  };

  const handleSwitchCachedLanguage = (lang: string) => {
    const bundle = translations[lang];
    if (!bundle) return;
    setTranslateError(null);
    onUpdateResult({
      ...result,
      summaryLanguage: lang,
      summary: bundle.summary,
      ...(bundle.sentiment ? { sentiment: bundle.sentiment } : {}),
    });
  };

  const handleTranslateSummary = async () => {
    const chosenLanguage =
      translateSelect === "__custom__"
        ? customTargetLang.trim()
        : translateSelect;

    if (!chosenLanguage || isTranslating) {
      setTranslateError("Please enter a target language to translate into.");
      return;
    }

    const existingKey = Object.keys(translations).find(
      (k) => k.toLowerCase() === chosenLanguage.toLowerCase()
    );
    if (existingKey && translations[existingKey]) {
      handleSwitchCachedLanguage(existingKey);
      return;
    }

    setIsTranslating(true);
    setTranslateError(null);

    try {
      const sourceBundle = translations["English"] || { summary, sentiment };
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetLanguage: chosenLanguage,
          summary: sourceBundle.summary,
          sentiment: sourceBundle.sentiment,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        targetLanguage?: string;
        summary?: MeetingSummary;
        sentiment?: MeetingSentiment;
      };

      if (!response.ok || !data.summary) {
        throw new Error(data.error || "Translation failed. Please try again.");
      }

      const resolvedLang = data.targetLanguage || chosenLanguage;
      const nextTranslations = {
        ...translations,
        [summaryLanguage]: {
          summary,
          ...(sentiment ? { sentiment } : {}),
        },
        [resolvedLang]: {
          summary: data.summary,
          ...(data.sentiment ? { sentiment: data.sentiment } : {}),
        },
      };

      onUpdateResult({
        ...result,
        summaryLanguage: resolvedLang,
        summary: data.summary,
        ...(data.sentiment ? { sentiment: data.sentiment } : {}),
        translations: nextTranslations,
      });
    } catch (err: unknown) {
      setTranslateError(
        err instanceof Error
          ? err.message
          : "Unable to translate summary right now."
      );
    } finally {
      setIsTranslating(false);
    }
  };

  const handleCopyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(transcript);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setExportError("Unable to access clipboard. Please copy manually.");
    }
  };

  const handleDownloadSummaryTxt = () => {
    const content = buildSummaryText(result);
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    triggerBrowserDownload(blob, `${baseName}_${summaryLanguage}_summary.txt`);
  };

  const handleDownloadTranscriptTxt = () => {
    const blob = new Blob([transcript], { type: "text/plain;charset=utf-8" });
    triggerBrowserDownload(blob, `${baseName}_transcript.txt`);
  };

  const handleDownloadSummaryPdf = async () => {
    setIsExportingPdf(true);
    setExportError(null);
    try {
      const response = await fetch("/api/export/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: result.title || fileName,
          detectedLanguage,
          summaryLanguage,
          summary,
          sentiment,
          segments,
          transcript,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "PDF generation failed.");
      }
      const blob = await response.blob();
      triggerBrowserDownload(blob, `${baseName}_${summaryLanguage}_summary.pdf`);
    } catch (err: unknown) {
      setExportError(
        err instanceof Error ? err.message : "Failed to download PDF report."
      );
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleDownloadDocx = async () => {
    setIsExportingDocx(true);
    setExportError(null);
    try {
      const response = await fetch("/api/export/docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: result.title || fileName,
          detectedLanguage,
          summaryLanguage,
          summary,
          sentiment,
          segments,
          transcript,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "DOCX generation failed.");
      }
      const blob = await response.blob();
      triggerBrowserDownload(blob, `${baseName}_${summaryLanguage}_minutes.docx`);
    } catch (err: unknown) {
      setExportError(
        err instanceof Error ? err.message : "Failed to download DOCX minutes."
      );
    } finally {
      setIsExportingDocx(false);
    }
  };

  const updateSummaryField = <K extends keyof typeof summary>(
    key: K,
    value: (typeof summary)[K]
  ) => {
    const updatedSummary = {
      ...summary,
      [key]: value,
    };
    onUpdateResult({
      ...result,
      summary: updatedSummary,
      translations: {
        ...translations,
        [summaryLanguage]: {
          summary: updatedSummary,
          ...(sentiment ? { sentiment } : {}),
        },
      },
    });
  };

  const handleListTextChange = (
    key: "keyPoints" | "decisions" | "unresolvedQuestions" | "nextSteps",
    raw: string
  ) => {
    const items = raw
      .split(/\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    updateSummaryField(key, items);
  };

  const handleActionItemChange = (
    idx: number,
    field: keyof ActionItem,
    value: string
  ) => {
    const next = summary.actionItems.map((item, i) =>
      i === idx ? { ...item, [field]: value } : item
    );
    updateSummaryField("actionItems", next);
  };

  const handleAddActionItem = () => {
    updateSummaryField("actionItems", [
      ...summary.actionItems,
      { task: "", owner: "Not specified", deadline: "Not specified" },
    ]);
  };

  const handleRemoveActionItem = (idx: number) => {
    updateSummaryField(
      "actionItems",
      summary.actionItems.filter((_, i) => i !== idx)
    );
  };

  const handleApplySpeakerNames = () => {
    const renameMap: Record<string, string> = {};
    for (const original of uniqueSpeakers) {
      const proposed = (speakerDrafts[original] || "").trim();
      if (proposed && proposed !== original) {
        renameMap[original] = proposed;
      }
    }

    if (Object.keys(renameMap).length === 0) return;

    const updatedSegments = segments.map((seg) => ({
      ...seg,
      speaker: renameMap[seg.speaker] || seg.speaker,
    }));

    const updatedActionItems = summary.actionItems.map((item) => ({
      ...item,
      owner: renameMap[item.owner] || item.owner,
    }));

    const updatedSentiment = sentiment
      ? {
          ...sentiment,
          speakerSentiments: sentiment.speakerSentiments.map((sp) => ({
            ...sp,
            speaker: renameMap[sp.speaker] || sp.speaker,
          })),
        }
      : undefined;

    const updatedSummary = {
      ...summary,
      actionItems: updatedActionItems,
    };

    onUpdateResult({
      ...result,
      segments: updatedSegments,
      transcript: formatTranscript(updatedSegments),
      summary: updatedSummary,
      ...(updatedSentiment ? { sentiment: updatedSentiment } : {}),
      translations: {
        ...translations,
        [summaryLanguage]: {
          summary: updatedSummary,
          ...(updatedSentiment ? { sentiment: updatedSentiment } : {}),
        },
      },
    });
  };

  const handleSegmentChange = (
    id: string,
    field: "timestamp" | "speaker" | "text",
    value: string
  ) => {
    const updatedSegments = segments.map((seg) =>
      seg.id === id ? { ...seg, [field]: value } : seg
    );
    onUpdateResult({
      ...result,
      segments: updatedSegments,
      transcript: formatTranscript(updatedSegments),
    });
  };

  const handleJumpToEvidence = (timestamp: string, quote: string) => {
    setIsTranscriptOpen(true);
    const normQuote = quote.toLowerCase().trim().slice(0, 28);
    const match =
      segments.find((s) => s.timestamp === timestamp) ||
      (normQuote
        ? segments.find((s) => s.text.toLowerCase().includes(normQuote))
        : undefined);
    if (!match) return;
    setHighlightedSegmentId(match.id);
    window.setTimeout(() => {
      const el = document.getElementById(`transcript-seg-${match.id}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    window.setTimeout(() => {
      setHighlightedSegmentId((prev) => (prev === match.id ? null : prev));
    }, 2600);
  };

  const handleSaveEvaluation = (metrics: EvaluationMetrics) => {
    onUpdateResult({
      ...result,
      evaluation: metrics,
    });
  };

  const showSentimentCard =
    Boolean(sentiment) &&
    sentiment?.overallTone !== "Disabled" &&
    Boolean(sentiment?.overallTone);

  return (
    <article className="max-w-4xl mx-auto w-full space-y-8 pb-12">
      {/* Document Header, Translation & Exports */}
      <section id="summary" className="scroll-mt-20">
        <div className="flex flex-col gap-5 pb-6 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              {isEditingTitle ? (
                <div className="flex items-center gap-2 max-w-md">
                  <input
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSaveTitle();
                      if (e.key === "Escape") {
                        setTitleDraft(result.title || fileName);
                        setIsEditingTitle(false);
                      }
                    }}
                    aria-label="Meeting title"
                    className="flex-1 h-9 rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-[#2a2a2a] px-3 text-base font-semibold text-[#0d0d0d] dark:text-[#ececec] focus:outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={handleSaveTitle}
                    className="px-3.5 h-9 rounded-lg bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 min-w-0">
                  <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-[#0d0d0d] dark:text-[#ececec] truncate text-balance">
                    {result.title || fileName}
                  </h1>
                  <button
                    type="button"
                    onClick={() => setIsEditingTitle(true)}
                    aria-label="Rename meeting"
                    className="p-1.5 rounded-lg text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer shrink-0"
                  >
                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
                <span>{fileName}</span>
                <span aria-hidden="true"> · </span>
                <span>{formatFileSize(fileSize)}</span>
                <span aria-hidden="true"> · </span>
                <span>Audio: {detectedLanguage}</span>
                <span aria-hidden="true"> · </span>
                <span className="text-[#0d0d0d] dark:text-[#ececec] font-medium">
                  Summary: {summaryLanguage}
                </span>
                <span aria-hidden="true"> · </span>
                <span>{segments.length} turns</span>
                <span aria-hidden="true"> · </span>
                <span>{wordCount.toLocaleString()} words</span>
                {durationSeconds !== undefined && durationSeconds > 0 && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{formatDurationShort(durationSeconds)}</span>
                  </>
                )}
                {audioExtracted && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>Audio extracted</span>
                  </>
                )}
                {noiseReduced && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>Noise reduced</span>
                  </>
                )}
                {processingMs !== undefined && processingMs > 0 && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>
                      Processed in {formatProcessingTime(processingMs)}
                      {chunkCount && chunkCount > 1
                        ? ` (${chunkCount} parallel chunks)`
                        : ""}
                    </span>
                  </>
                )}
                <span aria-hidden="true"> · </span>
                <span>{processedAt}</span>
              </p>
            </div>

            {/* Export & Edit Action Strip */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsEditingMinutes((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isEditingMinutes
                    ? "border-[#0d0d0d] dark:border-white bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d]"
                    : "border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
                }`}
              >
                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                {isEditingMinutes ? "Done Editing" : "Edit Minutes"}
              </button>

              <button
                type="button"
                onClick={handleDownloadSummaryTxt}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                TXT
              </button>

              <button
                type="button"
                onClick={handleDownloadDocx}
                disabled={isExportingDocx}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                {isExportingDocx ? "Preparing..." : "DOCX"}
              </button>

              <button
                type="button"
                onClick={handleDownloadSummaryPdf}
                disabled={isExportingPdf}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#0d0d0d] dark:bg-white text-xs font-semibold text-white dark:text-[#0d0d0d] hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                {isExportingPdf ? "Preparing..." : "PDF"}
              </button>

              <button
                type="button"
                onClick={handleDownloadTranscriptTxt}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Transcript TXT
              </button>
            </div>
          </div>

          {/* Multilingual Translation Bar */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-4 border-t border-neutral-100 dark:border-neutral-800/80">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-neutral-600 dark:text-neutral-400">
                <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Language</span>
              </div>

              {cachedLanguages.length > 1 && (
                <div
                  role="tablist"
                  aria-label="Available summary languages"
                  className="inline-flex flex-wrap rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-100/70 dark:bg-[#1a1a1a] p-0.5"
                >
                  {cachedLanguages.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      role="tab"
                      aria-selected={summaryLanguage === lang}
                      onClick={() => handleSwitchCachedLanguage(lang)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        summaryLanguage === lang
                          ? "bg-white dark:bg-[#2f2f2f] text-[#0d0d0d] dark:text-white shadow-xs"
                          : "text-neutral-600 dark:text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white"
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={translateSelect}
                disabled={isTranslating}
                onChange={(e) => {
                  setTranslateSelect(e.target.value);
                  setTranslateError(null);
                }}
                aria-label="Select target translation language"
                className="h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 text-xs font-medium text-[#0d0d0d] dark:text-[#ececec] focus:outline-none disabled:opacity-60"
              >
                {SUMMARY_LANGUAGE_PRESETS.map((lang) => (
                  <option key={lang} value={lang}>
                    {lang}
                  </option>
                ))}
                <option value="__custom__">Any other language...</option>
              </select>

              {translateSelect === "__custom__" && (
                <input
                  type="text"
                  value={customTargetLang}
                  disabled={isTranslating}
                  onChange={(e) => setCustomTargetLang(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleTranslateSummary();
                    }
                  }}
                  placeholder="Enter any language (e.g., Dutch, Swahili)"
                  aria-label="Custom target language"
                  className="h-8 w-52 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 text-xs text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 focus:outline-none"
                />
              )}

              <button
                type="button"
                onClick={handleTranslateSummary}
                disabled={isTranslating}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isTranslating ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    Translating...
                  </>
                ) : (
                  "Translate"
                )}
              </button>
            </div>
          </div>

          {(translateError || exportError) && (
            <p className="text-xs text-red-600 dark:text-red-400" role="alert">
              {translateError || exportError}
            </p>
          )}
        </div>

        {/* Executive Summary Narrative */}
        <div className="pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              {summaryMode === "short" ? "Executive Summary" : "Detailed Minutes"}
              <span className="ml-2 font-normal text-xs text-neutral-500 dark:text-neutral-400">
                ({summaryLanguage})
              </span>
            </h2>

            <div
              role="tablist"
              aria-label="Summary detail level"
              className="inline-flex rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-100/70 dark:bg-[#1a1a1a] p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={summaryMode === "short"}
                onClick={() => setSummaryMode("short")}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  summaryMode === "short"
                    ? "bg-white dark:bg-[#2f2f2f] text-[#0d0d0d] dark:text-white shadow-xs"
                    : "text-neutral-600 dark:text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white"
                }`}
              >
                Short
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={summaryMode === "detailed"}
                onClick={() => setSummaryMode("detailed")}
                className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  summaryMode === "detailed"
                    ? "bg-white dark:bg-[#2f2f2f] text-[#0d0d0d] dark:text-white shadow-xs"
                    : "text-neutral-600 dark:text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white"
                }`}
              >
                Detailed
              </button>
            </div>
          </div>

          {isEditingMinutes ? (
            <textarea
              rows={summaryMode === "short" ? 4 : 7}
              value={
                summaryMode === "short"
                  ? summary.shortSummary
                  : summary.detailedSummary
              }
              onChange={(e) =>
                updateSummaryField(
                  summaryMode === "short" ? "shortSummary" : "detailedSummary",
                  e.target.value
                )
              }
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3.5 text-sm sm:text-[15px] text-[#0d0d0d] dark:text-[#ececec] leading-relaxed focus:outline-none"
            />
          ) : (
            <p className="text-[15px] sm:text-base text-neutral-800 dark:text-neutral-200 leading-[1.7] whitespace-pre-line">
              {summaryMode === "short"
                ? summary.shortSummary
                : summary.detailedSummary}
            </p>
          )}
        </div>
      </section>

      {/* Key Points & Decisions (Clean Whitespace Two-Column Split) */}
      <div className="pt-8 border-t border-neutral-200 dark:border-neutral-800 grid grid-cols-1 lg:grid-cols-2 gap-8">
        <section>
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Key Discussion Points
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.keyPoints.length}
            </span>
          </div>
          {isEditingMinutes ? (
            <textarea
              rows={5}
              value={summary.keyPoints.join("\n")}
              onChange={(e) => handleListTextChange("keyPoints", e.target.value)}
              placeholder="One point per line"
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-sm text-[#0d0d0d] dark:text-[#ececec] leading-relaxed focus:outline-none"
            />
          ) : summary.keyPoints.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              No key discussion points were identified.
            </p>
          ) : (
            <ul className="space-y-2.5 text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed list-disc pl-5 marker:text-neutral-400">
              {summary.keyPoints.map((point, idx) => (
                <li key={idx}>{point}</li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Decisions Made
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.decisions.length}
            </span>
          </div>
          {isEditingMinutes ? (
            <textarea
              rows={5}
              value={summary.decisions.join("\n")}
              onChange={(e) => handleListTextChange("decisions", e.target.value)}
              placeholder="One decision per line"
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-sm text-[#0d0d0d] dark:text-[#ececec] leading-relaxed focus:outline-none"
            />
          ) : summary.decisions.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              No explicit decisions were recorded.
            </p>
          ) : (
            <ul className="space-y-2.5 text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed list-disc pl-5 marker:text-neutral-400">
              {summary.decisions.map((decision, idx) => (
                <li key={idx}>{decision}</li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Supporting Evidence Links (Explainable Summary) */}
      {summary.evidence && summary.evidence.length > 0 && (
        <section className="pt-8 border-t border-neutral-200 dark:border-neutral-800">
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <div>
              <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
                Supporting Evidence Links
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                Jump directly to the transcript moment backing each summary claim
              </p>
            </div>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.evidence.length}
            </span>
          </div>

          <div className="divide-y divide-neutral-200/80 dark:divide-neutral-800 rounded-xl border border-neutral-200 dark:border-neutral-800 overflow-hidden">
            {summary.evidence.map((ev, idx) => (
              <div
                key={idx}
                className="px-4 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2 hover:bg-neutral-50/60 dark:hover:bg-[#262626] transition-colors"
              >
                <div className="space-y-1 min-w-0">
                  <p className="text-sm font-medium text-[#0d0d0d] dark:text-[#ececec]">
                    {ev.claim}
                  </p>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                    <span className="font-semibold text-neutral-700 dark:text-neutral-300">
                      {ev.speaker}:
                    </span>{" "}
                    &ldquo;{ev.quote}&rdquo;
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleJumpToEvidence(ev.timestamp, ev.quote)}
                  className="self-start font-mono text-[11px] tabular-nums px-2.5 py-1 rounded-md border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#1a1a1a] text-neutral-700 dark:text-neutral-300 hover:text-[#0d0d0d] dark:hover:text-white hover:border-neutral-400 dark:hover:border-neutral-500 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  [{ev.timestamp}] Jump
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Action Items Table */}
      <section
        id="action-items"
        className="scroll-mt-20 pt-8 border-t border-neutral-200 dark:border-neutral-800"
      >
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-baseline gap-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Action Items
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.actionItems.length} assigned
            </span>
          </div>
          {isEditingMinutes && (
            <button
              type="button"
              onClick={handleAddActionItem}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Add Row
            </button>
          )}
        </div>

        {summary.actionItems.length === 0 ? (
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            No explicit action items were mentioned in the transcript.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#1a1a1a] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                  <th className="py-2.5 pl-4 pr-3 w-12 font-mono">#</th>
                  <th className="py-2.5 pr-4">Task</th>
                  <th className="py-2.5 pr-4 w-44">Owner</th>
                  <th className="py-2.5 pr-4 w-40">Deadline</th>
                  {isEditingMinutes && <th className="py-2.5 pr-4 w-10"></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200/80 dark:divide-neutral-800 text-sm">
                {summary.actionItems.map((item, idx) => (
                  <tr
                    key={idx}
                    className="hover:bg-neutral-50/60 dark:hover:bg-[#262626] transition-colors"
                  >
                    <td className="py-3 pl-4 pr-3 font-mono text-xs tabular-nums text-neutral-400 dark:text-neutral-500">
                      {String(idx + 1).padStart(2, "0")}
                    </td>
                    <td className="py-3 pr-4 text-[#0d0d0d] dark:text-[#ececec] font-medium">
                      {isEditingMinutes ? (
                        <input
                          type="text"
                          value={item.task}
                          onChange={(e) =>
                            handleActionItemChange(idx, "task", e.target.value)
                          }
                          className="w-full rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 py-1 text-sm text-[#0d0d0d] dark:text-[#ececec]"
                        />
                      ) : (
                        item.task
                      )}
                    </td>
                    <td className="py-3 pr-4 text-neutral-700 dark:text-neutral-300">
                      {isEditingMinutes ? (
                        <input
                          type="text"
                          value={item.owner}
                          onChange={(e) =>
                            handleActionItemChange(idx, "owner", e.target.value)
                          }
                          className="w-full rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 py-1 text-sm text-[#0d0d0d] dark:text-[#ececec]"
                        />
                      ) : (
                        item.owner
                      )}
                    </td>
                    <td className="py-3 pr-4 font-mono text-xs text-neutral-600 dark:text-neutral-400 tabular-nums">
                      {isEditingMinutes ? (
                        <input
                          type="text"
                          value={item.deadline}
                          onChange={(e) =>
                            handleActionItemChange(
                              idx,
                              "deadline",
                              e.target.value
                            )
                          }
                          className="w-full rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 py-1 text-xs font-mono text-[#0d0d0d] dark:text-[#ececec]"
                        />
                      ) : (
                        item.deadline
                      )}
                    </td>
                    {isEditingMinutes && (
                      <td className="py-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleRemoveActionItem(idx)}
                          aria-label="Remove action item"
                          className="p-1.5 text-neutral-400 hover:text-red-600 dark:hover:text-red-400 rounded cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Speaker Participation Breakdown */}
      {speakerParticipation.length > 0 && (
        <section className="pt-8 border-t border-neutral-200 dark:border-neutral-800">
          <div className="flex items-baseline justify-between gap-2 mb-4">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Speaker Participation
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {speakerParticipation.length} speakers
            </span>
          </div>
          <div className="space-y-3">
            {speakerParticipation.map((sp) => (
              <div key={sp.speaker} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="font-medium text-[#0d0d0d] dark:text-[#ececec] truncate">
                    {sp.speaker}
                  </span>
                  <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400 shrink-0">
                    {sp.share.toFixed(1)}% · {sp.words.toLocaleString()} words · {sp.turns} turns
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#0d0d0d] dark:bg-neutral-200 transition-all duration-300"
                    style={{ width: `${Math.max(2, Math.min(100, sp.share))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Sentiment & Speaker Dynamics */}
      {showSentimentCard && sentiment && (
        <section className="pt-8 border-t border-neutral-200 dark:border-neutral-800">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Sentiment &amp; Speaker Dynamics
            </h3>
            <span className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
              Overall tone: {sentiment.overallTone}
            </span>
          </div>

          {sentiment.summary && (
            <p className="text-[15px] text-neutral-700 dark:text-neutral-300 leading-relaxed mb-4">
              {sentiment.summary}
            </p>
          )}

          {sentiment.speakerSentiments.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#1a1a1a] text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    <th className="py-2.5 pl-4 pr-4 w-40">Speaker</th>
                    <th className="py-2.5 pr-4 w-24 font-mono">Turns</th>
                    <th className="py-2.5 pr-4 w-44">Tone</th>
                    <th className="py-2.5 pr-4">Observation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200/80 dark:divide-neutral-800 text-sm">
                  {sentiment.speakerSentiments.map((sp, idx) => (
                    <tr key={idx}>
                      <td className="py-2.5 pl-4 pr-4 font-medium text-[#0d0d0d] dark:text-[#ececec]">
                        {sp.speaker}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-neutral-600 dark:text-neutral-400">
                        {speakerTurnCounts[sp.speaker] ?? 0}
                      </td>
                      <td className="py-2.5 pr-4 text-neutral-700 dark:text-neutral-300">
                        {sp.tone}
                      </td>
                      <td className="py-2.5 pr-4 text-neutral-600 dark:text-neutral-400">
                        {sp.note}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Unresolved Questions & Next Steps */}
      <div className="pt-8 border-t border-neutral-200 dark:border-neutral-800 grid grid-cols-1 lg:grid-cols-2 gap-8">
        <section>
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Unresolved Questions
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.unresolvedQuestions.length}
            </span>
          </div>
          {isEditingMinutes ? (
            <textarea
              rows={4}
              value={summary.unresolvedQuestions.join("\n")}
              onChange={(e) =>
                handleListTextChange("unresolvedQuestions", e.target.value)
              }
              placeholder="One question per line"
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-sm text-[#0d0d0d] dark:text-[#ececec] leading-relaxed focus:outline-none"
            />
          ) : summary.unresolvedQuestions.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              No unresolved questions were flagged.
            </p>
          ) : (
            <ul className="space-y-2.5 text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed list-disc pl-5 marker:text-neutral-400">
              {summary.unresolvedQuestions.map((question, idx) => (
                <li key={idx}>{question}</li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <div className="flex items-baseline justify-between gap-2 mb-3">
            <h3 className="text-base font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Next Steps
            </h3>
            <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
              {summary.nextSteps.length}
            </span>
          </div>
          {isEditingMinutes ? (
            <textarea
              rows={4}
              value={summary.nextSteps.join("\n")}
              onChange={(e) => handleListTextChange("nextSteps", e.target.value)}
              placeholder="One next step per line"
              className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#2a2a2a] p-3 text-sm text-[#0d0d0d] dark:text-[#ececec] leading-relaxed focus:outline-none"
            />
          ) : summary.nextSteps.length === 0 ? (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">
              No explicit next steps were mentioned.
            </p>
          ) : (
            <ul className="space-y-2.5 text-[15px] text-neutral-800 dark:text-neutral-200 leading-relaxed list-disc pl-5 marker:text-neutral-400">
              {summary.nextSteps.map((step, idx) => (
                <li key={idx}>{step}</li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Grounded Meeting Q&A */}
      <MeetingQA key={result.id} segments={segments} transcript={transcript} />

      {/* Speaker-Wise Transcript */}
      <section
        id="transcript"
        className="scroll-mt-20 pt-8 border-t border-neutral-200 dark:border-neutral-800"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-[#0d0d0d] dark:text-[#ececec]">
              Speaker-Wise Transcript
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums mt-0.5">
              {segments.length} turns · {wordCount.toLocaleString()} words ·{" "}
              {transcript.length.toLocaleString()} characters
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIsEditingTranscript((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isEditingTranscript
                  ? "border-[#0d0d0d] dark:border-white bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d]"
                  : "border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800"
              }`}
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              {isEditingTranscript ? "Save Transcript" : "Edit Transcript"}
            </button>

            <button
              type="button"
              onClick={handleCopyTranscript}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check
                    className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setIsTranscriptOpen((prev) => !prev)}
              aria-expanded={isTranscriptOpen}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-[#1a1a1a] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isTranscriptOpen ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  Collapse
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  Expand
                </>
              )}
            </button>
          </div>
        </div>

        {/* Speaker Rename Bar */}
        {uniqueSpeakers.length > 0 && isTranscriptOpen && (
          <div className="mt-4 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#1a1a1a] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                <Users className="w-3.5 h-3.5" aria-hidden="true" />
                Rename Detected Speakers
              </div>
              <button
                type="button"
                onClick={handleApplySpeakerNames}
                className="px-3 py-1 rounded-lg bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 transition-colors cursor-pointer"
              >
                Apply Names
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {uniqueSpeakers.map((speaker) => (
                <div key={speaker} className="flex items-center gap-2">
                  <span className="text-xs font-mono text-neutral-500 dark:text-neutral-400 shrink-0">
                    {speaker}:
                  </span>
                  <input
                    type="text"
                    value={speakerDrafts[speaker] ?? speaker}
                    onChange={(e) =>
                      setSpeakerDrafts((prev) => ({
                        ...prev,
                        [speaker]: e.target.value,
                      }))
                    }
                    aria-label={`Rename ${speaker}`}
                    className="flex-1 min-w-0 h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 text-xs text-[#0d0d0d] dark:text-[#ececec] focus:outline-none"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {isTranscriptOpen && (
          <div className="mt-5 pt-4 border-t border-neutral-100 dark:border-neutral-800/80 max-h-[30rem] overflow-y-auto workspace-scroll pr-2 space-y-3.5">
            {segments.map((seg) => (
              <div
                key={seg.id}
                id={`transcript-seg-${seg.id}`}
                className={`text-sm leading-relaxed rounded-lg transition-colors ${
                  highlightedSegmentId === seg.id
                    ? "bg-neutral-100 dark:bg-neutral-800/90 px-2.5 py-1.5 -mx-2.5"
                    : ""
                }`}
              >
                {isEditingTranscript ? (
                  <div className="grid grid-cols-1 sm:grid-cols-[88px_150px_1fr] gap-2 items-start">
                    <input
                      type="text"
                      value={seg.timestamp}
                      onChange={(e) =>
                        handleSegmentChange(seg.id, "timestamp", e.target.value)
                      }
                      aria-label="Segment timestamp"
                      className="h-8 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2 font-mono text-xs tabular-nums text-neutral-700 dark:text-neutral-300"
                    />
                    <input
                      type="text"
                      value={seg.speaker}
                      onChange={(e) =>
                        handleSegmentChange(seg.id, "speaker", e.target.value)
                      }
                      aria-label="Segment speaker"
                      className="h-8 rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2 text-xs font-semibold text-[#0d0d0d] dark:text-[#ececec]"
                    />
                    <textarea
                      rows={2}
                      value={seg.text}
                      onChange={(e) =>
                        handleSegmentChange(seg.id, "text", e.target.value)
                      }
                      aria-label="Segment text"
                      className="w-full rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#2a2a2a] px-2.5 py-1.5 text-sm text-neutral-800 dark:text-neutral-200"
                    />
                  </div>
                ) : (
                  <p className="text-neutral-800 dark:text-neutral-200">
                    <span className="font-mono text-xs tabular-nums text-neutral-500 dark:text-neutral-400 mr-2">
                      [{seg.timestamp}]
                    </span>
                    <span className="font-semibold text-[#0d0d0d] dark:text-[#ececec] mr-1.5">
                      {seg.speaker}:
                    </span>
                    <span>{seg.text}</span>
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Synopsis Quality Evaluation Lab */}
      <EvaluationPanel
        key={`eval-${result.id}`}
        transcript={transcript}
        summaryText={`${summary.shortSummary}\n\n${summary.detailedSummary}`}
        savedMetrics={evaluation}
        onSaveMetrics={handleSaveEvaluation}
      />
    </article>
  );
}
