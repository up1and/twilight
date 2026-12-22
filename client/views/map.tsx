import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { MapContainer, useMapEvents, useMap } from "react-leaflet";
import type L from "leaflet";
import { CRS } from "leaflet";
import "leaflet.vectorgrid";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

import TimeDimensionLayer, {
  type TimeDimensionLayerHandles
} from "../components/time-dimension-layer";
import TimeRangeSelector from "../components/time-range-selector";
import MultiSelectComposite from "../components/multi-select-composite";
import CoordinatesDisplay from "../components/coordinates-display";
import MapLegend from "../components/map-legend";
import SideBySide from "../components/side-by-side";
import SnapshotButton from "../components/snapshot-button";
import LayerButton from "../components/layer-button";
import { useIsMobile } from "../hooks/use-mobile";
import {
  fetchComposites,
  fetchMapConfig,
  fetchLegend,
  resolveApiUrl
} from "../utils/api-client";
import { roundToNearestTenMinutes, toUtc } from "../utils/time-utils";
import type {
  CompositeType,
  MapConfig,
  MapLayers,
  CompositeInfo,
  AvailabilityType
} from "../utils/types";

import "leaflet/dist/leaflet.css";
import "./map.css";

// Extend dayjs with UTC plugin
dayjs.extend(utc);

// VectorGrid Layer component with overzooming support
type VectorGridStyles = Record<string, L.PathOptions>;

type VectorGridProtobuf = (
  url: string,
  options: Record<string, unknown>
) => L.Layer;

function VectorGridLayer({
  url,
  styles
}: {
  url: string;
  styles: VectorGridStyles;
}) {
  const map = useMap();
  // `styles` is only read when the layer is created. Keep the latest value in
  // a ref so an inline object literal from the parent doesn't recreate the
  // layer on every render (and doesn't need to be an effect dependency).
  const stylesRef = useRef(styles);

  useEffect(() => {
    stylesRef.current = styles;
  }, [styles]);

  useEffect(() => {
    if (!map) return;

    // Check if vectorGrid is available
    const vectorGrid = (
      window.L as unknown as
        | { vectorGrid?: { protobuf?: VectorGridProtobuf } }
        | undefined
    )?.vectorGrid;
    if (!vectorGrid?.protobuf) {
      console.error("Leaflet VectorGrid plugin is not loaded");
      return;
    }

    try {
      // Create vector grid layer with overzooming support
      const vectorGridLayer = vectorGrid.protobuf(url, {
        vectorTileLayerStyles: stylesRef.current,
        interactive: false,
        // Add overzooming support - use zoom 6 data for zoom levels 7-10
        maxNativeZoom: 6,
        maxZoom: 10,
        // Add caching to prevent re-requests
        updateWhenIdle: true,
        updateWhenZooming: false,
        // Set z-index to display above tile layers
        zIndex: 800
      });

      // Add layer to map
      map.addLayer(vectorGridLayer);

      // Cleanup function
      return () => {
        if (map.hasLayer(vectorGridLayer)) {
          map.removeLayer(vectorGridLayer);
        }
      };
    } catch (error) {
      console.error("Error creating VectorGrid layer:", error);
    }
  }, [map, url]);

  return null;
}

// Mouse position tracker component
function MousePositionTracker({
  onPositionChange
}: {
  onPositionChange: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    mousemove: (e) => {
      onPositionChange(e.latlng.lat, e.latlng.lng);
    },
    mouseout: () => {
      onPositionChange(0, 0); // Reset or hide when mouse leaves map
    }
  });
  return null;
}

// Map viewport bounds tracker component
function MapViewportBoundsTracker({
  onBoundsChange
}: {
  onBoundsChange: (
    bounds: [number, number, number, number],
    zoom: number
  ) => void;
}) {
  const map = useMap();
  // The parent passes a plain (non-memoized) callback; keep the latest one in
  // a ref so the effect only re-subscribes when the map changes.
  const onBoundsChangeRef = useRef(onBoundsChange);

  useEffect(() => {
    onBoundsChangeRef.current = onBoundsChange;
  }, [onBoundsChange]);

  useEffect(() => {
    if (!map) return;

    const updateBounds = () => {
      const bounds = map.getBounds();
      const bbox: [number, number, number, number] = [
        bounds.getWest(),
        bounds.getSouth(),
        bounds.getEast(),
        bounds.getNorth()
      ];
      onBoundsChangeRef.current(bbox, Math.round(map.getZoom()));
    };

    // Update bounds initially
    updateBounds();

    // Update bounds when map moves or zooms
    map.on("moveend", updateBounds);
    map.on("zoomend", updateBounds);

    return () => {
      map.off("moveend", updateBounds);
      map.off("zoomend", updateBounds);
    };
  }, [map]);

  return null;
}

// Map bounds updater component
function MapBoundsUpdater({
  bounds
}: {
  bounds: L.LatLngBoundsExpression | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || !bounds) return;

    try {
      // Set max bounds to prevent dragging outside
      map.setMaxBounds(bounds);
    } catch (error) {
      console.error("Error setting map bounds:", error);
    }
  }, [map, bounds]);

  return null;
}

export default function MapView() {
  // State for storing composites data from API
  const [composites, setComposites] = useState<Record<string, CompositeInfo>>(
    {}
  );

  const [selectedComposites, setSelectedComposites] = useState<CompositeType[]>(
    () => {
      const saved = localStorage.getItem("selected-composites");
      return saved ? JSON.parse(saved) : ["true_color"];
    }
  );

  const [layers, setLayers] = useState<MapLayers>(() => {
    const boundary = localStorage.getItem("fir-boundary");
    return {
      "fir-boundary": boundary ? JSON.parse(boundary) : false
    };
  });

  const [selectedTime, setSelectedTime] = useState<dayjs.Dayjs>(() =>
    roundToNearestTenMinutes(dayjs.utc())
  );
  const [timelineTime, setTimelineTime] = useState<dayjs.Dayjs>(() =>
    roundToNearestTenMinutes(dayjs.utc())
  );
  const [viewportBounds, setViewportBounds] = useState<
    [number, number, number, number] | null
  >(null);
  // Zoom the bbox was captured at; snapshots render at this resolution.
  const [viewportZoom, setViewportZoom] = useState<number | null>(null);

  // Store map configurations for each selected composite
  const [mapConfigs, setMapConfigs] = useState<Record<string, MapConfig>>({});

  // Store legend items for each composite
  const [legends, setLegends] = useState<
    Record<string, { colors: string[]; label: string }[]>
  >({});

  // Block time-dependent layers until the real latest composite time is resolved.
  const [isTimeSettled, setIsTimeSettled] = useState(false);

  // Fixed zoom levels and center
  const center: [number, number] = [27.5, 117.5];
  const minZoom = 5;
  const maxZoom = 10;
  const defaultZoom = 6;

  // No longer need to store endpoint and token in component state
  const [mousePosition, setMousePosition] = useState<{
    lat: number;
    lng: number;
  } | null>(null);

  const isMobile = useIsMobile();

  // TimeDimensionLayer handles kept in state (not refs) so the split view
  // renders as soon as both layers have mounted: mutating ref.current during
  // mount does not trigger a re-render.
  const [leftLayer, setLeftLayer] = useState<TimeDimensionLayerHandles | null>(
    null
  );
  const [rightLayer, setRightLayer] = useState<TimeDimensionLayerHandles | null>(
    null
  );

  // Snapshot initial selected composites at mount-time for the init effect.
  // Using a ref guarantees we read the value that existed when the component
  // first rendered, even if selectedComposites changes before the effect runs.
  const initialSelectionRef = useRef(selectedComposites);

  // Track buffering state for each layer
  const [layerBufferingStates, setLayerBufferingStates] = useState<
    Record<string, boolean>
  >({});

  // Toggles layer state, auto-syncs to localStorage using layerId as key
  const toggleLayer = (layerId: keyof MapLayers) => {
    const newValue = !layers[layerId];
    console.log(`Layer changed: ${layerId} -> ${newValue}`);
    setLayers({
      ...layers,
      [layerId]: newValue
    });
    localStorage.setItem(layerId, JSON.stringify(newValue));
  };

  // Get the composite's bounds
  const compositeBounds = useMemo(() => {
    return selectedComposites.length > 0 && mapConfigs[selectedComposites[0]]
      ? mapConfigs[selectedComposites[0]].bounds
      : null;
  }, [selectedComposites, mapConfigs]);

  // Calculate timedelta for video generation
  const videoTimedelta = useMemo(() => {
    return timelineTime.diff(selectedTime, "minute");
  }, [timelineTime, selectedTime]);

  // Calculate overall buffering state
  const isBuffering = useMemo(() => {
    return Object.values(layerBufferingStates).some((state) => state);
  }, [layerBufferingStates]);

  // Extract availability map from composites data
  const compositeAvailability = useMemo<
    Record<string, AvailabilityType>
  >(() => {
    const map: Record<string, AvailabilityType> = {};
    for (const [name, info] of Object.entries(composites)) {
      map[name] = info.availability;
    }
    return map;
  }, [composites]);

  // Handle buffering state change for a specific layer
  const handleLayerBufferingChange = useCallback(
    (layerId: string, isBuffering: boolean) => {
      setLayerBufferingStates((prev) => ({
        ...prev,
        [layerId]: isBuffering
      }));
    },
    []
  );

  // Going back to a single composite unmounts the right layer, so its
  // "loading" update may never arrive. Drop the flag on unmount to avoid a
  // stuck global buffering indicator.
  useEffect(() => {
    if (rightLayer) return;
    setLayerBufferingStates((prev) =>
      prev.right ? { ...prev, right: false } : prev
    );
  }, [rightLayer]);

  // Get the latest update time for selected composites
  const latestCompositeTime = useMemo(() => {
    // Filter selected composites that have valid (non-null) timestamps
    const selectedTimestamps = selectedComposites
      .filter(
        (composite) =>
          composite in composites && composites[composite]?.timestamp !== null
      )
      .map((composite) => toUtc(composites[composite].timestamp!));

    if (selectedTimestamps.length > 0) {
      // Use earliest time from selected composites if available
      return selectedTimestamps.reduce((earliest, current) =>
        current.isBefore(earliest) ? current : earliest
      );
    }
  }, [composites, selectedComposites]);

  // Handle time change from TimeRangeSelector
  const handleTimeChange = useCallback((time: dayjs.Dayjs) => {
    setSelectedTime(time);
  }, []);

  // Handle time range change from TimeRangeSelector
  const handleTimeRangeChange = useCallback(
    (_startTime: dayjs.Dayjs, endTime: dayjs.Dayjs) => {
      setTimelineTime(endTime);
    },
    []
  );

  // Handle current viewport bounds change
  const handleViewportBoundsChange = (
    bbox: [number, number, number, number],
    zoom: number
  ) => {
    setViewportBounds(bbox);
    setViewportZoom(zoom);
  };

  // Handle mouse position change
  const handlePositionChange = (lat: number, lng: number) => {
    if (lat === 0 && lng === 0) {
      setMousePosition(null); // Hide when mouse leaves map
    } else {
      setMousePosition({ lat, lng });
    }
  };

  // Get tile URL template based on composite type
  const tileUrlTemplate = (composite: CompositeType): string =>
    mapConfigs[composite]?.tileUrl ?? "";

  // Handle composite selection change
  const handleCompositeChange = (selected: CompositeType[]) => {
    // Ensure at least one option is always selected
    if (selected.length === 0) {
      return;
    }
    setSelectedComposites(selected);
    // Save selected composites to local storage
    localStorage.setItem("selected-composites", JSON.stringify(selected));
  };

  // Initialization: resolve the real latest composite time before enabling
  // time-dependent layers. On success selectedTime / timelineTime snap to the
  // earliest available timestamp among the initially selected composites; on
  // failure or timeout the fallback set in useState is kept.  Either way the
  // gate opens inside `finally` and background polling starts immediately.
  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval>;

    Promise.race([
      fetchComposites(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("init timeout")), 5000)
      )
    ])
      .then((data) => {
        setComposites(data);

        // Derive the earliest timestamp from the initially selected composites.
        // initialSelectionRef snapshots selectedComposites at mount-time
        // so this effect always uses the user's initial selection regardless
        // of any state changes that may have occurred.
        const initialSelected = initialSelectionRef.current;
        const timestamps = initialSelected
          .filter((c) => c in data && data[c]?.timestamp !== null)
          .map((c) => toUtc(data[c].timestamp!));

        if (timestamps.length > 0) {
          const earliest = timestamps.reduce((a, b) => (a.isBefore(b) ? a : b));
          setSelectedTime(earliest);
          setTimelineTime(earliest);
        }
      })
      .catch((error) => {
        console.error(
          "Failed to fetch latest composites during init, using fallback time:",
          error
        );
      })
      .finally(() => {
        // Open the time gate and start background polling in one atomic step.
        setIsTimeSettled(true);
        intervalId = setInterval(async () => {
          try {
            const data = await fetchComposites();
            setComposites(data);
          } catch (err) {
            console.error("Error fetching composites in polling:", err);
          }
        }, 60000);
      });

    return () => clearInterval(intervalId);
  }, []);

  // Follow newly-arrived latest data only when the latest timestamp actually
  // advances: identical polling results don't re-trigger it, and a manual
  // selection is respected because this effect doesn't run when selectedTime
  // changes. The functional update reads the freshest selection without
  // making selectedTime a dependency.
  const lastFollowedLatestRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isTimeSettled || !latestCompositeTime) return;

    const latestMs = latestCompositeTime.valueOf();
    if (lastFollowedLatestRef.current === latestMs) return;
    lastFollowedLatestRef.current = latestMs;

    setSelectedTime((prev) => {
      if (prev.isSame(latestCompositeTime)) return prev;
      const diffMinutes = prev.diff(latestCompositeTime, "minute");
      return diffMinutes > -30 ? latestCompositeTime : prev;
    });
  }, [latestCompositeTime, isTimeSettled]);

  // Update map configurations for selected composites that don't have one yet.
  useEffect(() => {
    const missing = selectedComposites.filter(
      (composite) => !mapConfigs[composite]
    );
    if (missing.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const composite of missing) {
        if (cancelled) return;
        const config = await fetchMapConfig(composite);
        if (cancelled) return;
        if (config) {
          setMapConfigs((prev) => ({
            ...prev,
            [composite]: config
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedComposites, mapConfigs]);

  // Fetch legend data for selected composites that don't have one yet.
  useEffect(() => {
    const missing = selectedComposites.filter((composite) => !legends[composite]);
    if (missing.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const composite of missing) {
        if (cancelled) return;
        const data = await fetchLegend(composite);
        if (data && !cancelled) {
          setLegends((prev) => ({
            ...prev,
            [composite]: data
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedComposites, legends]);

  return (
    <main className="map-page">
      <div className="map-container">
        {/* Map Container */}
        <MapContainer
          className="leaflet-map"
          center={center}
          zoom={defaultZoom}
          minZoom={minZoom}
          maxZoom={maxZoom}
          maxBoundsViscosity={1.0}
          crs={CRS.EPSG3857}
          keyboard={false}
        >
          {/* Map bounds updater */}
          <MapBoundsUpdater bounds={compositeBounds} />

          {/* First Layer */}
          {isTimeSettled && (
            <TimeDimensionLayer
              currentTime={selectedTime}
              timelineTime={timelineTime}
              urlTemplate={tileUrlTemplate(selectedComposites[0])}
              attribution={mapConfigs[selectedComposites[0]]?.attribution}
              ref={setLeftLayer}
              bounds={compositeBounds || undefined}
              onBufferingChange={(isBuffering) =>
                handleLayerBufferingChange("left", isBuffering)
              }
            />
          )}

          {/* Second Layer */}
          {isTimeSettled && selectedComposites.length > 1 && (
            <TimeDimensionLayer
              currentTime={selectedTime}
              timelineTime={timelineTime}
              urlTemplate={tileUrlTemplate(selectedComposites[1])}
              attribution={mapConfigs[selectedComposites[1]]?.attribution}
              ref={setRightLayer}
              bounds={compositeBounds || undefined}
              onBufferingChange={(isBuffering) =>
                handleLayerBufferingChange("right", isBuffering)
              }
            />
          )}

          {/* VectorGrid Layer */}
          <VectorGridLayer
            url={resolveApiUrl("/tiles/lands/{z}/{x}/{y}.pbf")}
            styles={{
              land: {
                color: "#828282",
                weight: 1.5,
                fillOpacity: 0
              }
            }}
          />

          {layers["fir-boundary"] && (
            <VectorGridLayer
              url={resolveApiUrl("/tiles/firs/{z}/{x}/{y}.pbf")}
              styles={{
                fir: {
                  color: "#a1a1a1",
                  weight: 1,
                  fillOpacity: 0,
                  opacity: 0.5
                }
              }}
            />
          )}

          {/* Side-by-side control */}
          {isTimeSettled &&
            selectedComposites.length > 1 &&
            leftLayer &&
            rightLayer && (
              <SideBySide
                leftLayer={leftLayer}
                rightLayer={rightLayer}
                selectedTime={selectedTime}
                initialPosition={50}
              />
            )}

          <MousePositionTracker onPositionChange={handlePositionChange} />
          <MapViewportBoundsTracker
            onBoundsChange={handleViewportBoundsChange}
          />
        </MapContainer>

        {/* Coordinates Display */}
        {mousePosition && (
          <CoordinatesDisplay lat={mousePosition.lat} lng={mousePosition.lng} />
        )}

        {/* Legends — one per selected composite, positioned left/right.
            Single composite lands on the right; dual composites split left/right. */}
        {selectedComposites.map((composite, i) => {
          if (!legends[composite]) return null;
          const side =
            i === 0 && selectedComposites.length === 2 ? "left" : "right";
          return (
            <div key={composite} className={`map-legend-${side}`}>
              <MapLegend items={legends[composite]} defaultExpanded={false} />
            </div>
          );
        })}

        {/* Controls Overlay */}
        <div className="map-controls">
          <MultiSelectComposite
            options={Object.keys(composites) as CompositeType[]}
            selectedOptions={selectedComposites}
            onChange={handleCompositeChange}
            maxSelections={2}
            availability={compositeAvailability}
          />
          <SnapshotButton
            composites={selectedComposites}
            selectedTime={selectedTime}
            bbox={viewportBounds}
            zoom={viewportZoom}
            timedelta={videoTimedelta}
          />
          <LayerButton layers={layers} onToggle={toggleLayer} />
        </div>

        {/* TimeRangeSelector at the bottom */}
        {isTimeSettled && (
          <div
            className={`time-selector-container ${isMobile ? "mobile" : ""}`}
          >
            <TimeRangeSelector
              selectedTime={selectedTime}
              latestCompositeTime={latestCompositeTime}
              onSelectedTimeChange={handleTimeChange}
              onTimeRangeChange={handleTimeRangeChange}
              isBuffering={isBuffering}
            />
          </div>
        )}
      </div>
    </main>
  );
}
