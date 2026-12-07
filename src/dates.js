'use strict';

// Finds plans in a message ("see you Friday at 7pm", "내일 오후 3시에 만나") and turns them
// into a start and end time. Korean and English. Deliberately cautious: it needs a date
// and a time, or one of the two plus an event word like "dinner" or "회의".

const MIN = 60 * 1000;

const CUES = [
  [/(저녁\s*(먹|식사|약속)|dinner|supper)/i, 'Dinner'],
  [/(점심|lunch|브런치|brunch)/i, 'Lunch'],
  [/(아침\s*(먹|식사)|breakfast)/i, 'Breakfast'],
  [/(커피|카페|coffee)/i, 'Coffee'],
  [/(회의|미팅|meeting|conference|컨퍼런스|세미나|seminar|webinar|워크숍|workshop|연수)/i, 'Meeting'],
  [/(통화|전화|\bcall\b|\bzoom\b|화상)/i, 'Call'],
  [/(수업|강의|\bclass\b|lecture|레슨|lesson|tutoring|과외)/i, 'Class'],
  [/(시험|\bexam\b|quiz|퀴즈|평가)/i, 'Exam'],
  [/(마감|제출|deadline|\bdue\b)/i, 'Deadline'],
  [/(면접|interview)/i, 'Interview'],
  [/(생일|birthday|bday)/i, 'Birthday'],
  [/(파티|party|회식|모임|gathering)/i, 'Get-together'],
  [/(영화|movie|cinema)/i, 'Movie'],
  [/(공연|콘서트|concert|뮤지컬|musical)/i, 'Show'],
  [/(결혼식|wedding)/i, 'Wedding'],
  [/(진료|병원|치과|appointment|예약|reservation|booking|booked)/i, 'Appointment'],
  [/(여행|비행기|항공|flight|trip|출장)/i, 'Trip'],
  [/(발표|presentation)/i, 'Presentation'],
  [/(상담|consultation)/i, 'Consultation'],
  [/(행사|event)/i, 'Event'],
  [/(저녁|만나|만날|보자|봐요|봬요|뵙|뵐|약속|see you|see u\b|\bmeet\b|meet up|meetup|hang out|catch up|pick (you|me) up|데리러)/i, 'Meet'],
];

const KO_DAY = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };
const EN_DAY = {
  sunday: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2, wednesday: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6,
};
const EN_MONTH = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const MORNING_WORDS = /(오전|아침|새벽|morning|breakfast|\bam\b|a\.m\.)/i;
const EVENING_WORDS = /(오후|저녁|밤|점심|evening|tonight|night|dinner|lunch|afternoon|\bpm\b|p\.m\.)/i;

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function addMinutes(d, n) {
  return new Date(d.getTime() + n * MIN);
}
const mondayIndex = (dow) => (dow + 6) % 7;
const monthIndex = (name) => EN_MONTH[String(name).toLowerCase().slice(0, 3)];

function makeDate(y, m, d) {
  const x = new Date(y, m, d);
  return x.getMonth() === m && x.getDate() === d ? x : null;
}

// A month/day with no year: this year, or next year if it has already passed.
function upcoming(ref, m, d) {
  const today = startOfDay(ref);
  let x = makeDate(ref.getFullYear(), m, d);
  if (x && x < addDays(today, -1)) x = makeDate(ref.getFullYear() + 1, m, d);
  return x;
}

function weekdayDate(ref, dow, mod) {
  const today = startOfDay(ref);
  if (mod === 'this' || mod === 'next' || mod === 'after-next') {
    const monday = addDays(today, -mondayIndex(today.getDay()));
    const extra = mod === 'next' ? 7 : mod === 'after-next' ? 14 : 0;
    return addDays(monday, extra + mondayIndex(dow));
  }
  return addDays(today, (dow - today.getDay() + 7) % 7);
}

// ------------------------------------------------------------------ dates

const DATE_RULES = [
  // 2026년 12월 10일
  { re: /(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/, kind: 'absolute', fn: (m) => makeDate(+m[1], +m[2] - 1, +m[3]) },
  // 2026-12-10, 2026.12.10
  { re: /\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/, kind: 'absolute', fn: (m) => makeDate(+m[1], +m[2] - 1, +m[3]) },
  // 12월 10일
  { re: /(\d{1,2})\s*월\s*(\d{1,2})\s*일/, kind: 'absolute', fn: (m, ref) => upcoming(ref, +m[1] - 1, +m[2]) },
  // Dec 10, December 10th
  { re: new RegExp(`\\b${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i'), kind: 'absolute', fn: (m, ref) => upcoming(ref, monthIndex(m[1]), +m[2]) },
  // 10 Dec, 10th of December
  { re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\b`, 'i'), kind: 'absolute', fn: (m, ref) => upcoming(ref, monthIndex(m[2]), +m[1]) },
  // 12/10 (month/day)
  { re: /(?<![\d/.:])(\d{1,2})\/(\d{1,2})(?![\d/])/, kind: 'absolute', fn: (m, ref) => (+m[1] >= 1 && +m[1] <= 12 ? upcoming(ref, +m[1] - 1, +m[2]) : null) },
  // 글피, 모레, 내일모레, day after tomorrow
  { re: /글피/, kind: 'relative', fn: (m, ref) => addDays(startOfDay(ref), 3) },
  { re: /(내일\s*모레|모레|day after tomorrow)/i, kind: 'relative', fn: (m, ref) => addDays(startOfDay(ref), 2) },
  { re: /(내일|(?:^|[^가-힣])낼(?=[\s에은도]|$)|\btomorrow\b|\btmrw?\b|\btomorow\b)/i, kind: 'relative', fn: (m, ref) => addDays(startOfDay(ref), 1) },
  { re: /(오늘|금일|\btoday\b|\btonight\b)/i, kind: 'relative', fn: (m, ref) => startOfDay(ref) },
  // 다음 주 금요일, 이번 주 토요일, 금요일, 금욜
  {
    re: /(다다음\s*주|다음\s*주|담주|차주|이번\s*주|금주)?\s*([월화수목금토일])\s*(?:요일|욜)/,
    kind: 'weekday',
    fn: (m, ref) => {
      const w = m[1] ? m[1].replace(/\s/g, '') : '';
      const mod = w === '다다음주' ? 'after-next' : /다음주|담주|차주/.test(w) ? 'next' : /이번주|금주/.test(w) ? 'this' : '';
      return { date: weekdayDate(ref, KO_DAY[m[2]], mod), mod };
    },
  },
  // next Friday, this Monday, Fri
  {
    re: /\b(?:(this|next|coming)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|thu(?:rs?)?|fri)\b\.?/i,
    kind: 'weekday',
    fn: (m, ref) => {
      const mod = m[1] ? (m[1].toLowerCase() === 'coming' ? '' : m[1].toLowerCase()) : '';
      return { date: weekdayDate(ref, EN_DAY[m[2].toLowerCase()], mod), mod };
    },
  },
  // 10일에, 10일 오후 3시 (day of this month)
  {
    re: /(?<![\d월])(\d{1,2})\s*일(?=\s*(?:에|날|오전|오후|아침|점심|저녁|밤|새벽|\d))/,
    kind: 'absolute',
    fn: (m, ref) => {
      const d = +m[1];
      let x = makeDate(ref.getFullYear(), ref.getMonth(), d);
      if (x && x < startOfDay(ref)) x = makeDate(ref.getFullYear(), ref.getMonth() + 1, d) || null;
      return x;
    },
  },
];

function findDate(text, ref) {
  for (const rule of DATE_RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const res = rule.fn(m, ref);
    if (!res) continue;
    const date = res instanceof Date ? res : res.date;
    if (!date) continue;
    return { day: date, kind: rule.kind, mod: res instanceof Date ? '' : res.mod, index: m.index, end: m.index + m[0].length };
  }
  return null;
}

// ------------------------------------------------------------------ times

function resolveHour(h, prefix, text) {
  const p = String(prefix || '').toLowerCase();
  let hour = h;
  let shift = 0;
  if (/오후|저녁|낮|pm|p\.m\./.test(p)) {
    if (hour < 12) hour += 12;
  } else if (/밤/.test(p)) {
    if (hour === 12) {
      hour = 0;
      shift = 1;
    } else if (hour < 12) hour += 12;
  } else if (/점심/.test(p)) {
    if (hour <= 4) hour += 12;
  } else if (/오전|아침|새벽|am|a\.m\./.test(p)) {
    if (hour === 12) hour = 0;
  } else if (hour >= 1 && hour <= 7) {
    hour = MORNING_WORDS.test(text) ? hour : hour + 12;
  } else if (hour >= 8 && hour <= 11) {
    hour = EVENING_WORDS.test(text) ? hour + 12 : hour;
  }
  return { hour, shift };
}

function findTime(text) {
  // 3-5pm, 3:30 to 5 pm
  let m = /\b(\d{1,2})(?::([0-5]\d))?\s*(?:-|–|to)\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)/i.exec(text);
  if (m) {
    const end = resolveHour(+m[3], m[5], text);
    let start = resolveHour(+m[1], m[5], text);
    if (start.hour > end.hour) start = resolveHour(+m[1], '', text);
    return { h: start.hour, m: +(m[2] || 0), end: { h: end.hour, m: +(m[4] || 0) }, index: m.index, endIndex: m.index + m[0].length };
  }

  const found = [];
  const push = (index, length, h, min, prefix, shift = 0) => found.push({ index, end: index + length, h, m: min, prefix, shift });

  const ko = /(오전|오후|아침|점심|저녁|밤|새벽|낮)?\s*(\d{1,2})\s*시(?!간)(?:\s*(\d{1,2})\s*분|\s*(반))?/g;
  while ((m = ko.exec(text))) {
    const h = +m[2];
    if (h > 24) continue;
    const r = resolveHour(h, m[1], text);
    push(m.index, m[0].length, r.hour % 24, m[4] ? 30 : +(m[3] || 0), m[1] || '', r.shift);
  }
  const digital = /(오전|오후)?\s*(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])\s*(am|pm|a\.m\.|p\.m\.)?/gi;
  while ((m = digital.exec(text))) {
    const prefix = m[1] || m[4] || '';
    const h = +m[2];
    const r = h > 12 ? { hour: h, shift: 0 } : resolveHour(h, prefix, text);
    push(m.index, m[0].length, r.hour, +m[3], prefix, r.shift);
  }
  const ampm = /\b(\d{1,2})(?:\.([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)/gi;
  while ((m = ampm.exec(text))) {
    if (found.some((f) => m.index >= f.index && m.index < f.end)) continue;
    const h = +m[1];
    if (h < 1 || h > 12) continue;
    const r = resolveHour(h, m[3], text);
    push(m.index, m[0].length, r.hour, +(m[2] || 0), m[3]);
  }
  const at = /\bat\s+(\d{1,2})(?::([0-5]\d))?(?![\d:%]|\s*(?:am|pm|a\.m|p\.m|people|ppl|percent|min|hour|hr|day|week|month|year|st\b|nd\b|rd\b|th\b|\/))/gi;
  while ((m = at.exec(text))) {
    if (found.some((f) => m.index >= f.index && m.index < f.end)) continue;
    const h = +m[1];
    if (h < 1 || h > 23) continue;
    const r = h > 12 ? { hour: h, shift: 0 } : resolveHour(h, '', text);
    push(m.index, m[0].length, r.hour, +(m[2] || 0), '');
  }
  const noon = /(정오|\bnoon\b)/i.exec(text);
  if (noon) push(noon.index, noon[0].length, 12, 0, 'noon');

  if (!found.length) return null;
  found.sort((a, b) => a.index - b.index);
  const first = found[0];
  const result = { h: first.h, m: first.m, shift: first.shift, index: first.index, endIndex: first.end };
  const second = found[1];
  if (second) {
    const gap = text.slice(first.end, second.index);
    if (gap.length <= 8 && /^\s*(?:부터)?\s*(?:-|–|~|to|until|till)?\s*$/i.test(gap) && /부터|-|–|~|to|until|till/i.test(gap)) {
      let eh = second.h;
      if (!second.prefix && eh < first.h && eh + 12 < 24) eh += 12;
      result.end = { h: eh, m: second.m };
      result.endIndex = second.end;
    }
  }
  return result;
}

function findCue(text) {
  for (const [re, label] of CUES) if (re.test(text)) return label;
  return null;
}

function snippetOf(text, ranges) {
  const valid = ranges.filter(Boolean);
  if (!valid.length) return '';
  const from = Math.min(...valid.map((r) => r[0]));
  const to = Math.max(...valid.map((r) => r[1]));
  return text.slice(from, Math.min(to, from + 48)).trim();
}

/**
 * detectEvent(text, refTime) -> { start, end, allDay, label, snippet } | null
 * refTime is when the message was sent (ISO string or Date); defaults to now.
 */
function detectEvent(text, refTime) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length < 4 || t.length > 4000) return null;
  const ref = refTime ? new Date(refTime) : new Date();
  if (Number.isNaN(ref.getTime())) return null;

  const date = findDate(t, ref);
  const time = findTime(t);
  const label = findCue(t);
  if (!date && !time) return null;
  if (!date && !label) return null; // a bare time isn't a plan
  if (date && !time && !label) return null; // neither is a bare date

  const day = date ? date.day : startOfDay(ref);
  let start;
  let end;
  let allDay = false;
  if (time) {
    start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.h, time.m);
    if (time.shift) start = addDays(start, time.shift);
    if (!date && start < addMinutes(ref, -30)) start = addDays(start, 1);
    if (date && date.kind === 'weekday' && !date.mod && start < ref) start = addDays(start, 7);
    end = time.end ? new Date(start.getFullYear(), start.getMonth(), start.getDate(), time.end.h, time.end.m) : addMinutes(start, 60);
    if (end <= start) end = addMinutes(start, 60);
  } else {
    allDay = true;
    start = day;
    end = addDays(day, 1);
  }
  if (start < addDays(startOfDay(ref), allDay ? 0 : -1) || (!allDay && end < ref)) return null; // already over

  const snippet = snippetOf(t, [date && [date.index, date.end], time && [time.index, time.endIndex]]);
  return { start: start.toISOString(), end: end.toISOString(), allDay, label, snippet };
}

/** For to-dos: any date (and optional time) is enough, no event word needed. */
function detectDue(text, refTime) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const ref = refTime ? new Date(refTime) : new Date();
  const date = findDate(t, ref);
  if (!date) return null;
  const time = findTime(t);
  if (time) {
    const due = new Date(date.day.getFullYear(), date.day.getMonth(), date.day.getDate(), time.h, time.m);
    return { due: due.toISOString(), allDay: false };
  }
  return { due: date.day.toISOString(), allDay: true };
}

module.exports = { detectEvent, detectDue, findDate, findTime, findCue };
