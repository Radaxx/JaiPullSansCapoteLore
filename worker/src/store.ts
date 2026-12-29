/** Stockage des chapitres dans D1, une saga par serveur Discord. */

export interface Chapter {
  id: number;
  guild_id: string;
  number: number;
  title: string;
  text: string;
  raw_input: string;
  author_id: string; // "0" = prologue, "-1" = inconnu
  author_name: string;
  created_at: string;
  message_id: string | null;
}

export const PROLOGUE_AUTHOR = "0";
export const UNKNOWN_AUTHOR = "-1";

export class LoreStore {
  constructor(private db: D1Database) {}

  async allChapters(guildId: string): Promise<Chapter[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM chapters WHERE guild_id = ? ORDER BY number")
      .bind(guildId)
      .all<Chapter>();
    return results;
  }

  async getChapter(guildId: string, number: number): Promise<Chapter | null> {
    return this.db
      .prepare("SELECT * FROM chapters WHERE guild_id = ? AND number = ?")
      .bind(guildId, number)
      .first<Chapter>();
  }

  async getById(id: number): Promise<Chapter | null> {
    return this.db.prepare("SELECT * FROM chapters WHERE id = ?").bind(id).first<Chapter>();
  }

  async addChapter(
    guildId: string,
    title: string,
    text: string,
    rawInput: string,
    authorId: string,
    authorName: string,
  ): Promise<Chapter> {
    const createdAt = new Date().toISOString().slice(0, 19) + "Z";
    const row = await this.db
      .prepare(
        `INSERT INTO chapters (guild_id, number, title, text, raw_input, author_id, author_name, created_at)
         VALUES (?1, (SELECT COALESCE(MAX(number), 0) + 1 FROM chapters WHERE guild_id = ?1), ?2, ?3, ?4, ?5, ?6, ?7)
         RETURNING *`,
      )
      .bind(guildId, title, text, rawInput, authorId, authorName, createdAt)
      .first<Chapter>();
    if (!row) throw new Error("Insertion du chapitre impossible");
    return row;
  }

  async setMessageId(chapterId: number, messageId: string): Promise<void> {
    await this.db.prepare("UPDATE chapters SET message_id = ? WHERE id = ?").bind(messageId, chapterId).run();
  }

  async deleteChapter(chapterId: number): Promise<void> {
    await this.db.prepare("DELETE FROM chapters WHERE id = ?").bind(chapterId).run();
  }

  async deleteLast(guildId: string): Promise<Chapter | null> {
    const last = await this.db
      .prepare("SELECT * FROM chapters WHERE guild_id = ? ORDER BY number DESC LIMIT 1")
      .bind(guildId)
      .first<Chapter>();
    if (last) await this.deleteChapter(last.id);
    return last;
  }

  // Sélections de /lore gerer, conservées entre le menu et le bouton de confirmation.
  async saveSelection(key: string, userId: string, chapterIds: number[]): Promise<void> {
    await this.db
      .prepare(
        "INSERT OR REPLACE INTO selections (key, user_id, chapter_ids, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(key, userId, JSON.stringify(chapterIds), new Date().toISOString())
      .run();
    // Ménage : les sélections de plus d'un jour ne servent plus.
    await this.db
      .prepare("DELETE FROM selections WHERE created_at < ?")
      .bind(new Date(Date.now() - 86_400_000).toISOString())
      .run();
  }

  async takeSelection(key: string, userId: string): Promise<number[] | null> {
    const row = await this.db
      .prepare("SELECT chapter_ids FROM selections WHERE key = ? AND user_id = ?")
      .bind(key, userId)
      .first<{ chapter_ids: string }>();
    if (!row) return null;
    await this.db.prepare("DELETE FROM selections WHERE key = ?").bind(key).run();
    return JSON.parse(row.chapter_ids) as number[];
  }
}
