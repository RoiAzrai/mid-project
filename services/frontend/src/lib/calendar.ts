// "Add to calendar" for an appointment: a Google Calendar link and an .ics file, both built here.
// PRIVACY: the entry leaves our system. It holds the therapist's display name, the time and the slot id
// (the .ics UID) and nothing else: no patient name, no diagnosis, no notes, no clinical text.

export const DEFAULT_TITLE = "פגישה ב-TheraBrief";
const ICS_PRODUCT_ID = "-//TheraBrief//Appointments//HE";
const UID_DOMAIN = "therabrief";

export type CalendarEvent = { slotId: string; startIso: string; endIso: string; therapistName?: string | null };

export function eventTitle(therapistName?: string | null): string {
  const name = therapistName?.trim();
  return name ? `פגישה עם ${name}` : DEFAULT_TITLE;
}

/** 20261210T070000Z: UTC, no separators. */
function utcStamp(value: Date | string | number): string {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function googleCalendarUrl(event: CalendarEvent): string {
  const query = new URLSearchParams({
    action: "TEMPLATE",
    text: eventTitle(event.therapistName),
    dates: `${utcStamp(event.startIso)}/${utcStamp(event.endIso)}`,
  });
  return `https://calendar.google.com/calendar/render?${query.toString()}`;
}

/** RFC 5545 TEXT: backslash, semicolon, comma and line breaks. */
export function escapeIcsText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

/** Lines are at most 75 octets; a longer one continues on the next line after one space. Never splits a character. */
function fold(line: string): string {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let current = "";
  let size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    const limit = lines.length === 0 ? 75 : 74; // a continuation line starts with a space
    if (size + bytes > limit) {
      lines.push(current);
      current = "";
      size = 0;
    }
    current += char;
    size += bytes;
  }
  lines.push(current);
  return lines.join("\r\n ");
}

export function buildIcs(event: CalendarEvent, now: Date = new Date()): string {
  const uid = `${event.slotId.replace(/[^A-Za-z0-9_.-]/g, "")}@${UID_DOMAIN}`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${ICS_PRODUCT_ID}`,
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${utcStamp(now)}`,
    `DTSTART:${utcStamp(event.startIso)}`,
    `DTEND:${utcStamp(event.endIso)}`,
    `SUMMARY:${escapeIcsText(eventTitle(event.therapistName))}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** A link that downloads the .ics without a round trip to the server. */
export function icsDataUrl(event: CalendarEvent, now?: Date): string {
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(buildIcs(event, now))}`;
}
