/**
 * Le Chroniqueur sur Cloudflare Workers.
 *
 * Discord envoie chaque commande à ce Worker (« Interactions Endpoint URL »). Les réponses
 * rapides partent tout de suite ; l'écriture d'un chapitre, le résumé et la synchronisation
 * passent par une file d'attente, car Discord exige une réponse en moins de 3 secondes.
 */

import { handleCommand, handleComponent, handleModal, type Interaction } from "./commands";
import { InteractionType, ResponseType, verifyRequest } from "./discord";
import type { Env, Job } from "./env";
import { runJob } from "./jobs";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Le Chroniqueur veille. (Point d'entrée des interactions Discord.)");
    }
    const body = await request.text();
    if (!(await verifyRequest(request, body, env.DISCORD_PUBLIC_KEY))) {
      return new Response("Signature invalide", { status: 401 });
    }
    const interaction = JSON.parse(body) as Interaction;
    const enqueue = async (job: Job) => {
      await env.JOBS.send(job);
    };

    try {
      switch (interaction.type) {
        case InteractionType.PING:
          return json({ type: ResponseType.PONG });
        case InteractionType.APPLICATION_COMMAND:
          return json(await handleCommand(interaction, env, enqueue));
        case InteractionType.MESSAGE_COMPONENT:
          return json(await handleComponent(interaction, env, enqueue));
        case InteractionType.MODAL_SUBMIT:
          return json(await handleModal(interaction, env, enqueue));
      }
    } catch (e) {
      console.error("Erreur pendant l'interaction :", e);
      return json({
        type: ResponseType.CHANNEL_MESSAGE,
        data: { content: "⚠️ Une erreur inattendue est survenue.", flags: 64 },
      });
    }
    return new Response("Type d'interaction inconnu", { status: 400 });
  },

  async queue(batch: MessageBatch<Job>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      // Toujours acquitter : une nouvelle tentative publierait le chapitre en double.
      message.ack();
      await runJob(message.body, env);
    }
  },
} satisfies ExportedHandler<Env, Job>;
