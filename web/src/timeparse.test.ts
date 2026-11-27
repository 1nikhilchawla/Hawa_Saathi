import { describe, expect, it } from 'vitest';
import { parseTimes } from './timeparse';

const times = (text: string) => parseTimes(text).map((s) => s.time);

describe('F6 time suggestions from "Describe your day"', () => {
  it.each([
    ['School pickup 15:30, errand can move', ['15:30']],
    ['subah 8 baje sabzi lene jaana hai', ['08:00']],
    ['subah 8', ['08:00']],
    ['shaam 4 baje tuition', ['16:00']],
    ['dopahar 1 baje khana', ['13:00']],
    ['raat 10 baje', ['22:00']],
    ['raat 12 baje', ['00:00']],
    ['pickup at 3:30 pm', ['15:30']],
    ['errand at 9 am', ['09:00']],
    ['सुबह 8 बजे दुकान', ['08:00']],
    ['शाम ४ बजे', ['16:00']],
    ['8 baje kaam', ['08:00', '20:00']],
    ['School ki chhutti 3 baje', ['03:00', '15:00']],
    ['12 baje', ['12:00']],
  ])('%s', (text, expected) => {
    expect(times(text)).toEqual(expected);
  });

  it('ignores numbers that are not times and never repeats a time', () => {
    expect(times('2 bachche, 1 kamra, 3 log')).toEqual([]);
    expect(times('15:30 and again 15:30')).toEqual(['15:30']);
    expect(times('25:00 or 9:75')).toEqual([]);
  });
});
