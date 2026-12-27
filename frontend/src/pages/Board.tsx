import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDndContext,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { type RefObject, useRef, useState } from "react";
import { useNavigate, useOutletContext, useParams } from "react-router";

import type { Me, State, Task } from "../api.ts";
import { Filters, useFilters } from "../components/Filters.tsx";
import { ProjectHeader } from "../components/ProjectHeader.tsx";
import { PersonPhoto } from "../components/PersonCard.tsx";
import { PullRequestMark } from "../components/PullRequests.tsx";
import { Due, LabelChip, Loading, PriorityName, Problem, StateDot } from "../components/small.tsx";
import { taskKeys, useAction, useMembers, useTasks } from "../data.ts";
import { useGlide } from "../motion.ts";
import { accessIn, keysOf, moveTask, STATES, TYPES } from "../rules.ts";

export function Board() {
  const project = useParams().project!;
  const me = useOutletContext<Me>();
  const tasks = useTasks(project);
  const members = useMembers(project);
  const filters = useFilters(me);
  const action = useAction();
  const [dragged, setDragged] = useState<Task | null>(null);
  // Where cards were dropped, until the server has answered. If it refuses, the
  // entry disappears and the card glides back.
  const [dropped, setDropped] = useState<Record<string, State>>({});
  const board = useRef<HTMLDivElement>(null);
  const startFrom = useGlide(board);
  // A short move is still a click. Space picks a card up with the keyboard.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
      coordinateGetter: (event, { currentCoordinates }) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.code];
        return step ? { ...currentCoordinates, x: nextColumn(board, currentCoordinates.x, step) } : undefined;
      },
    }),
  );

  if (tasks.error && !tasks.data) return <Problem error={tasks.error} retry={tasks.refetch} />;

  const all = tasks.data?.map((t) => (dropped[t.key] ? { ...t, state: dropped[t.key]! } : t)) ?? [];
  const shown = all.filter(filters.matches);
  // Cancelled tasks need a column only when there are some. It must not appear
  // during a drag: the other columns would move away from under the card.
  const columns = keysOf(STATES).filter((s) => s !== "cancelled" || shown.some((t) => t.state === s));

  function onDragEnd({ over, active }: DragEndEvent) {
    const task = dragged;
    setDragged(null);
    const to = over?.id as State | undefined;
    if (!task) return;
    const rect = active.rect.current.translated;
    if (rect) startFrom(task.key, rect);
    if (!to || to === task.state) return;
    const from = task.state;
    // Reviews and approvals tell other people, so they cannot be undone silently.
    const canUndo = ![from, to].some((s) => s === "in_review" || s === "done");
    move(task, to, `${task.key} moved to ${STATES[to]}`, canUndo && ((moved) => move(moved, from, `${task.key} is back in ${STATES[from]}`)));
  }

  function move(task: Task, to: State, done: string, undo: false | ((moved: Task) => void) = false) {
    setDropped((old) => ({ ...old, [task.key]: to }));
    action
      .mutateAsync({ run: () => moveTask(task, to), refresh: taskKeys(task.key), done, undo: undo || undefined })
      .catch(() => {}) // the message is already on the screen
      .finally(() => setDropped(({ [task.key]: _, ...others }) => others));
  }

  return (
    <>
      <ProjectHeader project={project} page="Board" canCreate={accessIn(me, members.data).manage}>
        <Filters project={project} filters={filters} members={members.data} />
      </ProjectHeader>
      {!tasks.data ? (
        <Loading />
      ) : (
        <DndContext
          sensors={sensors}
          onDragStart={({ active }) => setDragged(all.find((t) => t.key === active.id) ?? null)}
          onDragCancel={() => setDragged(null)}
          onDragEnd={onDragEnd}
        >
          <div className="board" ref={board}>
            {columns.map((state) => (
              <Column key={state} state={state} tasks={shown.filter((t) => t.state === state)} />
            ))}
          </div>
          <DragOverlay dropAnimation={null}>{dragged && <HeldCard task={dragged} />}</DragOverlay>
        </DndContext>
      )}
    </>
  );
}

/** The left edge for a card in the column next to the one it is over now. */
function nextColumn(board: RefObject<HTMLElement | null>, x: number, step: number): number {
  const edges = [...(board.current?.querySelectorAll(".column") ?? [])].map((c) => c.getBoundingClientRect().left);
  const now = edges.findLastIndex((edge) => edge <= x);
  const next = edges[Math.min(Math.max(now + step, 0), edges.length - 1)];
  return next === undefined ? x : next + 12;
}

function Column({ state, tasks }: { state: State; tasks: Task[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: state });
  return (
    <section ref={setNodeRef} className={`column ${state} ${isOver ? "over" : ""} ${tasks.length ? "" : "empty-column"}`} aria-label={STATES[state]}>
      <h2>
        <StateDot state={state} />
        {STATES[state]}{" "}
        <span key={tasks.length} className="count pop">
          {tasks.length}
        </span>
      </h2>
      {tasks.map((task) => (
        <DraggableCard key={task.key} task={task} />
      ))}
    </section>
  );
}

function DraggableCard({ task }: { task: Task }) {
  const navigate = useNavigate();
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id: task.key });
  const wasDragged = useRef(false);
  if (isDragging) wasDragged.current = true;
  return (
    <div
      ref={setNodeRef}
      className={isDragging ? "lifted" : undefined}
      {...listeners}
      {...attributes}
      data-task
      data-glide={task.key}
      role="link"
      aria-roledescription="draggable task"
      aria-label={`${task.key} ${task.title}`}
      onPointerDownCapture={() => {
        wasDragged.current = false;
      }}
      onClick={() => !wasDragged.current && navigate(`/tasks/${task.key}`)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isDragging) navigate(`/tasks/${task.key}`);
        else listeners?.onKeyDown?.(event);
      }}
    >
      <Card task={task} />
    </div>
  );
}

/** The card in your hand. It says where it will go, also when the headings are out of sight. */
function HeldCard({ task }: { task: Task }) {
  const to = useDndContext().over?.id as State | undefined;
  return (
    <div className="held">
      {to && to !== task.state && (
        <span key={to} className="goes-to pop">
          Move to {STATES[to]}
        </span>
      )}
      <Card task={task} />
    </div>
  );
}

function Card({ task }: { task: Task }) {
  return (
    <article className="card">
      <div className="line">
        <span>{task.key}</span>
        <PriorityName priority={task.priority} />
      </div>
      <h3>{task.title}</h3>
      {(task.labels.length > 0 || task.openBlockers > 0 || task.pullRequests.length > 0 || task.assignee?.hasLeft) && (
        <div className="chips">
          {task.openBlockers > 0 && <span className="chip">Waits for {task.openBlockers}</span>}
          <PullRequestMark task={task} />
          {task.assignee?.hasLeft && <span className="chip late">Needs a new person</span>}
          {task.labels.map((l) => (
            <LabelChip key={l.id} label={l} />
          ))}
        </div>
      )}
      <div className="line">
        <span className="tag">{TYPES[task.type]}</span>
        <Due task={task} />
        {task.checklistTotal > 0 && (
          <span title="Checklist">
            {task.checklistDone}/{task.checklistTotal}
          </span>
        )}
        {task.assignee && <PersonPhoto person={task.assignee} />}
      </div>
    </article>
  );
}
