import { useEffect, useCallback, useImperativeHandle, useRef } from "react";
import { useMap } from "react-leaflet";
import L from "leaflet";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

// `time.utc()` below needs the plugin registered in this module too, not only
// as a side effect of whatever imports this component.
dayjs.extend(utc);

const generateTileUrl = (baseUrl: string, time: dayjs.Dayjs): string => {
  const timeStr = time.utc().format("YYYY-MM-DDTHH-mm-ss[Z]");
  return baseUrl.replace("{time}", timeStr);
};

interface CachedLayer {
  layer: L.TileLayer;
  status: "loading" | "loaded" | "error";
}

class TimeLayerCache {
  private cache: Map<number, CachedLayer> = new Map();
  private map: L.Map;
  private cacheRangeMinutes: number;
  private readonly compositeKey: string;

  constructor(
    map: L.Map,
    compositeKey: string = "",
    cacheRangeMinutes: number = 60
  ) {
    this.map = map;
    this.compositeKey = compositeKey;
    this.cacheRangeMinutes = cacheRangeMinutes;
  }

  getCompositeKey(): string {
    return this.compositeKey;
  }

  has(timestamp: number): boolean {
    return this.cache.has(timestamp);
  }

  get(timestamp: number): CachedLayer | undefined {
    return this.cache.get(timestamp);
  }

  set(timestamp: number, layer: L.TileLayer): void {
    // Add new layer to cache
    this.cache.set(timestamp, { layer, status: "loading" });
    // Clean up if cache is too large
    this.cleanup(timestamp);
  }

  setStatus(timestamp: number, status: "loading" | "loaded" | "error"): void {
    const state = this.cache.get(timestamp);
    if (state) {
      state.status = status;
    }
  }

  delete(timestamp: number): boolean {
    const state = this.cache.get(timestamp);
    if (state && this.map.hasLayer(state.layer)) {
      this.map.removeLayer(state.layer);
    }
    return this.cache.delete(timestamp);
  }

  // Clean up layers outside the time window
  private cleanup(baseTimestamp: number): void {
    // Calculate max cache size based on time range
    const maxSize = Math.floor(this.cacheRangeMinutes / 10) * 2 + 1;

    // Only clean up if cache exceeds max size
    if (this.cache.size <= maxSize) return;

    const milliseconds = this.cacheRangeMinutes * 60000;
    const minTime = baseTimestamp - milliseconds;
    const maxTime = baseTimestamp + milliseconds;

    // Remove layers outside time window
    const keysToDelete: number[] = [];
    this.cache.forEach((_, timestamp) => {
      if (timestamp < minTime || timestamp > maxTime) {
        keysToDelete.push(timestamp);
      }
    });
    keysToDelete.forEach((timestamp) => this.delete(timestamp));
  }

  // Clear cache with option to keep specific layer
  clear(keepLayer: L.TileLayer | null = null): void {
    const keysToDelete: number[] = [];
    this.cache.forEach((state, timestamp) => {
      if (state.layer !== keepLayer) {
        keysToDelete.push(timestamp);
      }
    });
    keysToDelete.forEach((timestamp) => this.delete(timestamp));
  }

  // Get all cached layers
  getLayers(): L.TileLayer[] {
    return Array.from(this.cache.values()).map((state) => state.layer);
  }

  // Get cache size
  size(): number {
    return this.cache.size;
  }
}

interface TimeDimensionLayerProps {
  urlTemplate: string;
  currentTime: dayjs.Dayjs;
  timelineTime?: dayjs.Dayjs;
  bounds?: L.LatLngBoundsExpression;
  onBufferingChange?: (isBuffering: boolean) => void;
  attribution?: string;
}

export interface TimeDimensionLayerHandles {
  getCurrentLayer: () => L.TileLayer | null;
  getCachedLayers: () => L.TileLayer[];
}

function TimeDimensionLayer({
  urlTemplate,
  currentTime,
  timelineTime,
  bounds,
  onBufferingChange,
  attribution,
  ref
}: TimeDimensionLayerProps & React.RefAttributes<TimeDimensionLayerHandles>) {
  const zIndex = 100;
  const map = useMap();
  const isBufferingRef = useRef<boolean>(false);
  // The parent passes an inline callback (new identity every render), so keep
  // the latest one in a ref instead of making it an effect dependency — that
  // would re-create tile layers on every parent render.
  const onBufferingChangeRef = useRef(onBufferingChange);

  useEffect(() => {
    onBufferingChangeRef.current = onBufferingChange;
  }, [onBufferingChange]);

  // Cache system using Map<timestamp, TileLayer>
  // Scoped to a single composite via compositeKey.
  const layerCache = useRef<TimeLayerCache | null>(null);
  const currentLayerRef = useRef<L.TileLayer | null>(null);
  // Expose handle
  useImperativeHandle(
    ref,
    () => ({
      getCurrentLayer: () => currentLayerRef.current,
      getCachedLayers: () => layerCache.current?.getLayers() ?? []
    }),
    []
  );

  // Update buffering state helper
  const updateBufferingState = useCallback((isBuffering: boolean) => {
    if (isBufferingRef.current !== isBuffering) {
      isBufferingRef.current = isBuffering;
      onBufferingChangeRef.current?.(isBuffering);
    }
  }, []);

  // Check if next layer is ready (loaded or error)
  const checkNextLayer = useCallback(
    (targetTime: dayjs.Dayjs) => {
      const nextTime = targetTime.add(10, "minute");

      // If next time is after timeline, consider it ready
      if (timelineTime && nextTime.isAfter(timelineTime)) return true;

      const timestamp = nextTime.valueOf();
      const state = layerCache.current?.get(timestamp);
      // If layer doesn't exist yet, consider it ready (not preloaded)
      if (!state) return true;
      return state.status === "loaded" || state.status === "error";
    },
    [timelineTime]
  );

  // Create tile layer
  const createTileLayer = useCallback(
    (targetTime: dayjs.Dayjs): L.TileLayer => {
      const url = generateTileUrl(urlTemplate, targetTime);
      const timestamp = targetTime.valueOf();

      const layer = L.tileLayer(url, {
        zIndex: zIndex - 1,
        opacity: 0,
        className: "time-dimension-layer",
        noWrap: true,
        bounds,
        attribution
      });

      // Track how many tiles of this layer actually loaded. Leaflet fires
      // `load` once every tile settled, including failed ones.
      let loadedTiles = 0;
      layer.on("tileload", () => {
        loadedTiles += 1;
      });

      // Only the layer currently on screen may drive the global buffering
      // state; preloaded neighbours load silently in the background.
      layer.on("loading", () => {
        if (currentLayerRef.current === layer) {
          updateBufferingState(true);
        }
      });

      layer.on("load", () => {
        layerCache.current?.setStatus(
          timestamp,
          loadedTiles > 0 ? "loaded" : "error"
        );
        if (currentLayerRef.current === layer && checkNextLayer(targetTime)) {
          updateBufferingState(false);
        }
      });

      return layer;
    },
    [urlTemplate, bounds, attribution, updateBufferingState, checkNextLayer]
  );

  // Layer switching logic
  const switchToTime = useCallback(
    (targetTime: dayjs.Dayjs) => {
      const timestamp = targetTime.valueOf();
      const currentLayer = currentLayerRef.current;

      // Get or create target layer
      let targetLayer: L.TileLayer;
      const cachedLayer = layerCache.current?.get(timestamp);
      if (cachedLayer) {
        targetLayer = cachedLayer.layer;
      } else {
        targetLayer = createTileLayer(targetTime);
        layerCache.current?.set(timestamp, targetLayer);
        // Update ref before addTo so layeradd listeners see the new layer immediately
        currentLayerRef.current = targetLayer;
        targetLayer.addTo(map);
      }

      // Instant switch
      if (currentLayer && currentLayer !== targetLayer) {
        currentLayer.setOpacity(0);
        currentLayer.setZIndex(zIndex - 1);
      }

      targetLayer.setOpacity(1);
      targetLayer.setZIndex(zIndex);
      // For cached layers, update ref here since it wasn't done above
      if (cachedLayer) {
        currentLayerRef.current = targetLayer;
      }

      // A cached layer that is still loading only started reporting now.
      if (cachedLayer && cachedLayer.status === "loading") {
        updateBufferingState(true);
      } else if (checkNextLayer(targetTime)) {
        updateBufferingState(false);
      }
    },
    [createTileLayer, checkNextLayer, updateBufferingState, map]
  );

  // Preload adjacent time layer (current +/- 10 minutes)
  const preloadAdjacentLayer = useCallback(
    (currentTime: dayjs.Dayjs) => {
      const timesToPreload = [
        currentTime.add(10, "minute"),
        currentTime.subtract(10, "minute")
      ];

      timesToPreload.forEach((time) => {
        if (timelineTime && time.isAfter(timelineTime)) return;

        const timestamp = time.valueOf();
        if (layerCache.current && !layerCache.current.has(timestamp)) {
          const layer = createTileLayer(time);
          layer.addTo(map);
          layer.setOpacity(0);
          layerCache.current.set(timestamp, layer);
        }
      });
    },
    [timelineTime, createTileLayer, map]
  );

  // Main effect - handles time changes and composite changes
  useEffect(() => {
    if (!map) return;

    // Rebuild cache by urlTemplate on composite change
    const currentKey = layerCache.current?.getCompositeKey();
    if (currentKey !== urlTemplate) {
      layerCache.current?.clear();
      layerCache.current = new TimeLayerCache(map, urlTemplate, 60);
      currentLayerRef.current = null;
    }

    if (!urlTemplate || !layerCache.current) return;

    const timestamp = currentTime.valueOf();

    // Initial setup or after composite switch
    if (!currentLayerRef.current) {
      const initialLayer = createTileLayer(currentTime);
      layerCache.current.set(timestamp, initialLayer);
      // Update ref before addTo so layeradd listeners see the new layer immediately
      currentLayerRef.current = initialLayer;
      initialLayer.addTo(map);
      initialLayer.setOpacity(1);
      initialLayer.setZIndex(zIndex);
    } else {
      switchToTime(currentTime);
    }

    // Preload adjacent layer
    preloadAdjacentLayer(currentTime);
  }, [
    currentTime,
    urlTemplate,
    map,
    createTileLayer,
    switchToTime,
    preloadAdjacentLayer
  ]);

  // Handle view changes
  useEffect(() => {
    if (!map || !urlTemplate) return;

    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const handleViewChange = () => {
      // Clear cache except current layer
      layerCache.current?.clear(currentLayerRef.current);
      // Preload after view change
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => preloadAdjacentLayer(currentTime), 100);
    };

    map.on("zoomend", handleViewChange);
    map.on("moveend", handleViewChange);
    return () => {
      map.off("zoomend", handleViewChange);
      map.off("moveend", handleViewChange);
      clearTimeout(timeoutId);
    };
  }, [map, currentTime, urlTemplate, preloadAdjacentLayer]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      layerCache.current?.clear();
      layerCache.current = null;
      currentLayerRef.current = null;
    };
  }, [map]);

  return null;
}

export default TimeDimensionLayer;
