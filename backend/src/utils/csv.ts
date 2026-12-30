// CSV üretim yardımcıları (admin dışa aktarımları için).

// Excel/Sheets, "=", "+", "-", "@" veya tab/CR ile başlayan hücreleri formül
// olarak çalıştırabilir (CSV injection). Kullanıcı kaynaklı değerler
// (username, displayName, title...) dışa aktarıldığından bu hücreler tek
// tırnak ile nötrlenir.
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

// Every field is quoted. Excel set to a Turkish locale splits on ";" as well, so an
// unquoted "x;=HYPERLINK(...)" would become a second cell that starts a formula.
export function csvEscape(value: unknown): string {
  let s = value == null ? '' : String(value);
  if (FORMULA_PREFIX_RE.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(headers: string[], rows: (string | number | null)[][]): string {
  return [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join(
    '\n',
  );
}
