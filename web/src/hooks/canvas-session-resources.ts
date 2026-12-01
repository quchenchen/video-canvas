export function createCanvasSessionResources() {
  const releases = new Set<() => void>();
  return {
    own(cleanup: () => void) {
      const release = () => {
        if (releases.delete(release)) cleanup();
      };
      releases.add(release);
      return release;
    },
    dispose() {
      for (const release of [...releases]) release();
    },
  };
}
