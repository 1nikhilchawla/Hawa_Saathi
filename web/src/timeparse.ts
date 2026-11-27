/**
 * Deterministic clock-time finder for "Describe your day" (English, Hinglish, Hindi). It only
 * suggests: every time it finds is offered on the Events step for the family to confirm, and an
 * hour with no part of day ("8 baje") is offered both ways (08:00 and 20:00) instead of guessed.
 */

/** One suggested time with the words it came from. */
export interface TimeSuggestion {
  time: string;
  from: string;
}

const DEVANAGARI_DIGITS = '०१२३४५६७८९';
const MORNING = ['subah', 'subeh', 'savere', 'sawere', 'morning', 'सुबह', 'सवेरे'];
const AFTERNOON = ['dopahar', 'dopehar', 'dupahar', 'afternoon', 'दोपहर'];
const EVENING = ['shaam', 'sham', 'evening', 'शाम'];
const NIGHT = ['raat', 'rat', 'night', 'रात'];
const OCLOCK = ['baje', 'bje', 'बजे'];
const HALF_DAY = 12;
const LAST_HOUR = 23;
const LAST_MINUTE = 59;

type DayPart = 'morning' | 'afternoon' | 'evening' | 'night' | 'am' | 'pm' | null;

const pad = (n: number) => String(n).padStart(2, '0');

/** 24-hour hour for a clock hour in a part of day; null when it makes no sense. */
function toHour(hour: number, part: DayPart): number | null {
  if (part === null) return hour <= LAST_HOUR ? hour : null;
  if (hour < 1 || hour > HALF_DAY) return null;
  if (part === 'am' || part === 'morning') return hour === HALF_DAY ? 0 : hour;
  if (part === 'night') return hour === HALF_DAY ? 0 : hour + HALF_DAY;
  return hour === HALF_DAY ? HALF_DAY : hour + HALF_DAY;
}

/** The part of day a word names, or null. */
function partOf(word: string | undefined): DayPart {
  if (word === undefined) return null;
  const w = word.toLowerCase();
  if (w === 'am' || w === 'a.m') return 'am';
  if (w === 'pm' || w === 'p.m') return 'pm';
  if (MORNING.includes(w)) return 'morning';
  if (AFTERNOON.includes(w)) return 'afternoon';
  if (EVENING.includes(w)) return 'evening';
  if (NIGHT.includes(w)) return 'night';
  return null;
}

const PARTS = [...MORNING, ...AFTERNOON, ...EVENING, ...NIGHT].join('|');
const BAJE = OCLOCK.join('|');
// Part of day before the number ("subah 8", "shaam 4:30 baje") or after it ("8 baje subah").
const PATTERN = new RegExp(
  `(?:(${PARTS})\\s+)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m|p\\.m)?\\.?\\s*(${BAJE})?(?:\\s+(${PARTS}))?`,
  'giu',
);

/** Find clock times in free text, in order, without duplicates. */
export function parseTimes(text: string): TimeSuggestion[] {
  const source = [...text]
    .map((ch) => {
      const index = DEVANAGARI_DIGITS.indexOf(ch);
      return index === -1 ? ch : String(index);
    })
    .join('');
  const found: TimeSuggestion[] = [];
  const seen = new Set<string>();
  const add = (hour: number | null, minute: number, from: string) => {
    if (hour === null || minute > LAST_MINUTE) return;
    const time = `${pad(hour)}:${pad(minute)}`;
    if (seen.has(time)) return;
    seen.add(time);
    found.push({ time, from: from.trim() });
  };
  for (const match of source.matchAll(PATTERN)) {
    const [whole, before, hourText, minuteText, meridiem, baje, after] = match;
    const clockWord = [minuteText, meridiem, baje, before, after].some((part) => part !== undefined);
    if (!clockWord || hourText === undefined) continue;
    const hour = Number.parseInt(hourText, 10);
    const minute = minuteText === undefined ? 0 : Number.parseInt(minuteText, 10);
    const part = partOf(meridiem) ?? partOf(before) ?? partOf(after);
    if (part !== null) add(toHour(hour, part), minute, whole);
    else if (hour >= 1 && hour < HALF_DAY) {
      // "8 baje" or "8:30": morning or evening is the family's call.
      add(toHour(hour, 'am'), minute, whole);
      add(toHour(hour, 'pm'), minute, whole);
    } else add(toHour(hour, null), minute, whole);
  }
  return found;
}
