// Centralized grind detection helpers used across the UI/game logic
export const GRIND_REGEX = /GRIND|5-0|50-50|TAILSLIDE|BLUNTSLIDE|LIPSLIDE|BOARDSLIDE|SMITH|NOSE\s?GRIND|FEEBLE|CROOKED|DARK\s?SLIDE/i;
export const GRINDABLE_REGEX = /GRINDABLE|GRIND|FLATBAR|KICKER|LEDGE|RAIL|HIP/i;

export function isGrindText(text: string | null | undefined): boolean {
  if (!text) return false;
  return GRIND_REGEX.test(String(text));
}

export function isGrindCard(card: any): boolean {
  if (!card) return false;
  const txt = (String(card.name || '') + ' ' + String(card.effect || '')).toUpperCase();
  return isGrindText(txt);
}

export function isGrindableText(text: string | null | undefined): boolean {
  if (!text) return false;
  return GRINDABLE_REGEX.test(String(text));
}

export function isGrindableObstacle(card: any): boolean {
  if (!card) return false;
  const txt = (String(card.name || '') + ' ' + String(card.effect || '')).toUpperCase();
  return isGrindableText(txt);
}
