"use client";

import { DndContext } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useState, type ReactNode } from "react";

import { DragHandle, MoveButton, useRowSorting } from "@/components/reorder-controls";
import { Button } from "@/components/ui/button";
import { citationText } from "@/lib/citation";
import type { ProfileData } from "@/lib/profile";
import {
  bulletRows,
  hideBullet,
  hideItems,
  moveBullets,
  moveItems,
  resetBulletOrder,
  resetItemOrder,
  showBullet,
  showItem,
  type ItemRow,
  type ResumeSelection,
} from "@/lib/resume-selection";

type Row = { key: string; name: string; hint?: string; hidden: boolean };
/** Changes what's on the Base resume, from what it is by then. */
export type ChangeSelection = (change: (selection: ResumeSelection) => ResumeSelection) => void;

/** A section's items on the Base resume (#88): hide, put back and move each, and the bullets of those that have some. */
export function SectionItems({ section, name, rows, profile, selection, onChange }: { section: string; name: string; rows: ItemRow[]; profile: ProfileData; selection: ResumeSelection; onChange: ChangeSelection }) {
  const [open, setOpen] = useState<string | null>(null);
  // Skills print a line per group, so each only moves within its own.
  const groups = [...new Set(rows.map((row) => row.group))];
  return (
    <div className="flex flex-col gap-2">
      {groups.map((group) => (
        <RowList
          key={group}
          label={group ? `${name}: ${group}` : name}
          heading={groups.length > 1 ? group || "No group" : undefined}
          rows={rows.filter((row) => row.group === group)}
          onMove={(keys) => onChange((now) => moveItems(now, profile, section, keys))}
          onHide={(key) => onChange((now) => hideItems(now, [key]))}
          onShow={(key) => onChange((now) => showItem(now, key))}
          toggle={(row) => {
            if (!rows.find(({ key }) => key === row.key)?.bullets) return null;
            return (
              <Button variant="text" size="sm" aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? null : row.key)}>
                Bullets <span className="sr-only">of {row.name}</span>
              </Button>
            );
          }}
          details={(row) => open === row.key && <Bullets item={row.key} name={row.name} profile={profile} selection={selection} onChange={onChange} />}
        />
      ))}
      {selection.order[section] && <ResetOrder name={name} onClick={() => onChange((now) => resetItemOrder(now, section))} />}
    </div>
  );
}

function Bullets({ item, name, profile, selection, onChange }: { item: string; name: string; profile: ProfileData; selection: ResumeSelection; onChange: ChangeSelection }) {
  const rows = bulletRows(selection, profile, item);
  const moved = rows.some((row, place) => row.index !== place);
  return (
    <div className="flex flex-col gap-2">
      <RowList
        label={`Bullets of ${name}`}
        rows={rows.map(({ index, text, hidden }) => ({ key: String(index), name: citationText(text), hidden }))}
        onMove={(keys) => onChange((now) => moveBullets(now, profile, item, keys.map(Number)))}
        onHide={(key) => onChange((now) => hideBullet(now, profile, item, Number(key)))}
        onShow={(key) => onChange((now) => showBullet(now, profile, item, Number(key)))}
      />
      {moved && <ResetOrder name={`the bullets of ${name}`} onClick={() => onChange((now) => resetBulletOrder(now, profile, item))} />}
    </div>
  );
}

function ResetOrder({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <Button variant="text" size="sm" className="self-start" onClick={onClick}>
      Back to the profile&apos;s order <span className="sr-only">: {name}</span>
    </Button>
  );
}

function RowList({
  label,
  heading,
  rows,
  onMove,
  onHide,
  onShow,
  toggle,
  details,
}: {
  /** The list's name, for screen readers. */
  label: string;
  /** Its name on screen, when there's more than one list. */
  heading?: string;
  rows: Row[];
  onMove: (keys: string[]) => void;
  onHide: (key: string) => void;
  onShow: (key: string) => void;
  /** A button that opens `details` under the row. */
  toggle?: (row: Row) => ReactNode;
  details?: (row: Row) => ReactNode;
}) {
  const [announcement, setAnnouncement] = useState("");
  const [shown, hidden] = [rows.filter((row) => !row.hidden), rows.filter((row) => row.hidden)];
  const keys = shown.map((row) => row.key);
  const { move, context } = useRowSorting({ keys, nameOf: (key) => rows.find((row) => row.key === key)?.name ?? "", onMove, announce: setAnnouncement });
  return (
    <div className="flex flex-col gap-1">
      {heading && <p className="text-label text-muted">{heading}</p>}
      {shown.length > 0 && (
        <DndContext {...context}>
          <SortableContext items={keys} strategy={verticalListSortingStrategy}>
            <ul aria-label={label} className="flex flex-col">
              {shown.map((row, index) => (
                <ItemRowView
                  key={row.key}
                  row={row}
                  first={index === 0}
                  last={index === shown.length - 1}
                  moveUp={() => move(index, index - 1)}
                  moveDown={() => move(index, index + 1)}
                  onHide={() => onHide(row.key)}
                  toggle={toggle?.(row)}
                >
                  {details?.(row)}
                </ItemRowView>
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      )}
      {hidden.length > 0 && (
        <ul aria-label={`${label}, hidden`} className="flex flex-col">
          {hidden.map((row) => (
            <li key={row.key} className="flex items-center gap-1 border-t border-dashed border-line-card pl-7">
              <span className="min-w-0 flex-1 truncate text-sm text-muted">{row.name}</span>
              <Button variant="text" size="sm" onClick={() => onShow(row.key)}>
                Put back <span className="sr-only">{row.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}

function ItemRowView({ row, first, last, moveUp, moveDown, onHide, toggle, children }: { row: Row; first: boolean; last: boolean; moveUp: () => void; moveDown: () => void; onHide: () => void; toggle?: ReactNode; children?: ReactNode }) {
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: row.key });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={`flex flex-col border-t border-line-card bg-card py-0.5 ${isDragging ? "relative z-10 opacity-90 shadow-menu" : ""}`}>
      <div className="flex items-center gap-1">
        <DragHandle ref={setActivatorNodeRef} {...listeners} />
        <span className="flex min-w-0 flex-1 flex-col pl-1">
          <span className="line-clamp-2 text-sm">{row.name}</span>
          {row.hint && <span className="truncate text-xs text-muted">{row.hint}</span>}
        </span>
        <Button variant="text" size="sm" onClick={onHide}>
          Hide <span className="sr-only">{row.name}</span>
        </Button>
        <span className="flex flex-none gap-0.5">
          <MoveButton label={`Move “${row.name}” up`} disabled={first} onClick={moveUp}>
            ↑
          </MoveButton>
          <MoveButton label={`Move “${row.name}” down`} disabled={last} onClick={moveDown}>
            ↓
          </MoveButton>
        </span>
      </div>
      {toggle && <div className="pl-7">{toggle}</div>}
      {children && <div className="pb-1 pl-7">{children}</div>}
    </li>
  );
}
