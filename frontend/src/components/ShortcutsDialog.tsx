import { SHORTCUTS } from "../shortcuts.ts";
import { Dialog } from "./small.tsx";

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog label="Keyboard shortcuts" className="help" onClose={onClose}>
      <h2>Keyboard shortcuts</h2>
      <div className="help-columns">
        {SHORTCUTS.map(([group, items]) => (
        <section key={group} className="shortcuts">
          <h3>{group}</h3>
          <dl>
            {items.map(([keys, what]) => (
              <div key={keys}>
                <dt>{what}</dt>
                <dd>
                  {keys.split(" ").map((key, i) => (key === "/" ? " or " : <kbd key={i}>{key}</kbd>))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      </div>
      <div className="actions">
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
