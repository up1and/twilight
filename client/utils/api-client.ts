/**
 * API Client Utility
 * Handles API requests using ky HTTP client
 */
import ky, { HTTPError } from "ky";
import type {
  TileJSON,
  MapConfig,
  Task,
  Sync,
  Profile,
  CompositeInfo
} from "./types";
import { storage } from "./storage";

interface TasksResponse {
  tasks: Task[];
  total: number;
  page: number;
  per_page: number;
  pages: number;
}

interface SyncsResponse {
  syncs: Sync[];
  total: number;
  page: number;
  per_page: number;
  pages: number;
}

// Get auth token from localStorage
function getAuthToken(): string {
  return storage.get("auth-token") || "";
}

// Verify token with backend
export async function verifyToken(token: string): Promise<boolean> {
  try {
    const response = await apiClient.post(apiUrl("/api/auth/verify"), {
      json: { token }
    });
    const data = (await response.json()) as { valid: boolean };
    return data.valid;
  } catch (error) {
    console.error("Error verifying token:", error);
    return false;
  }
}

// API base URL (trailing slashes stripped so path joins stay clean)
const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export function resolveApiUrl(path: string): string {
  if (!API_BASE || /^https?:\/\//i.test(path)) {
    return path;
  }
  return `${API_BASE}${path}`;
}

// Create a ky instance with default options and dynamic auth token
export const apiClient = ky.create({
  headers: {
    "Content-Type": "application/json"
  },
  retry: 1,
  timeout: 30000,
  hooks: {
    beforeRequest: [
      (request) => {
        const token = getAuthToken();
        if (token) {
          request.headers.set("Authorization", `Bearer ${token}`);
        }
      }
    ]
  }
});

/**
 * Fetches composite metadata — latest timestamp and availability for each composite type.
 *
 * @returns A Promise resolving to a Record where:
 *   - Keys are composite names (e.g., 'true_color', 'ir_clouds', 'ash')
 *   - Values are CompositeInfo objects with `timestamp` and `availability`
 *
 * Example response:
 * {
 *   "true_color": { "timestamp": "2025-04-20T04:00:00", "availability": "day" },
 *   "ir_clouds": { "timestamp": "2025-04-20T04:00:00", "availability": "all" },
 *   "ash": { "timestamp": "2025-04-20T03:30:00", "availability": "all" }
 * }
 */
export async function fetchComposites(): Promise<
  Record<string, CompositeInfo>
> {
  try {
    const data = await apiClient
      .get(apiUrl("/api/composites"))
      .json<Record<string, CompositeInfo>>();
    return data;
  } catch (error) {
    console.error("Error fetching composites:", error);
    return {};
  }
}

/**
 * Fetch legend data for a specific composite type
 *
 * @param composite - The composite name (e.g., 'true_color', 'ir_clouds', 'ash')
 * @returns A Promise resolving to an array of legend items or null if the request fails
 *
 * Example response:
 * [
 *   { "colors": ["#FF6B6B"], "label": "Ash" },
 *   { "colors": ["#43ff89", "#eae98f"], "label": "Ash (mixed SO2)" }
 * ]
 */
export async function fetchLegend(
  composite: string
): Promise<{ colors: string[]; label: string }[] | null> {
  try {
    const compositeId = composite.replace(/_/g, "-");
    const data = await apiClient
      .get(apiUrl(`/tiles/${compositeId}/legend.json`))
      .json<{ colors: string[]; label: string }[]>();
    return data;
  } catch (error) {
    console.error(`Error fetching legend for ${composite}:`, error);
    return null;
  }
}

/**
 * Fetches TileJSON metadata for a specific composite type
 *
 * @param composite - The composite name (e.g., 'true_color', 'ir_clouds', 'ash')
 * @returns A Promise resolving to a TileJSON object or null if the request fails
 *
 * Example TileJSON response:
 * {
 *   "tiles": ["https://example.com/tiles/true-color/{time}/{z}/{x}/{y}.png"],
 *   "bounds": [70.0, 0.0, 150.0, 55.0],  // [minLng, minLat, maxLng, maxLat]
 *   "minzoom": 1,
 *   "maxzoom": 10,
 *   "attribution": "© Himawari Satellite Data"
 * }
 *
 * This data is used to configure the map view with appropriate bounds, zoom levels,
 * and tile URL templates that include time parameters for dynamic tile loading.
 */
export async function fetchTileJSON(
  composite: string
): Promise<TileJSON | null> {
  try {
    const compositeId = composite.replace(/_/g, "-");

    const data = await apiClient
      .get(apiUrl(`/tiles/${compositeId}/tile.json`))
      .json<TileJSON>();
    return {
      ...data,
      tiles: data.tiles?.map(resolveApiUrl) ?? []
    };
  } catch (error) {
    console.error(`Error fetching TileJSON for ${composite}:`, error);
    return null;
  }
}

/**
 * Fetch TileJSON metadata for a composite and convert it into the map
 * configuration consumed by the map view
 *
 * @param composite - The composite name (e.g., 'true_color', 'ir_clouds', 'ash')
 * @returns A Promise resolving to a MapConfig or null if the request fails
 */
export async function fetchMapConfig(
  composite: string
): Promise<MapConfig | null> {
  if (!composite) return null;

  const tileJson = await fetchTileJSON(composite);
  if (!tileJson) return null;

  return {
    bounds: tileJson.bounds
      ? [
          [tileJson.bounds[1], tileJson.bounds[0]],
          [tileJson.bounds[3], tileJson.bounds[2]]
        ]
      : null,
    minZoom: tileJson.minzoom || 1,
    maxZoom: tileJson.maxzoom || 18,
    tileUrl: tileJson.tiles[0],
    attribution: tileJson.attribution || ""
  };
}

/**
 * Fetch tasks list with optional filtering and pagination
 *
 * @param page - Page number (default: 1)
 * @param perPage - Items per page (default: 20)
 * @param status - Optional status filter (pending, running, completed, failed)
 * @param composite - Optional composite filter
 * @param priority - Optional priority filter (low, normal, high)
 * @returns A Promise resolving to tasks list response or null if the request fails
 */
export async function fetchTasks(
  page: number = 1,
  perPage: number = 20,
  status?: string,
  composite?: string,
  priority?: string
): Promise<TasksResponse | null> {
  try {
    const params = new URLSearchParams();
    params.append("page", String(page));
    params.append("per_page", String(perPage));
    if (status) params.append("status", status);
    if (composite) params.append("composite", composite);
    if (priority) params.append("priority", priority);

    const data = await apiClient
      .get(apiUrl(`/api/tasks?${params.toString()}`))
      .json<TasksResponse>();
    return data;
  } catch (error) {
    console.error("Error fetching tasks:", error);
    return null;
  }
}

/**
 * Fetch sync records from the API
 *
 * @param page - Page number (default: 1)
 * @param perPage - Items per page (default: 20)
 * @param source - Optional source filter (default: himawari)
 * @param status - Optional status filter (pending, running, completed, failed)
 * @returns A Promise resolving to syncs list response or null if the request fails
 */
export async function fetchSyncs(
  page: number = 1,
  perPage: number = 20,
  source?: string,
  status?: string
): Promise<SyncsResponse | null> {
  try {
    const params = new URLSearchParams();
    params.append("page", String(page));
    params.append("per_page", String(perPage));
    if (source) params.append("source", source);
    if (status) params.append("status", status);

    const data = await apiClient
      .get(apiUrl(`/api/syncs?${params.toString()}`))
      .json<SyncsResponse>();
    return data;
  } catch (error) {
    console.error("Error fetching syncs:", error);
    return null;
  }
}

/**
 * Lifecycle of a snapshot job.
 *
 * - `pending` / `running` — still working, poll again
 * - `completed` — `download_url` is ready
 * - `failed` — `message` explains why
 */
export type SnapshotStatus = "pending" | "running" | "completed" | "failed";

export interface SnapshotResponse {
  job_id: string;
  status: SnapshotStatus;
  download_url?: string;
  message?: string;
}

/**
 * Queue a snapshot render with geographic bounds and coastlines
 *
 * The server responds with `202 Accepted` and a `job_id`; poll
 * {@link getSnapshotJob} until `status` is no longer `pending`/`running`.
 * Only already-processed timestamps can be exported — a missing composite is
 * rejected with `404` before anything is queued.
 *
 * @param params - Snapshot parameters
 * @returns A Promise resolving to the queued job, or null if the request fails
 *
 * Example request:
 * {
 *   "bbox": [100.0, 20.0, 140.0, 50.0],  // [min_lng, min_lat, max_lng, max_lat]
 *   "timestamp": "2025-04-20T04:00:00",
 *   "composite": "true_color",
 *   "zoom": 6,
 *   "timedelta": 100
 * }
 *
 * Example response:
 * {
 *   "job_id": "0f4a2c9e8b1d4c6fa3e5d7b9c1a2f3e4",
 *   "status": "pending"
 * }
 */
export async function createSnapshot(params: {
  bbox: [number, number, number, number];
  timestamp: string;
  composite: string;
  zoom: number; // Map zoom level; the render matches this resolution
  timedelta?: number; // Optional timedelta in minutes for video generation
}): Promise<SnapshotResponse | null> {
  try {
    return await apiClient
      .post(apiUrl("/api/snapshots"), { json: params })
      .json<SnapshotResponse>();
  } catch (error) {
    let message: string | undefined;
    if (error instanceof HTTPError) {
      const body = (await error.response.json().catch(() => null)) as {
        message?: string;
      } | null;
      message = body?.message;
    }
    console.error("Failed to create snapshot:", message ?? error);
    return null;
  }
}

/**
 * Fetch the status of a pending snapshot job
 *
 * @param jobId - The `job_id` returned by {@link createSnapshot}
 * @returns A Promise resolving to the job status or null if the request fails
 *
 * Example finished response:
 * {
 *   "job_id": "0f4a2c9e8b1d4c6fa3e5d7b9c1a2f3e4",
 *   "status": "completed",
 *   "download_url": "/snapshots/image/snapshot_true_color_20250420_0400_a1b2c3d4.png"
 * }
 */
export async function getSnapshotJob(
  jobId: string
): Promise<SnapshotResponse | null> {
  try {
    return await apiClient
      .get(apiUrl(`/api/snapshots/${jobId}`))
      .json<SnapshotResponse>();
  } catch (error) {
    console.error("Failed to fetch snapshot job:", error);
    return null;
  }
}

export async function createTask(params: {
  composite: string;
  timestamp: string;
  priority?: string;
}): Promise<{
  task_id: string;
  status: string;
  created: string;
} | null> {
  try {
    const data = await apiClient
      .post(apiUrl("/api/tasks"), { json: params })
      .json<{
        task_id: string;
        status: string;
        created: string;
      }>();
    return data;
  } catch (error) {
    console.error("Failed to create task:", error);
    return null;
  }
}

/**
 * Fetch profile data for a specific task
 *
 * @param taskId - The task ID to fetch profile for
 * @returns A Promise resolving to Profile data or null if not found
 */
export async function fetchProfile(taskId: string): Promise<Profile | null> {
  try {
    const data = await apiClient
      .get(apiUrl(`/api/tasks/${taskId}/profile`))
      .json<Profile>();
    return data;
  } catch (error) {
    console.error("Error fetching profile:", error);
    return null;
  }
}
