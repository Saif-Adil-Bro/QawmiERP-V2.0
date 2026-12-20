// lib/syllabus-server.ts
// Server-only data persistence helpers for Syllabus Intelligence

import {
  getMadrasaMetadata,
  getMadrasaMetadataWithRevision,
  saveMadrasaMetadata,
} from "@/lib/sessions";
import { Syllabus, DailyClassRecord } from "@/lib/syllabus";

export async function getMadrasaSyllabuses(madrasaId: string): Promise<Syllabus[]> {
  const meta = await getMadrasaMetadata(madrasaId, true);
  return (meta as any)?.syllabuses || [];
}

export async function getMadrasaSyllabusesWithRevision(
  madrasaId: string
): Promise<{ syllabuses: Syllabus[]; revision: number | null }> {
  const { meta, revision } = await getMadrasaMetadataWithRevision(madrasaId, true);
  return {
    syllabuses: Array.isArray((meta as any)?.syllabuses) ? (meta as any).syllabuses : [],
    revision,
  };
}

export async function saveMadrasaSyllabuses(
  madrasaId: string,
  syllabuses: Syllabus[],
  options?: { expectedRevision?: number | null }
): Promise<boolean> {
  if (options?.expectedRevision !== undefined && options.expectedRevision !== null) {
    return await saveMadrasaMetadata(
      madrasaId,
      { syllabuses } as any,
      { partial: true, expectedRevision: options.expectedRevision }
    );
  }
  const meta = await getMadrasaMetadata(madrasaId, true);
  (meta as any).syllabuses = syllabuses;
  return await saveMadrasaMetadata(madrasaId, meta);
}

export async function getMadrasaDailyClasses(madrasaId: string): Promise<DailyClassRecord[]> {
  const meta = await getMadrasaMetadata(madrasaId, true);
  return (meta as any)?.daily_classes || [];
}

export async function getMadrasaDailyClassesWithRevision(
  madrasaId: string
): Promise<{ dailyClasses: DailyClassRecord[]; revision: number | null }> {
  const { meta, revision } = await getMadrasaMetadataWithRevision(madrasaId, true);
  return {
    dailyClasses: Array.isArray((meta as any)?.daily_classes) ? (meta as any).daily_classes : [],
    revision,
  };
}

export async function saveMadrasaDailyClasses(
  madrasaId: string,
  records: DailyClassRecord[],
  options?: { expectedRevision?: number | null }
): Promise<boolean> {
  if (options?.expectedRevision !== undefined && options.expectedRevision !== null) {
    return await saveMadrasaMetadata(
      madrasaId,
      { daily_classes: records } as any,
      { partial: true, expectedRevision: options.expectedRevision }
    );
  }
  const meta = await getMadrasaMetadata(madrasaId, true);
  (meta as any).daily_classes = records;
  return await saveMadrasaMetadata(madrasaId, meta);
}

export async function getMadrasaSyllabusStateWithRevision(
  madrasaId: string
): Promise<{
  syllabuses: Syllabus[];
  dailyClasses: DailyClassRecord[];
  revision: number | null;
}> {
  const { meta, revision } = await getMadrasaMetadataWithRevision(madrasaId, true);
  return {
    syllabuses: Array.isArray((meta as any)?.syllabuses) ? (meta as any).syllabuses : [],
    dailyClasses: Array.isArray((meta as any)?.daily_classes) ? (meta as any).daily_classes : [],
    revision,
  };
}

export async function saveMadrasaSyllabusState(
  madrasaId: string,
  state: { syllabuses?: Syllabus[]; daily_classes?: DailyClassRecord[] },
  options?: { expectedRevision?: number | null }
): Promise<boolean> {
  return await saveMadrasaMetadata(madrasaId, state as any, {
    partial: true,
    expectedRevision: options?.expectedRevision,
  });
}
