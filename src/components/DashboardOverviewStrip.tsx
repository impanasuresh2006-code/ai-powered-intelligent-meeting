import type { MeetingAnalysisResult } from "../types/meeting";

interface DashboardOverviewStripProps {
  meetings: MeetingAnalysisResult[];
}

export function DashboardOverviewStrip({
  meetings,
}: DashboardOverviewStripProps) {
  const totalMeetings = meetings.length;
  const totalActionItems = meetings.reduce(
    (acc, m) => acc + (m.summary?.actionItems?.length || 0),
    0
  );
  const totalDecisions = meetings.reduce(
    (acc, m) => acc + (m.summary?.decisions?.length || 0),
    0
  );

  const distinctLanguages = new Set<string>();
  for (const m of meetings) {
    if (m.detectedLanguage) distinctLanguages.add(m.detectedLanguage);
    if (m.summaryLanguage) distinctLanguages.add(m.summaryLanguage);
    if (m.translations) {
      for (const lang of Object.keys(m.translations)) {
        if (lang) distinctLanguages.add(lang);
      }
    }
  }

  const stats = [
    {
      label: "Meetings Analyzed",
      value: totalMeetings,
      sublabel: totalMeetings === 1 ? "Saved in library" : "Saved across sessions",
    },
    {
      label: "Action Items",
      value: totalActionItems,
      sublabel: "Tracked tasks",
    },
    {
      label: "Decisions Logged",
      value: totalDecisions,
      sublabel: "Recorded outcomes",
    },
    {
      label: "Active Languages",
      value: distinctLanguages.size,
      sublabel:
        distinctLanguages.size > 0
          ? Array.from(distinctLanguages).slice(0, 3).join(", ")
          : "Multilingual output",
    },
  ];

  return (
    <section
      id="dashboard"
      aria-label="Workspace summary metrics"
      className="scroll-mt-20 max-w-4xl mx-auto w-full border border-neutral-200/80 dark:border-neutral-800 rounded-2xl bg-neutral-50/70 dark:bg-[#1a1a1a] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-neutral-200/80 dark:divide-neutral-800"
    >
      {stats.map((stat) => (
        <div key={stat.label} className="px-5 py-4 min-w-0">
          <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
            {stat.label}
          </p>
          <p className="mt-1 text-xl font-semibold text-[#0d0d0d] dark:text-[#ececec] font-mono tabular-nums tracking-tight">
            {stat.value}
          </p>
          <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 truncate">
            {stat.sublabel}
          </p>
        </div>
      ))}
    </section>
  );
}
