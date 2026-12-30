import { Check, Loader2 } from "lucide-react";
import type { ProcessingStage } from "../types/meeting";

interface ProcessingStepperProps {
  currentStage: ProcessingStage;
  uploadProgress: number;
}

const STAGES: { key: ProcessingStage; label: string; stepNumber: string }[] = [
  { key: "uploading", label: "Uploading Media", stepNumber: "01" },
  { key: "transcribing", label: "Transcribing Audio", stepNumber: "02" },
  { key: "analysing", label: "Analysing Meeting", stepNumber: "03" },
  { key: "generating", label: "Generating Minutes", stepNumber: "04" },
  { key: "completed", label: "Completed", stepNumber: "05" },
];

const STAGE_ORDER: Record<ProcessingStage, number> = {
  idle: -1,
  error: -1,
  uploading: 0,
  transcribing: 1,
  analysing: 2,
  generating: 3,
  completed: 4,
};

export function ProcessingStepper({
  currentStage,
  uploadProgress,
}: ProcessingStepperProps) {
  const activeIndex = STAGE_ORDER[currentStage];
  if (activeIndex < 0) return null;

  return (
    <section
      aria-label="Processing progress"
      className="max-w-3xl mx-auto w-full rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-[#1a1a1a] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div>
          <h2 className="text-sm font-semibold text-[#0d0d0d] dark:text-[#ececec]">
            Processing Pipeline
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
            {currentStage === "completed"
              ? "Your recording has been transcribed and summarized."
              : "Keep this window open while your recording is processed."}
          </p>
        </div>
        {currentStage === "uploading" && (
          <span className="font-mono text-xs tabular-nums text-[#0d0d0d] dark:text-[#ececec] font-medium">
            {uploadProgress}% uploaded
          </span>
        )}
      </div>

      <ol className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
        {STAGES.map((stage, index) => {
          const isComplete =
            currentStage === "completed" ? true : index < activeIndex;
          const isCurrent =
            currentStage !== "completed" && index === activeIndex;

          return (
            <li
              key={stage.key}
              className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border transition-colors duration-150 ${
                isCurrent
                  ? "border-[#0d0d0d] dark:border-white bg-white dark:bg-[#2a2a2a] text-[#0d0d0d] dark:text-white"
                  : isComplete
                  ? "border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/30 text-[#0d0d0d] dark:text-[#ececec]"
                  : "border-neutral-200/80 dark:border-neutral-800 bg-transparent text-neutral-400 dark:text-neutral-500"
              }`}
            >
              <div
                className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 font-mono text-[11px] tabular-nums font-medium ${
                  isCurrent
                    ? "bg-[#0d0d0d] dark:bg-white text-white dark:text-[#0d0d0d]"
                    : isComplete
                    ? "bg-emerald-600 text-white"
                    : "bg-neutral-200 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400"
                }`}
              >
                {isComplete ? (
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                ) : isCurrent ? (
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  stage.stepNumber
                )}
              </div>
              <span className="text-xs font-medium leading-tight">
                {stage.label}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
