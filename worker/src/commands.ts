/** Réponses aux interactions Discord (commandes, formulaire, menu de suppression). */

import { EMBED_COLOR, EPHEMERAL, ResponseType, chapterEmbeds, splitText } from "./discord";
import type { Env, Job } from "./env";
import { LoreStore, PROLOGUE_AUTHOR, type Chapter } from "./store";

const MANAGE_MESSAGES = 1n << 13n;
const ADMINISTRATOR = 1n << 3n;
const MAX_SELECT = 25; // limite Discord d'options dans un menu déroulant
const EMPTY_SAGA = "La saga n'a pas encore commencé. Utilise `/lore ecrire` !";

export interface Interaction {
  type: number;
  token: string;
  guild_id?: string;
  channel_id?: string;
  message?: { id: string };
  member?: { nick?: string | null; permissions?: string; user: { id: string; username: string; global_name?: string | null } };
  data?: {
    name?: string;
    custom_id?: string;
    values?: string[];
    options?: { name: string; type: number; value?: unknown; options?: { name: string; value?: unknown }[] }[];
    components?: unknown[];
  };
}

type Reply = Record<string, unknown>;

const message = (content: string, extra: Reply = {}, ephemeral = true): Reply => ({
  type: ResponseType.CHANNEL_MESSAGE,
  data: { content, allowed_mentions: { parse: [] }, ...(ephemeral ? { flags: EPHEMERAL } : {}), ...extra },
});

const deferred = (ephemeral: boolean): Reply => ({
  type: ResponseType.DEFERRED_CHANNEL_MESSAGE,
  data: ephemeral ? { flags: EPHEMERAL } : {},
});

function isOfficer(interaction: Interaction): boolean {
  const permissions = BigInt(interaction.member?.permissions || "0");
  return (permissions & (MANAGE_MESSAGES | ADMINISTRATOR)) !== 0n;
}

function displayName(interaction: Interaction): string {
  const member = interaction.member;
  if (!member) return "un membre";
  return member.nick || member.user.global_name || member.user.username;
}

/** Valeur d'un champ de formulaire, quelle que soit sa profondeur dans les composants. */
function fieldValue(components: unknown, customId: string): string | null {
  if (!components || typeof components !== "object") return null;
  for (const component of Array.isArray(components) ? components : [components]) {
    const c = component as { custom_id?: string; value?: string; components?: unknown; component?: unknown };
    if (c.custom_id === customId && typeof c.value === "string") return c.value;
    const nested = fieldValue(c.components, customId) ?? fieldValue(c.component, customId);
    if (nested !== null) return nested;
  }
  return null;
}

export async function handleCommand(interaction: Interaction, env: Env, enqueue: (job: Job) => Promise<void>): Promise<Reply> {
  const guildId = interaction.guild_id;
  if (!guildId) return message("Cette commande s'utilise sur le serveur de la guilde.");
  const sub = interaction.data?.options?.[0];
  const store = new LoreStore(env.DB);
  const officerOnly = ["annuler", "gerer", "prologue", "synchroniser"];
  if (sub && officerOnly.includes(sub.name) && !isOfficer(interaction)) {
    return message("Cette commande est réservée aux officiers (permission « Gérer les messages »).");
  }

  switch (sub?.name) {
    case "ecrire":
      return {
        type: ResponseType.MODAL,
        data: {
          custom_id: "lore_modal",
          title: "Raconte un exploit de la guilde",
          components: [
            {
              type: 1,
              components: [
                {
                  type: 4,
                  custom_id: "recit",
                  style: 2,
                  label: "Que s'est-il passé ?",
                  placeholder: "Ex : Urkan a pex jusqu'à 4h du mat, Théo est mort en tombant d'un pont…",
                  min_length: 10,
                  max_length: 4000,
                  required: true,
                },
              ],
            },
          ],
        },
      };

    case "chapitre": {
      const chapters = await store.allChapters(guildId);
      if (!chapters.length) return message(EMPTY_SAGA);
      const numero = sub.options?.find((o) => o.name === "numero")?.value;
      const chapter = typeof numero === "number" ? await store.getChapter(guildId, numero) : chapters[chapters.length - 1];
      if (!chapter) return message(`Ce chapitre n'existe pas (la saga en compte ${chapters.length}).`);
      return message("", { embeds: chapterEmbeds(chapter, env.GUILD_NAME) }, false);
    }

    case "sommaire": {
      const chapters = await store.allChapters(guildId);
      if (!chapters.length) return message(EMPTY_SAGA);
      const lines = chapters.map((c) => `**${c.number}.** ${c.title} — *${c.author_name}*`);
      const parts = splitText(lines.join("\n")).slice(0, 1);
      return message(
        "",
        {
          embeds: parts.map((description, i) => ({
            ...(i === 0 ? { title: `📖 La Saga de ${env.GUILD_NAME}` } : {}),
            description,
            color: EMBED_COLOR,
          })),
        },
        false,
      );
    }

    case "resume": {
      if (!(await store.allChapters(guildId)).length) return message(EMPTY_SAGA);
      await enqueue({ kind: "resume", token: interaction.token, guildId });
      return deferred(false);
    }

    case "annuler": {
      const chapters = await store.allChapters(guildId);
      if (!chapters.length) return message("Il n'y a aucun chapitre à supprimer.");
      await enqueue({ kind: "delete", token: interaction.token, guildId, chapterIds: [chapters[chapters.length - 1].id] });
      return deferred(true);
    }

    case "gerer": {
      const chapters = await store.allChapters(guildId);
      if (!chapters.length) return message("La saga est vide.");
      const note = chapters.length > MAX_SELECT ? `\n*(Seuls les ${MAX_SELECT} derniers chapitres sont proposés.)*` : "";
      return message(`📚 La saga compte **${chapters.length}** chapitre(s). Choisis ceux à supprimer :${note}`, {
        components: gererComponents(chapters.slice(-MAX_SELECT), []),
      });
    }

    case "prologue":
      await enqueue({ kind: "prologue", token: interaction.token, guildId });
      return deferred(true);

    case "synchroniser":
      await enqueue({ kind: "sync", token: interaction.token, guildId });
      return deferred(true);
  }
  return message("Commande inconnue.");
}

function gererComponents(chapters: Chapter[], selected: number[], deleteKey?: string): unknown[] {
  const rows: unknown[] = [
    {
      type: 1,
      components: [
        {
          type: 3,
          custom_id: "gerer_select",
          placeholder: "Choisis les chapitres à supprimer",
          min_values: 1,
          max_values: chapters.length,
          options: chapters.map((c) => ({
            label: `${c.number}. ${c.title}`.slice(0, 100),
            value: String(c.id),
            description: (c.author_id === PROLOGUE_AUTHOR ? "Prologue" : `D'après le récit de ${c.author_name}`).slice(0, 100),
            default: selected.includes(c.id),
          })),
        },
      ],
    },
  ];
  rows.push({
    type: 1,
    components: [
      {
        type: 2,
        style: 4,
        label: "Supprimer la sélection",
        emoji: { name: "🗑️" },
        custom_id: `gerer_delete:${deleteKey ?? "none"}`,
        disabled: !deleteKey,
      },
    ],
  });
  return rows;
}

export async function handleComponent(interaction: Interaction, env: Env, enqueue: (job: Job) => Promise<void>): Promise<Reply> {
  const guildId = interaction.guild_id;
  const customId = interaction.data?.custom_id || "";
  const userId = interaction.member?.user.id;
  if (!guildId || !userId || !isOfficer(interaction)) return message("Action réservée aux officiers.");
  const store = new LoreStore(env.DB);

  if (customId === "gerer_select") {
    const selected = (interaction.data?.values || []).map(Number);
    const key = interaction.message?.id || interaction.token.slice(0, 32);
    await store.saveSelection(key, userId, selected);
    const chapters = (await store.allChapters(guildId)).slice(-MAX_SELECT);
    return {
      type: ResponseType.UPDATE_MESSAGE,
      data: {
        content: `${selected.length} chapitre(s) sélectionné(s). Confirme avec le bouton rouge.`,
        components: gererComponents(chapters, selected, key),
      },
    };
  }

  if (customId.startsWith("gerer_delete:")) {
    const chapterIds = await store.takeSelection(customId.slice("gerer_delete:".length), userId);
    if (!chapterIds?.length) {
      return { type: ResponseType.UPDATE_MESSAGE, data: { content: "Sélection expirée, relance `/lore gerer`.", components: [] } };
    }
    await enqueue({ kind: "delete", token: interaction.token, guildId, chapterIds });
    return { type: ResponseType.UPDATE_MESSAGE, data: { content: "⏳ Suppression en cours…", components: [] } };
  }
  return message("Action inconnue.");
}

export async function handleModal(interaction: Interaction, env: Env, enqueue: (job: Job) => Promise<void>): Promise<Reply> {
  const guildId = interaction.guild_id;
  const userId = interaction.member?.user.id;
  const recit = fieldValue(interaction.data?.components, "recit")?.trim();
  if (interaction.data?.custom_id !== "lore_modal" || !guildId || !userId || !recit) {
    return message("Formulaire invalide, relance `/lore ecrire`.");
  }
  await enqueue({ kind: "chapter", token: interaction.token, guildId, userId, authorName: displayName(interaction), recit });
  return deferred(true);
}
