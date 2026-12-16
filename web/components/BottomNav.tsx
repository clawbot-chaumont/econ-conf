"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PRIMARY_LINKS } from "@/components/Nav";

/** Inline 24px icon set, drawn to the same 1.6px stroke as the rest of the UI. */
function Icon({ name }: { name: "topics" | "institutions" | "conferences" | "newsletter" | "search" }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "topics":
      return (
        <svg {...common}>
          <path d="M4 6h16M4 12h10M4 18h13" />
        </svg>
      );
    case "institutions":
      return (
        <svg {...common}>
          <path d="M3 21h18M5 21V10l7-5 7 5v11M9 21v-6h6v6" />
        </svg>
      );
    case "conferences":
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="15.5" rx="1.5" />
          <path d="M3.5 10h17M8 3v4M16 3v4" />
        </svg>
      );
    case "newsletter":
      return (
        <svg {...common}>
          <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" />
          <path d="M4 7l8 6 8-6" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" />
        </svg>
      );
  }
}

const ICONS = ["topics", "institutions", "conferences", "newsletter", "search"] as const;

/** Which tab owns a pathname. Home ("/") belongs to Deadlines, the section it lands on. */
function sectionFor(pathname: string): string {
  if (pathname.startsWith("/jel")) return "/jel/";
  if (pathname.startsWith("/institution")) return "/institutions/";
  if (pathname.startsWith("/conference")) return "/conferences/";
  if (pathname.startsWith("/newsletter") || pathname.startsWith("/alerts") || pathname.startsWith("/preferences")) return "/newsletter/";
  if (pathname === "/") return "/";
  return "";
}

/**
 * Fixed bottom tab bar shown only on phones/tablets (below `md`), where the
 * desktop header links are hidden. Four primary sections sit in the thumb zone;
 * "Submit a conference" lives in the footer instead of competing for space here.
 */
export function BottomNav() {
  const pathname = usePathname() ?? "/";
  const active = sectionFor(pathname);

  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-30 flex w-full justify-center border-t border-stone-line bg-canvas/95 pb-safe backdrop-blur md:hidden"
    >
      <ul className="flex w-full max-w-lg items-stretch">
        {PRIMARY_LINKS.map((link, index) => {
          const current = active === link.href;
          return (
            <li key={link.href} className="flex min-w-0 flex-1 basis-0">
              <Link prefetch={false}
                href={link.href}
                aria-current={current ? "page" : undefined}
                className={`flex w-full min-w-0 flex-col items-center justify-center gap-0.5 px-1 pt-1.5 text-[10px] leading-none transition-colors ${
                  current ? "text-navy" : "text-muted hover:text-navy"
                }`}
                style={{ minHeight: "3.25rem" }}
              >
                <Icon name={ICONS[index]} />
                <span className="mt-0.5 max-w-full truncate font-medium">{link.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
