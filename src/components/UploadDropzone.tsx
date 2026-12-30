import React, { useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  AudioLines,
  FileAudio,
  FileVideo,
  Globe,
  Paperclip,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  SPOKEN_LANGUAGE_OPTIONS,
  SUMMARY_LANGUAGE_PRESETS,
} from "../utils/languages";

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const ALLOWED_EXTENSIONS = [
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".webm",
  ".flac",
  ".aac",
  ".mp4",
  ".mov",
  ".mkv",
  ".avi",
];

interface UploadDropzoneProps {
  selectedFile: File | null;
  isProcessing: boolean;
  validationError: string | null;
  language: string;
  targetSummaryLanguage: string;
  enableNoiseReduction: boolean;
  includeSentiment: boolean;
  hasActiveMeeting: boolean;
  onLanguageChange: (lang: string) => void;
  onTargetSummaryLanguageChange: (lang: string) => void;
  onToggleNoiseReduction: (enabled: boolean) => void;
  onToggleSentiment: (enabled: boolean) => void;
  onSelectFile: (file: File | null) => void;
  onValidationError: (msg: string | null) => void;
  onSubmit: () => void;
  onCancelUploadView?: () => void;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function UploadDropzone({
  selectedFile,
  isProcessing,
  validationError,
  language,
  targetSummaryLanguage,
  enableNoiseReduction,
  includeSentiment,
  hasActiveMeeting,
  onLanguageChange,
  onTargetSummaryLanguageChange,
  onToggleNoiseReduction,
  onToggleSentiment,
  onSelectFile,
  onValidationError,
  onSubmit,
  onCancelUploadView,
}: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const isPresetSummaryLang = SUMMARY_LANGUAGE_PRESETS.includes(
    targetSummaryLanguage
  );
  const [useCustomSummaryLang, setUseCustomSummaryLang] = useState(
    !isPresetSummaryLang && targetSummaryLanguage.trim().length > 0
  );

  const validateAndSetFile = (file: File | undefined) => {
    if (!file) return;
    onValidationError(null);

    const lowerName = file.name.toLowerCase();
    const hasValidExt = ALLOWED_EXTENSIONS.some((ext) =>
      lowerName.endsWith(ext)
    );
    const hasMediaMime =
      file.type.startsWith("audio/") || file.type.startsWith("video/");

    if (!hasValidExt && !hasMediaMime) {
      onSelectFile(null);
      onValidationError(
        `Unsupported file "${file.name}". Please upload an MP3, WAV, M4A, OGG, WEBM, FLAC, MP4, or MOV recording.`
      );
      return;
    }

    if (file.size === 0) {
      onSelectFile(null);
      onValidationError("The selected file is empty (0 bytes).");
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      onSelectFile(null);
      onValidationError(
        `File size (${formatFileSize(file.size)}) exceeds the 10 GB limit. Please select a smaller recording.`
      );
      return;
    }

    onSelectFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isProcessing) return;
    const file = e.dataTransfer.files?.[0];
    validateAndSetFile(file);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isProcessing) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const isSelectedVideo =
    selectedFile &&
    (selectedFile.type.startsWith("video/") ||
      /\.(mp4|mov|mkv|avi)$/i.test(selectedFile.name));

  return (
    <section
      id="upload"
      aria-label="New meeting transcription composer"
      className="scroll-mt-20 max-w-3xl mx-auto w-full"
    >
      {hasActiveMeeting && onCancelUploadView && !isProcessing && (
        <div className="mb-4">
          <button
            type="button"
            onClick={onCancelUploadView}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-[#0d0d0d] dark:hover:text-white transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Back to active meeting</span>
          </button>
        </div>
      )}

      <div className="text-center mb-6">
        <h1 className="text-2xl sm:text-[32px] font-semibold tracking-tight text-[#0d0d0d] dark:text-[#ececec] text-balance leading-tight">
          What meeting are we summarizing today?
        </h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400 max-w-xl mx-auto">
          Attach an audio or video recording up to 10 GB for fast parallel transcription, multilingual minutes, evidence links, and semantic Q&amp;A.
        </p>
      </div>

      {/* ChatGPT-style Unified Composer Card */}
      <div
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        className={`rounded-3xl border bg-white dark:bg-[#2f2f2f] transition-colors duration-150 shadow-[0_2px_14px_rgba(0,0,0,0.05)] dark:shadow-none ${
          isDragging
            ? "border-[#0d0d0d] dark:border-white bg-neutral-50 dark:bg-[#383838]"
            : "border-neutral-200/90 dark:border-neutral-700/80"
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".mp3,.wav,.m4a,.ogg,.webm,.flac,.aac,.mp4,.mov,.mkv,.avi,audio/*,video/*"
          className="hidden"
          disabled={isProcessing}
          onChange={(e) => {
            validateAndSetFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        {/* Dropzone / Attached File Area */}
        <div className="p-4 sm:p-5">
          {selectedFile ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-[#242424] px-4 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-white dark:bg-[#2f2f2f] border border-neutral-200 dark:border-neutral-700 flex items-center justify-center text-[#0d0d0d] dark:text-white shrink-0">
                  {isSelectedVideo ? (
                    <FileVideo className="w-4 h-4" aria-hidden="true" />
                  ) : (
                    <FileAudio className="w-4 h-4" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#0d0d0d] dark:text-[#ececec] truncate">
                    {selectedFile.name}
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono tabular-nums mt-0.5">
                    {formatFileSize(selectedFile.size)} ·{" "}
                    {selectedFile.type ||
                      (isSelectedVideo ? "Video recording" : "Audio recording")}
                  </p>
                </div>
              </div>

              {!isProcessing && (
                <button
                  type="button"
                  onClick={() => {
                    onSelectFile(null);
                    onValidationError(null);
                  }}
                  aria-label="Remove selected file"
                  className="p-2 rounded-lg text-neutral-500 hover:text-[#0d0d0d] dark:text-neutral-400 dark:hover:text-white hover:bg-neutral-200/70 dark:hover:bg-neutral-700 transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          ) : (
            <div
              onClick={() => {
                if (!isProcessing) inputRef.current?.click();
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !isProcessing) {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              aria-label="Attach audio or video recording"
              className={`rounded-2xl border border-dashed px-4 py-7 text-center transition-colors duration-150 ${
                isProcessing
                  ? "border-neutral-200 dark:border-neutral-700 opacity-60 cursor-not-allowed"
                  : isDragging
                  ? "border-[#0d0d0d] dark:border-white bg-neutral-100/70 dark:bg-neutral-800/60 cursor-pointer"
                  : "border-neutral-300 dark:border-neutral-600 hover:border-neutral-400 dark:hover:border-neutral-500 hover:bg-neutral-50/80 dark:hover:bg-[#262626] cursor-pointer"
              }`}
            >
              <p className="text-sm font-medium text-[#0d0d0d] dark:text-[#ececec]">
                Drop a meeting recording here, or click to choose a file
              </p>
              <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                MP3, WAV, M4A, OGG, WEBM, FLAC, MP4, MOV, MKV · Up to 10 GB
              </p>
            </div>
          )}

          {useCustomSummaryLang && (
            <div className="mt-3">
              <input
                type="text"
                value={targetSummaryLanguage}
                disabled={isProcessing}
                onChange={(e) => onTargetSummaryLanguageChange(e.target.value)}
                placeholder="Type custom summary language (e.g., Dutch, Turkish, Swahili)"
                aria-label="Custom summary output language"
                className="w-full h-9 rounded-xl border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-[#242424] px-3.5 text-xs text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-neutral-400 dark:focus:ring-neutral-500"
              />
            </div>
          )}
        </div>

        {/* Bottom Composer Controls Bar */}
        <div className="px-4 py-3 border-t border-neutral-100 dark:border-neutral-700/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-neutral-50 dark:bg-[#242424] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Paperclip className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{selectedFile ? "Replace file" : "Attach media"}</span>
            </button>

            <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-white dark:bg-[#242424]">
              <AudioLines
                className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400 shrink-0"
                aria-hidden="true"
              />
              <label htmlFor="meeting-language" className="sr-only">
                Spoken Audio Language
              </label>
              <select
                id="meeting-language"
                value={language}
                disabled={isProcessing}
                onChange={(e) => onLanguageChange(e.target.value)}
                className="bg-transparent text-xs font-medium text-neutral-700 dark:text-neutral-200 focus:outline-none cursor-pointer"
              >
                {SPOKEN_LANGUAGE_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    className="bg-white dark:bg-[#212121] text-[#0d0d0d] dark:text-[#ececec]"
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-neutral-200 dark:border-neutral-600 bg-white dark:bg-[#242424]">
              <Globe
                className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400 shrink-0"
                aria-hidden="true"
              />
              <label htmlFor="summary-output-language" className="sr-only">
                Summary Output Language
              </label>
              <select
                id="summary-output-language"
                value={
                  useCustomSummaryLang ? "__custom__" : targetSummaryLanguage
                }
                disabled={isProcessing}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__custom__") {
                    setUseCustomSummaryLang(true);
                    if (SUMMARY_LANGUAGE_PRESETS.includes(targetSummaryLanguage)) {
                      onTargetSummaryLanguageChange("");
                    }
                  } else {
                    setUseCustomSummaryLang(false);
                    onTargetSummaryLanguageChange(val);
                  }
                }}
                className="bg-transparent text-xs font-medium text-neutral-700 dark:text-neutral-200 focus:outline-none cursor-pointer"
              >
                {SUMMARY_LANGUAGE_PRESETS.map((lang) => (
                  <option
                    key={lang}
                    value={lang}
                    className="bg-white dark:bg-[#212121] text-[#0d0d0d] dark:text-[#ececec]"
                  >
                    Output: {lang}
                  </option>
                ))}
                <option
                  value="__custom__"
                  className="bg-white dark:bg-[#212121] text-[#0d0d0d] dark:text-[#ececec]"
                >
                  Output: Custom...
                </option>
              </select>
            </div>

            <button
              type="button"
              disabled={isProcessing}
              aria-pressed={enableNoiseReduction}
              onClick={() => onToggleNoiseReduction(!enableNoiseReduction)}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                enableNoiseReduction
                  ? "border-neutral-900 dark:border-neutral-300 bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-950"
                  : "border-neutral-200 dark:border-neutral-600 bg-white dark:bg-[#242424] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700"
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
              <span>Noise Cleanup</span>
            </button>

            <button
              type="button"
              disabled={isProcessing}
              aria-pressed={includeSentiment}
              onClick={() => onToggleSentiment(!includeSentiment)}
              className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                includeSentiment
                  ? "border-neutral-900 dark:border-neutral-300 bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-950"
                  : "border-neutral-200 dark:border-neutral-600 bg-white dark:bg-[#242424] text-neutral-600 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700"
              }`}
            >
              <span>Speaker Tone</span>
            </button>
          </div>

          <button
            type="button"
            disabled={!selectedFile || isProcessing}
            onClick={onSubmit}
            className="inline-flex items-center gap-2 h-9 px-4 rounded-full bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d] text-xs font-semibold hover:bg-neutral-800 dark:hover:bg-neutral-200 disabled:bg-neutral-200 dark:disabled:bg-neutral-700 disabled:text-neutral-400 dark:disabled:text-neutral-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <span>{isProcessing ? "Processing..." : "Transcribe & Summarize"}</span>
            <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="mt-3 text-center text-[11px] text-neutral-500 dark:text-neutral-400">
        Stateless inference · Audio extracted and cleaned on-server · Temporary uploads deleted after analysis
      </p>

      {validationError && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs sm:text-sm text-red-800 dark:text-red-200"
        >
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
          <span>{validationError}</span>
        </div>
      )}
    </section>
  );
}
