import type { Story } from '../stories/types';

export interface Frame {
  story: Story;
  column: number;
  row: number;
  columns: number;
  rows: number;
}

/**
 * Lays examples out in rows, letting small ones fill the holes that wide ones leave. The
 * result is sorted the way it reads, so the Tab key follows the eye.
 */
export function layOut(stories: readonly Story[], columns: number): Frame[] {
  const taken = new Set<string>();
  const free = (frame: Frame) => {
    for (let row = frame.row; row < frame.row + frame.rows; row++) {
      for (let column = frame.column; column < frame.column + frame.columns; column++) {
        if (column >= columns || taken.has(`${row}/${column}`)) return false;
      }
    }
    return true;
  };

  let firstOpenRow = 0;
  const frames = stories.map((story) => {
    const frame: Frame = {
      story,
      column: 0,
      row: firstOpenRow,
      columns: story.size && columns > 1 ? 2 : 1,
      rows: story.size === 'large' && columns > 1 ? 2 : 1,
    };
    while (!free(frame)) {
      frame.column += 1;
      if (frame.column >= columns) {
        frame.column = 0;
        frame.row += 1;
      }
    }
    for (let row = frame.row; row < frame.row + frame.rows; row++) {
      for (let column = frame.column; column < frame.column + frame.columns; column++) taken.add(`${row}/${column}`);
    }
    while (Array.from({ length: columns }, (_, column) => column).every((column) => taken.has(`${firstOpenRow}/${column}`))) firstOpenRow += 1;
    return frame;
  });
  return frames.sort((a, b) => a.row - b.row || a.column - b.column);
}
