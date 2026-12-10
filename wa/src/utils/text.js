/** Split long replies at paragraph, line, sentence, then word boundaries. */
export function chunkText(text, limit = 4000) {
  const chunks = [];
  let rest = String(text).trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    let cut = -1;
    for (const sep of ['\n\n', '\n', '. ', '? ', '! ', ' ']) {
      const i = window.lastIndexOf(sep);
      if (i > limit * 0.4) { cut = i + sep.length; break; }
    }
    if (cut === -1) cut = limit;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** Safety net for Markdown that WhatsApp would show as raw characters. */
export function toWhatsAppFormat(text) {
  return String(text)
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/~~(.+?)~~/g, '~$1~');
}

export const clip = (value, max) => String(value ?? '').slice(0, max);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
