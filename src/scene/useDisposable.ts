import { useEffect, useState } from "react";

interface Disposable {
  dispose(): void;
}

/** Own one GPU resource for the component's lifetime. */
export function useDisposable<T extends Disposable>(create: () => T): T {
  const [resource] = useState(create);
  useEffect(() => () => resource.dispose(), [resource]);
  return resource;
}
