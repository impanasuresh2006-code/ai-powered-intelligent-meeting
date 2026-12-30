import "dotenv/config";
import express from "express";
import type { Request, Response, NextFunction } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import os from "os";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { FileState, GoogleGenAI, createPartFromUri } from "@google/genai";
import PDFDocument from "pdfkit";
import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB max media upload
const INLINE_MEDIA_MAX_BYTES = 10 * 1024 * 1024; // 10 MB inline audio threshold
const CHUNK_SPLIT_DURATION_SECONDS = 240; // 4-minute chunks for faster parallel transcription
const LONG_MEETING_THRESHOLD_SECONDS = 300; // >5 min triggers parallel chunked pipeline
const MAX_PARALLEL_CHUNKS = 6;

const UPLOAD_TMP_DIR = path.join(os.tmpdir(), "ai-meeting-uploads");
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

const ALLOWED_EXTENSIONS = new Set([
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
  ".mpeg",
  ".mpga",
]);

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".mp3": "audio/mp3",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mpeg": "audio/mpeg",
  ".mpga": "audio/mpeg",
};

interface ActionItem {
  task: string;
  owner: string;
  deadline: string;
}

interface TranscriptSegment {
  id: string;
  timestamp: string;
  speaker: string;
  text: string;
}

interface SpeakerSentiment {
  speaker: string;
  tone: string;
  note: string;
}

interface MeetingSentiment {
  overallTone: string;
  summary: string;
  speakerSentiments: SpeakerSentiment[];
}

interface EvidenceLink {
  claim: string;
  timestamp: string;
  speaker: string;
  quote: string;
}

interface MeetingSummary {
  shortSummary: string;
  detailedSummary: string;
  keyPoints: string[];
  decisions: string[];
  actionItems: ActionItem[];
  unresolvedQuestions: string[];
  nextSteps: string[];
  evidence: EvidenceLink[];
}

interface QACitation {
  timestamp: string;
  speaker: string;
  quote: string;
}

// Fast binary presence check cached at startup
let hasFfmpegCache: boolean | null = null;
async function isFfmpegAvailable(): Promise<boolean> {
  if (hasFfmpegCache !== null) return hasFfmpegCache;
  try {
    await execFileAsync("ffmpeg", ["-version"], { timeout: 5000 });
    hasFfmpegCache = true;
  } catch {
    hasFfmpegCache = false;
  }
  return hasFfmpegCache;
}

function getGenAIClient(timeoutMs = 90000): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "API key is not configured. Please set GEMINI_API_KEY in the Secrets panel."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function extractReadableError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const raw = err.message || fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) {
      return String(parsed.error.message);
    }
  } catch {
    // Not JSON, return raw text
  }
  return raw;
}

function isTransientError(err: unknown): boolean {
  const msg = extractReadableError(err, "").toLowerCase();
  return (
    msg.includes("high demand") ||
    msg.includes("unavailable") ||
    msg.includes("temporarily") ||
    msg.includes("resource_exhausted") ||
    msg.includes("429") ||
    msg.includes("503") ||
    msg.includes("timeout") ||
    msg.includes("abort")
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

// Fast structured JSON helper using modern Gemini Interactions API (`store: false` for privacy)
async function callFastJsonInteraction(params: {
  ai: GoogleGenAI;
  input: string | Array<Record<string, unknown>>;
  systemInstruction: string;
  schema?: Record<string, unknown>;
  preferModel?: "gemini-3.5-flash-lite" | "gemini-helium";
  thinkingLevel?: "minimal" | "low";
}): Promise<string> {
  const {
    ai,
    input,
    systemInstruction,
    schema,
    preferModel = "gemini-3.5-flash-lite",
    thinkingLevel = "minimal",
  } = params;

  const fallbackModel =
    preferModel === "gemini-3.5-flash-lite"
      ? "gemini-helium"
      : "gemini-3.5-flash-lite";

  const execute = async (model: string) => {
    const responseFormat = schema
      ? {
          type: "text" as const,
          mime_type: "application/json" as const,
          schema,
        }
      : {
          type: "text" as const,
          mime_type: "application/json" as const,
        };

    const interaction = await ai.interactions.create({
      model,
      input: input as never,
      system_instruction: systemInstruction,
      response_format: responseFormat as never,
      generation_config: {
        thinking_level: thinkingLevel,
      },
      store: false,
    });

    const text = (interaction.output_text ?? "").trim();
    if (!text) {
      throw new Error(`Empty response returned by ${model}.`);
    }
    return text;
  };

  try {
    return await execute(preferModel);
  } catch (primaryErr: unknown) {
    console.warn(
      `Primary model ${preferModel} failed:`,
      extractReadableError(primaryErr, "unknown")
    );
    return await execute(fallbackModel);
  }
}

function parseTimestampToSeconds(ts: string): number {
  const parts = String(ts || "00:00")
    .trim()
    .split(":")
    .map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function formatSecondsToTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function normalizeSegments(
  rawSegments: unknown,
  fallbackTranscript = "",
  offsetSeconds = 0
): TranscriptSegment[] {
  if (Array.isArray(rawSegments) && rawSegments.length > 0) {
    const cleaned = rawSegments
      .map((seg, idx) => {
        const record = (seg ?? {}) as Record<string, unknown>;
        const text = String(record.text ?? "").trim();
        if (!text) return null;
        const rawTs = String(record.timestamp ?? "00:00").trim() || "00:00";
        const adjustedTs =
          offsetSeconds > 0
            ? formatSecondsToTimestamp(parseTimestampToSeconds(rawTs) + offsetSeconds)
            : rawTs;
        return {
          id: `seg-${idx + 1}`,
          timestamp: adjustedTs,
          speaker: String(record.speaker ?? "").trim() || "Speaker 1",
          text,
        };
      })
      .filter((item): item is TranscriptSegment => item !== null);
    if (cleaned.length > 0) return cleaned;
  }

  const trimmed = fallbackTranscript.trim();
  if (!trimmed) return [];

  return trimmed
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, idx) => {
      const match = line.match(/^\[([^\]]+)\]\s*([^:]{1,40}):\s*(.+)$/);
      if (match) {
        const baseSec = parseTimestampToSeconds(match[1].trim());
        return {
          id: `seg-${idx + 1}`,
          timestamp:
            offsetSeconds > 0
              ? formatSecondsToTimestamp(baseSec + offsetSeconds)
              : match[1].trim(),
          speaker: match[2].trim(),
          text: match[3].trim(),
        };
      }
      return {
        id: `seg-${idx + 1}`,
        timestamp: formatSecondsToTimestamp(offsetSeconds),
        speaker: "Speaker 1",
        text: line,
      };
    });
}

function formatTranscriptFromSegments(segments: TranscriptSegment[]): string {
  return segments
    .map((seg) => `[${seg.timestamp}] ${seg.speaker}: ${seg.text}`)
    .join("\n");
}

function normalizeSummary(
  raw: Partial<MeetingSummary> | undefined
): MeetingSummary {
  const s = raw ?? {};
  const shortSummary =
    String(s.shortSummary ?? "").trim() ||
    String((s as Record<string, unknown>).executiveSummary ?? "").trim() ||
    "No short summary generated.";
  const detailedSummary =
    String(s.detailedSummary ?? "").trim() || shortSummary;

  return {
    shortSummary,
    detailedSummary,
    keyPoints: Array.isArray(s.keyPoints)
      ? s.keyPoints.map((x) => String(x).trim()).filter(Boolean)
      : [],
    decisions: Array.isArray(s.decisions)
      ? s.decisions.map((x) => String(x).trim()).filter(Boolean)
      : [],
    actionItems: Array.isArray(s.actionItems)
      ? s.actionItems
          .map((item) => ({
            task: String(item?.task ?? "").trim(),
            owner: String(item?.owner || "Not specified").trim() || "Not specified",
            deadline:
              String(item?.deadline || "Not specified").trim() || "Not specified",
          }))
          .filter((item) => item.task.length > 0)
      : [],
    unresolvedQuestions: Array.isArray(s.unresolvedQuestions)
      ? s.unresolvedQuestions.map((x) => String(x).trim()).filter(Boolean)
      : [],
    nextSteps: Array.isArray(s.nextSteps)
      ? s.nextSteps.map((x) => String(x).trim()).filter(Boolean)
      : [],
    evidence: Array.isArray(s.evidence)
      ? s.evidence
          .map((ev) => ({
            claim: String(ev?.claim ?? "").trim(),
            timestamp: String(ev?.timestamp ?? "00:00").trim() || "00:00",
            speaker: String(ev?.speaker ?? "Speaker 1").trim() || "Speaker 1",
            quote: String(ev?.quote ?? "").trim(),
          }))
          .filter((ev) => ev.claim.length > 0 && ev.quote.length > 0)
      : [],
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

function lexicalScore(queryTerms: string[], text: string): number {
  if (queryTerms.length === 0) return 0;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const term of queryTerms) {
    if (lower.includes(term)) hits += 1;
  }
  return hits / queryTerms.length;
}

// Hybrid Semantic Embedding + Lexical RAG retrieval (Synopsis Module 6)
async function retrieveRelevantSegmentsSemantic(
  ai: GoogleGenAI,
  question: string,
  segments: TranscriptSegment[],
  maxResults = 14
): Promise<{
  segments: TranscriptSegment[];
  retrievalMode: "semantic-embedding" | "hybrid-lexical";
}> {
  if (segments.length <= maxResults) {
    return { segments, retrievalMode: "hybrid-lexical" };
  }

  const stopWords = new Set([
    "what", "who", "when", "where", "why", "how", "did", "does", "the", "and",
    "for", "with", "was", "were", "are", "this", "that", "about", "from", "into",
    "meeting", "said",
  ]);
  const queryTerms = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !stopWords.has(w));

  // Limit embedding batch size for speed on very long meetings
  const candidatePool =
    segments.length <= 96
      ? segments.map((seg, index) => ({ seg, index }))
      : segments
          .map((seg, index) => ({
            seg,
            index,
            lex: lexicalScore(queryTerms, `${seg.speaker} ${seg.text}`),
          }))
          .sort((a, b) => b.lex - a.lex || a.index - b.index)
          .slice(0, 64)
          .map(({ seg, index }) => ({ seg, index }));

  const embedTextsIndividually = async (texts: string[]): Promise<number[][]> => {
    const vectors: number[][] = new Array(texts.length);
    let cursor = 0;
    const workerCount = Math.min(8, texts.length);
    const worker = async () => {
      while (cursor < texts.length) {
        const idx = cursor++;
        const res = await ai.models.embedContent({
          model: "gemini-embedding-2",
          contents: texts[idx],
        });
        vectors[idx] = res.embeddings?.[0]?.values ?? [];
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return vectors;
  };

  try {
    const textsToEmbed = [
      question,
      ...candidatePool.map(
        ({ seg }) => `[${seg.timestamp}] ${seg.speaker}: ${seg.text}`
      ),
    ];
    const vectors = await embedTextsIndividually(textsToEmbed);
    const queryVec = vectors[0];
    if (queryVec && queryVec.length > 0 && vectors.length === textsToEmbed.length) {
      const scored = candidatePool.map((item, i) => {
        const segVec = vectors[i + 1] ?? [];
        const sem = cosineSimilarity(queryVec, segVec);
        const lex = lexicalScore(
          queryTerms,
          `${item.seg.speaker} ${item.seg.text}`
        );
        return {
          ...item,
          score: sem * 0.78 + lex * 0.22,
        };
      });
      scored.sort((a, b) => b.score - a.score || a.index - b.index);
      const top = scored.slice(0, maxResults).sort((a, b) => a.index - b.index);
      return {
        segments: top.map((t) => t.seg),
        retrievalMode: "semantic-embedding",
      };
    }
  } catch (err) {
    console.warn(
      "Semantic embedding retrieval fell back to lexical scoring:",
      extractReadableError(err, "unknown")
    );
  }

  const fallbackScored = segments.map((seg, index) => ({
    seg,
    index,
    score: lexicalScore(queryTerms, `${seg.speaker} ${seg.text}`),
  }));
  fallbackScored.sort((a, b) => b.score - a.score || a.index - b.index);
  const top = fallbackScored
    .slice(0, maxResults)
    .sort((a, b) => a.index - b.index);
  return {
    segments: top.map((item) => item.seg),
    retrievalMode: "hybrid-lexical",
  };
}

// ---------- Evaluation Metrics (WER, CER, ROUGE-1/2/L, Embedding Similarity) ----------

function tokenizeNormalized(text: string): string[] {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function levenshteinWithOps<T>(
  ref: T[],
  hyp: T[]
): { distance: number; substitutions: number; insertions: number; deletions: number } {
  const m = ref.length;
  const n = hyp.length;
  if (m === 0) return { distance: n, substitutions: 0, insertions: n, deletions: 0 };
  if (n === 0) return { distance: m, substitutions: 0, insertions: 0, deletions: m };

  // Limit memory for huge transcripts (> 3000 tokens) by sampling or rolling row
  if (m * n > 9_000_000) {
    let prev = new Array<number>(n + 1);
    let curr = new Array<number>(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      for (let j = 1; j <= n; j++) {
        const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      }
      [prev, curr] = [curr, prev];
    }
    return { distance: prev[n], substitutions: prev[n], insertions: 0, deletions: 0 };
  }

  const dp: Uint32Array[] = Array.from(
    { length: m + 1 },
    () => new Uint32Array(n + 1)
  );
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      const del = dp[i - 1][j] + 1;
      const ins = dp[i][j - 1] + 1;
      const sub = dp[i - 1][j - 1] + cost;
      dp[i][j] = Math.min(del, ins, sub);
    }
  }

  let i = m;
  let j = n;
  let substitutions = 0;
  let insertions = 0;
  let deletions = 0;

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      if (dp[i][j] === dp[i - 1][j - 1] + cost) {
        if (cost === 1) substitutions++;
        i--;
        j--;
        continue;
      }
    }
    if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
      deletions++;
      i--;
    } else {
      insertions++;
      j--;
    }
  }

  return { distance: dp[m][n], substitutions, insertions, deletions };
}

function computeRougeN(
  refTokens: string[],
  hypTokens: string[],
  n: number
): { precision: number; recall: number; f1: number } {
  if (refTokens.length < n || hypTokens.length < n) {
    return { precision: 0, recall: 0, f1: 0 };
  }
  const makeCounts = (tokens: string[]) => {
    const map = new Map<string, number>();
    for (let i = 0; i <= tokens.length - n; i++) {
      const gram = tokens.slice(i, i + n).join(" ");
      map.set(gram, (map.get(gram) || 0) + 1);
    }
    return map;
  };
  const refMap = makeCounts(refTokens);
  const hypMap = makeCounts(hypTokens);
  let overlap = 0;
  let refTotal = 0;
  let hypTotal = 0;
  for (const count of refMap.values()) refTotal += count;
  for (const [gram, hCount] of hypMap.entries()) {
    hypTotal += hCount;
    overlap += Math.min(hCount, refMap.get(gram) || 0);
  }
  const precision = hypTotal ? overlap / hypTotal : 0;
  const recall = refTotal ? overlap / refTotal : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

function computeRougeL(
  refTokens: string[],
  hypTokens: string[]
): { precision: number; recall: number; f1: number } {
  const m = refTokens.length;
  const n = hypTokens.length;
  if (m === 0 || n === 0) return { precision: 0, recall: 0, f1: 0 };

  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (refTokens[i - 1] === hypTokens[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = Math.max(prev[j], curr[j - 1]);
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  const lcs = prev[n];
  const precision = lcs / n;
  const recall = lcs / m;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

// ---------- FFmpeg Preprocessing & Segmentation ----------

async function probeMediaDuration(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        filePath,
      ],
      { timeout: 15000 }
    );
    const val = parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

async function preprocessWithFfmpeg(params: {
  inputPath: string;
  originalName: string;
  fileSize: number;
  enableNoiseReduction: boolean;
  workDir: string;
}): Promise<{
  audioPath: string;
  mimeType: string;
  durationSeconds: number;
  extracted: boolean;
  noiseReduced: boolean;
  chunks: Array<{ path: string; offsetSeconds: number }>;
}> {
  const { inputPath, originalName, fileSize, enableNoiseReduction, workDir } = params;
  const ext = path.extname(originalName).toLowerCase();
  const isVideo = /\.(mp4|mov|mkv|avi|webm|mpeg)$/i.test(ext);
  const canUseFfmpeg = await isFfmpegAvailable();

  if (!canUseFfmpeg) {
    return {
      audioPath: inputPath,
      mimeType: EXTENSION_MIME_MAP[ext] || "audio/mp3",
      durationSeconds: 0,
      extracted: false,
      noiseReduced: false,
      chunks: [{ path: inputPath, offsetSeconds: 0 }],
    };
  }

  const durationSeconds = await probeMediaDuration(inputPath);
  const needsOptimization =
    isVideo ||
    enableNoiseReduction ||
    fileSize > 3 * 1024 * 1024 ||
    durationSeconds > LONG_MEETING_THRESHOLD_SECONDS;

  if (!needsOptimization) {
    return {
      audioPath: inputPath,
      mimeType: EXTENSION_MIME_MAP[ext] || "audio/mp3",
      durationSeconds,
      extracted: false,
      noiseReduced: false,
      chunks: [{ path: inputPath, offsetSeconds: 0 }],
    };
  }

  // Single-pass FFmpeg encode + segment when duration already exceeds chunk threshold
  const preKnowsLong = durationSeconds > LONG_MEETING_THRESHOLD_SECONDS;
  const chunkPattern = path.join(workDir, "chunk_%03d.mp3");
  const compressedMp3 = path.join(workDir, "speech_clean.mp3");
  const baseArgs: string[] = [
    "-y",
    "-threads", "0",
    "-i", inputPath,
    "-vn",
    "-ac", "1",
    "-ar", "16000",
  ];
  if (enableNoiseReduction) {
    // Fast speech-band cleanup (high-pass rumble + low-pass hiss removal, ~33% faster than afftdn)
    baseArgs.push("-af", "highpass=f=80,lowpass=f=7600");
  }
  baseArgs.push("-c:a", "libmp3lame", "-b:a", "24k");

  if (preKnowsLong) {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          ...baseArgs,
          "-f", "segment",
          "-segment_time", String(CHUNK_SPLIT_DURATION_SECONDS),
          chunkPattern,
        ],
        { timeout: 300000 }
      );
      const files = (await fs.promises.readdir(workDir))
        .filter((f) => /^chunk_\d{3}\.mp3$/.test(f))
        .sort();
      if (files.length > 0) {
        return {
          audioPath: path.join(workDir, files[0]),
          mimeType: "audio/mp3",
          durationSeconds,
          extracted: true,
          noiseReduced: enableNoiseReduction,
          chunks: files.map((file, idx) => ({
            path: path.join(workDir, file),
            offsetSeconds: idx * CHUNK_SPLIT_DURATION_SECONDS,
          })),
        };
      }
    } catch (err) {
      console.warn(
        "Single-pass FFmpeg segment failed, falling back to single encode:",
        extractReadableError(err, "unknown")
      );
    }
  }

  try {
    await execFileAsync("ffmpeg", [...baseArgs, compressedMp3], {
      timeout: 300000,
    });
  } catch (err) {
    console.warn(
      "FFmpeg filtered pass failed, retrying plain speech extraction:",
      extractReadableError(err, "unknown")
    );
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-threads", "0",
          "-i", inputPath,
          "-vn",
          "-ac", "1",
          "-ar", "16000",
          "-c:a", "libmp3lame",
          "-b:a", "24k",
          compressedMp3,
        ],
        { timeout: 300000 }
      );
    } catch {
      return {
        audioPath: inputPath,
        mimeType: EXTENSION_MIME_MAP[ext] || "audio/mp3",
        durationSeconds,
        extracted: false,
        noiseReduced: false,
        chunks: [{ path: inputPath, offsetSeconds: 0 }],
      };
    }
  }

  const finalDuration =
    durationSeconds > 0
      ? durationSeconds
      : await probeMediaDuration(compressedMp3);
  const compressedStat = await fs.promises.stat(compressedMp3);

  // Split only if duration wasn't known beforehand and turned out long/large
  if (
    finalDuration > LONG_MEETING_THRESHOLD_SECONDS ||
    compressedStat.size > 9 * 1024 * 1024
  ) {
    try {
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-i", compressedMp3,
          "-f", "segment",
          "-segment_time", String(CHUNK_SPLIT_DURATION_SECONDS),
          "-c", "copy",
          chunkPattern,
        ],
        { timeout: 120000 }
      );
      const files = (await fs.promises.readdir(workDir))
        .filter((f) => /^chunk_\d{3}\.mp3$/.test(f))
        .sort();
      if (files.length > 1) {
        return {
          audioPath: compressedMp3,
          mimeType: "audio/mp3",
          durationSeconds: finalDuration,
          extracted: true,
          noiseReduced: enableNoiseReduction,
          chunks: files.map((file, idx) => ({
            path: path.join(workDir, file),
            offsetSeconds: idx * CHUNK_SPLIT_DURATION_SECONDS,
          })),
        };
      }
    } catch {
      // Fallback to single compressed file
    }
  }

  return {
    audioPath: compressedMp3,
    mimeType: "audio/mp3",
    durationSeconds: finalDuration,
    extracted: true,
    noiseReduced: enableNoiseReduction,
    chunks: [{ path: compressedMp3, offsetSeconds: 0 }],
  };
}

// Run async tasks with bounded concurrency
async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const run = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => run())
  );
  return results;
}

function isValidMediaFile(fileName: string, mimeType: string): boolean {
  const ext = path.extname(fileName).toLowerCase();
  const isMediaMime =
    mimeType.startsWith("audio/") || mimeType.startsWith("video/");
  return ALLOWED_EXTENSIONS.has(ext) || isMediaMime;
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_TMP_DIR),
    filename: (_req, file, cb) => {
      const safeExt = path.extname(file.originalname).toLowerCase();
      cb(null, `${crypto.randomUUID()}${safeExt}`);
    },
  }),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, cb) => {
    if (!isValidMediaFile(file.originalname, file.mimetype)) {
      cb(
        new Error(
          `Unsupported file format (${path.extname(file.originalname).toLowerCase() || file.mimetype}). Please upload an MP3, WAV, M4A, OGG, WEBM, FLAC, MP4, or MOV recording.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

const SUMMARY_JSON_SCHEMA = {
  type: "object",
  properties: {
    shortSummary: {
      type: "string",
      description: "Concise 2-sentence executive summary highlighting core outcomes.",
    },
    detailedSummary: {
      type: "string",
      description: "Crisp 1-2 paragraph summary covering agenda, key discussions, and outcomes.",
    },
    keyPoints: { type: "array", items: { type: "string" } },
    decisions: { type: "array", items: { type: "string" } },
    actionItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          task: { type: "string" },
          owner: { type: "string" },
          deadline: { type: "string" },
        },
        required: ["task", "owner", "deadline"],
      },
    },
    unresolvedQuestions: { type: "array", items: { type: "string" } },
    nextSteps: { type: "array", items: { type: "string" } },
    evidence: {
      type: "array",
      description: "Up to 5 concise evidence links (quote under 18 words) tying key claims to exact transcript timestamps.",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          timestamp: { type: "string" },
          speaker: { type: "string" },
          quote: { type: "string" },
        },
        required: ["claim", "timestamp", "speaker", "quote"],
      },
    },
  },
  required: [
    "shortSummary",
    "detailedSummary",
    "keyPoints",
    "decisions",
    "actionItems",
    "unresolvedQuestions",
    "nextSteps",
    "evidence",
  ],
};

const EVIDENCE_ARRAY_SCHEMA = {
  type: "array",
  description: "Up to 5 concise evidence links (quote under 18 words) tying key claims to exact transcript timestamps.",
  items: {
    type: "object",
    properties: {
      claim: { type: "string" },
      timestamp: { type: "string" },
      speaker: { type: "string" },
      quote: { type: "string" },
    },
    required: ["claim", "timestamp", "speaker", "quote"],
  },
};

const SUMMARY_CORE_SCHEMA = {
  type: "object",
  properties: {
    shortSummary: {
      type: "string",
      description: "Concise 2-sentence executive summary highlighting core outcomes.",
    },
    detailedSummary: {
      type: "string",
      description: "Crisp 1-2 paragraph summary covering agenda, discussions, and outcomes.",
    },
    keyPoints: { type: "array", items: { type: "string" } },
    decisions: { type: "array", items: { type: "string" } },
    actionItems: {
      type: "array",
      items: {
        type: "object",
        properties: {
          task: { type: "string" },
          owner: { type: "string" },
          deadline: { type: "string" },
        },
        required: ["task", "owner", "deadline"],
      },
    },
    unresolvedQuestions: { type: "array", items: { type: "string" } },
    nextSteps: { type: "array", items: { type: "string" } },
  },
  required: [
    "shortSummary",
    "detailedSummary",
    "keyPoints",
    "decisions",
    "actionItems",
    "unresolvedQuestions",
    "nextSteps",
  ],
};

const SENTIMENT_JSON_SCHEMA = {
  type: "object",
  properties: {
    overallTone: { type: "string" },
    summary: { type: "string" },
    speakerSentiments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          speaker: { type: "string" },
          tone: { type: "string" },
          note: { type: "string" },
        },
        required: ["speaker", "tone", "note"],
      },
    },
  },
  required: ["overallTone", "summary", "speakerSentiments"],
};

// Fast parallel minutes synthesis (~4x faster than single gemini-helium call)
async function generateMinutesParallel(params: {
  ai: GoogleGenAI;
  transcript: string;
  targetSummaryLanguage: string;
  includeSentiment: boolean;
}): Promise<{
  summary: MeetingSummary;
  sentiment?: MeetingSentiment;
}> {
  const { ai, transcript, targetSummaryLanguage, includeSentiment } = params;
  const trimmedTranscript = transcript.slice(0, 220000);

  const corePromise = callFastJsonInteraction({
    ai,
    preferModel: "gemini-3.5-flash-lite",
    thinkingLevel: "minimal",
    input:
      `Extract structured meeting minutes strictly in ${targetSummaryLanguage} from this transcript:\n\n${trimmedTranscript}`,
    systemInstruction:
      "Fast, strictly factual meeting analyst. shortSummary: 2 sentences. detailedSummary: 1-2 crisp paragraphs. Max 6 concise bullets per list. Use 'Not specified' when owner/deadline missing. Never invent facts.",
    schema: SUMMARY_CORE_SCHEMA,
  });

  const metaSchema = includeSentiment
    ? {
        type: "object",
        properties: {
          evidence: EVIDENCE_ARRAY_SCHEMA,
          sentiment: SENTIMENT_JSON_SCHEMA,
        },
        required: ["evidence", "sentiment"],
      }
    : {
        type: "object",
        properties: {
          evidence: EVIDENCE_ARRAY_SCHEMA,
        },
        required: ["evidence"],
      };

  const metaPromise = callFastJsonInteraction({
    ai,
    preferModel: "gemini-3.5-flash-lite",
    thinkingLevel: "minimal",
    input: includeSentiment
      ? `Extract up to 5 short verbatim evidence links (claim in ${targetSummaryLanguage}, quote verbatim under 18 words) and qualitative sentiment in ${targetSummaryLanguage} (no numeric scores) from:\n\n${trimmedTranscript}`
      : `Extract up to 5 short verbatim evidence links (claim in ${targetSummaryLanguage}, quote verbatim under 18 words) from:\n\n${trimmedTranscript}`,
    systemInstruction:
      "Fast, strictly factual analyst. Keep quotes short and verbatim from transcript. Never invent timestamps, speakers, or scores.",
    schema: metaSchema,
  });

  const [coreRaw, metaRaw] = await Promise.all([corePromise, metaPromise]);
  const coreParsed = JSON.parse(coreRaw) as Partial<MeetingSummary>;
  const metaParsed = JSON.parse(metaRaw) as {
    evidence?: MeetingSummary["evidence"];
    sentiment?: Partial<MeetingSentiment>;
  };

  const summary = normalizeSummary({
    ...coreParsed,
    evidence: metaParsed.evidence ?? [],
  });

  const sentiment: MeetingSentiment | undefined =
    includeSentiment && metaParsed.sentiment
      ? {
          overallTone:
            String(metaParsed.sentiment.overallTone ?? "").trim() || "Neutral",
          summary: String(metaParsed.sentiment.summary ?? "").trim(),
          speakerSentiments: Array.isArray(
            metaParsed.sentiment.speakerSentiments
          )
            ? metaParsed.sentiment.speakerSentiments
                .map((item) => ({
                  speaker: String(item?.speaker ?? "Speaker 1").trim(),
                  tone: String(item?.tone ?? "Neutral").trim(),
                  note: String(item?.note ?? "").trim(),
                }))
                .filter((item) => item.speaker.length > 0)
            : [],
        }
      : undefined;

  return { summary, sentiment };
}

const ANALYZE_SINGLE_SCHEMA = {
  type: "object",
  properties: {
    hasSpeech: { type: "boolean" },
    detectedLanguage: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          timestamp: { type: "string" },
          speaker: { type: "string" },
          text: { type: "string" },
        },
        required: ["timestamp", "speaker", "text"],
      },
    },
    summary: SUMMARY_JSON_SCHEMA,
    sentiment: SENTIMENT_JSON_SCHEMA,
  },
  required: ["hasSpeech", "detectedLanguage", "segments", "summary", "sentiment"],
};

const CHUNK_TRANSCRIBE_SCHEMA = {
  type: "object",
  properties: {
    hasSpeech: { type: "boolean" },
    detectedLanguage: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          timestamp: { type: "string" },
          speaker: { type: "string" },
          text: { type: "string" },
        },
        required: ["timestamp", "speaker", "text"],
      },
    },
  },
  required: ["hasSpeech", "detectedLanguage", "segments"],
};

async function analyzeMediaOnDisk(params: {
  filePath: string;
  originalName: string;
  fileSize: number;
  mimeType: string;
  requestedLanguage: string;
  targetSummaryLanguage: string;
  includeSentiment: boolean;
  enableNoiseReduction: boolean;
  clientNoiseReduced?: boolean;
}) {
  const startedAt = Date.now();
  const {
    filePath,
    originalName,
    fileSize,
    mimeType,
    requestedLanguage,
    targetSummaryLanguage,
    includeSentiment,
    enableNoiseReduction,
    clientNoiseReduced = false,
  } = params;

  const workDir = path.join(UPLOAD_TMP_DIR, `work_${crypto.randomUUID()}`);
  await fs.promises.mkdir(workDir, { recursive: true });
  let uploadedGeminiFileName: string | undefined;
  const ai = getGenAIClient(240000);

  try {
    // 1. Server-side FFmpeg audio extraction, acoustic noise reduction & optional chunking
    const prep = await preprocessWithFfmpeg({
      inputPath: filePath,
      originalName,
      fileSize,
      enableNoiseReduction: enableNoiseReduction && !clientNoiseReduced,
      workDir,
    });

    const effectiveNoiseReduced = clientNoiseReduced || prep.noiseReduced;
    const languageDirective =
      requestedLanguage && requestedLanguage.toLowerCase() !== "auto"
        ? `The primary spoken language is ${requestedLanguage}. Transcribe \`segments\` verbatim in ${requestedLanguage}. Write all \`summary\` fields (including \`evidence[].claim\`) and \`sentiment\` descriptions strictly in ${targetSummaryLanguage}.`
        : `Auto-detect the spoken language name in \`detectedLanguage\`, transcribe \`segments\` verbatim in the spoken language, and write all \`summary\` fields (including \`evidence[].claim\`) and \`sentiment\` descriptions strictly in ${targetSummaryLanguage}.`;

    const sentimentDirective = includeSentiment
      ? "Analyze overall meeting tone qualitatively (no numeric scores) and per-speaker tone strictly grounded in what was spoken."
      : "Sentiment analysis is disabled: set `sentiment.overallTone` to 'Disabled', `sentiment.summary` to '', and `sentiment.speakerSentiments` to [].";

    // FAST PATH: Single compressed audio clip <= 10 MB
    if (prep.chunks.length === 1) {
      const targetChunkPath = prep.chunks[0].path;
      const chunkStat = await fs.promises.stat(targetChunkPath);
      const effectiveMime = prep.extracted ? "audio/mp3" : mimeType;

      let audioInputBlock: Record<string, unknown>;
      if (chunkStat.size <= INLINE_MEDIA_MAX_BYTES) {
        const buffer = await fs.promises.readFile(targetChunkPath);
        audioInputBlock = {
          type: "audio",
          data: buffer.toString("base64"),
          mime_type: effectiveMime,
        };
      } else {
        // Rare case: uncompressed/fallback single audio still > 10 MB -> use Files API
        let uploaded = await ai.files.upload({
          file: targetChunkPath,
          config: { mimeType: effectiveMime, displayName: originalName },
        });
        uploadedGeminiFileName = uploaded.name;
        let waitAttempts = 0;
        while (uploaded.state === FileState.PROCESSING && waitAttempts < 120) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (!uploaded.name) break;
          uploaded = await ai.files.get({ name: uploaded.name });
          waitAttempts++;
        }
        if (uploaded.state === FileState.FAILED || !uploaded.uri) {
          throw new Error(
            uploaded.error?.message || "Media processing failed for this recording."
          );
        }
        // Fallback path using generateContent when referencing a Files API URI
        const legacyPart = createPartFromUri(
          uploaded.uri,
          uploaded.mimeType || effectiveMime
        );
        const resp = await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents: {
            parts: [
              legacyPart,
              {
                text:
                  `Transcribe this meeting into speaker-attributed timestamped \`segments\`, detect \`detectedLanguage\`, and extract \`summary\` (with explainable \`evidence\` links) and \`sentiment\`. ${languageDirective} ${sentimentDirective}`,
              },
            ],
          },
          config: {
            responseMimeType: "application/json",
            responseJsonSchema: ANALYZE_SINGLE_SCHEMA,
          },
        });
        const parsed = JSON.parse((resp.text ?? "{}").trim());
        const segments = normalizeSegments(parsed.segments, parsed.transcript);
        const transcript = formatTranscriptFromSegments(segments);
        if (parsed.hasSpeech === false || segments.length === 0 || !transcript) {
          return { emptySpeech: true as const };
        }
        const summary = normalizeSummary(parsed.summary);
        const detectedLanguage =
          String(parsed.detectedLanguage ?? "").trim() ||
          (requestedLanguage !== "auto" ? requestedLanguage : "English");
        const sentiment =
          includeSentiment && parsed.sentiment
            ? {
                overallTone:
                  String(parsed.sentiment.overallTone ?? "").trim() || "Neutral",
                summary: String(parsed.sentiment.summary ?? "").trim(),
                speakerSentiments: Array.isArray(parsed.sentiment.speakerSentiments)
                  ? parsed.sentiment.speakerSentiments
                      .map((item: Partial<SpeakerSentiment>) => ({
                        speaker: String(item?.speaker ?? "Speaker 1").trim(),
                        tone: String(item?.tone ?? "Neutral").trim(),
                        note: String(item?.note ?? "").trim(),
                      }))
                      .filter((item: SpeakerSentiment) => item.speaker.length > 0)
                  : [],
              }
            : undefined;
        return {
          emptySpeech: false as const,
          payload: {
            detectedLanguage,
            summaryLanguage: targetSummaryLanguage,
            segments,
            transcript,
            summary,
            ...(sentiment ? { sentiment } : {}),
            fileName: originalName,
            fileSize,
            audioExtracted: prep.extracted,
            noiseReduced: effectiveNoiseReduced,
            processingMs: Date.now() - startedAt,
            chunkCount: 1,
            durationSeconds: Math.round(prep.durationSeconds),
          },
        };
      }

      const rawJson = await callFastJsonInteraction({
        ai,
        preferModel: "gemini-3.5-flash-lite",
        thinkingLevel: "minimal",
        input: [
          audioInputBlock,
          {
            type: "text",
            text:
              `Transcribe this meeting into speaker-attributed timestamped \`segments\`, identify \`detectedLanguage\`, and extract concise \`summary\` (up to 5 short verbatim \`evidence\` links under 18 words) and \`sentiment\`. ${languageDirective} If no speech is heard, set \`hasSpeech\` to false and \`segments\` to [].`,
          },
        ],
        systemInstruction:
          "Fast, precise meeting transcriptionist and analyst. " +
          "1) Transcribe verbatim into chronological `segments` with MM:SS `timestamp` and consistent speaker labels (`Speaker 1`, `Speaker 2`, etc.; real names ONLY if explicitly spoken). " +
          "2) Build crisp `shortSummary` (2 sentences), concise `detailedSummary` (1-2 paragraphs), `keyPoints` (max 6), `decisions`, `actionItems` ('Not specified' when missing), `unresolvedQuestions`, `nextSteps`, and up to 5 short `evidence` links. " +
          `3) ${sentimentDirective} ` +
          "Never invent facts, names, owners, deadlines, or quotes.",
        schema: ANALYZE_SINGLE_SCHEMA,
      });

      const parsed = JSON.parse(rawJson) as {
        hasSpeech?: boolean;
        detectedLanguage?: string;
        segments?: unknown;
        transcript?: string;
        summary?: Partial<MeetingSummary>;
        sentiment?: Partial<MeetingSentiment>;
      };

      const segments = normalizeSegments(parsed.segments, parsed.transcript);
      const transcript = formatTranscriptFromSegments(segments);
      if (parsed.hasSpeech === false || segments.length === 0 || !transcript) {
        return { emptySpeech: true as const };
      }

      const summary = normalizeSummary(parsed.summary);
      const detectedLanguage =
        String(parsed.detectedLanguage ?? "").trim() ||
        (requestedLanguage !== "auto" ? requestedLanguage : "English");
      const sentiment: MeetingSentiment | undefined =
        includeSentiment && parsed.sentiment
          ? {
              overallTone:
                String(parsed.sentiment.overallTone ?? "").trim() || "Neutral",
              summary: String(parsed.sentiment.summary ?? "").trim(),
              speakerSentiments: Array.isArray(parsed.sentiment.speakerSentiments)
                ? parsed.sentiment.speakerSentiments
                    .map((item) => ({
                      speaker: String(item?.speaker ?? "Speaker 1").trim(),
                      tone: String(item?.tone ?? "Neutral").trim(),
                      note: String(item?.note ?? "").trim(),
                    }))
                    .filter((item) => item.speaker.length > 0)
                : [],
            }
          : undefined;

      return {
        emptySpeech: false as const,
        payload: {
          detectedLanguage,
          summaryLanguage: targetSummaryLanguage,
          segments,
          transcript,
          summary,
          ...(sentiment ? { sentiment } : {}),
          fileName: originalName,
          fileSize,
          audioExtracted: prep.extracted,
          noiseReduced: effectiveNoiseReduced,
          processingMs: Date.now() - startedAt,
          chunkCount: 1,
          durationSeconds: Math.round(prep.durationSeconds),
        },
      };
    }

    // PARALLEL CHUNKED PATH: Long recordings (>10 min) transcribed concurrently!
    const chunkResults = await mapWithConcurrency(
      prep.chunks,
      MAX_PARALLEL_CHUNKS,
      async (chunk) => {
        const buffer = await fs.promises.readFile(chunk.path);
        const rawJson = await callFastJsonInteraction({
          ai,
          preferModel: "gemini-3.5-flash-lite",
          thinkingLevel: "minimal",
          input: [
            {
              type: "audio",
              data: buffer.toString("base64"),
              mime_type: "audio/mp3",
            },
            {
              type: "text",
              text:
                requestedLanguage && requestedLanguage.toLowerCase() !== "auto"
                  ? `Transcribe this meeting audio chunk verbatim in ${requestedLanguage} into chronological speaker-attributed \`segments\` starting from 00:00.`
                  : "Detect the spoken language and transcribe this meeting audio chunk verbatim into chronological speaker-attributed `segments` starting from 00:00.",
            },
          ],
          systemInstruction:
            "You are a fast verbatim meeting transcriptionist. Output chronological speaker-attributed `segments` with MM:SS timestamps relative to the start of this audio clip (00:00). Use consistent speaker labels (`Speaker 1`, `Speaker 2`, etc.) or explicit spoken names only. Set `hasSpeech` to false if silent.",
          schema: CHUNK_TRANSCRIBE_SCHEMA,
        });
        const parsed = JSON.parse(rawJson) as {
          hasSpeech?: boolean;
          detectedLanguage?: string;
          segments?: unknown;
        };
        return {
          detectedLanguage: String(parsed.detectedLanguage ?? "").trim(),
          segments:
            parsed.hasSpeech === false
              ? []
              : normalizeSegments(parsed.segments, "", chunk.offsetSeconds),
        };
      }
    );

    const allSegments: TranscriptSegment[] = [];
    let detectedLanguage = "";
    for (const r of chunkResults) {
      if (!detectedLanguage && r.detectedLanguage) {
        detectedLanguage = r.detectedLanguage;
      }
      allSegments.push(...r.segments);
    }
    allSegments.forEach((seg, idx) => {
      seg.id = `seg-${idx + 1}`;
    });

    const transcript = formatTranscriptFromSegments(allSegments);
    if (allSegments.length === 0 || !transcript) {
      return { emptySpeech: true as const };
    }

    // Fast parallel dual-call minutes synthesis on gemini-3.5-flash-lite (~4x faster than gemini-helium)
    const { summary, sentiment } = await generateMinutesParallel({
      ai,
      transcript,
      targetSummaryLanguage,
      includeSentiment,
    });

    return {
      emptySpeech: false as const,
      payload: {
        detectedLanguage:
          detectedLanguage ||
          (requestedLanguage !== "auto" ? requestedLanguage : "English"),
        summaryLanguage: targetSummaryLanguage,
        segments: allSegments,
        transcript,
        summary,
        ...(sentiment ? { sentiment } : {}),
        fileName: originalName,
        fileSize,
        audioExtracted: prep.extracted,
        noiseReduced: effectiveNoiseReduced,
        processingMs: Date.now() - startedAt,
        chunkCount: prep.chunks.length,
        durationSeconds: Math.round(prep.durationSeconds),
      },
    };
  } finally {
    if (uploadedGeminiFileName) {
      await ai.files.delete({ name: uploadedGeminiFileName }).catch(() => {});
    }
    await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "12mb" }));

  app.get("/api/health", async (_req: Request, res: Response) => {
    const ffmpegReady = await isFfmpegAvailable();
    res.json({
      status: "ok",
      maxUploadBytes: MAX_FILE_SIZE_BYTES,
      ffmpegReady,
    });
  });

  // Chunked upload session initialization (up to 10 GB)
  app.post("/api/upload/init", async (req: Request, res: Response) => {
    try {
      const fileName = String(req.body?.fileName ?? "").trim();
      const fileSize = Number(req.body?.fileSize ?? 0);
      const mimeType = String(req.body?.mimeType ?? "").trim();

      if (!fileName) {
        res.status(400).json({ error: "File name is required to initialize upload." });
        return;
      }
      if (!isValidMediaFile(fileName, mimeType)) {
        res.status(400).json({
          error:
            "Unsupported file format. Please upload an MP3, WAV, M4A, OGG, WEBM, FLAC, MP4, or MOV recording.",
        });
        return;
      }
      if (fileSize <= 0) {
        res.status(400).json({ error: "The selected recording is empty (0 bytes)." });
        return;
      }
      if (fileSize > MAX_FILE_SIZE_BYTES) {
        res.status(413).json({
          error: "File exceeds the 10 GB maximum upload limit.",
        });
        return;
      }

      const uploadId = crypto.randomUUID();
      const tempPath = path.join(UPLOAD_TMP_DIR, `${uploadId}.part`);
      await fs.promises.writeFile(tempPath, Buffer.alloc(0));
      res.json({ uploadId, maxUploadBytes: MAX_FILE_SIZE_BYTES });
    } catch (err: unknown) {
      res.status(500).json({
        error: extractReadableError(err, "Failed to initialize chunked upload."),
      });
    }
  });

  // Offset-aware binary chunk write (supports parallel chunk uploads safely up to 10 GB)
  app.post(
    "/api/upload/chunk",
    express.raw({ type: "application/octet-stream", limit: "32mb" }),
    async (req: Request, res: Response) => {
      try {
        const uploadId = String(req.headers["x-upload-id"] ?? "").trim();
        if (!/^[a-f0-9-]+$/i.test(uploadId)) {
          res.status(400).json({ error: "Invalid upload session identifier." });
          return;
        }
        const tempPath = path.join(UPLOAD_TMP_DIR, `${uploadId}.part`);
        if (!fs.existsSync(tempPath)) {
          res.status(404).json({ error: "Upload session expired or not found." });
          return;
        }
        const chunk = req.body as Buffer;
        if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
          res.status(400).json({ error: "Empty upload chunk received." });
          return;
        }

        const offsetHeader = req.headers["x-chunk-offset"];
        if (offsetHeader !== undefined) {
          const offset = Number(offsetHeader);
          if (!Number.isFinite(offset) || offset < 0) {
            res.status(400).json({ error: "Invalid chunk byte offset." });
            return;
          }
          if (offset + chunk.length > MAX_FILE_SIZE_BYTES) {
            await fs.promises.unlink(tempPath).catch(() => {});
            res.status(413).json({
              error: "Upload exceeds the 10 GB maximum file size limit.",
            });
            return;
          }
          const fh = await fs.promises.open(tempPath, "r+");
          try {
            await fh.write(chunk, 0, chunk.length, offset);
          } finally {
            await fh.close();
          }
          res.json({ receivedBytes: offset + chunk.length });
        } else {
          const stat = await fs.promises.stat(tempPath);
          if (stat.size + chunk.length > MAX_FILE_SIZE_BYTES) {
            await fs.promises.unlink(tempPath).catch(() => {});
            res.status(413).json({
              error: "Upload exceeds the 10 GB maximum file size limit.",
            });
            return;
          }
          await fs.promises.appendFile(tempPath, chunk);
          res.json({ receivedBytes: stat.size + chunk.length });
        }
      } catch (err: unknown) {
        res.status(500).json({
          error: extractReadableError(err, "Failed to store upload chunk."),
        });
      }
    }
  );

  // Cancel / purge an incomplete chunked upload
  app.post("/api/upload/abort", async (req: Request, res: Response) => {
    const uploadId = String(req.body?.uploadId ?? "").trim();
    if (/^[a-f0-9-]+$/i.test(uploadId)) {
      const tempPath = path.join(UPLOAD_TMP_DIR, `${uploadId}.part`);
      await fs.promises.unlink(tempPath).catch(() => {});
    }
    res.json({ ok: true });
  });

  // Analyze a completed chunked upload on disk
  app.post("/api/analyze-uploaded", async (req: Request, res: Response) => {
    const uploadId = String(req.body?.uploadId ?? "").trim();
    const fileName = String(req.body?.fileName ?? "meeting-recording").trim();
    const rawMime = String(req.body?.mimeType ?? "").trim();
    const requestedLanguage = String(req.body?.language ?? "auto").trim();
    const targetSummaryLanguage =
      String(req.body?.targetLanguage ?? "English").trim() || "English";
    const includeSentiment =
      String(req.body?.includeSentiment ?? "true").toLowerCase() !== "false";
    const enableNoiseReduction =
      String(req.body?.enableNoiseReduction ?? "true").toLowerCase() !== "false";

    if (!/^[a-f0-9-]+$/i.test(uploadId)) {
      res.status(400).json({ error: "Invalid upload session identifier." });
      return;
    }

    const tempPath = path.join(UPLOAD_TMP_DIR, `${uploadId}.part`);
    if (!fs.existsSync(tempPath)) {
      res.status(404).json({ error: "Uploaded recording could not be found." });
      return;
    }

    try {
      const stat = await fs.promises.stat(tempPath);
      if (stat.size === 0) {
        res.status(400).json({ error: "The uploaded recording is empty (0 bytes)." });
        return;
      }

      const ext = path.extname(fileName).toLowerCase();
      const mimeType = EXTENSION_MIME_MAP[ext] || rawMime || "audio/mp3";

      const result = await analyzeMediaOnDisk({
        filePath: tempPath,
        originalName: fileName,
        fileSize: stat.size,
        mimeType,
        requestedLanguage,
        targetSummaryLanguage,
        includeSentiment,
        enableNoiseReduction,
      });

      if (result.emptySpeech) {
        res.status(422).json({
          error:
            "Transcription returned no speech content. Ensure the recording contains clear spoken audio.",
        });
        return;
      }

      res.json(result.payload);
    } catch (err: unknown) {
      console.error("Chunked analysis failed:", err);
      res.status(500).json({
        error: extractReadableError(
          err,
          "An unexpected error occurred while processing the recording."
        ),
      });
    } finally {
      await fs.promises.unlink(tempPath).catch(() => {});
    }
  });

  // Fast single-request upload endpoint
  app.post(
    "/api/analyze",
    (req: Request, res: Response, next: NextFunction) => {
      upload.single("audio")(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            res.status(413).json({
              error:
                "File exceeds the 10 GB maximum upload limit. Please compress or trim the recording and try again.",
            });
            return;
          }
          res.status(400).json({ error: `Upload error: ${err.message}` });
          return;
        }
        if (err instanceof Error) {
          res.status(400).json({ error: err.message });
          return;
        }
        next();
      });
    },
    async (req: Request, res: Response) => {
      const diskPath = req.file?.path;
      try {
        if (!req.file || !diskPath) {
          res.status(400).json({
            error:
              "No audio or video file was received. Please select a recording first.",
          });
          return;
        }

        if (req.file.size === 0) {
          res.status(400).json({
            error: "The uploaded recording is empty (0 bytes).",
          });
          return;
        }

        const requestedLanguage = String(req.body?.language ?? "auto").trim();
        const targetSummaryLanguage =
          String(req.body?.targetLanguage ?? "English").trim() || "English";
        const includeSentiment =
          String(req.body?.includeSentiment ?? "true").toLowerCase() !== "false";
        const enableNoiseReduction =
          String(req.body?.enableNoiseReduction ?? "true").toLowerCase() !== "false";
        const clientNoiseReduced =
          String(req.body?.clientNoiseReduced ?? "false").toLowerCase() === "true";

        const ext = path.extname(req.file.originalname).toLowerCase();
        const mimeType =
          EXTENSION_MIME_MAP[ext] || req.file.mimetype || "audio/mp3";

        const result = await analyzeMediaOnDisk({
          filePath: diskPath,
          originalName: req.file.originalname,
          fileSize: req.file.size,
          mimeType,
          requestedLanguage,
          targetSummaryLanguage,
          includeSentiment,
          enableNoiseReduction,
          clientNoiseReduced,
        });

        if (result.emptySpeech) {
          res.status(422).json({
            error:
              "Transcription returned no speech content. Ensure the recording contains clear spoken audio.",
          });
          return;
        }

        res.json(result.payload);
      } catch (err: unknown) {
        console.error("Analysis failed:", err);
        res.status(500).json({
          error: extractReadableError(
            err,
            "An unexpected error occurred while processing the recording."
          ),
        });
      } finally {
        if (diskPath) {
          await fs.promises.unlink(diskPath).catch(() => {});
        }
      }
    }
  );

  // Fast /api/summarize endpoint
  app.post("/api/summarize", async (req: Request, res: Response) => {
    try {
      const transcript =
        typeof req.body?.transcript === "string"
          ? req.body.transcript.trim()
          : "";
      if (!transcript) {
        res.status(400).json({
          error: "Transcript text is required to generate a meeting summary.",
        });
        return;
      }

      const ai = getGenAIClient(45000);
      const targetLanguage =
        typeof req.body?.targetLanguage === "string" &&
        req.body.targetLanguage.trim()
          ? req.body.targetLanguage.trim()
          : "English";
      const { summary } = await withRetry(() =>
        generateMinutesParallel({
          ai,
          transcript,
          targetSummaryLanguage: targetLanguage,
          includeSentiment: false,
        })
      );
      res.json({ summary });
    } catch (err: unknown) {
      console.error("Summarization failed:", err);
      res.status(500).json({
        error: extractReadableError(
          err,
          "An unexpected error occurred while generating the meeting summary."
        ),
      });
    }
  });

  // Semantic Embedding RAG Q&A over speaker-wise transcript segments (Synopsis Module 6)
  app.post("/api/qa", async (req: Request, res: Response) => {
    try {
      const question =
        typeof req.body?.question === "string" ? req.body.question.trim() : "";
      const rawSegments = req.body?.segments;
      const rawTranscript =
        typeof req.body?.transcript === "string" ? req.body.transcript.trim() : "";

      if (!question) {
        res.status(400).json({ error: "Please enter a question to ask." });
        return;
      }

      const segments = normalizeSegments(rawSegments, rawTranscript);
      if (segments.length === 0 && !rawTranscript) {
        res.status(400).json({
          error: "A meeting transcript is required before asking questions.",
        });
        return;
      }

      const ai = getGenAIClient(30000);
      const retrieved = await retrieveRelevantSegmentsSemantic(
        ai,
        question,
        segments,
        14
      );
      const retrievedContext = formatTranscriptFromSegments(retrieved.segments);
      const fullContext =
        rawTranscript.length > 0 && rawTranscript.length <= 24000
          ? rawTranscript
          : retrievedContext;

      const rawJson = await callFastJsonInteraction({
        ai,
        preferModel: "gemini-3.5-flash-lite",
        thinkingLevel: "minimal",
        input:
          `MEETING TRANSCRIPT:\n${fullContext}\n\n` +
          `RETRIEVED RELEVANT SEGMENTS:\n${retrievedContext}\n\n` +
          `USER QUESTION:\n${question}`,
        systemInstruction:
          "You are a strict meeting Q&A assistant. Answer ONLY using facts explicitly stated in the provided meeting transcript. " +
          "Cite exact supporting transcript excerpts in `citations` using exact timestamp and speaker label. " +
          "If not discussed, respond clearly: 'This was not discussed in the meeting transcript.' and return an empty citations array.",
        schema: {
          type: "object",
          properties: {
            answer: { type: "string" },
            citations: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  timestamp: { type: "string" },
                  speaker: { type: "string" },
                  quote: { type: "string" },
                },
                required: ["timestamp", "speaker", "quote"],
              },
            },
          },
          required: ["answer", "citations"],
        },
      });

      const parsed = JSON.parse(rawJson) as {
        answer?: string;
        citations?: QACitation[];
      };

      res.json({
        answer:
          String(parsed.answer ?? "").trim() ||
          "This was not discussed in the meeting transcript.",
        citations: Array.isArray(parsed.citations)
          ? parsed.citations
              .map((c) => ({
                timestamp: String(c?.timestamp ?? "00:00").trim(),
                speaker: String(c?.speaker ?? "Speaker 1").trim(),
                quote: String(c?.quote ?? "").trim(),
              }))
              .filter((c) => c.quote.length > 0)
          : [],
        retrievalMode: retrieved.retrievalMode,
      });
    } catch (err: unknown) {
      console.error("Meeting Q&A failed:", err);
      res.status(500).json({
        error: extractReadableError(
          err,
          "Failed to answer question from the meeting transcript."
        ),
      });
    }
  });

  // Evaluation Metrics: WER, CER, ROUGE-1/2/L, and Embedding Semantic Similarity (Synopsis Objective 5)
  app.post("/api/evaluate", async (req: Request, res: Response) => {
    try {
      const referenceTranscript = String(req.body?.referenceTranscript ?? "").trim();
      const hypothesisTranscript = String(req.body?.hypothesisTranscript ?? "").trim();
      const referenceSummary = String(req.body?.referenceSummary ?? "").trim();
      const generatedSummary = String(
        req.body?.hypothesisSummary ?? req.body?.generatedSummary ?? ""
      ).trim();

      if (!referenceTranscript && !referenceSummary) {
        res.status(400).json({
          error:
            "Provide a reference transcript and/or a reference summary to compute evaluation metrics.",
        });
        return;
      }

      const metrics: Record<string, unknown> = {
        evaluatedAt: new Date().toISOString(),
      };

      if (referenceTranscript && hypothesisTranscript) {
        // Strip "[00:00] Speaker 1:" prefixes so WER compares pure spoken words
        const stripMeta = (text: string) =>
          text.replace(/^\s*\[[^\]]+\]\s*[^:\n]{1,40}:\s*/gm, "");
        const refClean = stripMeta(referenceTranscript);
        const hypClean = stripMeta(hypothesisTranscript);

        const refWords = tokenizeNormalized(refClean);
        const hypWords = tokenizeNormalized(hypClean);
        const wordOps = levenshteinWithOps(refWords, hypWords);
        const werRate = refWords.length ? wordOps.distance / refWords.length : 0;

        metrics.wer = {
          rate: Number(werRate.toFixed(4)),
          accuracy: Number(Math.max(0, 1 - werRate).toFixed(4)),
          substitutions: wordOps.substitutions,
          insertions: wordOps.insertions,
          deletions: wordOps.deletions,
          referenceWords: refWords.length,
          hypothesisWords: hypWords.length,
        };

        const refChars = refClean.toLowerCase().replace(/\s+/g, " ").trim().split("");
        const hypChars = hypClean.toLowerCase().replace(/\s+/g, " ").trim().split("");
        const charOps = levenshteinWithOps(
          refChars.slice(0, 2500),
          hypChars.slice(0, 2500)
        );
        metrics.cer = {
          rate: Number(
            (refChars.length
              ? charOps.distance / Math.min(refChars.length, 2500)
              : 0
            ).toFixed(4)
          ),
          referenceChars: refChars.length,
        };
      }

      if (referenceSummary && generatedSummary) {
        const refTokens = tokenizeNormalized(referenceSummary);
        const hypTokens = tokenizeNormalized(generatedSummary);
        metrics.rouge1 = computeRougeN(refTokens, hypTokens, 1);
        metrics.rouge2 = computeRougeN(refTokens, hypTokens, 2);
        metrics.rougeL = computeRougeL(refTokens, hypTokens);

        let semanticSimilarity: number | null = null;
        try {
          const ai = getGenAIClient(20000);
          const [embedA, embedB] = await Promise.all([
            ai.models.embedContent({
              model: "gemini-embedding-2",
              contents: referenceSummary,
            }),
            ai.models.embedContent({
              model: "gemini-embedding-2",
              contents: generatedSummary,
            }),
          ]);
          const vecA = embedA.embeddings?.[0]?.values;
          const vecB = embedB.embeddings?.[0]?.values;
          if (vecA && vecB && vecA.length > 0 && vecB.length > 0) {
            semanticSimilarity = Number(
              Math.max(0, Math.min(1, cosineSimilarity(vecA, vecB))).toFixed(4)
            );
          }
        } catch (err) {
          console.warn(
            "Semantic embedding evaluation unavailable:",
            extractReadableError(err, "unknown")
          );
        }
        metrics.semanticSimilarity = semanticSimilarity;
      }

      res.json(metrics);
    } catch (err: unknown) {
      res.status(500).json({
        error: extractReadableError(err, "Failed to compute evaluation metrics."),
      });
    }
  });

  // Fast multilingual summary translation
  app.post("/api/translate", async (req: Request, res: Response) => {
    try {
      const targetLanguage =
        typeof req.body?.targetLanguage === "string"
          ? req.body.targetLanguage.trim()
          : "";
      const rawSummary = req.body?.summary as Partial<MeetingSummary> | undefined;
      const rawSentiment = req.body?.sentiment as Partial<MeetingSentiment> | undefined;

      if (!targetLanguage) {
        res.status(400).json({
          error: "Please specify a target language for translation.",
        });
        return;
      }

      if (!rawSummary) {
        res.status(400).json({
          error: "Summary data is required for translation.",
        });
        return;
      }

      const normalizedInputSummary = normalizeSummary(rawSummary);
      const hasSentiment =
        Boolean(rawSentiment) &&
        rawSentiment?.overallTone !== "Disabled" &&
        Boolean(rawSentiment?.overallTone);

      const payloadToTranslate = {
        summary: normalizedInputSummary,
        ...(hasSentiment && rawSentiment
          ? {
              sentiment: {
                overallTone: String(rawSentiment.overallTone ?? "").trim(),
                summary: String(rawSentiment.summary ?? "").trim(),
                speakerSentiments: Array.isArray(rawSentiment.speakerSentiments)
                  ? rawSentiment.speakerSentiments.map((sp) => ({
                      speaker: String(sp?.speaker ?? "").trim(),
                      tone: String(sp?.tone ?? "").trim(),
                      note: String(sp?.note ?? "").trim(),
                    }))
                  : [],
              },
            }
          : {}),
      };

      const ai = getGenAIClient(30000);
      const rawJson = await withRetry(() =>
        callFastJsonInteraction({
          ai,
          preferModel: "gemini-3.5-flash-lite",
          thinkingLevel: "minimal",
          input:
            `Translate the following JSON meeting summary (and sentiment, if present) faithfully into ${targetLanguage}.\n\n` +
            `INPUT JSON:\n${JSON.stringify(payloadToTranslate)}`,
          systemInstruction:
            `You are a precise multilingual executive meeting translator. Translate all summary text fields into natural, professional ${targetLanguage}. ` +
            `Keep person names/speaker labels recognizable, keep exact verbatim transcript quotes inside \`evidence[].quote\` in their spoken language while translating \`evidence[].claim\` into ${targetLanguage}, preserve array lengths, and add no new facts.`,
          schema: {
            type: "object",
            properties: {
              summary: SUMMARY_JSON_SCHEMA,
              ...(hasSentiment ? { sentiment: SENTIMENT_JSON_SCHEMA } : {}),
            },
            required: hasSentiment ? ["summary", "sentiment"] : ["summary"],
          },
        })
      );

      const parsed = JSON.parse(rawJson) as {
        summary?: Partial<MeetingSummary>;
        sentiment?: Partial<MeetingSentiment>;
      };

      const translatedSummary = normalizeSummary(parsed.summary);
      let translatedSentiment: MeetingSentiment | undefined;
      if (hasSentiment && parsed.sentiment) {
        translatedSentiment = {
          overallTone:
            String(parsed.sentiment.overallTone ?? "").trim() || "Neutral",
          summary: String(parsed.sentiment.summary ?? "").trim(),
          speakerSentiments: Array.isArray(parsed.sentiment.speakerSentiments)
            ? parsed.sentiment.speakerSentiments.map((sp) => ({
                speaker: String(sp?.speaker ?? "Speaker 1").trim(),
                tone: String(sp?.tone ?? "Neutral").trim(),
                note: String(sp?.note ?? "").trim(),
              }))
            : [],
        };
      }

      res.json({
        targetLanguage,
        summary: translatedSummary,
        ...(translatedSentiment ? { sentiment: translatedSentiment } : {}),
      });
    } catch (err: unknown) {
      console.error("Translation failed:", err);
      res.status(500).json({
        error: extractReadableError(
          err,
          "Failed to translate the meeting summary."
        ),
      });
    }
  });

  // Helper to pick best available system TTF/OTF font pair for Unicode PDF rendering
  const resolvePdfFonts = (sampleText: string): { regular: string; bold: string } => {
    const candidates: Array<{ pattern: RegExp; reg: string; bold: string }> = [
      {
        pattern: /[\u0900-\u097F]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf",
      },
      {
        pattern: /[\u0C80-\u0CFF]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansKannada-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansKannada-Bold.ttf",
      },
      {
        pattern: /[\u0B80-\u0BFF]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansTamil-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansTamil-Bold.ttf",
      },
      {
        pattern: /[\u0C00-\u0C7F]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansTelugu-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansTelugu-Bold.ttf",
      },
      {
        pattern: /[\u0980-\u09FF]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansBengali-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansBengali-Bold.ttf",
      },
      {
        pattern: /[\u0A80-\u0AFF]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansGujarati-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansGujarati-Bold.ttf",
      },
      {
        pattern: /[\u0A00-\u0A7F]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansGurmukhi-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansGurmukhi-Bold.ttf",
      },
      {
        pattern: /[\u0D00-\u0D7F]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansMalayalam-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansMalayalam-Bold.ttf",
      },
      {
        pattern: /[\u0600-\u06FF]/,
        reg: "/usr/share/fonts/truetype/noto/NotoSansArabic-Regular.ttf",
        bold: "/usr/share/fonts/truetype/noto/NotoSansArabic-Bold.ttf",
      },
      {
        pattern: /[\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/,
        reg: "/usr/share/fonts/opentype/unifont/unifont_jp.otf",
        bold: "/usr/share/fonts/opentype/unifont/unifont_jp.otf",
      },
    ];

    for (const c of candidates) {
      if (c.pattern.test(sampleText) && fs.existsSync(c.reg)) {
        return {
          regular: c.reg,
          bold: fs.existsSync(c.bold) ? c.bold : c.reg,
        };
      }
    }

    const notoReg = "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf";
    const notoBold = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf";
    if (fs.existsSync(notoReg)) {
      return {
        regular: notoReg,
        bold: fs.existsSync(notoBold) ? notoBold : notoReg,
      };
    }

    return { regular: "Helvetica", bold: "Helvetica-Bold" };
  };

  // Export PDF report
  app.post("/api/export/pdf", (req: Request, res: Response) => {
    try {
      const {
        fileName = "meeting-recording",
        detectedLanguage = "English",
        summaryLanguage,
        summary,
        sentiment,
        segments = [],
        transcript = "",
      } = req.body as {
        fileName?: string;
        detectedLanguage?: string;
        summaryLanguage?: string;
        summary?: MeetingSummary;
        sentiment?: MeetingSentiment;
        segments?: TranscriptSegment[];
        transcript?: string;
      };

      if (!summary) {
        res.status(400).json({ error: "Summary data is required for PDF export." });
        return;
      }

      const normalizedSummary = normalizeSummary(summary);
      const effectiveSummaryLanguage =
        String(summaryLanguage ?? "").trim() || "English";
      const safeBaseName =
        fileName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_") ||
        "meeting";

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeBaseName}_summary.pdf"`
      );

      const doc = new PDFDocument({ margin: 50, size: "A4" });
      doc.pipe(res);

      const summarySample = [
        normalizedSummary.shortSummary,
        normalizedSummary.detailedSummary,
        ...normalizedSummary.keyPoints,
        ...normalizedSummary.decisions,
        ...normalizedSummary.actionItems.map((i) => i.task),
      ].join(" ");
      const transcriptSample =
        Array.isArray(segments) && segments.length > 0
          ? segments.map((s) => s.text).join(" ")
          : transcript;

      const summaryFontPair = resolvePdfFonts(summarySample);
      const transcriptFontPair = resolvePdfFonts(transcriptSample);

      let fontReg = "Helvetica";
      let fontBold = "Helvetica-Bold";
      if (summaryFontPair.regular !== "Helvetica") {
        try {
          doc.registerFont("SummaryReg", summaryFontPair.regular);
          doc.registerFont("SummaryBold", summaryFontPair.bold);
          fontReg = "SummaryReg";
          fontBold = "SummaryBold";
        } catch {
          fontReg = "Helvetica";
          fontBold = "Helvetica-Bold";
        }
      }

      const headingFont = fs.existsSync(
        "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
      )
        ? (() => {
            try {
              doc.registerFont(
                "HeadingBold",
                "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
              );
              doc.registerFont(
                "HeadingReg",
                "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
              );
              return { reg: "HeadingReg", bold: "HeadingBold" };
            } catch {
              return { reg: "Helvetica", bold: "Helvetica-Bold" };
            }
          })()
        : { reg: "Helvetica", bold: "Helvetica-Bold" };

      doc
        .font(headingFont.bold)
        .fontSize(20)
        .fillColor("#0F172A")
        .text("Meeting Summary Report");
      doc.moveDown(0.3);
      doc
        .font(headingFont.reg)
        .fontSize(10)
        .fillColor("#64748B")
        .text(
          `Source: ${fileName}  |  Audio: ${detectedLanguage}  |  Summary: ${effectiveSummaryLanguage}  |  Generated: ${new Date().toLocaleDateString()}`
        );

      doc
        .moveTo(50, doc.y + 10)
        .lineTo(545, doc.y + 10)
        .strokeColor("#E2E8F0")
        .stroke();
      doc.moveDown(1.2);

      const writeSectionHeading = (title: string) => {
        doc.moveDown(0.6);
        doc
          .font(headingFont.bold)
          .fontSize(13)
          .fillColor("#1E293B")
          .text(title);
        doc.moveDown(0.3);
      };

      const writeBullets = (items: string[], emptyText: string) => {
        doc.font(fontReg).fontSize(10.5).fillColor("#334155");
        if (!items || items.length === 0) {
          doc.font(headingFont.reg).fillColor("#64748B").text(emptyText);
          return;
        }
        for (const item of items) {
          doc.text(`•  ${item}`, { indent: 8, lineGap: 3 });
          doc.moveDown(0.2);
        }
      };

      writeSectionHeading("Short Executive Summary");
      doc
        .font(fontReg)
        .fontSize(10.5)
        .fillColor("#334155")
        .text(normalizedSummary.shortSummary, { lineGap: 4 });

      writeSectionHeading("Detailed Summary");
      doc
        .font(fontReg)
        .fontSize(10.5)
        .fillColor("#334155")
        .text(normalizedSummary.detailedSummary, { lineGap: 4 });

      writeSectionHeading("Key Discussion Points");
      writeBullets(
        normalizedSummary.keyPoints,
        "No key discussion points recorded."
      );

      writeSectionHeading("Decisions Made");
      writeBullets(
        normalizedSummary.decisions,
        "No explicit decisions recorded."
      );

      writeSectionHeading("Action Items");
      if (normalizedSummary.actionItems.length === 0) {
        doc
          .font(headingFont.reg)
          .fontSize(10.5)
          .fillColor("#64748B")
          .text("No explicit action items recorded.");
      } else {
        for (const item of normalizedSummary.actionItems) {
          doc
            .font(fontBold)
            .fontSize(10.5)
            .fillColor("#0F172A")
            .text(`•  ${item.task}`, { indent: 8 });
          doc
            .font(fontReg)
            .fontSize(9.5)
            .fillColor("#475569")
            .text(`   Owner: ${item.owner}   |   Deadline: ${item.deadline}`, {
              indent: 14,
            });
          doc.moveDown(0.35);
        }
      }

      if (normalizedSummary.evidence.length > 0) {
        writeSectionHeading("Supporting Evidence Links");
        for (const ev of normalizedSummary.evidence) {
          doc
            .font(fontBold)
            .fontSize(9.5)
            .fillColor("#0F172A")
            .text(`•  ${ev.claim}`, { indent: 8 });
          doc
            .font(fontReg)
            .fontSize(9)
            .fillColor("#475569")
            .text(`   [${ev.timestamp}] ${ev.speaker}: "${ev.quote}"`, {
              indent: 14,
              lineGap: 2,
            });
          doc.moveDown(0.25);
        }
      }

      if (
        sentiment &&
        sentiment.overallTone &&
        sentiment.overallTone !== "Disabled"
      ) {
        writeSectionHeading("Sentiment & Speaker Dynamics");
        doc
          .font(fontBold)
          .fontSize(10.5)
          .fillColor("#0F172A")
          .text(`Overall Tone: ${sentiment.overallTone}`);
        if (sentiment.summary) {
          doc.moveDown(0.2);
          doc
            .font(fontReg)
            .fontSize(10)
            .fillColor("#334155")
            .text(sentiment.summary, { lineGap: 3 });
        }
        if (sentiment.speakerSentiments?.length) {
          doc.moveDown(0.3);
          for (const sp of sentiment.speakerSentiments) {
            doc
              .font(fontReg)
              .fontSize(9.5)
              .fillColor("#334155")
              .text(`•  ${sp.speaker} (${sp.tone}): ${sp.note}`, {
                indent: 8,
                lineGap: 2,
              });
          }
        }
      }

      writeSectionHeading("Unresolved Questions");
      writeBullets(
        normalizedSummary.unresolvedQuestions,
        "No unresolved questions recorded."
      );

      writeSectionHeading("Next Steps");
      writeBullets(normalizedSummary.nextSteps, "No explicit next steps recorded.");

      const speakerTranscriptText =
        Array.isArray(segments) && segments.length > 0
          ? formatTranscriptFromSegments(segments)
          : transcript.trim();

      if (speakerTranscriptText) {
        let trReg = headingFont.reg;
        let trBold = headingFont.bold;
        if (transcriptFontPair.regular !== "Helvetica") {
          try {
            doc.registerFont("TranscriptReg", transcriptFontPair.regular);
            doc.registerFont("TranscriptBold", transcriptFontPair.bold);
            trReg = "TranscriptReg";
            trBold = "TranscriptBold";
          } catch {
            trReg = headingFont.reg;
            trBold = headingFont.bold;
          }
        }

        doc.addPage();
        doc
          .font(headingFont.bold)
          .fontSize(15)
          .fillColor("#0F172A")
          .text("Speaker-Wise Timestamped Transcript");
        doc.moveDown(0.5);

        if (Array.isArray(segments) && segments.length > 0) {
          for (const seg of segments) {
            doc
              .font(trBold)
              .fontSize(9.5)
              .fillColor("#1E293B")
              .text(`[${seg.timestamp}] ${seg.speaker}:`, { continued: true })
              .font(trReg)
              .fillColor("#334155")
              .text(` ${seg.text}`, { lineGap: 3 });
            doc.moveDown(0.25);
          }
        } else {
          doc
            .font(trReg)
            .fontSize(10)
            .fillColor("#334155")
            .text(speakerTranscriptText, { lineGap: 4 });
        }
      }

      doc.end();
    } catch (err: unknown) {
      console.error("PDF export failed:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to generate PDF report." });
      }
    }
  });

  // Export DOCX report
  app.post("/api/export/docx", async (req: Request, res: Response) => {
    try {
      const {
        fileName = "meeting-recording",
        detectedLanguage = "English",
        summaryLanguage,
        summary,
        sentiment,
        segments = [],
        transcript = "",
      } = req.body as {
        fileName?: string;
        detectedLanguage?: string;
        summaryLanguage?: string;
        summary?: MeetingSummary;
        sentiment?: MeetingSentiment;
        segments?: TranscriptSegment[];
        transcript?: string;
      };

      if (!summary) {
        res
          .status(400)
          .json({ error: "Summary data is required for DOCX export." });
        return;
      }

      const normalizedSummary = normalizeSummary(summary);
      const effectiveSummaryLanguage =
        String(summaryLanguage ?? "").trim() || "English";
      const safeBaseName =
        fileName.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_") ||
        "meeting";

      const sectionTitle = (text: string) =>
        new Paragraph({
          text,
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 280, after: 120 },
        });

      const bulletParagraphs = (items: string[], emptyText: string) => {
        if (!items || items.length === 0) {
          return [
            new Paragraph({
              children: [
                new TextRun({ text: emptyText, color: "64748B", italics: true }),
              ],
              spacing: { after: 100 },
            }),
          ];
        }
        return items.map(
          (item) =>
            new Paragraph({
              text: item,
              bullet: { level: 0 },
              spacing: { after: 80 },
            })
        );
      };

      const children: (Paragraph | Table)[] = [
        new Paragraph({
          text: "Meeting Minutes & Summary Report",
          heading: HeadingLevel.HEADING_1,
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({
              text: `Source: ${fileName}  |  Audio: ${detectedLanguage}  |  Summary: ${effectiveSummaryLanguage}  |  Generated: ${new Date().toLocaleDateString()}`,
              color: "64748B",
              size: 20,
            }),
          ],
          spacing: { after: 240 },
        }),
        sectionTitle("Short Executive Summary"),
        new Paragraph({
          text: normalizedSummary.shortSummary,
          spacing: { after: 160 },
        }),
        sectionTitle("Detailed Summary"),
        ...normalizedSummary.detailedSummary
          .split(/\n+/)
          .filter(Boolean)
          .map(
            (para) =>
              new Paragraph({
                text: para,
                spacing: { after: 120 },
              })
          ),
        sectionTitle("Key Discussion Points"),
        ...bulletParagraphs(
          normalizedSummary.keyPoints,
          "No key discussion points recorded."
        ),
        sectionTitle("Decisions Made"),
        ...bulletParagraphs(
          normalizedSummary.decisions,
          "No explicit decisions recorded."
        ),
        sectionTitle("Action Items"),
      ];

      if (normalizedSummary.actionItems.length === 0) {
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: "No explicit action items recorded.",
                color: "64748B",
                italics: true,
              }),
            ],
            spacing: { after: 120 },
          })
        );
      } else {
        const cellBorders = {
          top: { style: BorderStyle.SINGLE, size: 1, color: "E2E8F0" },
          bottom: { style: BorderStyle.SINGLE, size: 1, color: "E2E8F0" },
          left: { style: BorderStyle.SINGLE, size: 1, color: "E2E8F0" },
          right: { style: BorderStyle.SINGLE, size: 1, color: "E2E8F0" },
        };

        const headerRow = new TableRow({
          children: ["#", "Task", "Owner", "Deadline"].map(
            (heading) =>
              new TableCell({
                borders: cellBorders,
                shading: { fill: "F1F5F9", type: ShadingType.CLEAR },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: heading, bold: true })],
                  }),
                ],
              })
          ),
        });

        const dataRows = normalizedSummary.actionItems.map(
          (item, idx) =>
            new TableRow({
              children: [
                String(idx + 1).padStart(2, "0"),
                item.task,
                item.owner,
                item.deadline,
              ].map(
                (val) =>
                  new TableCell({
                    borders: cellBorders,
                    children: [new Paragraph({ text: val })],
                  })
              ),
            })
        );

        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [headerRow, ...dataRows],
          })
        );
      }

      if (normalizedSummary.evidence.length > 0) {
        children.push(sectionTitle("Supporting Evidence Links"));
        for (const ev of normalizedSummary.evidence) {
          children.push(
            new Paragraph({
              children: [
                new TextRun({ text: `${ev.claim} — `, bold: true }),
                new TextRun({
                  text: `[${ev.timestamp}] ${ev.speaker}: "${ev.quote}"`,
                }),
              ],
              bullet: { level: 0 },
              spacing: { after: 70 },
            })
          );
        }
      }

      if (
        sentiment &&
        sentiment.overallTone &&
        sentiment.overallTone !== "Disabled"
      ) {
        children.push(sectionTitle("Sentiment & Speaker Dynamics"));
        children.push(
          new Paragraph({
            children: [
              new TextRun({ text: "Overall Tone: ", bold: true }),
              new TextRun({ text: sentiment.overallTone }),
            ],
            spacing: { after: 80 },
          })
        );
        if (sentiment.summary) {
          children.push(
            new Paragraph({
              text: sentiment.summary,
              spacing: { after: 100 },
            })
          );
        }
        for (const sp of sentiment.speakerSentiments || []) {
          children.push(
            new Paragraph({
              text: `${sp.speaker} (${sp.tone}): ${sp.note}`,
              bullet: { level: 0 },
              spacing: { after: 60 },
            })
          );
        }
      }

      children.push(sectionTitle("Unresolved Questions"));
      children.push(
        ...bulletParagraphs(
          normalizedSummary.unresolvedQuestions,
          "No unresolved questions recorded."
        )
      );

      children.push(sectionTitle("Next Steps"));
      children.push(
        ...bulletParagraphs(
          normalizedSummary.nextSteps,
          "No explicit next steps recorded."
        )
      );

      const speakerTranscriptText =
        Array.isArray(segments) && segments.length > 0
          ? formatTranscriptFromSegments(segments)
          : transcript.trim();

      if (speakerTranscriptText) {
        children.push(sectionTitle("Speaker-Wise Timestamped Transcript"));
        if (Array.isArray(segments) && segments.length > 0) {
          for (const seg of segments) {
            children.push(
              new Paragraph({
                children: [
                  new TextRun({
                    text: `[${seg.timestamp}] ${seg.speaker}: `,
                    bold: true,
                  }),
                  new TextRun({ text: seg.text }),
                ],
                spacing: { after: 80 },
              })
            );
          }
        } else {
          children.push(new Paragraph({ text: speakerTranscriptText }));
        }
      }

      const doc = new Document({
        sections: [{ children }],
      });

      const buffer = await Packer.toBuffer(doc);
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${safeBaseName}_minutes.docx"`
      );
      res.send(buffer);
    } catch (err: unknown) {
      console.error("DOCX export failed:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to generate DOCX minutes." });
      }
    }
  });

  app.use(
    "/api",
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      console.error("Unhandled API error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          error: extractReadableError(err, "Internal server error."),
        });
      }
    }
  );

  if (process.env.NODE_ENV !== "production") {
    // Disable Vite HMR WebSocket behind the HTTPS preview proxy
    process.env.DISABLE_HMR = "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: "spa",
    });

    // Vite 8's bundled /@vite/client still attempts a WebSocket connection even when hmr/ws are false.
    // Serve a minimal no-WebSocket client shim that preserves CSS injection and module exports cleanly.
    app.get("/@vite/client", (_req, res) => {
      res.type("application/javascript; charset=utf-8").send(`
const sheetsMap = new Map();
let lastInsertedStyle;
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`AI Meeting Summarizer running on http://localhost:${PORT}`);
  });
}

startServer();
