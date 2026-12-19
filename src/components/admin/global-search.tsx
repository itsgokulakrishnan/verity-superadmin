"use client";

import Link from "next/link";
import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface SearchResult {
  id: string;
  label: string;
  type: string;
  href: string;
}

export function GlobalSearch() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const value = query.trim();
    if (!open || value.length < 2) {
      setResults([]);
      setPartial(false);
      setError("");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`/api/admin/search?q=${encodeURIComponent(value)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Search failed.");
        setResults(payload.results || []);
        setPartial(Boolean(payload.partial));
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        setError(reason instanceof Error ? reason.message : "Search failed.");
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "/" && !["INPUT", "TEXTAREA"].includes((event.target as HTMLElement).tagName)) {
        event.preventDefault();
        setOpen(true);
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="global-search">
      {!open ? (
        <button
          type="button"
          className="search-trigger"
          onClick={() => {
            setOpen(true);
            window.setTimeout(() => inputRef.current?.focus(), 0);
          }}
          aria-label="Search businesses, customers, reviews, and support"
        >
          <Search size={16} aria-hidden="true" />
          <span>Search platform</span>
          <kbd aria-hidden="true">/</kbd>
        </button>
      ) : (
        <div className="search-field-wrap">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onFocus={() => setOpen(true)}
            placeholder="Search platform records…"
            aria-label="Search platform records"
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={open && query.trim().length >= 2}
            aria-controls="global-search-results"
          />
          <button type="button" className="search-close" onClick={() => setOpen(false)} aria-label="Close search">
            <X size={15} />
          </button>
        </div>
      )}
      {open && query.trim().length >= 2 && (
        <div className="search-results popover" id="global-search-results">
          <div className="search-results-heading">
            <span>Search results</span>
            {partial && <small>Some sources unavailable</small>}
          </div>
          {loading && <p className="search-state">Searching platform records…</p>}
          {!loading && error && <p className="search-state search-error" role="alert">{error}</p>}
          {!loading && !error && results.length === 0 && (
            <p className="search-state">No matching records found.</p>
          )}
          {!loading && results.length > 0 && (
            <ul className="search-result-list" role="listbox">
              {results.map((result) => (
                <li key={`${result.type}-${result.id}`}>
                  <Link href={result.href} role="option" onClick={() => setOpen(false)}>
                    <span className="search-result-icon"><Search size={14} /></span>
                    <span className="search-result-copy">
                      <strong>{result.label}</strong>
                      <small>{result.type}</small>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
