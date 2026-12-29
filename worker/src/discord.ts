/** Outils Discord : vérification des signatures, API REST, mise en forme des chapitres. */

import type { Env } from "./env";
import { PROLOGUE_AUTHOR, type Chapter } from "./store";

// Types d'interaction et de réponse (https://discord.com/developers/docs/interactions/receiving-and-responding)
export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2, MESSAGE_COMPONENT: 3, MODAL_SUBMIT: 5 } as const;
export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE: 4,
  DEFERRED_CHANNEL_MESSAGE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  MODAL: 9,
} as const;
export const EPHEMERAL = 64;

export const EMBED_COLOR = 0xc9a227; // or « légendaire »
const EMBED_LIMIT = 4000; // une description d'embed : 4096 caractères au maximum
const MESSAGE_EMBED_TOTAL = 5800; // tous les embeds d'un message : 6000 caractères au maximum
export const PROLOGUE_FOOTER = "Prologue";
export const CHAPTER_TITLE_RE = /^📜 Chapitre (\d+) — (.+)$/s;

export interface Embed {
  title?: string;
  description?: string;
  color?: number;
  footer?: { text: string };
}

export interface DiscordMessage {
  id: string;
  author: { id: string };
  embeds: Embed[];
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Vérifie que la requête vient bien de Discord (signature Ed25519 obligatoire). */
export async function verifyRequest(request: Request, body: string, publicKey: string): Promise<boolean> {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signature || !timestamp || !/^[0-9a-f]+$/i.test(signature)) return false;
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signature),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}

export class DiscordApi {
  private readonly base: string;

  constructor(private env: Env) {
    this.base = (env.DISCORD_API_BASE || "https://discord.com/api/v10").replace(/\/$/, "");
  }

  private async call(method: string, path: string, body?: unknown, auth = true): Promise<Response> {
    const headers: Record<string, string> = {};
    if (auth) headers.Authorization = `Bot ${this.env.DISCORD_TOKEN}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(this.base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status !== 429) return response;
      // Limite de débit de Discord : on attend le délai indiqué puis on réessaie.
      const retryAfter = Number(response.headers.get("Retry-After") || "1");
      await new Promise((r) => setTimeout(r, Math.min(retryAfter, 10) * 1000));
    }
    return fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  }

  private async json<T>(response: Response, what: string): Promise<T> {
    if (!response.ok) throw new Error(`${what} : Discord a répondu ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  }

  async sendMessage(channelId: string, payload: Record<string, unknown>): Promise<DiscordMessage> {
    return this.json(await this.call("POST", `/channels/${channelId}/messages`, payload), "Envoi du message");
  }

  /** Supprime un message ; renvoie false s'il n'existe plus. */
  async deleteMessage(channelId: string, messageId: string): Promise<boolean> {
    const response = await this.call("DELETE", `/channels/${channelId}/messages/${messageId}`);
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`Suppression du message : Discord a répondu ${response.status}`);
    return true;
  }

  /** Tous les messages du salon, du plus ancien au plus récent. */
  async allMessages(channelId: string): Promise<DiscordMessage[]> {
    const messages: DiscordMessage[] = [];
    let before: string | undefined;
    for (;;) {
      const query = `?limit=100${before ? `&before=${before}` : ""}`;
      const page = await this.json<DiscordMessage[]>(
        await this.call("GET", `/channels/${channelId}/messages${query}`),
        "Lecture du salon",
      );
      messages.push(...page);
      if (page.length < 100) break;
      before = page[page.length - 1].id;
    }
    return messages.reverse();
  }

  /** Modifie la réponse (différée) à une interaction. */
  async editReply(token: string, payload: Record<string, unknown>): Promise<void> {
    const response = await this.call(
      "PATCH",
      `/webhooks/${this.env.DISCORD_APPLICATION_ID}/${token}/messages/@original`,
      { allowed_mentions: { parse: [] }, ...payload },
      false,
    );
    if (!response.ok) console.error(`Réponse à l'interaction impossible : ${response.status} ${await response.text()}`);
  }
}

/** Découpe un texte par paragraphes pour respecter la limite des embeds. */
export function splitText(text: string, limit = EMBED_LIMIT): string[] {
  const chunks: string[] = [];
  let current = "";
  for (let para of text.split("\n")) {
    while (para.length > limit) {
      chunks.push(para.slice(0, limit));
      para = para.slice(limit);
    }
    if (current.length + para.length + 1 > limit) {
      chunks.push(current.trimEnd());
      current = "";
    }
    current += para + "\n";
  }
  if (current.trim()) chunks.push(current.trimEnd());
  return chunks.length ? chunks : [""];
}

export function chapterEmbeds(chapter: Chapter, guildName: string): Embed[] {
  const title = `📜 Chapitre ${chapter.number} — ${chapter.title}`.slice(0, 256);
  const origin = chapter.author_id === PROLOGUE_AUTHOR ? PROLOGUE_FOOTER : `D'après le récit de ${chapter.author_name}`;
  const footer = `${origin} · ${guildName}`.slice(0, 2048);
  // Tous les embeds d'un message partagent une limite de 6000 caractères.
  let budget = MESSAGE_EMBED_TOTAL - title.length - footer.length;
  const embeds: Embed[] = [];
  for (const part of splitText(chapter.text)) {
    if (budget <= 0 || embeds.length === 10) break;
    const description = part.length > budget ? part.slice(0, budget - 1) + "…" : part;
    budget -= description.length;
    embeds.push({ description, color: EMBED_COLOR });
  }
  embeds[0].title = title;
  embeds[embeds.length - 1].footer = { text: footer };
  return embeds;
}

/** Titre du chapitre si le message est un chapitre publié par le bot, sinon null. */
export function chapterTitle(message: DiscordMessage, botId: string): string | null {
  if (message.author.id !== botId || !message.embeds?.length) return null;
  const match = CHAPTER_TITLE_RE.exec(message.embeds[0].title || "");
  return match ? match[2] : null;
}

export function messageUrl(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}
