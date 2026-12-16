"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ConferenceWrapped } from "@/lib/types";

const LOGICAL_W = 900;
const LOGICAL_H = 600;
const SCALE = 2;

const INK = "#16233a";
const MUTED = "#4b5565";
const SUBTLE = "#5d6575";
const TERRACOTTA = "#b84a32";
const TERRA_DEEP = "#a63d26";
const TERRA_SOFT = "#f5e6e1";
const HAIR = "#e2ddd2";
const DIVIDER = "#d8d2c5";
const TRACK = "#ece8df";
const STRIP = "#f4f1ea";
const PAPER = "#faf9f6";

/** Describe the card for the preview canvas's accessible label. */
function buildAltText(data: ConferenceWrapped): string {
  const { meta, summary } = data;
  const title = meta.title || `${meta.series} ${meta.year}`;
  if (summary.paper_count > 0) {
    return `Share card for ${title}: ${summary.paper_count} papers from ${summary.institution_count} institutions across ${summary.country_count} countries.`;
  }
  return `Share card for ${title}.`;
}

function clampText(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}…`;
    if (ctx.measureText(candidate).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fontFamily(varName: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return value ? `${value}, ${fallback}` : fallback;
}

/** Draw the 1800×1200 (2× of 900×600) share card using only the data already
 *  supplied to the conference edition page. No network or server image fetch. */
function drawShareCard(canvas: HTMLCanvasElement, data: ConferenceWrapped): void {
  const { meta, summary, top_institutions, top_topics } = data;
  canvas.width = LOGICAL_W * SCALE;
  canvas.height = LOGICAL_H * SCALE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.textBaseline = "alphabetic";

  const serif = fontFamily("--font-source-serif", "Georgia, serif");
  const sans = fontFamily("--font-inter", "system-ui, -apple-system, sans-serif");
  const mono = fontFamily("--font-plex-mono", "ui-monospace, SFMono-Regular, Menlo, monospace");

  // Paper background + terracotta top rule.
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
  ctx.fillStyle = TERRACOTTA;
  ctx.fillRect(0, 0, LOGICAL_W, 6);

  const padX = 36;
  const contentW = LOGICAL_W - padX * 2;

  // Brand row.
  ctx.fillStyle = INK;
  ctx.font = `600 20px ${serif}`;
  ctx.fillText("EconWIP", padX, 46);
  const brandW = ctx.measureText("EconWIP").width;
  ctx.strokeStyle = DIVIDER;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX + brandW + 12, 30);
  ctx.lineTo(padX + brandW + 12, 48);
  ctx.stroke();
  ctx.fillStyle = "#6b7280";
  ctx.font = `600 10.5px ${mono}`;
  ctx.fillText("ECONOMICS WORK IN PROGRESS", padX + brandW + 24, 45);

  // Title.
  ctx.fillStyle = INK;
  ctx.font = `600 34px ${serif}`;
  ctx.fillText(fitText(ctx, clampText(meta.title || `${meta.series} ${meta.year}`, 120), contentW), padX, 90);

  // Meta line: city/country · dates · host.
  const metaParts = [meta.city_country, meta.date_label, meta.host].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  ctx.font = `500 15.5px ${sans}`;
  ctx.fillStyle = MUTED;
  const metaText = metaParts.length ? metaParts.map((part) => clampText(part, 60)).join(" · ") : "Edition details TBA";
  ctx.fillText(fitText(ctx, metaText, contentW), padX, 122);

  const bodyTop = 146;
  const bodyBottom = 464;
  const colGap = 24;
  const colW = (contentW - colGap * 2) / 2;
  const leftX = padX;
  const dividerX = padX + colW + colGap;
  const rightX = dividerX + colGap;

  // Column divider.
  ctx.strokeStyle = HAIR;
  ctx.beginPath();
  ctx.moveTo(dividerX, bodyTop);
  ctx.lineTo(dividerX, bodyBottom);
  ctx.stroke();

  const drawColumnHeader = (x: number, label: string) => {
    ctx.fillStyle = SUBTLE;
    ctx.font = `600 11px ${mono}`;
    ctx.fillText(label.toUpperCase(), x, bodyTop + 10);
    ctx.strokeStyle = HAIR;
    ctx.beginPath();
    ctx.moveTo(x, bodyTop + 21);
    ctx.lineTo(x + colW, bodyTop + 21);
    ctx.stroke();
  };

  drawColumnHeader(leftX, "Top Institutions");
  drawColumnHeader(rightX, "Top Research Topics (JEL)");

  const rowsTop = bodyTop + 28;
  const rowsH = bodyBottom - rowsTop;
  const rowGap = 8;

  const drawBar = (x: number, y: number, w: number, pct: number, highlight: boolean) => {
    const h = 8;
    roundRect(ctx, x, y, w, h, 4);
    ctx.fillStyle = TRACK;
    ctx.fill();
    const fillW = Math.max(4, (w * Math.max(0, Math.min(100, pct))) / 100);
    roundRect(ctx, x, y, fillW, h, 4);
    ctx.fillStyle = highlight ? TERRACOTTA : INK;
    ctx.fill();
  };

  // Top institutions (already ordered by papers desc, matching the page).
  const insts = top_institutions.slice(0, 5);
  if (!insts.length) {
    ctx.fillStyle = SUBTLE;
    ctx.font = `400 15px ${sans}`;
    ctx.fillText("No matched institutions yet", leftX, rowsTop + 18);
  } else {
    const maxInst = insts[0]?.papers ?? 0;
    const rowH = (rowsH - rowGap * (insts.length - 1)) / insts.length;
    insts.forEach((inst, index) => {
      const y = rowsTop + index * (rowH + rowGap);
      const barY = y + rowH - 10;
      ctx.font = `600 15.5px ${sans}`;
      ctx.fillStyle = INK;
      const value = `${inst.papers}`;
      const share = `(${Math.round(inst.share_pct)}%)`;
      ctx.font = `600 15.5px ${sans}`;
      const valueW = ctx.measureText(value).width;
      ctx.font = `600 13.5px ${mono}`;
      const shareW = ctx.measureText(share).width;
      const numsW = valueW + 6 + shareW + 10;
      ctx.font = `600 15.5px ${sans}`;
      ctx.fillStyle = INK;
      ctx.fillText(fitText(ctx, clampText(inst.name, 60), colW - numsW), leftX, y + 16);
      ctx.font = `600 15.5px ${mono}`;
      ctx.fillStyle = INK;
      ctx.fillText(value, leftX + colW - numsW + 10, y + 16);
      ctx.font = `600 13.5px ${mono}`;
      ctx.fillStyle = SUBTLE;
      ctx.fillText(share, leftX + colW - shareW, y + 16);
      drawBar(leftX, barY, colW, maxInst ? (inst.papers / maxInst) * 100 : 0, index === 0);
    });
  }

  // Top JEL topics.
  const topics = top_topics.slice(0, 5);
  if (!topics.length) {
    ctx.fillStyle = SUBTLE;
    ctx.font = `400 15px ${sans}`;
    ctx.fillText("No classified papers yet", rightX, rowsTop + 18);
  } else {
    const maxTopic = topics.reduce((max, topic) => Math.max(max, topic.papers), 0);
    const rowH = (rowsH - rowGap * (topics.length - 1)) / topics.length;
    topics.forEach((topic, index) => {
      const y = rowsTop + index * (rowH + rowGap);
      const barY = y + rowH - 10;
      const code = topic.jel_code;
      ctx.font = `600 12.5px ${mono}`;
      const codeW = Math.max(28, ctx.measureText(code).width + 14);
      roundRect(ctx, rightX, y + 2, codeW, 19, 4);
      ctx.fillStyle = TERRA_SOFT;
      ctx.fill();
      ctx.fillStyle = TERRA_DEEP;
      ctx.fillText(code, rightX + 7, y + 16);

      const value = `${topic.papers}`;
      const share = `(${Math.round(topic.share_pct)}%)`;
      ctx.font = `600 15.5px ${mono}`;
      const valueW = ctx.measureText(value).width;
      ctx.font = `600 13.5px ${mono}`;
      const shareW = ctx.measureText(share).width;
      const numsW = valueW + 6 + shareW + 10;
      const nameX = rightX + codeW + 9;
      ctx.font = `600 15.5px ${sans}`;
      ctx.fillStyle = INK;
      ctx.fillText(
        fitText(ctx, clampText(topic.name, 48), colW - codeW - 9 - numsW),
        nameX,
        y + 16,
      );
      ctx.font = `600 15.5px ${mono}`;
      ctx.fillStyle = INK;
      ctx.fillText(value, rightX + colW - numsW + 10, y + 16);
      ctx.font = `600 13.5px ${mono}`;
      ctx.fillStyle = SUBTLE;
      ctx.fillText(share, rightX + colW - shareW, y + 16);
      drawBar(rightX, barY, colW, maxTopic ? (topic.papers / maxTopic) * 100 : 0, index === 0);
    });
  }

  // Metric strip.
  const stripY = 478;
  const stripH = 80;
  roundRect(ctx, padX, stripY, contentW, stripH, 8);
  ctx.fillStyle = STRIP;
  ctx.fill();
  ctx.strokeStyle = HAIR;
  ctx.stroke();

  ctx.strokeStyle = DIVIDER;
  ctx.beginPath();
  ctx.moveTo(padX + contentW / 2, stripY);
  ctx.lineTo(padX + contentW / 2, stripY + stripH);
  ctx.stroke();

  const drawMetric = (
    x: number,
    label: string,
    sub: string,
    subColor: string,
    numeral: number | null,
  ) => {
    const cy = stripY + stripH / 2;
    ctx.fillStyle = INK;
    ctx.font = `600 17px ${sans}`;
    ctx.fillText(label, x, cy - 6);
    ctx.fillStyle = subColor;
    ctx.font = `${subColor === TERRA_DEEP ? 600 : 500} 14.5px ${sans}`;
    ctx.fillText(sub, x, cy + 15);
    ctx.fillStyle = INK;
    ctx.font = `600 44px ${serif}`;
    const value = numeral === null ? "—" : String(numeral);
    ctx.textAlign = "right";
    ctx.fillText(value, x + contentW / 2 - 26, cy + 16);
    ctx.textAlign = "left";
  };

  const top3 = summary.top3_country_share_pct;
  drawMetric(
    padX + 26,
    "Papers",
    summary.size_tier ?? "Programme size",
    SUBTLE,
    summary.paper_count,
  );
  drawMetric(
    padX + contentW / 2 + 26,
    "Countries",
    top3 === null ? "Top 3 not measured" : `Top 3 = ${Math.round(top3)}%`,
    TERRA_DEEP,
    summary.country_count,
  );

  // Footer.
  ctx.fillStyle = INK;
  ctx.font = `600 13.5px ${mono}`;
  ctx.fillText(meta.short_url || `econwip.eu/conferences/${meta.series}/${meta.year}`, padX, 584);
}

export function ShareKit({ data }: { data: ConferenceWrapped }) {
  const { meta } = data;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const altText = buildAltText(data);
  const fileName = `${meta.series}-${meta.year}-econwip.png`;

  // Clear the "status" auto-reset timer on unmount so it never fires setState
  // on an unmounted component.
  useEffect(
    () => () => {
      if (statusTimer.current) clearTimeout(statusTimer.current);
    },
    [],
  );

  // Paint the preview canvas entirely client-side from the edition data already
  // serialised into this page's props.
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const raf = requestAnimationFrame(() => drawShareCard(canvas, data));
    return () => cancelAnimationFrame(raf);
  }, [open, data]);

  /** Download the PNG generated in the browser via canvas.toBlob(); no server
   *  image endpoint is called. */
  const downloadPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (statusTimer.current) clearTimeout(statusTimer.current);
    setStatus("Preparing image…");
    drawShareCard(canvas, data);
    canvas.toBlob((blob) => {
      if (!blob) {
        setStatus("Could not generate image");
        statusTimer.current = setTimeout(() => setStatus(null), 2500);
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objectUrl);
      setStatus("Downloaded");
      statusTimer.current = setTimeout(() => setStatus(null), 2500);
    }, "image/png");
  }, [data, fileName]);

  // Modal behaviour: Esc to close, focus the close button, lock scroll.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-sm border border-stone-line px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.1em] text-navy transition hover:border-navy hover:bg-shelf"
      >
        Share snapshot
        <span aria-hidden>↗</span>
      </button>

      {open ? (
        <div
          role="presentation"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#16233a]/40 p-0 sm:items-center sm:p-6"
          onClick={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-kit-title"
            className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-xl border border-stone-line bg-paper shadow-xl sm:rounded-lg"
          >
            <div className="flex items-start justify-between gap-4 border-b border-stone-line px-5 py-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-terracotta">Share kit</p>
                <h2 id="share-kit-title" className="mt-0.5 font-serif text-lg leading-tight text-ink">
                  {meta.title}
                </h2>
              </div>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close share kit"
                className="rounded-sm border border-stone-line px-2 py-1 font-mono text-xs text-muted transition hover:text-navy"
              >
                Close ✕
              </button>
            </div>

            <div className="space-y-4 px-5 py-4">
              {/* Card preview generated in-browser on a canvas */}
              <div className="overflow-hidden rounded-md border border-stone-line bg-canvas-deep">
                <canvas
                  ref={canvasRef}
                  role="img"
                  aria-label={altText}
                  width={LOGICAL_W * SCALE}
                  height={LOGICAL_H * SCALE}
                  className="block h-auto w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={downloadPng}
                  disabled={status === "Preparing image…"}
                  className="inline-flex items-center gap-1.5 rounded-sm bg-navy px-3.5 py-2 text-sm font-medium text-white transition hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Download PNG
                </button>
                <span className="font-mono text-[11px] text-muted">{fileName}</span>
                <span role="status" aria-live="polite" className="text-xs text-terracotta">
                  {status}
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
