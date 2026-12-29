// Enregistre la commande /lore sur le serveur de la guilde (à relancer si les commandes changent).
// Utilisation :
//   DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... node scripts/register-commands.mjs
// (DISCORD_GUILD_ID est facultatif : par défaut, le serveur de la guilde.)

const token = process.env.DISCORD_TOKEN;
const applicationId = process.env.DISCORD_APPLICATION_ID;
const guildId = process.env.DISCORD_GUILD_ID || "1569153457204633740";
if (!token || !applicationId) {
  console.error("Il faut définir DISCORD_TOKEN et DISCORD_APPLICATION_ID.");
  process.exit(1);
}

const SUB_COMMAND = 1;
const INTEGER = 4;
const officer = " (officiers)";

const commands = [
  {
    name: "lore",
    description: "La saga romancée de la guilde",
    contexts: [0], // serveur uniquement
    options: [
      { type: SUB_COMMAND, name: "ecrire", description: "Raconte un événement et le Chroniqueur en fera un chapitre" },
      {
        type: SUB_COMMAND,
        name: "chapitre",
        description: "Relire un chapitre de la saga",
        options: [{ type: INTEGER, name: "numero", description: "Numéro du chapitre (par défaut : le dernier)", min_value: 1 }],
      },
      { type: SUB_COMMAND, name: "sommaire", description: "Table des matières de la saga" },
      { type: SUB_COMMAND, name: "resume", description: "Le Chroniqueur résume toute la saga" },
      { type: SUB_COMMAND, name: "annuler", description: "Supprime le dernier chapitre" + officer },
      { type: SUB_COMMAND, name: "gerer", description: "Voir les chapitres et choisir ceux à supprimer" + officer },
      { type: SUB_COMMAND, name: "prologue", description: "Publie les chapitres du prologue manquants" + officer },
      {
        type: SUB_COMMAND,
        name: "synchroniser",
        description: "Aligne la saga sur le salon de lore (messages supprimés, migration)" + officer,
      },
    ],
  },
];

const response = await fetch(`https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`, {
  method: "PUT",
  headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify(commands),
});
if (!response.ok) {
  console.error(`Échec (${response.status}) :`, await response.text());
  process.exit(1);
}
console.log(`Commandes enregistrées sur le serveur ${guildId} :`, (await response.json()).map((c) => c.name).join(", "));
