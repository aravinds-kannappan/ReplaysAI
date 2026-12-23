import type { Game } from "../types";
import { readPicks, saveOnDevice, type PickRow } from "../lib/picks";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../lib/auth";
import axios from "axios";
import { apiPath } from "../lib/api";
import { getLocalFavoriteTeams } from "./useUser";

const ROSTERS_KEY = "replaysai:rosters";

function readLocal<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    return JSON.parse(window.localStorage.getItem(key) || "") || fallback;
  } catch {
    return fallback;
  }
}

function writeLocal<T>(key: string, value: T) {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(key, JSON.stringify(value));
  }
}

async function authFetch(getToken: () => Promise<string | null>, url: string, options: Record<string, unknown> = {}) {
  const token = await getToken();
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await axios({ url: apiPath(url), headers, ...options });
  return res.data;
}

export function usePredictions(status?: string) {
  const { getToken } = useAuth();
  return useQuery({
    queryKey: ["predictions", status],
    queryFn: async () => {
      const saved = await authFetch(getToken, "/api/predictions") as PickRow[];
      const predictions = readPicks(window.localStorage, saved);
      if (status === "resolved") return predictions.filter((prediction) => prediction.resolved_at);
      if (status === "pending") return predictions.filter((prediction) => !prediction.resolved_at);
      return predictions;
    },
  });
}

export function useUpcomingGames(sport: string) {
  const { getToken } = useAuth();
  return useQuery<Game[]>({
    queryKey: ["predictions-upcoming", sport],
    // The server marks already_predicted from the fan's stored picks.
    queryFn: () => authFetch(getToken, "/api/predictions/upcoming", { params: { sport } }),
    refetchInterval: 60_000,
  });
}

export function useCreatePrediction() {
  const { getToken } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: PickRow & { predicted_score_diff?: number }): Promise<PickRow> => {
      try {
        return await authFetch(getToken, "/api/predictions", { method: "post", data });
      } catch (error) {
        if (axios.isAxiosError(error) && error.response?.data?.detail === "pick_storage_unavailable") {
          return saveOnDevice(window.localStorage, data);
        }
        throw error;
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["predictions"] });
      qc.invalidateQueries({ queryKey: ["predictions-upcoming"] });
      qc.invalidateQueries({ queryKey: ["leaderboard"] });
      qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export function useFeed(sport: string, enabled: boolean, scope: string) {
  const { getToken } = useAuth();
  const favoriteTeams = getLocalFavoriteTeams();
  const favoriteKeys = scope === "league" ? "" : scope !== "following" ? `${sport}:${scope}` : favoriteTeams.filter((t) => t.sport === sport).map((team) => `${team.sport}:${team.abbreviation}`).join(",");
  return useQuery({
    queryKey: ["feed", sport, favoriteKeys],
    enabled,
    queryFn: () => authFetch(getToken, "/api/feed", { params: { sport, limit: 80, ...(favoriteKeys ? { favorite_teams: favoriteKeys } : {}) } }),
    refetchInterval: 30_000,
  });
}

export function useLeaderboard() {
  const { getToken } = useAuth();
  return useQuery({
    queryKey: ["leaderboard"],
    queryFn: () => authFetch(getToken, "/api/leaderboard"),
    staleTime: 120_000,
  });
}

export function useMyRank() {
  const { getToken } = useAuth();
  return useQuery({
    queryKey: ["leaderboard-me"],
    queryFn: () => authFetch(getToken, "/api/leaderboard/me"),
  });
}

export function useRosters() {
  return useQuery({
    queryKey: ["rosters"],
    queryFn: () => readLocal<Record<string, unknown>[]>(ROSTERS_KEY, []),
  });
}

export type NewsArticle = {
  id: string;
  headline: string;
  description: string;
  published: string | null;
  sport: string;
  image: string | null;
  link: string | null;
  type: string;
};

export function useNews(sport: string, keywords: string[]) {
  const kw = keywords.join(",");
  return useQuery<NewsArticle[]>({
    queryKey: ["news", sport, kw],
    queryFn: () => axios.get(apiPath("/api/news"), { params: { sport, keywords: kw, league_feed: !kw } }).then((r) => r.data),
    staleTime: 300_000,
  });
}

export type Standing = { team_id: number; name: string; abbreviation: string; wins: number; losses: number; ties: number | null; season: string | null; win_pct: number | null };

export function useRankings(sport: string) {
  return useQuery<Record<string, Standing[]>>({
    queryKey: ["rankings", sport],
    queryFn: () => axios.get(apiPath("/api/rankings"), { params: { sport } }).then((r) => r.data),
    staleTime: 300_000,
  });
}

export type PlayerStat = { id: number; season?: string; name: string; team?: string | null; line: { label: string; value: number }[] };

export function usePlayerStats(sport: string, ids: number[]) {
  const key = ids.slice().sort().join(",");
  return useQuery<Record<string, PlayerStat>>({
    queryKey: ["player-stats", sport, key],
    queryFn: () => axios.get(apiPath("/api/players/stats"), { params: { sport, ids: key } }).then((r) => r.data),
    enabled: ids.length > 0,
    staleTime: 600_000,
  });
}

export function useRosterPlayers(sport?: string) {
  const { getToken } = useAuth();
  return useQuery({
    queryKey: ["roster-players", sport],
    queryFn: () => authFetch(getToken, "/api/rosters/players", { params: sport ? { sport } : {} }),
  });
}

export function useSaveRoster() {
  const { getToken } = useAuth();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (data: { sport: string; player_ids: number[] }) => {
      const rosters = readLocal<Record<string, unknown>[]>(ROSTERS_KEY, []);
      const weekLabel = `${new Date().getFullYear()}-local`;
      const nextRoster = {
        id: `${data.sport}:${weekLabel}`,
        sport: data.sport,
        week_label: weekLabel,
        player_ids: data.player_ids,
        total_points: 0,
        locked: false,
      };
      writeLocal(ROSTERS_KEY, [...rosters.filter((roster) => roster.sport !== data.sport), nextRoster]);
      try {
        await authFetch(getToken, "/api/rosters", { method: "post", data });
      } catch {
        // Lineups are intentionally local when no database is configured.
      }
      return nextRoster;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rosters"] }),
  });
}
