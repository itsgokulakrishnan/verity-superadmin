import type { ReactNode } from "react";
import { safeCmsPath } from "@/lib/admin/cms";

function inline(markdown: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\([^)]+\))/g;
  let cursor = 0;
  for (const match of markdown.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(markdown.slice(cursor, index));
    const value = match[0];
    if (value.startsWith("**")) {
      parts.push(<strong key={index}>{value.slice(2, -2)}</strong>);
    } else if (value.startsWith("*")) {
      parts.push(<em key={index}>{value.slice(1, -1)}</em>);
    } else {
      const link = value.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (link) {
        const href = link[2];
        const safe = safeCmsPath(href) || /^https:\/\//i.test(href);
        parts.push(safe
          ? <a key={index} href={href} rel={href.startsWith("/") ? undefined : "noreferrer"}>{link[1]}</a>
          : link[1]);
      }
    }
    cursor = index + value.length;
  }
  if (cursor < markdown.length) parts.push(markdown.slice(cursor));
  return parts;
}

export function CmsMarkdown({ value }: { value: string }) {
  const blocks: ReactNode[] = [];
  let list: ReactNode[] = [];
  const flushList = () => {
    if (list.length) {
      blocks.push(<ul key={`list-${blocks.length}`} className="cms-markdown-list">{list}</ul>);
      list = [];
    }
  };
  for (const [index, rawLine] of value.split("\n").entries()) {
    const line = rawLine.trim();
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (!line) {
      flushList();
      continue;
    }
    if (heading) {
      flushList();
      const Tag = heading[1].length === 1 ? "h2" : heading[1].length === 2 ? "h3" : "h4";
      blocks.push(<Tag key={`heading-${index}`}>{inline(heading[2])}</Tag>);
    } else if (line.startsWith("- ")) {
      list.push(<li key={`item-${index}`}>{inline(line.slice(2))}</li>);
    } else {
      flushList();
      blocks.push(<p key={`paragraph-${index}`}>{inline(line)}</p>);
    }
  }
  flushList();
  return <div className="cms-markdown">{blocks}</div>;
}
