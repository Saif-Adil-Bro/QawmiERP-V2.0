"use client";

import { useCallback, useEffect, useState } from "react";
import { getOfflineDb, type OfflineEntity, type OfflineRecord } from "./offlineDb";
import {
  checkIsOnline,
  DELTA_SYNC_PILOT_ENTITIES,
  fetchSyncManifest,
  pullEntityFromServer,
  resolveManifestTableKey,
} from "./syncManager";

export function useOfflineData<T extends OfflineRecord = OfflineRecord>(
  entity: OfflineEntity,
  query = "limit=200"
) {
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [isFromCache, setIsFromCache] = useState(false);

  const loadEntity = useCallback(
    async (forcePull: boolean) => {
      setLoading(true);
      try {
        const db = getOfflineDb();
        const table = db.getEntityTable(entity);
        const cached = (await table.filter((r) => !r._deleted).toArray()) as T[];
        if (cached.length > 0) {
          setData(cached);
          setIsFromCache(true);
        }

        const online = await checkIsOnline();
        if (!online) return;

        // Pilot entities (students + classes): stop unconditional mount pull.
        // Only pull when manifest revision changed or caller explicitly triggers manual refresh().
        if (DELTA_SYNC_PILOT_ENTITIES.has(entity) && !forcePull) {
          const manifest = await fetchSyncManifest();
          const manifestKey = resolveManifestTableKey(entity);
          const remoteEntry = manifest.ok ? manifest.tables?.[manifestKey] : undefined;
          if (remoteEntry && Number.isFinite(Number(remoteEntry.revision))) {
            const localMeta = await db.syncMeta.get(entity);
            if (localMeta && localMeta.revision === Number(remoteEntry.revision)) {
              setData(cached);
              setIsFromCache(true);
              return;
            }
          }
          const fresh = (await pullEntityFromServer(entity, query, {
            force: false,
            manifest,
          })) as T[];
          setData(fresh);
          setIsFromCache(false);
          return;
        }

        const fresh = (await pullEntityFromServer(
          entity,
          query,
          forcePull ? { force: true } : undefined,
        )) as T[];
        setData(fresh);
        setIsFromCache(false);
      } catch {
        // Keep cached data if available
      } finally {
        setLoading(false);
      }
    },
    [entity, query],
  );

  const refresh = useCallback(() => loadEntity(true), [loadEntity]);

  useEffect(() => {
    void loadEntity(false);
  }, [loadEntity]);

  return { data, loading, isFromCache, refresh };
}
