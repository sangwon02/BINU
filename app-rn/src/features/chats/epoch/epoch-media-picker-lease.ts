/** A short, scoped exception for the OS document/photo picker leaving the app. */
let activePickers = 0;

export function beginEpochMediaPicker(): () => void {
  activePickers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activePickers -= 1;
  };
}

export function hasEpochMediaPicker(): boolean {
  return activePickers > 0;
}
