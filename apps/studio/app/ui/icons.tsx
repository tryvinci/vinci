/** 16px stroke icon for the canvas dock. `d` is one path in a 16 viewBox. */
export function DockIcon({ d }: { d: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d={d} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const DOCK_ICON = {
  select: "M4 2.5l8 5.2-3.4.6L7 13.2 4 2.5z",
  pan: "M8 2.5v11M2.5 8h11M4.2 4.2L2.5 8l1.7 3.8M11.8 4.2L13.5 8l-1.7 3.8M4.2 4.2L8 2.5l3.8 1.7M4.2 11.8L8 13.5l3.8-1.7",
  frame: "M3 4.5h10v7H3z",
  text: "M3.5 4h9M8 4v8.5M5.5 12.5h5",
  pen: "M9.5 3.2l3.3 3.3L6.2 13H3v-3.2L9.5 3.2z",
  quote: "M6.8 4.2C4.6 4.8 3.4 6.4 3.4 8.8v2.8h3.4V8.4H4.9M12.8 4.2c-2.2.6-3.4 2.2-3.4 4.6v2.8h3.4V8.4h-1.9",
  grid: "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z",
  add: "M8 3v10M3 8h10",
  zoom: "M7 3.2a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6zM10.2 10.2L13 13",
  undo: "M6.5 4.5L3.5 7.5 6.5 10.5M3.5 7.5h6.2a3 3 0 0 1 0 6H8",
  redo: "M9.5 4.5L12.5 7.5 9.5 10.5M12.5 7.5H6.3a3 3 0 0 0 0 6H8",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  link: "M6.5 9.5l3-3M7.2 4.8l1-1a2.3 2.3 0 0 1 3.3 3.3l-1 1M8.8 11.2l-1 1a2.3 2.3 0 0 1-3.3-3.3l1-1",
  help: "M6.1 6.1a1.9 1.9 0 1 1 2.6 1.8c-.6.3-.9.7-.9 1.3M8 12h.01",
  gear: "M8 5.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2zM8 2.2v1.3M8 12.5v1.3M2.6 4.4l1.1.7M12.3 10.9l1.1.7M2.6 11.6l1.1-.7M12.3 5.1l1.1-.7",
  heart: "M8 13.2S3.2 10.2 3.2 6.8A2.6 2.6 0 0 1 8 5.6a2.6 2.6 0 0 1 4.8 1.2c0 3.4-4.8 6.4-4.8 6.4z",
  download: "M8 2.5v7M5.2 7.2L8 10l2.8-2.8M3.5 12.5h9",
  // Two squares. The old glyph (a box under a bar) looked like a trash can beside the real one (COREPRODUC-729).
  copy: "M6 6h7v7H6zM3.5 10V3.5H10",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v3.5M9 7v3.5",
  expand: "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9",
  shrink: "M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5L14 2M6.5 9.5L2 14",
  reference: "M3 4.5h10v7H3zM3 9.5l2.2-2 1.6 1.5L8.6 7 13 10",
  // The list at the left and the panel at the right: a box with its column, and the way that it moves (as T3 Code).
  openLeft: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM6 2.5v11M9 6.2L10.8 8L9 9.8",
  closeLeft: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM6 2.5v11M10.6 6.2L8.8 8L10.6 9.8",
  openRight: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM10 2.5v11M7 6.2L5.2 8L7 9.8",
  closeRight: "M4.5 2.5h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM10 2.5v11M5.4 6.2L7.2 8L5.4 9.8",
  pin: "M8 2.5l1.6 3.2 3.5.5-2.5 2.5.6 3.5L8 10.6 4.8 12.2l.6-3.5L2.9 6.2l3.5-.5z",
  close: "M4 4l8 8M12 4l-8 8",
  clip: "M12.8 7.4l-5 5a3 3 0 0 1-4.3-4.3l5.3-5.3a2 2 0 0 1 2.9 2.9l-5.2 5.2a1 1 0 0 1-1.5-1.4l4.6-4.6",
  agent: "M2.5 3.5h11v9h-11zM5 6.5L7 8l-2 1.5M8.5 9.8h2.5",
  start: "M5 3.2v9.6L12.6 8z",
  stop: "M5 4.5h6v7H5z",
  say: "M2.8 3.5h10.4v7H7.6L5 12.8v-2.3H2.8z",
  play: "M3 3.5h10v9H3zM6.8 6v4L10 8z",
  mic: "M8 2.2a1.9 1.9 0 0 1 1.9 1.9v3.4a1.9 1.9 0 0 1-3.8 0V4.1A1.9 1.9 0 0 1 8 2.2zM3.9 7.4a4.1 4.1 0 0 0 8.2 0M8 11.5v2.3",
  film: "M2.5 3h11v10h-11zM5 3v10M11 3v10M2.5 6.3H5M2.5 9.7H5M11 6.3h2.5M11 9.7h2.5",
  volume: "M2.8 6.3v3.4h2.3L8 12.3V3.7L5.1 6.3zM10.2 6.2a2.6 2.6 0 0 1 0 3.6M12 4.4a5.1 5.1 0 0 1 0 7.2",
  muted: "M2.8 6.3v3.4h2.3L8 12.3V3.7L5.1 6.3zM10.5 6.3l3.2 3.4M13.7 6.3l-3.2 3.4",
  back: "M13 8H3.2M7 4L3 8l4 4",
  down: "M4 6l4 4 4-4",
  up: "M4 10l4-4 4 4",
  // What an agent may do with no question (as T3 Code): it asks, some of it, all of it.
  lock: "M4.8 7h6.4a1 1 0 0 1 1 1v4.2a1 1 0 0 1-1 1H4.8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM5.5 7V5.1a2.5 2.5 0 0 1 5 0V7",
  shield: "M8 2.4l4.8 1.7v3.6c0 2.9-1.9 4.9-4.8 5.9-2.9-1-4.8-3-4.8-5.9V4.1zM5.9 8l1.5 1.5 2.8-2.9",
  shieldOff: "M5.4 3.3L8 2.4l4.8 1.7v3.6c0 1.2-.3 2.2-.9 3.1M10.6 12.3a8 8 0 0 1-2.6 1.3c-2.9-1-4.8-3-4.8-5.9V4.4M2.8 2.8l10.4 10.4",
  sound: "M6 11.5V4l6.5-1.5V10M6 11.5a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0zM12.5 10a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 0 1 3.4 0z",
} as const;