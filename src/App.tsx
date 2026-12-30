import { useEffect, useState } from "react";
import { AlertCircle, Menu, PanelLeftOpen } from "lucide-react";
import { UploadDropzone } from "./components/UploadDropzone";
import { ProcessingStepper } from "./components/ProcessingStepper";
import { SummaryDashboard } from "./components/SummaryDashboard";
import { DashboardSidebar } from "./components/DashboardSidebar";
import { DashboardOverviewStrip } from "./components/DashboardOverviewStrip";
import { optimizeAudioForUpload } from "./utils/audioOptimize";
import {
  createMeetingId,
  loadSavedMeetings,
  saveMeetingsToStorage,
} from "./utils/storage";
import type {
  MeetingAnalysisResult,
  MeetingSentiment,
  MeetingSummary,
  ProcessingStage,
  TranscriptSegment,
} from "./types/meeting";

interface AnalyzeApiPayload {
  detectedLanguage: string;
  summaryLanguage?: string;
  noiseReduced?: boolean;
  audioExtracted?: boolean;
  processingMs?: number;
  chunkCount?: number;
  durationSeconds?: number;
  segments: TranscriptSegment[];
  transcript: string;
  summary: MeetingSummary;
  sentiment?: MeetingSentiment;
  fileName: string;
  fileSize: number;
}

const THEME_STORAGE_KEY = "meeting_summarizer_theme";

function loadInitialTheme(): "light" | "dark" {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // Ignore storage access errors
  }
  return "light";
}

async function waitForServerReady(maxAttempts = 6): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const contentType = res.headers.get("content-type") || "";
      if (res.ok && contentType.includes("application/json")) {
        const data = await res.json();
        if (data?.status === "ok") {
          return;
        }
      }
    } catch {
      // Server still booting; retry
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
}

const CHUNKED_UPLOAD_THRESHOLD_BYTES = 15 * 1024 * 1024; // 15 MB
const UPLOAD_CHUNK_SIZE_BYTES = 16 * 1024 * 1024; // 16 MB chunks
const PARALLEL_CHUNK_UPLOADS = 3; // 3-way parallel random-access chunk uploads

function uploadChunkWithProgress(
  uploadId: string,
  chunk: Blob,
  offset: number,
  onChunkLoaded: (loadedBytes: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload/chunk");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Upload-Id", uploadId);
    xhr.setRequestHeader("X-Chunk-Offset", String(offset));

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onChunkLoaded(event.loaded);
      }
    });

    xhr.addEventListener("load", () => {
      const rawText = xhr.responseText || "";
      try {
        const data = JSON.parse(rawText || "{}");
        if (xhr.status >= 200 && xhr.status < 300) {
          onChunkLoaded(chunk.size);
          resolve();
        } else {
          reject(
            new Error(data.error || `Chunk upload failed (HTTP ${xhr.status}).`)
          );
        }
      } catch {
        if (
          rawText.includes("Starting Server") ||
          xhr.status === 502 ||
          xhr.status === 503 ||
          xhr.status === 504
        ) {
          reject(new Error("SERVER_WARMING_UP"));
        } else {
          reject(
            new Error(`Unexpected chunk upload response (HTTP ${xhr.status}).`)
          );
        }
      }
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Network error while uploading recording chunk."));
    });

    xhr.send(chunk);
  });
}

async function abortUploadSession(uploadId: string): Promise<void> {
  try {
    await fetch("/api/upload/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uploadId }),
    });
  } catch {
    // Ignore abort cleanup failure
  }
}

async function sendChunkedAnalyzeRequest(
  file: File,
  language: string,
  targetLanguage: string,
  includeSentiment: boolean,
  enableNoiseReduction: boolean,
  clientNoiseReduced: boolean,
  onProgress: (percent: number) => void,
  onUploadComplete: () => void
): Promise<AnalyzeApiPayload> {
  const initRes = await fetch("/api/upload/init", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type,
    }),
  });
  const initRaw = await initRes.text();
  let initData: { uploadId?: string; error?: string } = {};
  try {
    initData = JSON.parse(initRaw || "{}");
  } catch {
    if (initRaw.includes("Starting Server") || initRes.status >= 502) {
      throw new Error("SERVER_WARMING_UP");
    }
    throw new Error(`Unexpected server response (HTTP ${initRes.status}).`);
  }
  if (!initRes.ok || !initData.uploadId) {
    throw new Error(initData.error || "Failed to initialize upload session.");
  }

  const uploadId = initData.uploadId;
  const tasks: Array<{ index: number; offset: number; end: number }> = [];
  let idx = 0;
  for (let offset = 0; offset < file.size; offset += UPLOAD_CHUNK_SIZE_BYTES) {
    tasks.push({
      index: idx++,
      offset,
      end: Math.min(file.size, offset + UPLOAD_CHUNK_SIZE_BYTES),
    });
  }

  const loadedByChunk = new Array<number>(tasks.length).fill(0);
  const reportTotalProgress = () => {
    const totalLoaded = loadedByChunk.reduce((acc, v) => acc + v, 0);
    onProgress(Math.min(99, Math.round((totalLoaded / file.size) * 100)));
  };

  let cursor = 0;
  let fatalError: unknown = null;

  const worker = async () => {
    while (fatalError === null) {
      const current = cursor++;
      if (current >= tasks.length) return;
      const task = tasks[current];
      const slice = file.slice(task.offset, task.end);

      let lastErr: unknown = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await uploadChunkWithProgress(
            uploadId,
            slice,
            task.offset,
            (loadedBytes) => {
              loadedByChunk[task.index] = loadedBytes;
              reportTotalProgress();
            }
          );
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err instanceof Error && err.message === "SERVER_WARMING_UP") {
            break;
          }
          loadedByChunk[task.index] = 0;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 800));
          }
        }
      }

      if (lastErr !== null) {
        fatalError = lastErr;
        return;
      }
    }
  };

  try {
    const workerCount = Math.min(PARALLEL_CHUNK_UPLOADS, tasks.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (fatalError !== null) {
      throw fatalError;
    }
  } catch (err) {
    await abortUploadSession(uploadId);
    throw err;
  }

  onProgress(100);
  onUploadComplete();

  const analyzeRes = await fetch("/api/analyze-uploaded", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      uploadId,
      fileName: file.name,
      mimeType: file.type,
      language,
      targetLanguage: targetLanguage || "English",
      includeSentiment,
      enableNoiseReduction,
      clientNoiseReduced,
    }),
  });

  const analyzeRaw = await analyzeRes.text();
  let payload: AnalyzeApiPayload & { error?: string };
  try {
    payload = JSON.parse(analyzeRaw || "{}");
  } catch {
    throw new Error(`Unexpected analysis response (HTTP ${analyzeRes.status}).`);
  }

  if (!analyzeRes.ok) {
    throw new Error(
      payload.error ||
        `Processing request failed with status ${analyzeRes.status}.`
    );
  }

  return payload;
}

function sendAnalyzeRequest(
  file: File,
  language: string,
  targetLanguage: string,
  includeSentiment: boolean,
  enableNoiseReduction: boolean,
  clientNoiseReduced: boolean,
  onProgress: (percent: number) => void,
  onUploadComplete: () => void
): Promise<AnalyzeApiPayload> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/analyze");

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        const percent = Math.round((event.loaded / event.total) * 100);
        onProgress(percent);
        if (percent >= 100) {
          onUploadComplete();
        }
      }
    });

    xhr.upload.addEventListener("load", () => {
      onUploadComplete();
    });

    xhr.addEventListener("load", () => {
      const rawText = xhr.responseText || "";
      try {
        const data = JSON.parse(rawText || "{}");
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          reject(
            new Error(
              data.error ||
                `Processing request failed with status ${xhr.status}.`
            )
          );
        }
      } catch {
        if (
          rawText.includes("Starting Server") ||
          xhr.status === 502 ||
          xhr.status === 503 ||
          xhr.status === 504
        ) {
          reject(new Error("SERVER_WARMING_UP"));
        } else if (xhr.status === 413) {
          reject(
            new Error(
              "The recording exceeds the upload size limit (10 GB maximum)."
            )
          );
        } else {
          reject(
            new Error(
              `Unexpected server response (HTTP ${xhr.status}). Please refresh the page and try again.`
            )
          );
        }
      }
    });

    xhr.addEventListener("error", () => {
      reject(
        new Error(
          "Network error while uploading recording. Please check your connection and try again."
        )
      );
    });

    const formData = new FormData();
    formData.append("audio", file);
    formData.append("language", language);
    formData.append("targetLanguage", targetLanguage || "English");
    formData.append("includeSentiment", String(includeSentiment));
    formData.append("enableNoiseReduction", String(enableNoiseReduction));
    formData.append("clientNoiseReduced", String(clientNoiseReduced));
    xhr.send(formData);
  });
}

async function uploadAndAnalyze(
  file: File,
  language: string,
  targetLanguage: string,
  includeSentiment: boolean,
  enableNoiseReduction: boolean,
  clientNoiseReduced: boolean,
  onProgress: (percent: number) => void,
  onUploadComplete: () => void
): Promise<AnalyzeApiPayload> {
  const useChunked = file.size > CHUNKED_UPLOAD_THRESHOLD_BYTES;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      if (useChunked) {
        return await sendChunkedAnalyzeRequest(
          file,
          language,
          targetLanguage,
          includeSentiment,
          enableNoiseReduction,
          clientNoiseReduced,
          onProgress,
          onUploadComplete
        );
      }
      return await sendAnalyzeRequest(
        file,
        language,
        targetLanguage,
        includeSentiment,
        enableNoiseReduction,
        clientNoiseReduced,
        onProgress,
        onUploadComplete
      );
    } catch (err: unknown) {
      const isWarmup =
        err instanceof Error && err.message === "SERVER_WARMING_UP";
      if (isWarmup && attempt < 3) {
        onProgress(0);
        await waitForServerReady(6);
        continue;
      }
      if (isWarmup) {
        throw new Error(
          "The server is still starting up. Please wait 5 seconds and click Transcribe & Summarize again."
        );
      }
      throw err;
    }
  }

  throw new Error("Unable to reach analysis server.");
}

export default function App() {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    loadInitialTheme()
  );
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const [savedMeetings, setSavedMeetings] = useState<MeetingAnalysisResult[]>(
    () => loadSavedMeetings()
  );
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(() => {
    const initial = loadSavedMeetings();
    return initial.length > 0 ? initial[0].id : null;
  });
  const [isUploadVisible, setIsUploadVisible] = useState<boolean>(() => {
    return loadSavedMeetings().length === 0;
  });

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [language, setLanguage] = useState<string>("auto");
  const [targetSummaryLanguage, setTargetSummaryLanguage] =
    useState<string>("English");
  const [enableNoiseReduction, setEnableNoiseReduction] = useState<boolean>(true);
  const [includeSentiment, setIncludeSentiment] = useState<boolean>(true);
  const [stage, setStage] = useState<ProcessingStage>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<string>("dashboard");
  const [navNotice, setNavNotice] = useState<string | null>(null);
  const [expandTranscriptTick, setExpandTranscriptTick] = useState(0);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  useEffect(() => {
    saveMeetingsToStorage(savedMeetings);
  }, [savedMeetings]);

  const activeResult =
    savedMeetings.find((m) => m.id === activeMeetingId) || null;

  const isProcessing =
    stage === "uploading" ||
    stage === "transcribing" ||
    stage === "analysing" ||
    stage === "generating";

  const showComposerView = isUploadVisible || !activeResult || isProcessing;

  const scrollToElement = (id: string, focusSelector?: string) => {
    window.requestAnimationFrame(() => {
      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (focusSelector) {
        window.setTimeout(() => {
          const input = document.querySelector<HTMLElement>(focusSelector);
          input?.focus({ preventScroll: true });
        }, 250);
      }
    });
  };

  const handleNavClick = (
    sectionId:
      | "dashboard"
      | "summary"
      | "action-items"
      | "qa"
      | "transcript"
      | "evaluation",
    label: string
  ) => {
    setActiveNav(sectionId);
    if (sectionId === "dashboard") {
      setNavNotice(null);
      scrollToElement("dashboard");
      return;
    }

    if (!activeResult) {
      setIsUploadVisible(true);
      setNavNotice(
        `Upload and process an audio or video recording above to view ${label}.`
      );
      scrollToElement("upload");
      return;
    }

    setNavNotice(null);
    setIsUploadVisible(false);
    if (sectionId === "transcript") {
      setExpandTranscriptTick((t) => t + 1);
    }
    scrollToElement(
      sectionId,
      sectionId === "qa" ? "#qa-question-input" : undefined
    );
  };

  const handleOpenNewRecording = () => {
    if (isProcessing) return;
    setSelectedFile(null);
    setStage("idle");
    setUploadProgress(0);
    setValidationError(null);
    setApiError(null);
    setNavNotice(null);
    setIsUploadVisible(true);
    setActiveNav("dashboard");
    scrollToElement("upload");
  };

  const handleSelectSavedMeeting = (meeting: MeetingAnalysisResult) => {
    if (isProcessing) return;
    setActiveMeetingId(meeting.id);
    setIsUploadVisible(false);
    setStage("idle");
    setApiError(null);
    setNavNotice(null);
    setActiveNav("summary");
    const scroller = document.getElementById("workspace-scroll-container");
    scroller?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleDeleteSavedMeeting = (id: string) => {
    if (isProcessing) return;
    setSavedMeetings((prev) => {
      const remaining = prev.filter((m) => m.id !== id);
      if (activeMeetingId === id) {
        const nextActive = remaining.length > 0 ? remaining[0].id : null;
        setActiveMeetingId(nextActive);
        if (!nextActive) {
          setIsUploadVisible(true);
        }
      }
      return remaining;
    });
  };

  const handleUpdateActiveResult = (updated: MeetingAnalysisResult) => {
    setSavedMeetings((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item))
    );
  };

  const handleProcessAudio = async () => {
    if (!selectedFile || isProcessing) return;

    const effectiveTargetLang = targetSummaryLanguage.trim() || "English";

    setApiError(null);
    setValidationError(null);
    setUploadProgress(0);
    setStage("uploading");

    let stageTimer1: number | undefined;
    let stageTimer2: number | undefined;

    try {
      const { file: fileToUpload, noiseReduced: clientNoiseReduced } =
        await optimizeAudioForUpload(selectedFile, {
          enableNoiseReduction,
        });

      const analyzed = await uploadAndAnalyze(
        fileToUpload,
        language,
        effectiveTargetLang,
        includeSentiment,
        enableNoiseReduction,
        clientNoiseReduced,
        (pct) => setUploadProgress(pct),
        () => {
          setStage("transcribing");
          stageTimer1 = window.setTimeout(() => {
            setStage((prev) => (prev === "transcribing" ? "analysing" : prev));
          }, 900);
          stageTimer2 = window.setTimeout(() => {
            setStage((prev) => (prev === "analysing" ? "generating" : prev));
          }, 2200);
        }
      );

      const resolvedSummaryLang =
        analyzed.summaryLanguage || effectiveTargetLang;
      const newRecord: MeetingAnalysisResult = {
        id: createMeetingId(),
        title: selectedFile.name.replace(/\.[^/.]+$/, ""),
        fileName: selectedFile.name,
        fileSize: selectedFile.size,
        detectedLanguage: analyzed.detectedLanguage || "English",
        summaryLanguage: resolvedSummaryLang,
        noiseReduced: Boolean(analyzed.noiseReduced ?? clientNoiseReduced),
        audioExtracted: Boolean(analyzed.audioExtracted),
        processingMs: analyzed.processingMs,
        chunkCount: analyzed.chunkCount,
        durationSeconds: analyzed.durationSeconds,
        segments: analyzed.segments || [],
        transcript: analyzed.transcript,
        summary: analyzed.summary,
        sentiment: analyzed.sentiment,
        translations: {
          [resolvedSummaryLang]: {
            summary: analyzed.summary,
            ...(analyzed.sentiment ? { sentiment: analyzed.sentiment } : {}),
          },
        },
        processedAt: new Date().toLocaleString(),
        createdAtIso: new Date().toISOString(),
      };

      setSavedMeetings((prev) => [newRecord, ...prev]);
      setActiveMeetingId(newRecord.id);
      setIsUploadVisible(false);
      setSelectedFile(null);
      setNavNotice(null);
      setActiveNav("summary");
      setStage("completed");
    } catch (err: unknown) {
      setStage("error");
      setApiError(
        err instanceof Error
          ? err.message
          : "An unexpected error occurred while processing the recording."
      );
    } finally {
      if (stageTimer1 !== undefined) window.clearTimeout(stageTimer1);
      if (stageTimer2 !== undefined) window.clearTimeout(stageTimer2);
    }
  };

  return (
    <div className="h-screen overflow-hidden flex bg-white dark:bg-[#212121] text-[#0d0d0d] dark:text-[#ececec]">
      {/* Left Workspace Rail */}
      <DashboardSidebar
        meetings={savedMeetings}
        activeMeetingId={activeMeetingId}
        onSelectMeeting={handleSelectSavedMeeting}
        onDeleteMeeting={handleDeleteSavedMeeting}
        onNewRecording={handleOpenNewRecording}
        isProcessing={isProcessing}
        isCollapsed={isSidebarCollapsed}
        onToggleCollapse={() => setIsSidebarCollapsed((c) => !c)}
        isMobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
        theme={theme}
        onToggleTheme={() =>
          setTheme((prev) => (prev === "dark" ? "light" : "dark"))
        }
      />

      {/* Right Main Canvas */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Three-Zone Official Top Bar */}
        <header className="h-14 shrink-0 border-b border-neutral-200/70 dark:border-neutral-800 bg-white/95 dark:bg-[#212121]/95 backdrop-blur px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Brand Wordmark + Rail Trigger */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsMobileSidebarOpen(true)}
              aria-label="Open meeting library"
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
            >
              <Menu className="w-[18px] h-[18px]" aria-hidden="true" />
            </button>

            {isSidebarCollapsed && (
              <button
                type="button"
                onClick={() => setIsSidebarCollapsed(false)}
                aria-label="Expand sidebar"
                className="hidden lg:inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 cursor-pointer"
              >
                <PanelLeftOpen className="w-[18px] h-[18px]" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() => handleNavClick("dashboard", "Dashboard")}
              className="text-[15px] sm:text-base font-semibold tracking-tight text-[#0d0d0d] dark:text-[#ececec] whitespace-nowrap shrink-0 cursor-pointer"
            >
              AI Meeting Summarizer
            </button>
          </div>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {(
              [
                { id: "dashboard", label: "Dashboard" },
                { id: "summary", label: "Summary" },
                { id: "action-items", label: "Action Items" },
                { id: "qa", label: "Q&A" },
                { id: "transcript", label: "Transcript" },
                { id: "evaluation", label: "Evaluation" },
              ] as const
            ).map((item) => {
              const isActive = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavClick(item.id, item.label)}
                  className={`transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? "text-[#0d0d0d] dark:text-white underline underline-offset-4"
                      : "text-neutral-500 dark:text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white hover:underline underline-offset-4"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleOpenNewRecording}
              disabled={isProcessing}
              className="px-4 py-1.5 rounded-full bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              New Meeting
            </button>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main
          id="workspace-scroll-container"
          className="flex-1 overflow-y-auto workspace-scroll px-4 sm:px-8 py-6 sm:py-8"
        >
          {showComposerView ? (
            <div className="min-h-full flex flex-col justify-between gap-10">
              <div className="my-auto py-4 space-y-6 w-full">
                <UploadDropzone
                  selectedFile={selectedFile}
                  isProcessing={isProcessing}
                  validationError={validationError}
                  language={language}
                  targetSummaryLanguage={targetSummaryLanguage}
                  enableNoiseReduction={enableNoiseReduction}
                  includeSentiment={includeSentiment}
                  hasActiveMeeting={Boolean(activeResult)}
                  onLanguageChange={setLanguage}
                  onTargetSummaryLanguageChange={setTargetSummaryLanguage}
                  onToggleNoiseReduction={setEnableNoiseReduction}
                  onToggleSentiment={setIncludeSentiment}
                  onSelectFile={(file) => {
                    setSelectedFile(file);
                    setApiError(null);
                    setNavNotice(null);
                    if (stage === "error") setStage("idle");
                  }}
                  onValidationError={setValidationError}
                  onSubmit={handleProcessAudio}
                  onCancelUploadView={() => setIsUploadVisible(false)}
                />

                {navNotice && (
                  <p
                    role="status"
                    className="max-w-3xl mx-auto text-center text-xs text-neutral-600 dark:text-neutral-400"
                  >
                    {navNotice}
                  </p>
                )}

                {apiError && (
                  <div
                    role="alert"
                    className="max-w-3xl mx-auto flex items-start gap-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-4 text-sm text-red-900 dark:text-red-200"
                  >
                    <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">Processing failed</p>
                      <p className="mt-1 text-red-800 dark:text-red-300">
                        {apiError}
                      </p>
                    </div>
                  </div>
                )}

                <ProcessingStepper
                  currentStage={stage}
                  uploadProgress={uploadProgress}
                />

                <DashboardOverviewStrip meetings={savedMeetings} />
              </div>

              <footer className="max-w-4xl mx-auto w-full pt-4 border-t border-neutral-200/70 dark:border-neutral-800 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <span>AI-Powered Meeting Summarizer</span>
                <span>
                  10 GB media upload, multilingual minutes, semantic Q&amp;A, evaluation metrics, and PDF/DOCX export
                </span>
              </footer>
            </div>
          ) : (
            <div className="space-y-8">
              <DashboardOverviewStrip meetings={savedMeetings} />

              {stage === "completed" && (
                <ProcessingStepper
                  currentStage={stage}
                  uploadProgress={uploadProgress}
                />
              )}

              {activeResult && (
                <SummaryDashboard
                  result={activeResult}
                  onUpdateResult={handleUpdateActiveResult}
                  forceExpandTranscriptTick={expandTranscriptTick}
                />
              )}

              <footer className="max-w-4xl mx-auto w-full pt-5 border-t border-neutral-200/70 dark:border-neutral-800 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <span>AI-Powered Meeting Summarizer</span>
                <span>
                  10 GB media upload, multilingual minutes, semantic Q&amp;A, evaluation metrics, and PDF/DOCX export
                </span>
              </footer>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
