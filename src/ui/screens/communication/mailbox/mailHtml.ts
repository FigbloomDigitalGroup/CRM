// Showing an email's HTML safely, without a sanitiser library (ported from Figbloom HR).
//
// The HTML is never put into the app's own page. It goes into an <iframe sandbox srcdoc> that has neither allow-scripts nor allow-same-origin,
// so nothing in the email can run, read the app's session, or reach the app's page; and a Content-Security-Policy in the document itself allows
// only inline styles and embedded images: no scripts, frames, fonts, forms posting anywhere, or requests to the internet. Images from the
// internet (which tell the sender you opened the email) stay blocked until the reader asks for them, which widens img-src to https: only.
// Links open in a new tab, and every link gets rel="noopener noreferrer"; no referrer is sent.

/** The policy for the email's document; `showImages` lets images from https: sites load. */
export const mailCsp = (showImages: boolean) => `default-src 'none'; style-src 'unsafe-inline'; img-src ${showImages ? "https: data: cid:" : "data: cid:"}`;

/** The sandbox for the iframe: links may open a new tab (outside the sandbox); nothing else. */
export const MAIL_SANDBOX = "allow-popups allow-popups-to-escape-sandbox";

const REMOTE = /(?:\bsrc|\bbackground|\bposter|\bsrcset)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i;

/** Does the email load anything from the internet (images, backgrounds) that is blocked until asked for? */
export const hasRemoteContent = (html: string) => REMOTE.test(html);

const SAFE_HREF = /^(?:https?:|mailto:|tel:|#)/i;

/** Every link opens in a new tab without telling the site where it came from; done on an inert copy (DOMParser runs no scripts). Not what makes the email safe (the sandbox and policy are). */
function withSafeLinks(html: string): string {
  if (typeof DOMParser === "undefined") return html;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("a[href], area[href]").forEach((a) => {
      if (!SAFE_HREF.test((a.getAttribute("href") ?? "").trim())) a.removeAttribute("href");
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    });
    doc.querySelectorAll("base, meta[http-equiv], script, iframe, frame, object, embed").forEach((el) => el.remove());
    return `${doc.head.innerHTML}${doc.body.innerHTML}`;
  } catch {
    return html;
  }
}

/** The whole document for the iframe's srcdoc: our policy and link rules first, then the email. */
export function mailSrcDoc(html: string, showImages: boolean): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${mailCsp(showImages)}">` +
    '<meta name="referrer" content="no-referrer">' +
    '<base target="_blank">' +
    "<style>html,body{margin:0;padding:0}body{padding:12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:14px;color:#1f2937;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style>" +
    "</head><body>" +
    withSafeLinks(html) +
    "</body></html>"
  );
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/gi;

/** Plain text split into text and http(s) links, for showing with clickable links (React escapes the text). */
export function linkifyText(text: string): ({ text: string } | { href: string })[] {
  const out: ({ text: string } | { href: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    out.push({ href: m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}
