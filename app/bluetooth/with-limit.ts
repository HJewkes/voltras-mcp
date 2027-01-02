/** Settles as `work` does, or rejects with `onLimit()` once `ms` have passed. */
export async function withLimit<T>(work: Promise<T>, ms: number, onLimit: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onLimit()), ms);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
