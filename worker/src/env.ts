export interface Env {
  DB: D1Database;
  JOBS: Queue<Job>;

  // Secrets
  DISCORD_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_APPLICATION_ID: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;

  // Variables (wrangler.toml)
  GUILD_NAME: string;
  WOW_REALM: string;
  DISCORD_GUILD_ID: string;
  LORE_CHANNEL_ID: string;
  LORE_FORBIDDEN_NAMES?: string;
  AI_PROVIDER?: string;
  AI_MODEL?: string;
  AI_FALLBACK_MODELS?: string;
  AI_BASE_URL?: string;
  /** Pour les tests locaux uniquement : remplace https://discord.com/api/v10. */
  DISCORD_API_BASE?: string;
}

/** Tâches longues traitées par la file d'attente (hors du délai de 3 s de Discord). */
export type Job =
  | { kind: "chapter"; token: string; guildId: string; userId: string; authorName: string; recit: string }
  | { kind: "resume"; token: string; guildId: string }
  | { kind: "sync"; token: string; guildId: string }
  | { kind: "prologue"; token: string; guildId: string }
  | { kind: "delete"; token: string; guildId: string; chapterIds: number[] };
