import clsx, { type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(...inputs));
}

// Sanitize text shown in the UI: remove replacement glyphs and stray control chars.
export function sanitizeText(s: string | null | undefined) {
  if (s == null) return '';
  // Remove the Unicode replacement character U+FFFD and other non-printable control characters
  return String(s).replace(/\uFFFD+/g, '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]+/g, '').trim();
}
