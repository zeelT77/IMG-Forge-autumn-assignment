import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";

import type { Person } from "../api.ts";

interface Props {
  label: ReactNode;
  value: string;
  onChange: (text: string) => void;
  /** Who can be mentioned here. */
  people: Person[];
  rows?: number;
  placeholder?: string;
  help?: ReactNode;
  /** In a chat, Enter sends, and Shift+Enter starts a new line. */
  onEnter?: () => void;
}

/** A text box that offers names while you type "@me". */
export function MentionBox({ label, value, onChange, people, rows = 3, placeholder, help, onEnter }: Props) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const moveTo = useRef<number | null>(null);
  const typing = value.slice(0, caret).match(/(^|\s)@(\p{L}*)$/u)?.[2]?.toLowerCase();
  const found = typing === undefined ? [] : people.filter((p) => p.name.toLowerCase().startsWith(typing)).slice(0, 5);

  function mention(name: string) {
    const start = value.slice(0, caret).lastIndexOf("@");
    const before = `${value.slice(0, start)}@${name} `;
    onChange(before + value.slice(caret));
    setCaret(before.length);
    moveTo.current = before.length;
  }

  // As soon as the new text is there, put the cursor behind the name. Any later, and
  // a fast typist's next letter would land in the wrong place.
  useLayoutEffect(() => {
    if (moveTo.current === null) return;
    box.current?.focus();
    box.current?.setSelectionRange(moveTo.current, moveTo.current);
    moveTo.current = null;
  }, [value]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return; // Enter chooses a letter there, e.g. in Hindi or Japanese
    if (event.key === "Tab" && !event.shiftKey && typing && found[0]) {
      event.preventDefault();
      mention(found[0].name);
    } else if (event.key === "Enter" && onEnter && !event.shiftKey) {
      event.preventDefault();
      onEnter();
    }
  }

  return (
    <>
      <label>
        {label}
        <textarea
          ref={box}
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(event) => {
            onChange(event.target.value);
            setCaret(event.target.selectionStart);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
        />
        {help && <small>{help}</small>}
      </label>
      {found.length > 0 && (
        <div className="chips" aria-label="People to mention">
          {found.map((p, i) => (
            <button key={p.id} type="button" className="chip" onClick={() => mention(p.name)}>
              @{p.name} {i === 0 && typing && <kbd>Tab</kbd>}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
