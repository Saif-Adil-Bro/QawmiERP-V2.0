"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Bold,
  Italic,
  Underline,
  Heading2,
  Heading3,
  Pilcrow,
  AlignLeft,
  AlignCenter,
  AlignRight,
  List,
  ListOrdered,
  Quote,
  Link2,
  RemoveFormatting,
  Code2,
  Eye,
  FileText,
  Palette,
  Highlighter,
} from "lucide-react";
import type { PublicPageContentFormat } from "@/lib/public-website";
import {
  plainTextToSafeHtml,
  sanitizeAndScopeCss,
  sanitizePublicLinkHref,
  splitStyleBlocksFromHtml,
} from "@/lib/public-website-sanitizer";

interface WebsitePageEditorProps {
  value: string;
  format: PublicPageContentFormat;
  onChange: (nextValue: string) => void;
  onFormatChange: (nextFormat: PublicPageContentFormat) => void;
}

type EditorTab = "visual" | "code" | "text";

const EDITOR_PREVIEW_SCOPE = "qawmi-cms-editor-preview";

const EDITOR_PREVIEW_BASE_CSS = `
.${EDITOR_PREVIEW_SCOPE} { color: #334155; font-size: 0.875rem; line-height: 1.7; word-break: break-word; }
.${EDITOR_PREVIEW_SCOPE} h2 { font-size: 1.3rem; font-weight: 800; color: #0f172a; margin: 0.9rem 0 0.45rem; }
.${EDITOR_PREVIEW_SCOPE} h3 { font-size: 1.08rem; font-weight: 700; color: #0f172a; margin: 0.75rem 0 0.4rem; }
.${EDITOR_PREVIEW_SCOPE} p { margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} ul { list-style-type: disc; padding-left: 1.4rem; margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} ol { list-style-type: decimal; padding-left: 1.4rem; margin: 0.5rem 0; }
.${EDITOR_PREVIEW_SCOPE} blockquote { border-left: 3px solid #94a3b8; padding: 0.35rem 0.75rem; margin: 0.6rem 0; color: #475569; background: #f8fafc; }
.${EDITOR_PREVIEW_SCOPE} a { color: #047857; text-decoration: underline; }
.${EDITOR_PREVIEW_SCOPE} table { width: 100%; border-collapse: collapse; margin: 0.6rem 0; }
.${EDITOR_PREVIEW_SCOPE} th, .${EDITOR_PREVIEW_SCOPE} td { border: 1px solid #cbd5e1; padding: 0.35rem 0.55rem; }
`.trim();

function combineStyleAndBody(styleBlocks: string, bodyHtml: string): string {
  const s = styleBlocks.trim();
  const b = bodyHtml.trim();
  if (s && b) return `${s}\n${b}`;
  return s || b;
}

export default function WebsitePageEditor({
  value,
  format,
  onChange,
  onFormatChange,
}: WebsitePageEditorProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>(
    format === "html" ? "visual" : "text"
  );
  const [textColor, setTextColor] = useState("#0f172a");
  const [highlightColor, setHighlightColor] = useState("#fef08a");
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("https://");
  const [linkError, setLinkError] = useState<string | null>(null);

  const editorRef = useRef<HTMLDivElement | null>(null);
  const preservedStylesRef = useRef<string>("");
  const savedSelectionRef = useRef<Range | null>(null);
  const internalEditRef = useRef(false);

  // Sync tab when parent switches which page is being edited
  useEffect(() => {
    setActiveTab((prev) => {
      if (format === "text" && prev !== "text") return "text";
      if (format === "html" && prev === "text") return "visual";
      return prev;
    });
  }, [format]);

  // Keep contentEditable synced when entering visual mode or loading a different page
  useEffect(() => {
    if (activeTab !== "visual") return;
    if (internalEditRef.current) {
      internalEditRef.current = false;
      return;
    }
    const { styleBlocks, bodyHtml } = splitStyleBlocksFromHtml(value);
    preservedStylesRef.current = styleBlocks;
    if (editorRef.current && editorRef.current.innerHTML !== bodyHtml) {
      editorRef.current.innerHTML = bodyHtml;
    }
  }, [activeTab, value]);

  const flushVisualToParent = () => {
    if (!editorRef.current) return;
    internalEditRef.current = true;
    const combined = combineStyleAndBody(
      preservedStylesRef.current,
      editorRef.current.innerHTML
    );
    onChange(combined);
  };

  const switchToTab = (nextTab: EditorTab) => {
    if (nextTab === activeTab) return;

    // Flush latest contentEditable DOM before leaving Visual mode
    let currentValue = value;
    if (activeTab === "visual" && editorRef.current) {
      currentValue = combineStyleAndBody(
        preservedStylesRef.current,
        editorRef.current.innerHTML
      );
      onChange(currentValue);
    }

    if (nextTab === "text") {
      onFormatChange("text");
      setActiveTab("text");
      setLinkPopoverOpen(false);
      return;
    }

    // Upgrading from legacy plain text -> HTML without losing content
    if (format === "text") {
      const converted = plainTextToSafeHtml(currentValue);
      onFormatChange("html");
      onChange(converted);
      preservedStylesRef.current = "";
      setActiveTab(nextTab);
      setLinkPopoverOpen(false);
      return;
    }

    if (nextTab === "visual") {
      const { styleBlocks } = splitStyleBlocksFromHtml(currentValue);
      preservedStylesRef.current = styleBlocks;
    }
    setActiveTab(nextTab);
    setLinkPopoverOpen(false);
  };

  const execCmd = (command: string, commandValue?: string) => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    try {
      document.execCommand("styleWithCSS", false, "true");
    } catch {
      // Some browsers ignore styleWithCSS; execCommand still works
    }
    try {
      document.execCommand(command, false, commandValue);
    } catch {
      // Ignore unsupported command gracefully
    }
    flushVisualToParent();
  };

  const handleOpenLinkPopover = () => {
    setLinkError(null);
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      savedSelectionRef.current = sel.getRangeAt(0).cloneRange();
    } else {
      savedSelectionRef.current = null;
    }
    setLinkUrl("https://");
    setLinkPopoverOpen((prev) => !prev);
  };

  const handleInsertLink = () => {
    const safeHref = sanitizePublicLinkHref(linkUrl);
    if (!safeHref) {
      setLinkError(
        "সঠিক লিংক দিন (https://, http://, mailto:, tel:, /পাথ বা #সেকশন)।"
      );
      return;
    }
    setLinkError(null);
    if (editorRef.current) {
      editorRef.current.focus();
      const sel = window.getSelection();
      if (sel && savedSelectionRef.current) {
        sel.removeAllRanges();
        sel.addRange(savedSelectionRef.current);
      }
      if (!sel || sel.isCollapsed) {
        document.execCommand(
          "insertHTML",
          false,
          `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeHref}</a>`
        );
      } else {
        document.execCommand("createLink", false, safeHref);
      }
      flushVisualToParent();
    }
    setLinkPopoverOpen(false);
  };

  const handleClearFormatting = () => {
    execCmd("removeFormat");
    execCmd("formatBlock", "P");
  };

  // Live preview CSS (strictly scoped to the editor preview canvas so it cannot affect dashboard UI)
  const previewScopedCss = (() => {
    const { styleBlocks } = splitStyleBlocksFromHtml(value);
    if (!styleBlocks) return "";
    const innerCss = styleBlocks
      .replace(/<\/?style\b[^>]*>/gi, "\n")
      .trim();
    return sanitizeAndScopeCss(innerCss, EDITOR_PREVIEW_SCOPE);
  })();

  const toolBtnCls =
    "p-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer transition inline-flex items-center justify-center";

  return (
    <div className="space-y-2">
      {/* Mode selector header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-bold text-slate-700">
          পেজের বিষয়বস্তু
        </label>
        <div
          role="tablist"
          aria-label="এডিটর মোড"
          className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-bold"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "visual"}
            onClick={() => switchToTab("visual")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "visual"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Eye className="w-3.5 h-3.5" />
            <span>ভিজ্যুয়াল</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "code"}
            onClick={() => switchToTab("code")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "code"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>কোড (HTML/CSS)</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "text"}
            onClick={() => switchToTab("text")}
            className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer transition ${
              activeTab === "text"
                ? "bg-white text-slate-900 shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>সাধারণ টেক্সট</span>
          </button>
        </div>
      </div>

      {/* Visual Rich-Text Mode */}
      {activeTab === "visual" && (
        <div className="rounded-xl border border-slate-300 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center gap-1 p-2 bg-slate-50 border-b border-slate-200">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("bold")}
              className={toolBtnCls}
              title="বোল্ড (Bold)"
              aria-label="বোল্ড"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("italic")}
              className={toolBtnCls}
              title="ইটালিক (Italic)"
              aria-label="ইটালিক"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("underline")}
              className={toolBtnCls}
              title="আন্ডারলাইন (Underline)"
              aria-label="আন্ডারলাইন"
            >
              <Underline className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "H2")}
              className={toolBtnCls}
              title="বড় শিরোনাম (H2)"
              aria-label="H2 শিরোনাম"
            >
              <Heading2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "H3")}
              className={toolBtnCls}
              title="উপ-শিরোনাম (H3)"
              aria-label="H3 শিরোনাম"
            >
              <Heading3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "P")}
              className={toolBtnCls}
              title="সাধারণ প্যারাগ্রাফ"
              aria-label="প্যারাগ্রাফ"
            >
              <Pilcrow className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <label
              className={`${toolBtnCls} gap-1 px-1.5`}
              title="লেখার রঙ (Text Color)"
            >
              <Palette className="w-3.5 h-3.5" />
              <input
                type="color"
                value={textColor}
                onChange={(e) => {
                  setTextColor(e.target.value);
                  execCmd("foreColor", e.target.value);
                }}
                aria-label="লেখার রঙ"
                className="w-4 h-4 border-0 p-0 bg-transparent cursor-pointer"
              />
            </label>
            <label
              className={`${toolBtnCls} gap-1 px-1.5`}
              title="হাইলাইট রঙ (Highlight Color)"
            >
              <Highlighter className="w-3.5 h-3.5" />
              <input
                type="color"
                value={highlightColor}
                onChange={(e) => {
                  setHighlightColor(e.target.value);
                  execCmd("hiliteColor", e.target.value);
                }}
                aria-label="হাইলাইট রঙ"
                className="w-4 h-4 border-0 p-0 bg-transparent cursor-pointer"
              />
            </label>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyLeft")}
              className={toolBtnCls}
              title="বামে অ্যালাইন"
              aria-label="বামে অ্যালাইন"
            >
              <AlignLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyCenter")}
              className={toolBtnCls}
              title="মাঝখানে অ্যালাইন"
              aria-label="মাঝখানে অ্যালাইন"
            >
              <AlignCenter className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("justifyRight")}
              className={toolBtnCls}
              title="ডানে অ্যালাইন"
              aria-label="ডানে অ্যালাইন"
            >
              <AlignRight className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("insertUnorderedList")}
              className={toolBtnCls}
              title="বুলেট তালিকা"
              aria-label="বুলেট তালিকা"
            >
              <List className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("insertOrderedList")}
              className={toolBtnCls}
              title="নম্বর তালিকা"
              aria-label="নম্বর তালিকা"
            >
              <ListOrdered className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execCmd("formatBlock", "BLOCKQUOTE")}
              className={toolBtnCls}
              title="উদ্ধৃতি (Blockquote)"
              aria-label="উদ্ধৃতি"
            >
              <Quote className="w-3.5 h-3.5" />
            </button>

            <span className="w-px h-5 bg-slate-200 mx-0.5" aria-hidden="true" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleOpenLinkPopover}
              className={toolBtnCls}
              title="লিংক যোগ করুন"
              aria-label="লিংক যোগ করুন"
            >
              <Link2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClearFormatting}
              className={toolBtnCls}
              title="ফরম্যাটিং মুছুন"
              aria-label="ফরম্যাটিং মুছুন"
            >
              <RemoveFormatting className="w-3.5 h-3.5" />
            </button>
          </div>

          {linkPopoverOpen && (
            <div className="px-3 py-2 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder="https://example.com অথবা /admission"
                className="flex-1 min-w-[180px] px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono"
              />
              <button
                type="button"
                onClick={handleInsertLink}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
              >
                লিংক বসান
              </button>
              <button
                type="button"
                onClick={() => setLinkPopoverOpen(false)}
                className="px-2 py-1 rounded-lg border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 cursor-pointer"
              >
                বাতিল
              </button>
              {linkError && (
                <p className="w-full text-[11px] font-semibold text-rose-600">
                  {linkError}
                </p>
              )}
            </div>
          )}

          <style
            dangerouslySetInnerHTML={{
              __html: previewScopedCss
                ? `${EDITOR_PREVIEW_BASE_CSS}\n${previewScopedCss}`
                : EDITOR_PREVIEW_BASE_CSS,
            }}
          />
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            onInput={flushVisualToParent}
            onBlur={flushVisualToParent}
            aria-label="ভিজ্যুয়াল পেজ এডিটর"
            className={`${EDITOR_PREVIEW_SCOPE} min-h-[180px] max-h-[420px] overflow-y-auto px-3.5 py-3 focus:outline-none`}
          />
          <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <span>
              সুরক্ষিত HTML হিসেবে সংরক্ষিত হবে। কাস্টম CSS লিখতে ‘কোড (HTML/CSS)’ ট্যাবে যান।
            </span>
            {preservedStylesRef.current && (
              <span className="font-semibold text-emerald-700">
                কাস্টম &lt;style&gt; সংরক্ষিত আছে
              </span>
            )}
          </div>
        </div>
      )}

      {/* Raw HTML + Scoped CSS Code Mode */}
      {activeTab === "code" && (
        <div className="space-y-1.5">
          <textarea
            rows={9}
            value={value}
            onChange={(e) => {
              if (format !== "html") onFormatChange("html");
              onChange(e.target.value);
            }}
            placeholder={`<style>\n.notice-box { background: #ecfdf5; padding: 14px; border-radius: 10px; }\n</style>\n<div class="notice-box">\n  <h2>শিরোনাম</h2>\n  <p>এখানে বিস্তারিত লিখুন...</p>\n</div>`}
            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-slate-950 text-emerald-100 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-emerald-500"
            spellCheck={false}
          />
          <p className="text-[11px] text-slate-500">
            ইনলাইন <code className="font-mono">style</code> ও <code className="font-mono">&lt;style&gt;</code> ব্লক সমর্থিত (সব স্টাইল স্বয়ংক্রিয়ভাবে এই পেজের ভেতরে সীমাবদ্ধ থাকবে; অনিরাপদ স্ক্রিপ্ট ও ইভেন্ট স্বয়ংক্রিয়ভাবে বাদ যাবে)।
          </p>
        </div>
      )}

      {/* Legacy Plain-Text Mode */}
      {activeTab === "text" && (
        <div className="space-y-1.5">
          <textarea
            rows={5}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder="পেজের বিষয়বস্তু লিখুন... (প্যারাগ্রাফ আলাদা করতে ফাঁকা লাইন দিন)"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
          />
          <p className="text-[11px] text-slate-500">
            সাধারণ টেক্সট মোড — প্যারাগ্রাফ আলাদা করতে ফাঁকা লাইন দিন। ফরম্যাটিং বা কাস্টম ডিজাইনের জন্য উপরের ‘ভিজ্যুয়াল’ বা ‘কোড’ ট্যাবে ক্লিক করুন।
          </p>
        </div>
      )}
    </div>
  );
}
