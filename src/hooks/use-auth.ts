import { useEffect, useState } from "react";
import { currentUser, refreshSession, subscribe, type NeonUser } from "@/integrations/neon/auth";

let initialCheckDone = false;
let initialCheckPromise: Promise<NeonUser | null> | null = null;

export function useAuth() {
  const [user, setUser] = useState<NeonUser | null>(() => currentUser());
  const [loading, setLoading] = useState<boolean>(() => !initialCheckDone && !currentUser());

  useEffect(() => {
    const unsub = subscribe(() => {
      const next = currentUser();
      setUser(next);
      if (initialCheckDone || next) {
        setLoading(false);
      }
    });

    if (!initialCheckDone) {
      if (!initialCheckPromise) {
        initialCheckPromise = refreshSession().finally(() => {
          initialCheckDone = true;
          initialCheckPromise = null;
        });
      }
      initialCheckPromise.finally(() => {
        setUser(currentUser());
        setLoading(false);
      });
    } else {
      setUser(currentUser());
      setLoading(false);
    }

    return unsub;
  }, []);

  return { user, loading };
}
// END OF FILE - src/hooks/use-auth.ts
