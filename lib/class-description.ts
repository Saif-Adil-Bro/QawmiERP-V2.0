/**
 * Shared pure helper for parsing, formatting, and sequence-sorting class/jamaat
 * descriptions that encode display order as a `[seq:N]` prefix (e.g. "[seq:1] হিফজ").
 *
 * Used by both the dashboard class management server actions (`app/actions/classes.ts`)
 * and the public website / public admission projections so `[seq:N]` never leaks
 * to public visitors and classes always sort consistently by sequence.
 */

const SEQ_PREFIX_CAPTURE_RE = /^\s*\[seq:(\d+)\]\s*([\s\S]*)/i;
const SEQ_PREFIX_STRIP_RE = /^\s*\[seq:\d+\]\s*/i;

/** Upper bound beyond which a sequence is treated as "unset" and sorted after positive sequences. */
export const UNSET_CLASS_SEQUENCE_SENTINEL = 9999;

export interface ParsedClassDescription {
  sequence: number;
  actualDescription: string;
}

/**
 * Extracts the numeric `[seq:N]` prefix (if present) and the clean description
 * text without the prefix.
 */
export function parseClassDescription(
  description: string | null | undefined
): ParsedClassDescription {
  if (!description) return { sequence: 0, actualDescription: "" };
  const raw = String(description);
  const match = raw.match(SEQ_PREFIX_CAPTURE_RE);
  if (match) {
    const parsedSeq = Number.parseInt(match[1], 10);
    return {
      sequence: Number.isFinite(parsedSeq) && parsedSeq >= 0 ? parsedSeq : 0,
      actualDescription: match[2] || "",
    };
  }
  return { sequence: 0, actualDescription: raw };
}

/**
 * Strips any `[seq:N]` prefix from a class description and trims whitespace.
 */
export function stripClassSequencePrefix(
  description: string | null | undefined
): string {
  return parseClassDescription(description).actualDescription.trim();
}

/**
 * Encodes a numeric sequence and clean description back into the stored
 * `[seq:N] description` format without duplicating an existing prefix.
 */
export function formatClassDescription(
  sequence: number,
  actualDescription: string | null | undefined
): string {
  const safeSeq =
    Number.isFinite(sequence) && sequence >= 0 ? Math.floor(sequence) : 0;
  const cleanDesc = actualDescription
    ? String(actualDescription).replace(SEQ_PREFIX_STRIP_RE, "")
    : "";
  return `[seq:${safeSeq}] ${cleanDesc}`;
}

function resolveSortableSequence(item: {
  sequence?: number | null;
  description?: string | null;
}): number {
  const explicit = item.sequence;
  if (
    typeof explicit === "number" &&
    Number.isFinite(explicit) &&
    explicit > 0 &&
    explicit < UNSET_CLASS_SEQUENCE_SENTINEL
  ) {
    return Math.floor(explicit);
  }
  const fromDesc = parseClassDescription(item.description).sequence;
  if (fromDesc > 0 && fromDesc < UNSET_CLASS_SEQUENCE_SENTINEL) {
    return fromDesc;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * Returns a new array of classes sorted by positive `[seq:N]` ascending.
 * Classes without a valid positive sequence (0, missing, or >= 9999) sort after
 * sequenced classes, ordered alphabetically by `name` ("bn" locale). Equal
 * sequences tie-break alphabetically by `name` ("bn" locale).
 */
export function sortClassesBySequence<
  T extends {
    name?: string | null;
    sequence?: number | null;
    description?: string | null;
  },
>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const seqA = resolveSortableSequence(a);
    const seqB = resolveSortableSequence(b);
    if (seqA !== seqB) {
      return seqA - seqB;
    }
    return String(a.name || "")
      .trim()
      .localeCompare(String(b.name || "").trim(), "bn");
  });
}
