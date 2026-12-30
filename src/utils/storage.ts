import type { MeetingAnalysisResult } from "../types/meeting";

const STORAGE_KEY = "ai_meeting_summarizer_records_v1";
const MAX_SAVED_MEETINGS = 25;

export function createMeetingId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `mtg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function loadSavedMeetings(): MeetingAnalysisResult[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter((item): item is MeetingAnalysisResult => {
        return (
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.fileName === "string" &&
          Boolean(item.summary) &&
          typeof item.transcript === "string"
        );
      })
      .map((item) => {
        const summaryLang = item.summaryLanguage || "English";
        const translations = item.translations || {
          [summaryLang]: {
            summary: item.summary,
            ...(item.sentiment ? { sentiment: item.sentiment } : {}),
          },
        };
        return {
          ...item,
          id: item.id || createMeetingId(),
          summaryLanguage: summaryLang,
          translations,
        };
      });
  } catch {
    return [];
  }
}

export function saveMeetingsToStorage(meetings: MeetingAnalysisResult[]): void {
  if (typeof window === "undefined") return;
  const trimmed = meetings.slice(0, MAX_SAVED_MEETINGS);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // If quota is exceeded, keep trimming oldest records until write succeeds
    let subset = trimmed.slice(0, Math.max(1, Math.floor(trimmed.length / 2)));
    while (subset.length > 0) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(subset));
        return;
      } catch {
        subset = subset.slice(0, subset.length - 1);
      }
    }
  }
}
