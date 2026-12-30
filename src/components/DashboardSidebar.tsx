import { useMemo, useState } from "react";
import {
  FolderOpen,
  Moon,
  PanelLeftClose,
  Search,
  SquarePen,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { MeetingAnalysisResult } from "../types/meeting";

interface DashboardSidebarProps {
  meetings: MeetingAnalysisResult[];
  activeMeetingId: string | null;
  onSelectMeeting: (meeting: MeetingAnalysisResult) => void;
  onDeleteMeeting: (id: string) => void;
  onNewRecording: () => void;
  isProcessing: boolean;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isMobileOpen: boolean;
  onCloseMobile: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

function getDateBucket(iso?: string): "Today" | "Previous 7 Days" | "Earlier" {
  if (!iso) return "Earlier";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Earlier";

  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const diffMs = startOfToday - date.getTime();

  if (diffMs <= 0) return "Today";
  if (diffMs <= 6 * 24 * 60 * 60 * 1000) return "Previous 7 Days";
  return "Earlier";
}

export function DashboardSidebar({
  meetings,
  activeMeetingId,
  onSelectMeeting,
  onDeleteMeeting,
  onNewRecording,
  isProcessing,
  isCollapsed,
  onToggleCollapse,
  isMobileOpen,
  onCloseMobile,
  theme,
  onToggleTheme,
}: DashboardSidebarProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [languageFilter, setLanguageFilter] = useState("all");

  const availableLanguages = useMemo(() => {
    const langs = new Set<string>();
    for (const m of meetings) {
      if (m.detectedLanguage) langs.add(m.detectedLanguage);
      if (m.summaryLanguage) langs.add(m.summaryLanguage);
      if (m.translations) {
        for (const key of Object.keys(m.translations)) {
          if (key) langs.add(key);
        }
      }
    }
    return Array.from(langs).sort((a, b) => a.localeCompare(b));
  }, [meetings]);

  const filteredMeetings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return meetings.filter((m) => {
      if (languageFilter !== "all") {
        const hasLang =
          m.detectedLanguage === languageFilter ||
          m.summaryLanguage === languageFilter ||
          Boolean(m.translations?.[languageFilter]);
        if (!hasLang) return false;
      }

      if (!q) return true;
      const titleText = (m.title || m.fileName).toLowerCase();
      const shortText = (m.summary?.shortSummary || "").toLowerCase();
      return (
        titleText.includes(q) ||
        shortText.includes(q) ||
        m.detectedLanguage.toLowerCase().includes(q) ||
        m.summaryLanguage.toLowerCase().includes(q)
      );
    });
  }, [meetings, searchQuery, languageFilter]);

  const groupedMeetings = useMemo(() => {
    const groups: Record<"Today" | "Previous 7 Days" | "Earlier", MeetingAnalysisResult[]> = {
      Today: [],
      "Previous 7 Days": [],
      Earlier: [],
    };
    for (const m of filteredMeetings) {
      groups[getDateBucket(m.createdAtIso)].push(m);
    }
    return (
      ["Today", "Previous 7 Days", "Earlier"] as const
    )
      .map((label) => ({ label, items: groups[label] }))
      .filter((g) => g.items.length > 0);
  }, [filteredMeetings]);

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#f9f9f9] dark:bg-[#171717] text-[#0d0d0d] dark:text-[#ececec] border-r border-neutral-200/80 dark:border-neutral-800">
      {/* Rail Top Bar */}
      <div className="h-14 px-3 flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="Collapse sidebar"
          className="hidden lg:inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 hover:text-neutral-950 dark:hover:text-white transition-colors cursor-pointer"
        >
          <PanelLeftClose className="w-[18px] h-[18px]" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 cursor-pointer"
        >
          <X className="w-[18px] h-[18px]" aria-hidden="true" />
        </button>

        <button
          type="button"
          onClick={() => {
            onNewRecording();
            onCloseMobile();
          }}
          disabled={isProcessing}
          className="flex-1 inline-flex items-center justify-between gap-2 h-9 px-3 rounded-lg text-sm font-medium text-[#0d0d0d] dark:text-[#ececec] hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
        >
          <span>New meeting</span>
          <SquarePen className="w-4 h-4 text-neutral-600 dark:text-neutral-400 shrink-0" aria-hidden="true" />
        </button>
      </div>

      {/* Search & Filter */}
      <div className="px-3 pb-3 space-y-2 shrink-0">
        <div className="relative">
          <Search
            className="w-3.5 h-3.5 text-neutral-400 dark:text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search meetings"
            aria-label="Search saved meetings"
            className="w-full h-9 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#212121] pl-8 pr-3 text-xs text-[#0d0d0d] dark:text-[#ececec] placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus:ring-1 focus:ring-neutral-400 dark:focus:ring-neutral-600"
          />
        </div>

        {availableLanguages.length > 0 && (
          <select
            value={languageFilter}
            onChange={(e) => setLanguageFilter(e.target.value)}
            aria-label="Filter meetings by language"
            className="w-full h-8 rounded-lg border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#212121] px-2.5 text-xs text-neutral-700 dark:text-neutral-300 focus:outline-none focus:ring-1 focus:ring-neutral-400 dark:focus:ring-neutral-600"
          >
            <option value="all">All languages ({meetings.length})</option>
            {availableLanguages.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Meeting History List */}
      <div className="flex-1 overflow-y-auto workspace-scroll px-2 py-1 space-y-4">
        {meetings.length === 0 ? (
          <div className="py-10 px-4 text-center">
            <FolderOpen
              className="w-5 h-5 text-neutral-400 dark:text-neutral-500 mx-auto mb-2.5"
              aria-hidden="true"
            />
            <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              No saved meetings yet
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
              Transcribed meetings appear here for translation, Q&amp;A, and export.
            </p>
          </div>
        ) : filteredMeetings.length === 0 ? (
          <p className="py-8 text-center text-xs text-neutral-500 dark:text-neutral-400">
            No matching meetings.
          </p>
        ) : (
          groupedMeetings.map((group) => (
            <div key={group.label}>
              <p className="px-2.5 pb-1.5 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                {group.label}
              </p>
              <ul className="space-y-0.5">
                {group.items.map((meeting) => {
                  const isSelected = meeting.id === activeMeetingId;
                  const displayTitle = meeting.title?.trim() || meeting.fileName;
                  const actionCount = meeting.summary?.actionItems?.length || 0;

                  return (
                    <li
                      key={meeting.id}
                      className={`group relative flex items-center rounded-lg transition-colors duration-150 ${
                        isSelected
                          ? "bg-[#ececec] dark:bg-[#212121]"
                          : "hover:bg-neutral-200/60 dark:hover:bg-[#212121]/70"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectMeeting(meeting);
                          onCloseMobile();
                        }}
                        className="flex-1 min-w-0 px-2.5 py-2 text-left cursor-pointer"
                      >
                        <p className="text-[13px] font-medium text-[#0d0d0d] dark:text-[#ececec] truncate pr-6">
                          {displayTitle}
                        </p>
                        <p className="mt-0.5 text-[11px] text-neutral-500 dark:text-neutral-400 font-mono tabular-nums truncate">
                          {meeting.summaryLanguage} · {actionCount} tasks
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteMeeting(meeting.id);
                        }}
                        aria-label={`Delete ${displayTitle}`}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-neutral-400 dark:text-neutral-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-600 dark:hover:text-red-400 hover:bg-neutral-300/50 dark:hover:bg-neutral-700/60 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>

      {/* Bottom Workspace Utility Row */}
      <div className="p-3 border-t border-neutral-200/80 dark:border-neutral-800 shrink-0 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[#0d0d0d] dark:text-[#ececec] truncate">
            Workspace Library
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-400 font-mono tabular-nums">
            {meetings.length} {meetings.length === 1 ? "meeting" : "meetings"} saved
          </p>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={
            theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
          }
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-[#212121] text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors cursor-pointer shrink-0"
        >
          {theme === "dark" ? (
            <>
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Light</span>
            </>
          ) : (
            <>
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Dark</span>
            </>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Collapsible Rail */}
      <aside
        aria-label="Saved meetings library"
        className={`hidden lg:block shrink-0 transition-[width] duration-200 overflow-hidden h-full ${
          isCollapsed ? "w-0 border-r-0" : "w-[264px]"
        }`}
      >
        <div className="w-[264px] h-full">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {isMobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            aria-label="Saved meetings library"
            className="relative z-10 w-[280px] max-w-[85vw] h-full shadow-xl"
          >
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
