/** Drag-to-reorder maths, kept apart from the DOM so it can be tested. */
export interface RowBox { top: number; height: number }

/**
 * Where a dragged row lands: it takes another row's place once its middle passes that row's middle.
 * `rows` are the boxes when the drag began, `dy` how far the row has been dragged since.
 */
export function dropIndex(rows: RowBox[], from: number, dy: number): number {
  const row = rows[from];
  if (!row) return from;
  const middle = row.top + row.height / 2 + dy;
  let to = from;
  for (let i = from + 1; i < rows.length; i++) if (middle > rows[i].top + rows[i].height / 2) to = i;
  for (let i = from - 1; i >= 0; i--) if (middle < rows[i].top + rows[i].height / 2) to = i;
  return to;
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
