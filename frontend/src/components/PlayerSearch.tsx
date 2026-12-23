import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { apiPath } from "../lib/api";

type Result = { id: number; name: string; team?: string; headshot?: string };

export default function PlayerSearch({ sport }: { sport: string }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => {
    function focus(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    }
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  }, []);
  const results = useQuery<Result[]>({
    queryKey: ["player-search", sport, query],
    queryFn: ({ signal }) => axios.get(apiPath("/api/players/search"), { signal, params: { sport, q: query } }).then((r) => r.data),
    enabled: open && query.length >= 2,
    retry: false,
  });
  return (
    <div className="find-player" role="search" onKeyDown={(e) => { if (e.key === "Escape") { setOpen(false); input.current?.blur(); } }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <svg width="20" height="20" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
      <input ref={input} type="search" maxLength={64} aria-label={`Find ${sport} players`} placeholder={`Search ${sport} players`} value={text}
        onFocus={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setOpen(true); }} />
      {!text && <kbd>⌘ K</kbd>}
      {open && text.trim().length >= 2 && <div className="find-results">
        {query !== text.trim() || results.isLoading ? <p role="status">Searching ESPN…</p> :
          results.isError ? <p role="alert">Player search unavailable. <button onClick={() => results.refetch()}>Retry</button></p> :
          !results.data?.length ? <p role="status">No {sport} matches. Try a full name or browse a roster.</p> :
          results.data.map((p) => <Link key={p.id} to={`/player/${p.id}?sport=${sport}`} onClick={() => { setOpen(false); setText(""); }}>
            {p.headshot && <img src={p.headshot} alt="" />}<span><strong>{p.name}</strong><small>{p.team || sport}</small></span>↗
          </Link>)}
      </div>}
    </div>
  );
}
