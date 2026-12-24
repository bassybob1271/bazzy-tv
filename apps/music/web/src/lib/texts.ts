/* Plain characters fit 160 to a text; one emoji or curly quote drops that to 70 */
const GSM = /^[\n\r !"#$%&'()*+,\-./0-9:;<=>?@A-Z_a-z£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/;

/** How a finished text (sender name and STOP line included) will be charged. */
export function textFit(full: string) {
  const plain = GSM.test(full);
  const len = plain ? full.length + (full.match(/[\^{}\\[~\]|€]/g)?.length ?? 0) : full.length;
  const one = plain ? 160 : 70, more = plain ? 153 : 67;
  return { plain, left: one - len, segments: len <= one ? 1 : Math.ceil(len / more) };
}

/** The server does the same: curly quotes and long dashes become plain ones, so they don't cost extra. */
export const plainText = (t: string) => t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...").replace(/\s+/g, " ").trim();
