import { useEffect, useRef, useState } from "react";
import { coachSummary, issueStyles } from "@relac/client";
import type { Message } from "@relac/contracts";

export function Coach({ messages }: { messages: Message[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { suggestions, count, pending, status } = coachSummary(messages);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);
  return <>
    <button ref={button} className="coach-toggle" aria-expanded={open}
      onClick={() => setOpen(!open)}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2zM7 10l3 3 7-6"/>
      </svg>
      口语教练{count > 0 ? <b>{count}</b> : pending ? "…" : null}
    </button>
    {open && <aside className="coach-panel" aria-label="口语建议">
      <div className="coach-heading">
        <div><span className="eyebrow">SPEAKING COACH</span><h2>口语建议</h2></div>
        <button aria-label="收起口语建议" onClick={() => setOpen(false)}>×</button>
      </div>
      <div className="coach-feed">
        {status && <p className="coach-status" role="status">{status}</p>}
        {suggestions.map(row => <section key={row.id}>
          <small>你的原句</small>
          <p>{row.content}</p>
          {row.assessment!.issues.map(issue => <article key={issue.id}>
            <strong style={{ color: issueStyles[issue.type].color }}>
              {issueStyles[issue.type].title} · {issue.label}
            </strong>
            <p className="coach-edit"><del>{issue.original}</del> → <b>{issue.replacement}</b></p>
            <p className="coach-example">{issue.correctedSentence}</p>
            <p className="coach-note">{issue.explanation}</p>
          </article>)}
        </section>)}
      </div>
    </aside>}
  </>;
}
