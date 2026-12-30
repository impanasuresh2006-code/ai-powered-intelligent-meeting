export type ProcessingStage =
  | "idle"
  | "uploading"
  | "transcribing"
  | "analysing"
  | "generating"
  | "completed"
  | "error";

export interface ActionItem {
  task: string;
  owner: string;
  deadline: string;
}

export interface TranscriptSegment {
  id: string;
  timestamp: string;
  speaker: string;
  text: string;
}

export interface SpeakerSentiment {
  speaker: string;
  tone: string;
  note: string;
}

export interface MeetingSentiment {
  overallTone: string;
  summary: string;
  speakerSentiments: SpeakerSentiment[];
}

export interface EvidenceLink {
  claim: string;
  timestamp: string;
  speaker: string;
  quote: string;
}

export interface MeetingSummary {
  shortSummary: string;
  detailedSummary: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: ActionItem[];
  unresolvedQuestions: string[];
  nextSteps: string[];
  evidence?: EvidenceLink[];
}

export interface TranslatedSummaryBundle {
  summary: MeetingSummary;
  sentiment?: MeetingSentiment;
}

export interface EvaluationMetrics {
  wer?: {
    rate: number;
    accuracy: number;
    substitutions: number;
    insertions: number;
    deletions: number;
    referenceWords: number;
    hypothesisWords: number;
  };
  cer?: {
    rate: number;
    referenceChars: number;
  };
  rouge1?: { precision: number; recall: number; f1: number };
  rouge2?: { precision: number; recall: number; f1: number };
  rougeL?: { precision: number; recall: number; f1: number };
  semanticSimilarity?: number | null;
  evaluatedAt: string;
}

export interface MeetingAnalysisResult {
  id: string;
  title?: string;
  fileName: string;
  fileSize: number;
  detectedLanguage: string;
  summaryLanguage: string;
  noiseReduced: boolean;
  audioExtracted?: boolean;
  processingMs?: number;
  chunkCount?: number;
  durationSeconds?: number;
  segments: TranscriptSegment[];
  transcript: string;
  summary: MeetingSummary;
  sentiment?: MeetingSentiment;
  translations?: Record<string, TranslatedSummaryBundle>;
  evaluation?: EvaluationMetrics;
  processedAt: string;
  createdAtIso?: string;
}

export interface QACitation {
  timestamp: string;
  speaker: string;
  quote: string;
}

export interface QAResponse {
  answer: string;
  citations: QACitation[];
  retrievalMode?: "semantic-embedding" | "hybrid-lexical";
}
