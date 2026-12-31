import { getDb } from "@/lib/db";

export interface SeasonLink {
  tmdb: number;
  season: number;
  parent: number;
  target: number;
  title: string;
}

// Garder la traduction des numéros, jamais l'état des demandes. Le registre reste Jellyseerr.
export function saveLinks(links: SeasonLink[]) {
  const db = getDb();
  const insert = db.prepare("INSERT OR REPLACE INTO series_season_links (tmdb, season, parent, target, title) VALUES (@tmdb, @season, @parent, @target, @title)");
  db.transaction(() => { for (const link of links) insert.run(link); })();
}

export function seasonLinks(): SeasonLink[] {
  return getDb().prepare("SELECT * FROM series_season_links").all() as SeasonLink[];
}
