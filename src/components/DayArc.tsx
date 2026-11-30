import { formatTime } from "@/lib/engine/character";

export const LANTERNS = ["#e2a72e", "#8fc7d8"];
const X0 = 30, X1 = 730, BASE = 78, LIFT = 58;
// The playable day runs from 6 am to midnight.
const at = (minute: number) => {
  const t = Math.min(1, Math.max(0, (minute - 360) / (1439 - 360)));
  return { x: X0 + (X1 - X0) * t, y: BASE - Math.sin(Math.PI * t) * LIFT };
};

/** Each character's place in the shared day. The gate at midnight lights when every lantern reaches it. */
export function DayArc({ day, people }: { day: number; people: { id: string; name: string; minute: number; done: boolean }[] }) {
  const pts = Array.from({ length: 41 }, (_, i) => at(360 + (i / 40) * 1079));
  const waiting = people.filter((p) => !p.done);
  const label = people.map((p) => `${p.name}: ${p.done ? "day finished" : formatTime(p.minute)}`).join("; ");
  return (
    <div className="arc" role="img" aria-label={`Day ${day}. ${label}`}>
      <svg viewBox="0 0 760 112">
        <path d={`M${pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join("L")}`} fill="none" stroke="#54706a" strokeWidth="2" />
        {[360, 720, 1080].map((m) => { const p = at(m); return <circle key={m} cx={p.x} cy={p.y} r="3.5" fill="#54706a" />; })}
        <text x={X0} y={BASE + 24} textAnchor="middle">Dawn</text>
        <rect x={X1 - 3} y={BASE - 20} width="6" height="28" rx="3" fill={waiting.length ? "#54706a" : "#e2a72e"} />
        <text x={X1} y={BASE + 24} textAnchor="middle">Day {day + 1}</text>
        {people.map((p, i) => {
          const q = at(p.done ? 1439 : p.minute);
          const close = people.some((o, j) => j < i && Math.abs(at(o.done ? 1439 : o.minute).x - q.x) < 110);
          const touching = !p.done && people.some((o, j) => j !== i && !o.done && Math.abs(at(o.minute).x - q.x) < 22);
          const dx = p.done ? -18 - i * 18 : touching ? (i % 2 ? 11 : -11) : 0;
          const x = q.x + dx, name = p.name.length > 12 ? `${p.name.slice(0, 11)}…` : p.name;
          // Keep labels inside the header when a lantern is near either end.
          const anchor = p.done || x > 640 ? "end" : x < 120 ? "start" : "middle";
          return (
            <g key={p.id} className="lamp" style={{ transform: `translate(${x}px, ${q.y}px)` }}>
              <circle r="15" fill={LANTERNS[i % 2]} opacity=".25" />
              <circle r="8" fill={LANTERNS[i % 2]} />
              <text y={p.done ? -20 - i * 16 : close ? -20 : 32} textAnchor={anchor} x={p.done ? -14 : anchor === "start" ? -8 : anchor === "end" ? 8 : 0} style={{ fill: LANTERNS[i % 2] }}>
                {name}{p.done ? "" : `, ${formatTime(p.minute)}`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
