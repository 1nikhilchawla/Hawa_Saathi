/**
 * Interface copy. English is the standard text; Hindi strings are drafts pending native review.
 * No string here contains a computed number: values always come from server slots.
 */

import constants from '../../config/constants.json';

export type Lang = 'en' | 'hi' | 'pa';

const UI = {
  appName: { en: 'Hawa Saathi', hi: 'हवा साथी' },
  skip: { en: 'Skip to main content', hi: 'मुख्य सामग्री पर जाएँ' },
  recordedOn: { en: 'Recorded on', hi: 'दर्ज तारीख' },
  greeting_morning: { en: 'Good morning', hi: 'सुप्रभात' },
  greeting_afternoon: { en: 'Good afternoon', hi: 'नमस्ते' },
  greeting_evening: { en: 'Good evening', hi: 'शुभ संध्या' },
  exampleHousehold: { en: 'Example household', hi: 'उदाहरण घर' },
  yourHousehold: { en: 'Your household', hi: 'आपका घर' },
  noHousehold: { en: 'No household yet', hi: 'अभी कोई घर नहीं' },
  tryExample: { en: 'Try an example household', hi: 'उदाहरण घर देखें' },
  navSources: { en: 'Sources & data', hi: 'स्रोत और डेटा' },
  getHelp: { en: 'Get help', hi: 'मदद लें' },
  navProfile: { en: 'My household', hi: 'मेरा घर' },
  navToday: { en: 'Today', hi: 'आज' },
  navAsk: { en: 'Ask', hi: 'पूछें' },
  navRwa: { en: 'RWA notice', hi: 'RWA सूचना' },
  navHelp: { en: 'Help', hi: 'मदद' },
  airBreathe: { en: 'Air you breathe', hi: 'आपकी साँस की हवा' },
  pollutionRelease: { en: 'Pollution you release', hi: 'आपके द्वारा छोड़ा गया प्रदूषण' },
  cantChange: { en: "I can't change this", hi: 'मैं इसे नहीं बदल सकता' },
  loading: { en: 'Working it out…', hi: 'हिसाब लगाया जा रहा है…' },
  offline: {
    en: 'You are offline. Showing the saved recorded day and Help.',
    hi: 'आप ऑफ़लाइन हैं। सहेजा गया दर्ज दिन और मदद दिखाई जा रही है।',
  },
  reviewNote: { en: 'Hindi text is a draft pending native review.', hi: 'हिंदी पाठ मसौदा है, समीक्षा बाकी है।' },
} as const;

/** UI chrome text in the selected language (Punjabi falls back to English). */
export function t(key: keyof typeof UI, lang: Lang): string {
  const entry = UI[key];
  return lang === 'hi' ? entry.hi : entry.en;
}

/** HTML lang attribute value for text shown in `lang`. */
export function langAttr(lang: Lang): 'en' | 'hi' {
  return lang === 'hi' ? 'hi' : 'en';
}

const REASONS: Record<string, string> = {
  compare_contact: 'Compared with your usual time.',
  same_window: 'Same window as before.',
  missing_hour: 'Estimate unavailable: the station has no reading for part of this window.',
  no_data: 'Estimate unavailable: no station data for this window.',
  qa_flag: 'Estimate unavailable: a reading in this window is flagged for checking.',
  event_fixed: 'You marked this as fixed, so no saving is claimed for a move that did not happen.',
  no_flexible_event: 'Tell us which event can move to compare times.',
  station_unmapped: 'No station data for this locality yet, so times are not compared.',
  station_distant: 'No station data for this locality yet: the nearest station with data is too far away, so times are not compared.',
  activity_limit: 'Air is poor today: strenuous outdoor activity is not scheduled into any window.',
  no_eligible_window: 'No allowed time has a reading to compare.',
  baseline_unknown: 'Your usual time has no reading, so there is no clear comparison.',
  baseline_not_worse: 'No allowed time is lower than your usual time: no clear comparison.',
  lower_window_found: 'A lower window was found within your allowed times.',
  same_walk: 'Same walk, different time: the pollution you release does not change.',
  same_cycle: 'Same bicycle ride, different time: the pollution you release does not change.',
  mode_not_entered: 'How you travel was not entered, so the pollution you release is not estimated.',
  same_direct_exhaust: 'Same direct exhaust: moving a vehicle trip in time does not change it.',
  trip_saved: 'Direct exhaust avoided by joining a ride that was already going.',
  trip_ran: 'The car still went, so nothing was avoided.',
  extra_emitted: 'The detour adds more exhaust than it saves: extra emitted.',
  sign_crossing: 'The result could go either way: no clear saving.',
  no_change: 'No change in direct exhaust.',
  grams_unknown: 'Vehicle-km shown; grams unknown because no matching factor exists.',
  estimate_unavailable: 'Estimate unavailable: this input was not given.',
  action_unconfirmed: 'Action unconfirmed: nothing is counted until an adult confirms it was done.',
  meal_compare: 'Same meal, different fuel, in the study scenario.',
  same_fuels: 'Same fuels in both meals: no change.',
  not_equivalent: 'Estimate unavailable: the two meals are not equivalent.',
  factor_unmatched: 'Estimate unavailable: no study factor matches this fuel and stove.',
  size_room: 'Illustrative sizing target for a particle cleaner at its running speed.',
};

const RANK_REASONS: Record<string, string> = {
  comparison_not_assessed: 'Household timing comparison not assessed for this feed.',
  archive_mode: 'Not used to rank times: the plan uses the recorded station readings.',
  no_key: 'Not used to rank times: the live station feed is not connected.',
  observation_unavailable: 'Not used to rank times: there is no recent station reading to check it against.',
  stale: 'Not used to rank times: the latest station reading is too old.',
  station_distant: 'Not used to rank times: no station with data is close enough to check it against.',
  station_unmapped: 'Not used to rank times: no station with data is close enough to check it against.',
};

/** Why the regional model is not ranking windows. */
export function rankReasonText(id: string | null): string {
  return (id && RANK_REASONS[id]) ?? 'Not used to rank times: a freshness check did not pass.';
}

/** Plain-language text for a receipt or ranking reason ID. */
export function reasonText(id: string): string {
  if (id.startsWith('latest_')) return 'Latest data did not pass the freshness checks, so no clear comparison is shown.';
  return REASONS[id] ?? 'No clear comparison.';
}

const BOUNDARIES: Record<string, string> = {
  'boundary.contact':
    'Outdoor station-based concentration-time for the same adult, route and duration. Not inhaled dose, not daily exposure, not a health benefit.',
  'boundary.trip': 'Direct exhaust PM2.5 from the vehicle leg only. No CO₂e, no city-air effect.',
  'boundary.errand': 'Direct emissions from the errand itself. A walk releases no exhaust at any time of day.',
  'boundary.meal': 'In-use PM2.5 from the stove in the study scenario. Personal exposure stays unknown.',
  'boundary.room':
    'Clean-air delivery target for a mechanical particle cleaner. No reduction percentage, no carbon monoxide protection, no purchase needed.',
  'boundary.free_action': 'A free source-control step. Grams are not estimated.',
};

/** What a receipt does and does not measure. */
export function boundaryText(id: string): string {
  return BOUNDARIES[id] ?? '';
}

const ACTIONS: Record<string, string> = {
  'free.skip_incense': 'Free step today: skip optional incense or agarbatti indoors.',
  window_advice_withheld: 'No window advice: indoor air was not measured, and outdoor air may be worse.',
  activity_limit: 'Keep strenuous activity indoors or skip it today.',
  'care.vulnerable_short_outdoors': 'Someone here is more vulnerable to smoke: keep time outdoors short and skip strenuous activity today.',
  'cook.lpg': 'Cook this meal on LPG instead of solid fuel when you can.',
  'cook.already_clean': 'You already cook on a cleaner fuel. The cooking card shows what the swap saves for homes that do not.',
  'cook.single_room_smoke': 'Cooking smoke stays in your only room: use the LPG stove for this meal when you can.',
  'room.info_only': 'No purchase needed: the room sizer is information only.',
  'room.size_info': 'If you buy or borrow a particle cleaner, the room sizer shows the capacity this room needs.',
  'commute.shared_ride': 'Join a ride that is already going instead of a dedicated car trip.',
};

/** Action IDs chosen by the household's lifestyle answers (risk group, fuel, room, budget). */
export const TAILORED_ACTIONS = [
  'care.vulnerable_short_outdoors',
  'cook.lpg',
  'cook.already_clean',
  'cook.single_room_smoke',
  'room.info_only',
  'room.size_info',
];

/** Plain-language text for an action ID. */
export function actionText(id: string): string {
  return ACTIONS[id] ?? id;
}

const ORDER_STATUS: Record<string, string> = {
  stage_active: 'GRAP Stage III in force on this date',
  stage_revoked: 'GRAP Stage III revoked; Stages I and II continue',
  transition_unverified: 'Order changed on this date; transition time unverified',
  out_of_scope: 'GRAP orders do not cover this locality',
  no_record: 'No recorded GRAP order for this date',
};

/** Order status sentence. */
export function orderText(status: string): string {
  return ORDER_STATUS[status] ?? status;
}

/** An integral limit from the constants registry (e.g. `text_cap`), never hand-copied. */
export function limit(name: string): number {
  const entry = constants.entries.find((e) => e.name === name);
  if (entry === undefined || typeof entry.value !== 'string') throw new Error(`unknown limit ${name}`);
  return Number.parseInt(entry.value, 10);
}

const FORMULAS: Record<string, string> = {
  outdoor_contact:
    'Station PM2.5 for each hour × the part of that hour the errand overlaps, added up; usual time minus the new time, same duration.',
  errand_direct_pm25: 'Moving the same walk to another time changes no exhaust.',
  trip_direct_pm25: 'Inventory exhaust factor for this car class × vehicle-km cancelled, minus any detour, as a conservative range.',
  meal_direct_pm25: 'Study emission factor × kg of every fuel burned, before minus after; the range uses the study spread.',
  smoke_cadr: 'Room length × width × height × an illustrative clean-air target rate for smoke.',
};

/** Plain-language formula for a receipt metric (no numbers; they come from slots). */
export function formulaText(metric: string): string {
  return FORMULAS[metric] ?? '';
}
