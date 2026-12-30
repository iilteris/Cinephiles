// Çok basit küfür/argo filtresi. Üretim için harici bir liste/servisle değiştirilebilir.
const BANNED = [
  'orospu', 'piç', 'amk', 'sik', 'siktir', 'oç',
  // Listed with their suffixes: "götür" is an ordinary word
  'göt', 'götü', 'götün', 'götüne', 'götünü', 'götünde', 'götünden', 'götüm', 'götüme', 'götümü',
  'fuck', 'shit', 'bitch', 'asshole', 'cunt',
];

// Not \b: it only knows ASCII letters, so words that start or end with ç would not match
const matcher = (words: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(${words.join('|')})(?![\\p{L}\\p{N}_])`, 'u');

const anyBanned = matcher(BANNED);
// "SIK" is the capital form of the ordinary word "sık"
const bannedWithoutSik = matcher(BANNED.filter((word) => word !== 'sik'));

export function containsProfanity(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = text.normalize('NFC');
  // Turkish lower case turns İ into i and I into ı. The second check finds English words
  // and Turkish ones typed in capitals without the dot.
  return (
    anyBanned.test(normalized.toLocaleLowerCase('tr')) ||
    bannedWithoutSik.test(normalized.toLowerCase())
  );
}
