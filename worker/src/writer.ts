/** Transforme les récits des membres en chapitres romancés, via une IA compatible OpenAI. */

import canon from "../../lore_canon.md";
import type { Env } from "./env";
import { SUMMARY_INSTRUCTIONS, systemPrompt } from "./prompts";
import type { Chapter } from "./store";

// fournisseur -> URL de l'API, nom du secret de la clé, modèle principal, modèles de secours
const PROVIDERS: Record<string, { url: string; key: keyof Env; model: string; fallbacks: string[] }> = {
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/openai/",
    key: "GEMINI_API_KEY",
    model: "gemini-3.5-flash",
    fallbacks: ["gemini-3-flash-preview", "gemini-3.5-flash-lite", "gemini-flash-lite-latest"],
  },
  groq: {
    url: "https://api.groq.com/openai/v1/",
    key: "GROQ_API_KEY",
    model: "llama-3.3-70b-versatile",
    fallbacks: [],
  },
};

const FORBIDDEN_REPLACEMENT = "l'Ombre Pourpre";
const REQUEST_TIMEOUT_MS = 90_000;

/** Erreur affichable à l'utilisateur. */
export class LoreWriterError extends Error {}

export class LoreWriter {
  private readonly url: string;
  private readonly apiKey: string;
  private readonly models: string[];
  private readonly system: string;
  private readonly forbidden: RegExp | null;

  constructor(env: Env) {
    const providerName = (env.AI_PROVIDER || "gemini").trim().toLowerCase();
    const provider = PROVIDERS[providerName];
    if (!provider) {
      throw new Error(`AI_PROVIDER inconnu : « ${providerName} ». Choix : ${Object.keys(PROVIDERS).join(", ")}.`);
    }
    const apiKey = env[provider.key];
    if (typeof apiKey !== "string" || !apiKey) {
      throw new Error(`Secret ${provider.key} manquant pour le fournisseur « ${providerName} ».`);
    }
    this.apiKey = apiKey;
    this.url = (env.AI_BASE_URL || provider.url).replace(/\/?$/, "/");
    const main = env.AI_MODEL || provider.model;
    const fallbacks =
      env.AI_FALLBACK_MODELS !== undefined ? env.AI_FALLBACK_MODELS.split(",") : provider.fallbacks;
    this.models = [main, ...fallbacks.map((m) => m.trim()).filter((m) => m && m !== main)];

    this.system = systemPrompt(env.GUILD_NAME, env.WOW_REALM);
    if (canon.trim()) this.system += `\n<faits_etablis>\n${canon.trim()}\n</faits_etablis>\n`;

    const names = (env.LORE_FORBIDDEN_NAMES || "")
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean)
      .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    // Filet de sécurité : si un nom interdit passe malgré les consignes, on le remplace.
    this.forbidden = names.length ? new RegExp(`(?<![\\p{L}\\p{N}_])(${names.join("|")})(?![\\p{L}\\p{N}_])`, "giu") : null;
  }

  scrub(text: string): string {
    return this.forbidden ? text.replace(this.forbidden, FORBIDDEN_REPLACEMENT) : text;
  }

  private static historyBlock(chapters: Chapter[]): string {
    if (!chapters.length) return "La saga ne contient encore aucun chapitre : celui-ci sera le tout premier.";
    const parts = ["Voici les chapitres déjà écrits de la saga :\n"];
    for (const ch of chapters) parts.push(`## Chapitre ${ch.number} — ${ch.title}\n${ch.text}\n`);
    return parts.join("\n");
  }

  async writeChapter(chapters: Chapter[], authorName: string, rawInput: string): Promise<[string, string]> {
    const prompt =
      LoreWriter.historyBlock(chapters) +
      "\n\n" +
      `Nouveau récit, raconté par ${this.scrub(authorName)} :\n` +
      `<recit>\n${this.scrub(rawInput)}\n</recit>\n\n` +
      `Écris le chapitre ${chapters.length + 1} de la saga.`;
    return LoreWriter.parseChapter(await this.complete(prompt));
  }

  async summarize(chapters: Chapter[]): Promise<string> {
    return this.complete(LoreWriter.historyBlock(chapters) + "\n\n" + SUMMARY_INSTRUCTIONS);
  }

  /** Appelle l'IA, en essayant les modèles de secours si le principal est indisponible. */
  private async complete(prompt: string): Promise<string> {
    const messages = [
      { role: "system", content: this.system },
      { role: "user", content: prompt },
    ];
    let lastStatus: number | null = null;
    for (const model of this.models) {
      let response: Response;
      try {
        response = await fetch(this.url + "chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey}` },
          body: JSON.stringify({ model, messages }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        console.warn(`Modèle ${model} injoignable (${e}), essai du suivant.`);
        lastStatus = null;
        continue;
      }
      // Surcharge (5xx), quota gratuit épuisé (429) ou modèle retiré (404) : modèle suivant.
      if (response.status === 429 || response.status === 404 || response.status >= 500) {
        console.warn(`Modèle ${model} indisponible (${response.status}), essai du suivant.`);
        lastStatus = response.status;
        continue;
      }
      if (!response.ok) {
        console.error(`Erreur de l'IA ${response.status} : ${(await response.text()).slice(0, 300)}`);
        throw new LoreWriterError(`Erreur de l'IA (${response.status}).`);
      }
      const data = (await response.json()) as {
        choices?: { finish_reason?: string; message?: { content?: string | null } }[];
      };
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "content_filter") {
        throw new LoreWriterError("Le Chroniqueur refuse d'écrire ce passage. Reformule ton récit.");
      }
      const text = (choice?.message?.content || "").trim();
      if (!text) throw new LoreWriterError("Le Chroniqueur n'a rien écrit, réessaie.");
      if (model !== this.models[0]) console.log(`Écrit avec le modèle de secours ${model}.`);
      return this.scrub(text);
    }
    throw new LoreWriterError(
      lastStatus === 429
        ? "Le Chroniqueur a atteint la limite du forfait gratuit, réessaie dans quelques minutes."
        : "Les serveurs de l'IA sont surchargés, réessaie dans quelques minutes.",
    );
  }

  static parseChapter(output: string): [string, string] {
    const newline = output.indexOf("\n");
    const first = newline === -1 ? output : output.slice(0, newline);
    const rest = newline === -1 ? "" : output.slice(newline + 1);
    if (first.toUpperCase().startsWith("TITRE:")) {
      const title = first.slice(first.indexOf(":") + 1).trim().replace(/^[*« »"]+|[*« »"]+$/g, "") || "Sans titre";
      return [title.slice(0, 200), rest.trim()];
    }
    return ["Sans titre", output];
  }
}
