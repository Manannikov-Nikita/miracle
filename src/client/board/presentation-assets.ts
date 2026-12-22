// Avoid an unbounded Promise.all of image decodes or PNG encoders on large slides.
export async function processPresentationAssets<T>(
  items: ArrayLike<T>,
  process: (item: T, index: number) => Promise<void>,
) {
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      try {
        await process(items[index], index);
      } catch (error) {
        cursor = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
}

// Each standalone deck has its own inert image dictionary. Serialize completed
// data URLs straight into Blob parts so JS only keeps the much smaller keys.
export class PresentationImages {
  private readonly ids = new Map<string, Promise<number>>();
  readonly parts: Blob[] = [];

  add(source: string, load: () => Promise<string>): Promise<number> {
    const existing = this.ids.get(source);
    if (existing) return existing;
    const id = this.ids.size;
    const stored = load().then((url) => {
      const safe = url
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;");
      this.parts[id] = new Blob(['<span data-url="', safe, '"></span>']);
      return id;
    });
    this.ids.set(source, stored);
    return stored;
  }
}
