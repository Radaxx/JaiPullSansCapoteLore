/** Tâches longues, exécutées par la file d'attente une fois la réponse « en cours… » envoyée. */

import prologueSource from "../../prologue.md";
import {
  DiscordApi,
  PROLOGUE_FOOTER,
  EMBED_COLOR,
  chapterEmbeds,
  chapterTitle,
  messageUrl,
  splitText,
  type DiscordMessage,
} from "./discord";
import type { Env, Job } from "./env";
import { LoreStore, PROLOGUE_AUTHOR, UNKNOWN_AUTHOR, type Chapter } from "./store";
import { LoreWriter, LoreWriterError } from "./writer";

export async function runJob(job: Job, env: Env): Promise<void> {
  const discord = new DiscordApi(env);
  try {
    switch (job.kind) {
      case "chapter":
        return await writeChapter(job, env, discord);
      case "resume":
        return await summarize(job, env, discord);
      case "sync":
        return await syncJob(job, env, discord);
      case "prologue":
        return await prologueJob(job, env, discord);
      case "delete":
        return await deleteJob(job, env, discord);
    }
  } catch (e) {
    const message = e instanceof LoreWriterError ? e.message : "Une erreur inattendue est survenue.";
    if (!(e instanceof LoreWriterError)) console.error(`Tâche ${job.kind} en échec :`, e);
    await discord.editReply(job.token, { content: `⚠️ ${message}`, embeds: [], components: [] });
  }
}

async function publishChapter(chapter: Chapter, env: Env, store: LoreStore, discord: DiscordApi): Promise<string> {
  const message = await discord.sendMessage(env.LORE_CHANNEL_ID, {
    embeds: chapterEmbeds(chapter, env.GUILD_NAME),
    allowed_mentions: { parse: [] },
  });
  await store.setMessageId(chapter.id, message.id);
  return messageUrl(chapter.guild_id, env.LORE_CHANNEL_ID, message.id);
}

async function writeChapter(job: Extract<Job, { kind: "chapter" }>, env: Env, discord: DiscordApi): Promise<void> {
  const store = new LoreStore(env.DB);
  const writer = new LoreWriter(env);
  const [title, text] = await writer.writeChapter(await store.allChapters(job.guildId), job.authorName, job.recit);
  const chapter = await store.addChapter(job.guildId, title, text, job.recit, job.userId, job.authorName);
  const url = await publishChapter(chapter, env, store, discord);
  await discord.editReply(job.token, { content: `✅ Ton récit est devenu le **chapitre ${chapter.number}** : ${url}` });
}

async function summarize(job: Extract<Job, { kind: "resume" }>, env: Env, discord: DiscordApi): Promise<void> {
  const chapters = await new LoreStore(env.DB).allChapters(job.guildId);
  const summary = await new LoreWriter(env).summarize(chapters);
  await discord.editReply(job.token, {
    embeds: [
      {
        title: `✨ La Saga de ${env.GUILD_NAME} — en résumé`,
        description: splitText(summary)[0],
        color: EMBED_COLOR,
        footer: { text: `${chapters.length} chapitre(s) écrits à ce jour` },
      },
    ],
  });
}

/** Lit prologue.md : une section « ## Titre » par chapitre. */
export function loadPrologue(source: string = prologueSource): [string, string][] {
  const text = source.replace(/<!--[\s\S]*?-->/g, "");
  const chapters: [string, string][] = [];
  for (const section of text.split(/^## /m).slice(1)) {
    const newline = section.indexOf("\n");
    const title = (newline === -1 ? section : section.slice(0, newline)).trim();
    const body = newline === -1 ? "" : section.slice(newline + 1).trim();
    if (title && body) chapters.push([title, body]);
  }
  return chapters;
}

async function prologueJob(job: Extract<Job, { kind: "prologue" }>, env: Env, discord: DiscordApi): Promise<void> {
  const store = new LoreStore(env.DB);
  const published = new Set(
    (await store.allChapters(job.guildId)).filter((c) => c.author_id === PROLOGUE_AUTHOR).map((c) => c.title),
  );
  const missing = loadPrologue().filter(([title]) => !published.has(title));
  const lines: string[] = [];
  for (const [title, text] of missing) {
    const chapter = await store.addChapter(job.guildId, title, text, "(prologue)", PROLOGUE_AUTHOR, "Le Chroniqueur");
    await publishChapter(chapter, env, store, discord);
    lines.push(`📜 ${chapter.number}. ${title}`);
  }
  await discord.editReply(job.token, {
    content: lines.length
      ? `Chapitres du prologue publiés :\n${lines.join("\n")}`
      : "Tous les chapitres du prologue sont déjà publiés.",
  });
}

async function deleteJob(job: Extract<Job, { kind: "delete" }>, env: Env, discord: DiscordApi): Promise<void> {
  const store = new LoreStore(env.DB);
  const lines: string[] = [];
  for (const id of job.chapterIds) {
    const chapter = await store.getById(id);
    if (!chapter || chapter.guild_id !== job.guildId) continue; // déjà supprimé entre-temps
    await store.deleteChapter(chapter.id);
    const deleted = chapter.message_id
      ? await discord.deleteMessage(env.LORE_CHANNEL_ID, chapter.message_id)
      : false;
    lines.push(`🗑️ ${chapter.number}. ${chapter.title}${deleted ? "" : " (message introuvable dans le salon)"}`);
  }
  await discord.editReply(job.token, {
    content: `Chapitres supprimés de la saga :\n${lines.join("\n") || "aucun"}`,
    components: [],
  });
}

/**
 * Aligne la saga sur le salon de lore :
 * - supprime les chapitres du prologue publiés en double (garde le plus ancien) ;
 * - si la base est vide (première migration), reconstruit la saga depuis le salon ;
 * - sinon, retire les chapitres dont le message a été supprimé à la main.
 */
export async function syncFromChannel(
  guildId: string,
  env: Env,
  discord: DiscordApi,
): Promise<{ restored: number; removed: number; duplicates: number }> {
  const store = new LoreStore(env.DB);
  const botId = env.DISCORD_APPLICATION_ID;
  const seenPrologue = new Set<string>();
  const published: { message: DiscordMessage; title: string; isPrologue: boolean }[] = [];
  let duplicates = 0;
  for (const message of await discord.allMessages(env.LORE_CHANNEL_ID)) {
    const title = chapterTitle(message, botId);
    if (title === null) continue;
    const footer = message.embeds[message.embeds.length - 1].footer?.text || "";
    const isPrologue = footer.startsWith(PROLOGUE_FOOTER);
    if (isPrologue) {
      if (seenPrologue.has(title)) {
        await discord.deleteMessage(env.LORE_CHANNEL_ID, message.id);
        duplicates++;
        continue;
      }
      seenPrologue.add(title);
    }
    published.push({ message, title, isPrologue });
  }

  const chapters = await store.allChapters(guildId);
  if (!chapters.length) {
    for (const { message, title, isPrologue } of published) {
      const text = message.embeds.map((e) => e.description || "").join("\n").trim();
      const footer = message.embeds[message.embeds.length - 1].footer?.text || "";
      const author = isPrologue
        ? "Le Chroniqueur"
        : footer.replace(/^D'après le récit de /, "").replace(/ · [^·]*$/, "");
      const chapter = await store.addChapter(
        guildId,
        title,
        text,
        "(restauré depuis Discord)",
        isPrologue ? PROLOGUE_AUTHOR : UNKNOWN_AUTHOR,
        author,
      );
      await store.setMessageId(chapter.id, message.id);
    }
    return { restored: published.length, removed: 0, duplicates };
  }

  const publishedIds = new Set(published.map((p) => p.message.id));
  const claimed = new Set(chapters.map((c) => c.message_id).filter(Boolean));
  const unclaimed = new Map<string, string[]>(); // titre -> messages pas encore reliés
  for (const { message, title } of published) {
    if (!claimed.has(message.id)) unclaimed.set(title, [...(unclaimed.get(title) || []), message.id]);
  }
  let removed = 0;
  for (const chapter of chapters) {
    const candidates = unclaimed.get(chapter.title);
    if (!chapter.message_id && candidates?.length) {
      await store.setMessageId(chapter.id, candidates.shift()!);
    } else if (!chapter.message_id || !publishedIds.has(chapter.message_id)) {
      await store.deleteChapter(chapter.id);
      removed++;
    }
  }
  return { restored: 0, removed, duplicates };
}

async function syncJob(job: Extract<Job, { kind: "sync" }>, env: Env, discord: DiscordApi): Promise<void> {
  const { restored, removed, duplicates } = await syncFromChannel(job.guildId, env, discord);
  const lines = [
    restored ? `📥 ${restored} chapitre(s) récupéré(s) depuis le salon.` : null,
    removed ? `🗑️ ${removed} chapitre(s) supprimé(s) du salon retiré(s) de la saga.` : null,
    duplicates ? `♻️ ${duplicates} doublon(s) du prologue supprimé(s) du salon.` : null,
  ].filter(Boolean);
  await discord.editReply(job.token, {
    content: lines.length ? `Synchronisation terminée :\n${lines.join("\n")}` : "La saga est déjà à jour avec le salon.",
  });
}
