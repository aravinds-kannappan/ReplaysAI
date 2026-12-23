export type PickRow = {
  game_id: number;
  predicted_winner_team_id: number;
  resolved_at?: number | null;
  storage?: "device" | "store";
};

const key = "replaysai:device-picks";

export function readPicks(storage: Storage, saved: PickRow[]): PickRow[] {
  const local: PickRow[] = JSON.parse(storage.getItem(key) || "[]");
  const combined = new Map(local.map((p) => [p.game_id, p]));
  saved.forEach((p) => combined.set(p.game_id, p));
  return [...combined.values()];
}

export function saveOnDevice(storage: Storage, data: PickRow): PickRow {
  const pick: PickRow = { ...data, storage: "device" };
  const rows = readPicks(storage, [pick]);
  storage.setItem(key, JSON.stringify(rows));
  if (!readPicks(storage, []).some((p) => p.game_id === pick.game_id && p.predicted_winner_team_id === pick.predicted_winner_team_id)) {
    throw new Error("Could not verify device storage");
  }
  return pick;
}
