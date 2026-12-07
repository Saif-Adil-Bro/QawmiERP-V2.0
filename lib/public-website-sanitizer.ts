/**
 * Strict server-side & client-safe allowlist HTML + scoped CSS sanitizer
 * for public website custom pages (FOLLOWUP102 — Part C).
 *
 * Zero external dependencies — deterministic tokenizer that:
 * 1. Allows only safe formatting, layout, link, image (`https://` only), and table tags.
 * 2. Strips dangerous tags (`script`, `iframe`, `object`, `embed`, `form`, `input`,
 *    `button`, `svg`, `math`, `meta`, `link`, `base`, etc.) including their inner payloads.
 * 3. Strips all `on*` event attributes, DOM-clobbering `id`/`name`, and unsafe URLs
 *    (`javascript:`, `data:`, `vbscript:`, `file:`).
 * 4. Filters inline `style` attributes AND `<style>` blocks against a strict safe CSS
 *    property allowlist, rejecting `expression(`, `url(`, `@import`, `behavior:`,
 *    `-moz-binding`, `javascript:`, `data:`, and positioning/z-index escapes.
 * 5. Prefixes every CSS selector in `<style>` blocks with `.qawmi-cms-page` so custom
 *    page styles can NEVER leak out to affect the site header, navigation, or footer.
 */

export const CMS_PAGE_SCOPE_CLASS = "qawmi-cms-page";
export const MAX_CUSTOM_PAGE_HTML_LENGTH = 50000;

export const ALLOWED_CMS_TAGS = new Set<string>([
  "p",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "blockquote",
  "a",
  "span",
  "div",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "br",
  "hr",
  "pre",
  "code",
  "sub",
  "sup",
]);

const VOID_CMS_TAGS = new Set<string>(["br", "hr", "img"]);

/** Dangerous container tags whose entire subtree (including inner text) is stripped. */
const DROP_WITH_CONTENT_TAGS = new Set<string>([
  "script",
  "iframe",
  "object",
  "applet",
  "form",
  "textarea",
  "select",
  "option",
  "button",
  "svg",
  "math",
  "template",
  "noscript",
  "head",
  "title",
  "audio",
  "video",
  "canvas",
  "frameset",
  "frame",
  "portal",
  "dialog",
]);

/** Dangerous void tags stripped completely. */
const DROP_VOID_TAGS = new Set<string>([
  "input",
  "embed",
  "meta",
  "link",
  "base",
  "source",
  "track",
  "param",
  "area",
]);

export const ALLOWED_CMS_CSS_PROPERTIES = new Set<string>([
  "color",
  "background-color",
  "background",
  "font-size",
  "font-weight",
  "font-style",
  "font-family",
  "text-align",
  "text-decoration",
  "text-transform",
  "text-indent",
  "line-height",
  "letter-spacing",
  "white-space",
  "word-break",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "width",
  "max-width",
  "min-width",
  "height",
  "max-height",
  "min-height",
  "box-sizing",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "border-collapse",
  "box-shadow",
  "opacity",
  "display",
  "flex-direction",
  "flex-wrap",
  "justify-content",
  "align-items",
  "gap",
  "grid-template-columns",
  "list-style",
  "list-style-type",
  "vertical-align",
  "overflow",
  "overflow-x",
  "overflow-y",
]);

const ALLOWED_DISPLAY_VALUES = new Set<string>([
  "block",
  "inline",
  "inline-block",
  "flex",
  "inline-flex",
  "grid",
  "table",
  "table-row",
  "table-cell",
  "list-item",
  "none",
]);

const ALLOWED_OVERFLOW_VALUES = new Set<string>([
  "visible",
  "hidden",
  "auto",
  "scroll",
  "clip",
]);

const ALLOWED_TEXT_ALIGN_VALUES = new Set<string>([
  "left",
  "right",
  "center",
  "justify",
  "start",
  "end",
]);

const DANGEROUS_CSS_VALUE_RE =
  /(?:expression\s*\(|url\s*\(|@import|@charset|@font-face|@namespace|javascript\s*:|vbscript\s*:|data\s*:|behavior\s*:|-moz-binding|-webkit-binding|binding\s*:|<|>|\{|\}|;)/i;

const DANGEROUS_URL_SCHEME_RE = /^(?:javascript|data|vbscript|file):/i;

function escapeHtmlText(text: string): string {
  // Preserve already-valid safe HTML entities while escaping bare &, <, >
  return text
    .replace(
      /&(?!(?:amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g,
      "&amp;"
    )
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(
      /&(?!(?:amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-fA-F]{1,6});)/g,
      "&amp;"
    )
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeHtmlEntitiesBasic(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function decodeCssEscapes(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/\\([^\n\r\f])/g, "$1");
}

/**
 * Validates a link `href` for custom HTML pages.
 * Allows only `https://`, `http://`, `mailto:`, `tel:`, `#...`, or `/...` (not `//`).
 */
export function sanitizePublicLinkHref(raw: string): string | null {
  const decoded = decodeHtmlEntitiesBasic(String(raw || ""))
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!decoded) return null;
  if (DANGEROUS_URL_SCHEME_RE.test(decoded)) return null;

  if (decoded.startsWith("#")) {
    return /^#[a-zA-Z0-9_-]{1,80}$/.test(decoded) ? decoded : null;
  }
  if (decoded.startsWith("/")) {
    if (decoded.startsWith("//")) return null;
    return decoded.slice(0, 1024);
  }
  if (/^mailto:[^\s<>"]+$/i.test(decoded)) {
    return decoded.slice(0, 256);
  }
  if (/^tel:[+0-9()\-\s]{3,32}$/i.test(decoded)) {
    return decoded.slice(0, 64);
  }
  try {
    const parsed = new URL(decoded);
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Validates an `<img>` `src` attribute for custom HTML pages.
 * Strictly requires `https://` with a valid hostname.
 */
export function sanitizePublicImgSrc(raw: string): string | null {
  const decoded = decodeHtmlEntitiesBasic(String(raw || ""))
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim();
  if (!decoded) return null;
  if (DANGEROUS_URL_SCHEME_RE.test(decoded)) return null;
  try {
    const parsed = new URL(decoded);
    if (
      parsed.protocol === "https:" &&
      parsed.hostname &&
      parsed.hostname.includes(".")
    ) {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Filters a CSS declaration list (e.g. `color: #065f46; padding: 12px;`) against
 * `ALLOWED_CMS_CSS_PROPERTIES` and blocks dangerous CSS values/functions.
 */
export function sanitizeCssDeclarations(rawDeclarations: string): string {
  const cleaned = String(rawDeclarations || "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();
  if (!cleaned) return "";

  const safeParts: string[] = [];
  const declarations = cleaned.split(";");

  for (const decl of declarations) {
    const trimmed = decl.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;

    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
    if (!ALLOWED_CMS_CSS_PROPERTIES.has(prop)) continue;

    const rawVal = trimmed.slice(colonIdx + 1).trim();
    if (!rawVal || rawVal.length > 300) continue;

    // Decode CSS escapes and check both raw & decoded forms for dangerous constructs
    const decodedVal = decodeCssEscapes(rawVal).trim();
    if (
      !decodedVal ||
      DANGEROUS_CSS_VALUE_RE.test(rawVal) ||
      DANGEROUS_CSS_VALUE_RE.test(decodedVal) ||
      rawVal.includes("\\")
    ) {
      continue;
    }

    // Strip `!important`? Actually safe `!important` inside scoped container is harmless,
    // check value without optional trailing `!important` for enum properties.
    const valNoImportant = decodedVal.replace(/\s*!important\s*$/i, "").trim().toLowerCase();

    if (prop === "display" && !ALLOWED_DISPLAY_VALUES.has(valNoImportant)) {
      continue;
    }
    if (
      (prop === "overflow" || prop === "overflow-x" || prop === "overflow-y") &&
      !ALLOWED_OVERFLOW_VALUES.has(valNoImportant)
    ) {
      continue;
    }
    if (
      prop === "text-align" &&
      !ALLOWED_TEXT_ALIGN_VALUES.has(valNoImportant)
    ) {
      continue;
    }

    safeParts.push(`${prop}: ${decodedVal}`);
  }

  return safeParts.join("; ");
}

function scopeSingleSelector(
  rawSelector: string,
  scopeClass: string
): string | null {
  const sel = rawSelector.replace(/\s+/g, " ").trim();
  if (!sel || sel.length > 200) return null;

  // Reject dangerous tokens or HTML breakout attempts in selectors
  if (
    /[<{}@;\\]/.test(sel) ||
    /(?:javascript|expression|url\s*\(|behavior|-moz-binding)/i.test(sel)
  ) {
    return null;
  }

  // Allow safe CSS selectors (elements, classes, pseudo-classes, combinators, basic attrs)
  if (!/^[a-zA-Z0-9_\-.\s>+~:*,\[\]="':()]+$/.test(sel)) {
    return null;
  }

  const scopePrefix = `.${scopeClass}`;

  if (/^(?:html|body|:root)$/i.test(sel) || sel === scopePrefix) {
    return scopePrefix;
  }

  // Already scoped -> idempotent!
  if (
    sel.startsWith(scopePrefix) &&
    (sel.length === scopePrefix.length ||
      /[\s>+~.:[]/.test(sel[scopePrefix.length]))
  ) {
    return sel;
  }

  // Replace leading html/body/:root with the container scope class
  if (/^(?:html|body|:root)[\s>+~]/i.test(sel)) {
    return sel.replace(/^(?:html|body|:root)/i, scopePrefix);
  }

  return `${scopePrefix} ${sel}`;
}

function sanitizeRuleBlockList(css: string, scopeClass: string): string {
  const out: string[] = [];
  let i = 0;
  const len = css.length;

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(css[i])) i++;
    if (i >= len) break;

    // Handle @-rules
    if (css[i] === "@") {
      const start = i;
      let braceIdx = -1;
      let semiIdx = -1;
      for (let j = i; j < len; j++) {
        if (css[j] === "{") {
          braceIdx = j;
          break;
        }
        if (css[j] === ";") {
          semiIdx = j;
          break;
        }
      }

      if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
        // Statement at-rule like @import / @charset / @namespace -> drop completely
        i = semiIdx + 1;
        continue;
      }

      if (braceIdx === -1) break;

      // Find matching closing brace for block at-rule
      let depth = 0;
      let endIdx = braceIdx;
      for (let j = braceIdx; j < len; j++) {
        if (css[j] === "{") depth++;
        else if (css[j] === "}") {
          depth--;
          if (depth === 0) {
            endIdx = j;
            break;
          }
        }
      }

      const prelude = css.slice(start, braceIdx).trim();
      const inner = css.slice(braceIdx + 1, endIdx);

      // Only allow simple responsive `@media (...)` blocks; drop @font-face, @keyframes, etc.
      if (
        /^@media\s+/i.test(prelude) &&
        /^@media\s+[a-zA-Z0-9\s(),.:-]+$/i.test(prelude) &&
        !/(?:url|expression|javascript)/i.test(prelude)
      ) {
        const innerSanitized = sanitizeRuleBlockList(inner, scopeClass);
        if (innerSanitized) {
          out.push(`${prelude} {\n${innerSanitized}\n}`);
        }
      }

      i = endIdx + 1;
      continue;
    }

    // Standard selectorList { declarations }
    const openBrace = css.indexOf("{", i);
    if (openBrace === -1) break;
    const closeBrace = css.indexOf("}", openBrace + 1);
    if (closeBrace === -1) break;

    const rawSelectorList = css.slice(i, openBrace).trim();
    const rawDecls = css.slice(openBrace + 1, closeBrace).trim();
    i = closeBrace + 1;

    const safeDecls = sanitizeCssDeclarations(rawDecls);
    if (!safeDecls) continue;

    const scopedSelectors = rawSelectorList
      .split(",")
      .map((s) => scopeSingleSelector(s, scopeClass))
      .filter((s): s is string => Boolean(s));

    if (scopedSelectors.length === 0) continue;

    out.push(`${scopedSelectors.join(", ")} { ${safeDecls}; }`);
  }

  return out.join("\n");
}

/**
 * Sanitizes raw CSS from `<style>` blocks and prefixes every selector with
 * `.qawmi-cms-page` (idempotent when run repeatedly).
 */
export function sanitizeAndScopeCss(
  rawCss: string,
  scopeClass: string = CMS_PAGE_SCOPE_CLASS
): string {
  const stripped = String(rawCss || "")
    .replace(/\u0000/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();
  if (!stripped) return "";

  return sanitizeRuleBlockList(stripped, scopeClass);
}

interface ParsedTagAttr {
  name: string;
  value: string;
}

function parseAttributes(attrStr: string): ParsedTagAttr[] {
  const attrs: ParsedTagAttr[] = [];
  let i = 0;
  const len = attrStr.length;

  while (i < len) {
    while (i < len && /[\s/]/.test(attrStr[i])) i++;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrStr[i])) i++;
    const name = attrStr.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(attrStr[i])) i++;

    let value = "";
    if (i < len && attrStr[i] === "=") {
      i++;
      while (i < len && /\s/.test(attrStr[i])) i++;
      if (i < len && (attrStr[i] === '"' || attrStr[i] === "'")) {
        const quote = attrStr[i++];
        const valStart = i;
        while (i < len && attrStr[i] !== quote) i++;
        value = attrStr.slice(valStart, i);
        if (i < len && attrStr[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrStr[i])) i++;
        value = attrStr.slice(valStart, i);
      }
    }

    attrs.push({ name, value });
  }

  return attrs;
}

function sanitizeTagAttributes(
  tagName: string,
  rawAttrs: ParsedTagAttr[]
): { ok: boolean; attrsOut: string } {
  const safeAttrs: string[] = [];
  let hasTargetBlank = false;
  let hasValidImgSrc = false;
  let hasImgAlt = false;
  let hasImgLoading = false;

  for (const attr of rawAttrs) {
    const name = attr.name.toLowerCase();
    const val = attr.value;

    // Unconditionally block all event handlers and dangerous/DOM-clobbering attributes
    if (
      name.startsWith("on") ||
      name === "id" ||
      name === "name" ||
      name === "srcdoc" ||
      name === "formaction" ||
      name === "xlink:href" ||
      name === "xmlns"
    ) {
      continue;
    }

    if (name === "style") {
      const safeStyle = sanitizeCssDeclarations(decodeHtmlEntitiesBasic(val));
      if (safeStyle) {
        safeAttrs.push(`style="${escapeHtmlAttr(safeStyle)}"`);
      }
      continue;
    }

    if (name === "class") {
      const safeClasses = val
        .split(/\s+/)
        .map((c) => c.trim())
        .filter((c) => /^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}$/.test(c))
        .join(" ")
        .slice(0, 200);
      if (safeClasses) {
        safeAttrs.push(`class="${escapeHtmlAttr(safeClasses)}"`);
      }
      continue;
    }

    if (name === "dir") {
      const d = val.trim().toLowerCase();
      if (d === "ltr" || d === "rtl" || d === "auto") {
        safeAttrs.push(`dir="${d}"`);
      }
      continue;
    }

    if (name === "align") {
      const a = val.trim().toLowerCase();
      if (a === "left" || a === "center" || a === "right" || a === "justify") {
        safeAttrs.push(`align="${a}"`);
      }
      continue;
    }

    if (name === "title") {
      const t = decodeHtmlEntitiesBasic(val).trim().slice(0, 200);
      if (t) {
        safeAttrs.push(`title="${escapeHtmlAttr(t)}"`);
      }
      continue;
    }

    if (tagName === "a") {
      if (name === "href") {
        const safeHref = sanitizePublicLinkHref(val);
        if (safeHref) {
          safeAttrs.push(`href="${escapeHtmlAttr(safeHref)}"`);
        }
      } else if (name === "target") {
        const t = val.trim().toLowerCase();
        if (t === "_blank") {
          hasTargetBlank = true;
          safeAttrs.push('target="_blank"');
        } else if (t === "_self") {
          safeAttrs.push('target="_self"');
        }
      }
      continue;
    }

    if (tagName === "img") {
      if (name === "src") {
        const safeSrc = sanitizePublicImgSrc(val);
        if (safeSrc) {
          hasValidImgSrc = true;
          safeAttrs.push(`src="${escapeHtmlAttr(safeSrc)}"`);
        }
      } else if (name === "alt") {
        hasImgAlt = true;
        const alt = decodeHtmlEntitiesBasic(val).trim().slice(0, 200);
        safeAttrs.push(`alt="${escapeHtmlAttr(alt)}"`);
      } else if (name === "width" || name === "height") {
        const dim = val.trim();
        if (/^\d{1,4}(?:%|px)?$/.test(dim)) {
          safeAttrs.push(`${name}="${dim}"`);
        }
      } else if (name === "loading") {
        const l = val.trim().toLowerCase();
        if (l === "lazy" || l === "eager") {
          hasImgLoading = true;
          safeAttrs.push(`loading="${l}"`);
        }
      }
      continue;
    }

    if (tagName === "td" || tagName === "th") {
      if (name === "colspan" || name === "rowspan") {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n) && n >= 1 && n <= 20) {
          safeAttrs.push(`${name}="${n}"`);
        }
      }
      continue;
    }
  }

  if (tagName === "a" && hasTargetBlank) {
    safeAttrs.push('rel="noopener noreferrer"');
  }

  if (tagName === "img") {
    if (!hasValidImgSrc) {
      return { ok: false, attrsOut: "" };
    }
    if (!hasImgAlt) {
      safeAttrs.push('alt=""');
    }
    if (!hasImgLoading) {
      safeAttrs.push('loading="lazy"');
    }
  }

  return {
    ok: true,
    attrsOut: safeAttrs.length > 0 ? " " + safeAttrs.join(" ") : "",
  };
}

export interface SanitizedPublicPageHtml {
  /** Safe sanitized HTML markup (without `<style>` tags). */
  html: string;
  /** Safe CSS scoped to `.qawmi-cms-page` (empty if no valid style rules). */
  scopedCss: string;
  /** Canonical combined string (`<style>...</style>\n...`) for idempotent persistence. */
  combined: string;
}

/**
 * Sanitizes raw custom-page HTML (and any embedded `<style>` blocks) using a
 * deterministic allowlist tokenizer. Safe to call both on save AND before render
 * (fully idempotent).
 */
export function sanitizePublicPageHtml(rawInput: string): SanitizedPublicPageHtml {
  const input = String(rawInput || "")
    .replace(/\u0000/g, "")
    .slice(0, MAX_CUSTOM_PAGE_HTML_LENGTH);

  const scopedCssParts: string[] = [];
  const htmlChunks: string[] = [];
  const openStack: string[] = [];

  let i = 0;
  const len = input.length;

  while (i < len) {
    const ltIdx = input.indexOf("<", i);
    if (ltIdx === -1) {
      htmlChunks.push(escapeHtmlText(input.slice(i)));
      break;
    }

    if (ltIdx > i) {
      htmlChunks.push(escapeHtmlText(input.slice(i, ltIdx)));
    }

    // Strip HTML comments `<!-- ... -->`
    if (input.startsWith("<!--", ltIdx)) {
      const endComment = input.indexOf("-->", ltIdx + 4);
      i = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // Strip DOCTYPE / processing instructions `<!...>` or `<?...>`
    if (input[ltIdx + 1] === "!" || input[ltIdx + 1] === "?") {
      const gt = input.indexOf(">", ltIdx + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Find tag end `>` respecting quoted attribute values
    let pos = ltIdx + 1;
    let quoteChar: string | null = null;
    while (pos < len) {
      const ch = input[pos];
      if (quoteChar) {
        if (ch === quoteChar) quoteChar = null;
      } else {
        if (ch === '"' || ch === "'") quoteChar = ch;
        else if (ch === ">") break;
      }
      pos++;
    }

    if (pos >= len) {
      // Unclosed `<` at EOF -> escape as literal text
      htmlChunks.push(escapeHtmlText(input.slice(ltIdx)));
      break;
    }

    const rawTagContent = input.slice(ltIdx + 1, pos).trim();
    i = pos + 1;

    if (!rawTagContent) continue;

    const isClosing = rawTagContent.startsWith("/");
    const tagBody = isClosing ? rawTagContent.slice(1).trim() : rawTagContent;
    const tagMatch = tagBody.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (!tagMatch) {
      // Not a valid tag (e.g. "a < b") -> emit escaped literal
      htmlChunks.push(escapeHtmlText(input.slice(ltIdx, pos + 1)));
      continue;
    }

    const tagName = tagMatch[1].toLowerCase();
    const attrPart = tagBody.slice(tagMatch[0].length);
    const isSelfClosing = !isClosing && /\/\s*$/.test(tagBody);

    // Handle <style> blocks: extract, sanitize & scope CSS
    if (tagName === "style") {
      if (isClosing || isSelfClosing) continue;
      const closeRe = /<\/style\s*>/gi;
      closeRe.lastIndex = i;
      const closeMatch = closeRe.exec(input);
      const cssRaw = closeMatch ? input.slice(i, closeMatch.index) : input.slice(i);
      const scoped = sanitizeAndScopeCss(cssRaw, CMS_PAGE_SCOPE_CLASS);
      if (scoped) scopedCssParts.push(scoped);
      i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    // Drop forbidden container tags along with their entire inner payload
    if (DROP_WITH_CONTENT_TAGS.has(tagName)) {
      if (isClosing || isSelfClosing) continue;
      // Scan forward for matching closing tag (handling same-tag nesting)
      const tagScanRe = new RegExp(`<(\\/)?${tagName}(?:[\\s>/]|$)`, "gi");
      tagScanRe.lastIndex = i;
      let depth = 1;
      let m: RegExpExecArray | null;
      let endAfterClose = len;
      while ((m = tagScanRe.exec(input)) !== null) {
        const isEnd = Boolean(m[1]);
        const gtAfter = input.indexOf(">", m.index);
        if (gtAfter === -1) {
          endAfterClose = len;
          break;
        }
        if (isEnd) {
          depth--;
          if (depth === 0) {
            endAfterClose = gtAfter + 1;
            break;
          }
        } else {
          const selfClosed = /\/\s*$/.test(input.slice(m.index + 1, gtAfter));
          if (!selfClosed) depth++;
        }
        tagScanRe.lastIndex = gtAfter + 1;
      }
      i = endAfterClose;
      continue;
    }

    // Drop forbidden void tags
    if (DROP_VOID_TAGS.has(tagName)) {
      continue;
    }

    // Unknown/unlisted tags: drop the tag wrapper only, preserving inner text/safe children
    if (!ALLOWED_CMS_TAGS.has(tagName)) {
      continue;
    }

    if (isClosing) {
      if (VOID_CMS_TAGS.has(tagName)) continue;
      const stackIdx = openStack.lastIndexOf(tagName);
      if (stackIdx === -1) continue;
      while (openStack.length > stackIdx) {
        const popped = openStack.pop()!;
        htmlChunks.push(`</${popped}>`);
      }
      continue;
    }

    const parsedAttrs = parseAttributes(attrPart);
    const { ok, attrsOut } = sanitizeTagAttributes(tagName, parsedAttrs);
    if (!ok) continue;

    if (VOID_CMS_TAGS.has(tagName)) {
      htmlChunks.push(`<${tagName}${attrsOut} />`);
    } else if (isSelfClosing) {
      htmlChunks.push(`<${tagName}${attrsOut}></${tagName}>`);
    } else {
      htmlChunks.push(`<${tagName}${attrsOut}>`);
      openStack.push(tagName);
    }
  }

  // Close any unclosed open tags so malformed user HTML can never break outer page layout
  while (openStack.length > 0) {
    const popped = openStack.pop()!;
    htmlChunks.push(`</${popped}>`);
  }

  const html = htmlChunks.join("").trim();
  const scopedCss = scopedCssParts.join("\n").trim();
  const combined = scopedCss
    ? `<style>\n${scopedCss}\n</style>${html ? `\n${html}` : ""}`
    : html;

  return { html, scopedCss, combined };
}

/**
 * Splits `<style>...</style>` blocks from body HTML so the Visual rich-text
 * editor can preserve custom `<style>` rules intact when switching Visual <-> Code.
 */
export function splitStyleBlocksFromHtml(rawHtml: string): {
  styleBlocks: string;
  bodyHtml: string;
} {
  const styles: string[] = [];
  const body = String(rawHtml || "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (match) => {
      styles.push(match.trim());
      return "";
    })
    .trim();
  return {
    styleBlocks: styles.join("\n"),
    bodyHtml: body,
  };
}

/**
 * Extracts clean plain text from an HTML page body (used for `<meta name="description">`).
 */
export function extractPlainTextFromHtml(rawHtml: string): string {
  const withoutStyleAndScript = String(rawHtml || "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
  const stripped = withoutStyleAndScript
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return decodeHtmlEntitiesBasic(stripped).replace(/\s+/g, " ").trim();
}

/**
 * Converts legacy plain-text custom page content (paragraph breaks `\n\n`)
 * into clean HTML paragraphs when the user upgrades a page to Visual/Code mode.
 */
export function plainTextToSafeHtml(rawText: string): string {
  const paragraphs = String(rawText || "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return "";
  return paragraphs
    .map((p) => `<p>${escapeHtmlText(p).replace(/\n/g, "<br />")}</p>`)
    .join("\n");
}
