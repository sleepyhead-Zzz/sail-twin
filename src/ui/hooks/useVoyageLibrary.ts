import { useEffect, useState } from "react";
import { hydrateVoyageLibrary } from "../voyageLibrary";

export interface VoyageLibraryStatus {
  readonly hydrated: boolean;
  readonly persistent: boolean;
}

/** Hydrates locally saved voyages from IndexedDB on initial app mount. */
export function useVoyageLibrary(): VoyageLibraryStatus {
  const [status, setStatus] = useState<VoyageLibraryStatus>({
    hydrated: false,
    persistent: true,
  });

  useEffect(() => {
    let active = true;
    void hydrateVoyageLibrary().then((result) => {
      if (!active) return;
      setStatus({ hydrated: true, persistent: result.persistent });
    });
    return () => {
      active = false;
    };
  }, []);

  return status;
}
