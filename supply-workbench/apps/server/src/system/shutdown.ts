type Dispose = () => void | Promise<unknown>;

export function createShutdown() {
  const resources: Dispose[] = [];
  let closing: Promise<void> | undefined;
  return {
    defer(dispose: Dispose) {
      resources.push(dispose);
    },
    stop() {
      closing ??= Promise.resolve().then(() => disposeAll(resources));
      return closing;
    },
  };
}

async function disposeAll(resources: readonly Dispose[]): Promise<void> {
  const errors: unknown[] = [];
  for (const dispose of [...resources].reverse()) {
    try {
      await dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, '工作台关闭未完成');
}
