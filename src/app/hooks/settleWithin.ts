/** Waits for `work` up to `ms`. Never rejects: says how it ended instead. */
export async function settleWithin(
  work: Promise<unknown>,
  ms: number,
): Promise<"done" | "failed" | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms);
  });
  const ended = work.then(
    () => "done" as const,
    () => "failed" as const,
  );
  return Promise.race([ended, late]).finally(() => clearTimeout(timer));
}
