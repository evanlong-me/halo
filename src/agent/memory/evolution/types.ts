import { signal } from "nsh";
import type { MemoryItem } from "../types";

export type EvolutionEventKind =
  | "memory_consolidate"
  | "knowledge_compile"
  | "correction_lesson"
  | "soul_update"
  | "skill_crystallize"
  | "memory_distill"
  | "raw_ttl_archive";

export interface EvolutionLogEntry {
  id: string;
  timestamp: number;
  kind: EvolutionEventKind;
  summary: string;
  targetId?: string;
  sourceIds?: string[];
  archiveRef?: string;
  archivedSnapshot?: MemoryItem[];
  rolledBack?: boolean;
}

export interface EvolutionQuotaState {
  dateKey: string;
  callsToday: number;
  lastDreamAt: number;
  memoriesAtLastDream: number;
}

export const EVOLUTION_LOG_STORAGE_KEY = "halo.evolution.log.v1";
export const EVOLUTION_QUOTA_STORAGE_KEY = "halo.evolution.quota.v1";
export const EVOLUTION_LOG_FILE_PATH = "~/.halo/memory/evolution.log.json";

export const MAX_DAILY_EVOLUTION_CALLS = 60;
export const MAX_EVOLUTION_LOG_ENTRIES = 100;
export const DREAM_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const DREAM_IDLE_REQUIRED_MS = 10 * 60 * 1000; // 10 minutes idle
export const DREAM_CHECK_INTERVAL_MS = 5 * 60 * 1000; // check every 5 minutes

export const evolutionLog = signal<EvolutionLogEntry[]>([]);



export function todayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
