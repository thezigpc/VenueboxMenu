// Slides: upload (drag and drop, several at once), reorder, hide/show, per-slide time and
// schedule, delete.

import { useEffect, useRef, useState, type DragEvent } from "react";
import { bgUrl } from "@bargames/sdk/client";
import {
  CLOSING_MINUTES,
  DAY_SHORT,
  DEFAULT_CLOSING_MINUTES,
  describeWhen,
  hoursAllow,
  isScheduledNow,
  LIMITS,
  TRANSITIONS,
  type AdminState,
  type HoursRule,
  type Schedule,
  type Slide,
  type Transition,
  type Weekday,
} from "@menu/shared";
import { api } from "../api";

type Act = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
type SetNotice = (n: { text: string; error: boolean } | null) => void;

const ACCEPT = ["image/jpeg", "image/png", "image/webp"];

function Uploader({ state, setNotice, reload }: { state: AdminState; setNotice: SetNotice; reload: () => Promise<void> }) {
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const maxBytes = state.limits.maxUploadMb * 1024 * 1024;

  const uploadAll = async (files: File[]) => {
    if (!files.length || progress) return;
    const problems: string[] = [];
    const ok = files.filter((f) => {
      if (f.size > maxBytes) problems.push(`${f.name}: over ${state.limits.maxUploadMb} MB`);
      else if (f.type && !ACCEPT.includes(f.type)) problems.push(`${f.name}: not a JPG, PNG or WebP`);
      else return true;
      return false;
    });
    setProgress({ done: 0, total: ok.length });
    let added = 0;
    for (const f of ok) {
      try {
        await api.upload(f);
        added++;
      } catch (err) {
        problems.push(`${f.name}: ${err instanceof Error ? err.message : "failed"}`);
      }
      setProgress((p) => (p ? { ...p, done: p.done + 1 } : p));
    }
    setProgress(null);
    await reload();
    if (problems.length) setNotice({ text: `${added} added. Not added: ${problems.join("; ")}`, error: true });
    else setNotice({ text: added === 1 ? "Slide added." : `${added} slides added.`, error: false });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void uploadAll([...e.dataTransfer.files]);
  };

  return (
    <div
      className={`ad-drop${over ? " is-over" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      {progress ? (
        <p>
          Uploading {Math.min(progress.done + 1, progress.total)} of {progress.total}…
        </p>
      ) : (
        <>
          <p>
            <strong>Drop slide images here</strong> or{" "}
            <button className="link" onClick={() => input.current?.click()}>
              choose files
            </button>
          </p>
          <p className="muted small">
            JPG, PNG or WebP, up to {state.limits.maxUploadMb} MB each. Design them 16:9 (1920×1080); bigger images are shrunk to fit.
          </p>
        </>
      )}
      <input
        ref={input}
        type="file"
        accept={ACCEPT.join(",")}
        multiple
        hidden
        onChange={(e) => {
          void uploadAll([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

const ALL_DAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const pad2 = (n: number) => String(n).padStart(2, "0");
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: pad2(h), label: h === 0 ? "12 AM" : h === 12 ? "12 PM" : h < 12 ? `${h} AM` : `${h - 12} PM` }));

/**
 * "HH:MM" as two dropdowns (hour, then :00/:15/:30/:45). Not <input type="time">: on the
 * box's touch screens its picker opens where touch can't reach, while dropdowns get the
 * kit's big-button list there. A saved minute off the quarter hours stays selectable.
 */
function TimeSelect({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const [h = "00", m = "00"] = value.split(":");
  const minutes = ["00", "15", "30", "45"];
  if (!minutes.includes(m)) minutes.push(m), minutes.sort();
  return (
    <span className="ad-time">
      <select aria-label={`${label}: hour`} value={h} onChange={(e) => onChange(`${e.target.value}:${m}`)}>
        {HOURS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <select aria-label={`${label}: minutes`} value={m} onChange={(e) => onChange(`${h}:${e.target.value}`)}>
        {minutes.map((mm) => (
          <option key={mm} value={mm}>
            :{mm}
          </option>
        ))}
      </select>
    </span>
  );
}

type Hours = AdminState["hours"];

/** "2:00 AM" in the venue's zone. */
const clock = (iso: string | undefined, timezone: string) => {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  } catch {
    return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
};

/** What the box says about its hours right now, for staff choosing a rule. */
function hoursNote(hours: Hours, onBox: boolean, timezone: string): string {
  if (!onBox) return "Not on a Bar Games box, so this has no effect here.";
  if (!hours) return "Couldn't ask the box for its hours just now; until it answers, this has no effect.";
  if (hours.known) {
    return hours.open
      ? `The venue is open now${hours.closesAt ? `, closing at ${clock(hours.closesAt, timezone)}` : ""}.`
      : `The venue is closed now${hours.opensAt ? `, opening at ${clock(hours.opensAt, timezone)}` : ""}.`;
  }
  if (hours.why === "no-timezone") return "The box has no time zone for the venue yet, so its hours can't be used: this has no effect until it does.";
  if (hours.why === "unsupported") return "This box doesn't keep business hours (it needs box 0.35.0 or newer), so this has no effect.";
  return "The venue hasn't set its business hours yet (box admin → Venue → Business hours). Until it does, this has no effect.";
}

function ScheduleEditor({
  initial,
  initialHours,
  hours,
  onBox,
  timezone,
  onSave,
  onCancel,
}: {
  initial: Schedule | null;
  initialHours: HoursRule | null;
  hours: Hours;
  onBox: boolean;
  timezone: string;
  onSave: (s: Schedule | null, h: HoursRule | null) => void;
  onCancel: () => void;
}) {
  // A slide tied only to the hours has no day schedule: show it as every day, all day.
  const everyDay = !initial && !!initialHours;
  const [days, setDays] = useState<Set<Weekday>>(new Set(initial?.days ?? (everyDay ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5])));
  const [allDay, setAllDay] = useState(everyDay || !initial?.start);
  const [start, setStart] = useState(initial?.start ?? "16:00");
  const [end, setEnd] = useState(initial?.end ?? "18:00");
  const [rule, setRule] = useState<"" | HoursRule["show"]>(initialHours?.show ?? "");
  const [minutes, setMinutes] = useState(String(initialHours?.show === "closing" ? initialHours.minutes : DEFAULT_CLOSING_MINUTES));
  const draft: Schedule = { days: [...days].sort(), start: allDay ? null : start, end: allDay ? null : end };
  // Every day, all day is no schedule at all.
  const schedule: Schedule | null = allDay && days.size === 7 ? null : draft;
  const mins = Number(minutes);
  const minutesOk = rule !== "closing" || (Number.isInteger(mins) && mins >= CLOSING_MINUTES[0] && mins <= CLOSING_MINUTES[1]);
  const hoursRule: HoursRule | null = rule === "" ? null : rule === "closing" ? { show: "closing", minutes: mins } : { show: rule };
  const showHours = onBox || !!initialHours;
  const valid = days.size > 0 && (allDay || (start && end && start !== end)) && minutesOk;

  return (
    <div className="ad-sched">
      <div className="ad-days" role="group" aria-label="Days">
        {ALL_DAYS.map((d) => (
          <button
            key={d}
            type="button"
            className={`ad-day${days.has(d) ? " is-on" : ""}`}
            aria-pressed={days.has(d)}
            onClick={() => {
              const next = new Set(days);
              if (next.has(d)) next.delete(d);
              else next.add(d);
              setDays(next);
            }}
          >
            {DAY_SHORT[d]}
          </button>
        ))}
      </div>
      <label className="ad-inline">
        <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day
      </label>
      {!allDay && (
        <div className="ad-times">
          <div className="ad-inline">
            From <TimeSelect label="From" value={start} onChange={setStart} />
          </div>
          <div className="ad-inline">
            to <TimeSelect label="To" value={end} onChange={setEnd} />
          </div>
        </div>
      )}
      {showHours && (
        <div className="ad-hours">
          <label className="ad-inline">
            Business hours
            <select aria-label="Business hours" value={rule} onChange={(e) => setRule(e.target.value as typeof rule)}>
              <option value="">Any time</option>
              <option value="open">Only while the venue is open</option>
              <option value="closing">Only in the last minutes before closing</option>
              <option value="closed">Only while the venue is closed</option>
            </select>
          </label>
          {rule === "closing" && (
            <label className="ad-inline">
              <input
                type="text"
                inputMode="numeric"
                maxLength={3}
                className="ad-num"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))}
                aria-label="Minutes before closing"
              />{" "}
              minutes before closing (last call)
            </label>
          )}
          {rule !== "" && <p className="muted small">{hoursNote(hours, onBox, timezone)}</p>}
        </div>
      )}
      <p className="muted small">
        {!minutesOk
          ? `Before closing: ${CLOSING_MINUTES[0]}–${CLOSING_MINUTES[1]} minutes.`
          : valid
            ? `Shows ${describeWhen(schedule, hoursRule).replace(/^(Always|While|Last|Every)\b/, (w) => w.toLowerCase())}${!allDay && end < start ? " (into the next morning)" : ""}.`
            : "Pick at least one day and two different times."}
      </p>
      <div className="ad-row">
        <button className="primary" disabled={!valid} onClick={() => onSave(schedule, hoursRule)}>
          Save schedule
        </button>
        {(initial || initialHours) && <button onClick={() => onSave(null, null)}>Always show</button>}
        <button className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function SlideRow({
  slide,
  index,
  count,
  defaultDuration,
  defaultTransition,
  timezone,
  hours,
  onBox,
  act,
  move,
  drag,
}: {
  slide: Slide;
  index: number;
  count: number;
  defaultDuration: number;
  defaultTransition: Transition;
  timezone: string;
  hours: Hours;
  onBox: boolean;
  act: Act;
  move: (from: number, to: number) => void;
  drag: { onStart: () => void; onOver: () => void; onEnd: () => void; over: boolean };
}) {
  const [title, setTitle] = useState(slide.title);
  const [duration, setDuration] = useState(slide.durationSec ? String(slide.durationSec) : "");
  const [editing, setEditing] = useState(false);
  useEffect(() => setTitle(slide.title), [slide.title]);
  useEffect(() => setDuration(slide.durationSec ? String(slide.durationSec) : ""), [slide.durationSec]);

  const update = (patch: Partial<Slide>, ok?: string) => act(() => api.updateSlide(slide.id, patch), ok);
  const now = Date.now();
  const onNow = !slide.hidden && isScheduledNow(slide.schedule, now, timezone) && hoursAllow(slide.hours, hours, now);

  const saveDuration = () => {
    const v = duration.trim() === "" ? null : Number(duration);
    if (v === slide.durationSec) return;
    void update({ durationSec: v });
  };

  return (
    <li
      className={`ad-slide${slide.hidden ? " is-hidden" : ""}${drag.over ? " is-drop" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        drag.onOver();
      }}
      onDrop={(e) => {
        e.preventDefault();
        drag.onEnd();
      }}
    >
      <div
        className="ad-handle"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", slide.id);
          drag.onStart();
        }}
        onDragEnd={drag.onEnd}
        title="Drag to reorder"
        aria-hidden="true"
      >
        ⋮⋮
      </div>
      <a className="ad-thumb" href={bgUrl(`/slides/${slide.file}`)} target="_blank" rel="noreferrer">
        <img src={bgUrl(`/slides/${slide.file}`)} alt="" loading="lazy" />
      </a>
      <div className="ad-slide-body">
        {/* A form so Enter (a real keyboard or the kit's) saves: leaving the field saves it. */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            (e.currentTarget.elements.namedItem("title") as HTMLInputElement | null)?.blur();
          }}
        >
          <input
            name="title"
            className="ad-title"
            value={title}
            maxLength={LIMITS.titleLength}
            aria-label="Slide name"
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title !== slide.title && void update({ title })}
          />
        </form>
        <div className="ad-chips">
          {slide.hidden ? <span className="chip">Hidden</span> : onNow ? <span className="chip is-on">On now</span> : <span className="chip">Not on now</span>}
          <span className="chip">{describeWhen(slide.schedule, slide.hours)}</span>
          <span className="chip muted">
            {slide.width}×{slide.height}
          </span>
        </div>
        <div className="ad-row ad-controls">
          <form
            className="ad-inline"
            onSubmit={(e) => {
              e.preventDefault();
              saveDuration();
            }}
          >
            <label className="ad-inline">
              <input
                type="text"
                inputMode="numeric"
                maxLength={3}
                placeholder={String(defaultDuration)}
                value={duration}
                onChange={(e) => setDuration(e.target.value.replace(/\D/g, ""))}
                onBlur={saveDuration}
                className="ad-num"
                aria-label="Seconds on screen"
              />{" "}
              sec
            </label>
          </form>
          <select
            aria-label="Transition"
            value={slide.transition ?? ""}
            onChange={(e) => void update({ transition: (e.target.value || null) as Transition | null })}
          >
            <option value="">Default ({TRANSITIONS.find((t) => t.id === defaultTransition)?.label.toLowerCase()})</option>
            {TRANSITIONS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          <button onClick={() => void update({ hidden: !slide.hidden }, slide.hidden ? "Shown." : "Hidden.")}>{slide.hidden ? "Show" : "Hide"}</button>
          <button onClick={() => setEditing((v) => !v)}>Schedule</button>
          <button aria-label="Move up" disabled={index === 0} onClick={() => move(index, index - 1)}>
            ↑
          </button>
          <button aria-label="Move down" disabled={index === count - 1} onClick={() => move(index, index + 1)}>
            ↓
          </button>
          <button
            className="danger"
            onClick={() => {
              if (confirm(`Delete "${slide.title}"? This can't be undone.`)) void act(() => api.deleteSlide(slide.id), "Deleted.");
            }}
          >
            Delete
          </button>
        </div>
        {editing && (
          <ScheduleEditor
            initial={slide.schedule}
            initialHours={slide.hours}
            hours={hours}
            onBox={onBox}
            timezone={timezone}
            onCancel={() => setEditing(false)}
            onSave={(schedule, h) => {
              setEditing(false);
              void update({ schedule, hours: h }, "Schedule saved.");
            }}
          />
        )}
      </div>
    </li>
  );
}

export function SlidesPanel({ state, act, setNotice, reload }: { state: AdminState; act: Act; setNotice: SetNotice; reload: () => Promise<void> }) {
  const [order, setOrder] = useState(state.slides);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  useEffect(() => setOrder(state.slides), [state.slides]);

  const commit = (next: Slide[]) => {
    setOrder(next);
    void act(() => api.reorder(next.map((s) => s.id)));
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    const next = [...order];
    const [s] = next.splice(from, 1);
    next.splice(to, 0, s);
    commit(next);
  };

  const visible = order.filter((s) => !s.hidden).length;
  return (
    <section className="card">
      <h2>Slides</h2>
      <Uploader state={state} setNotice={setNotice} reload={reload} />
      {order.length === 0 ? (
        <p className="muted">No slides yet. The TVs show “Menu coming soon” until you add one.</p>
      ) : (
        <>
          <p className="muted small">
            {order.length} slide{order.length === 1 ? "" : "s"}, {visible} shown. Drag ⋮⋮ or use the arrows to change the order. Seconds left empty use the default ({state.settings.defaultDurationSec} s).
          </p>
          <ol className="ad-slides">
            {order.map((s, i) => (
              <SlideRow
                key={s.id}
                slide={s}
                index={i}
                count={order.length}
                defaultDuration={state.settings.defaultDurationSec}
                defaultTransition={state.settings.transition}
                timezone={state.effective.timezone}
                hours={state.hours}
                onBox={state.venue !== null}
                act={act}
                move={move}
                drag={{
                  over: dragOver === i && dragFrom !== null && dragFrom !== i,
                  onStart: () => setDragFrom(i),
                  onOver: () => dragFrom !== null && setDragOver(i),
                  onEnd: () => {
                    if (dragFrom !== null && dragOver !== null) move(dragFrom, dragOver);
                    setDragFrom(null);
                    setDragOver(null);
                  },
                }}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
