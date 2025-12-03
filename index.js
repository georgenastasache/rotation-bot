// =========================
//  DEPENDENCIES
// =========================
const {
    Client,
    GatewayIntentBits,
    SlashCommandBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    EmbedBuilder,
    ButtonBuilder,
    ButtonStyle,
    Routes,
    REST
} = require("discord.js");
const fs = require("fs");

// =========================
//  CONFIG
// =========================
const TOKEN = process.env.TOKEN;
const CLIENT_ID = process.env.CLIENT_ID;
const GUILD_ID = process.env.GUILD_ID;

const DATA_FILE = "data.json";
const SNAPSHOT_FILE = "data_snapshot.json";

// =========================
//  DATA ACCESS
// =========================
function loadData() {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}
function saveData() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}
function saveSnapshot() {
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(data, null, 2));
}
function loadSnapshot() {
    try { return JSON.parse(fs.readFileSync(SNAPSHOT_FILE, "utf8")); }
    catch { return null; }
}

let data = loadData();

// =========================
//  CONSTANTS
// =========================
const ITEM_LABELS = {
    awakening: "Awakening",
    chaos_crystal: "Crystal of Chaos",
    feather_of_condor: "Feather of Condor",
    flame_of_condor: "Flame of Condor",
    warsoul: "Warsoul"
};

const ITEM_KEYS = Object.keys(ITEM_LABELS);

// =========================
//  HELPERS
// =========================
function nextPlayers(itemKey) {
    const item = data.itemTypes[itemKey];
    const out = [];
    let idx = item.index;

    for (let i = 0; i < 4 && i < data.players.length; i++) {
        out.push(data.players[idx]);
        idx = (idx + 1) % data.players.length;
    }

    return out;
}

function assignItemToPlayers(simData, itemKey, count, activePlayers, roundName) {
    const item = simData.itemTypes[itemKey];
    const rotation = simData.players;
    const out = [];

    for (let i = 0; i < count; i++) {
        let attempts = 0;
        let assigned = false;

        while (!assigned && attempts < rotation.length) {
            const name = rotation[item.index];
            const eligible = activePlayers.length === 0 || activePlayers.includes(name);

            if (eligible) {
                out.push({ name, count: 1 });
                item.history.push({ name, round: roundName, ts: Date.now() });
                if (item.history.length > 8) item.history = item.history.slice(-8);
                assigned = true;
            }

            item.index = (item.index + 1) % rotation.length;
            attempts++;
        }
    }

    return out;
}

function buildActivePlayersSelectMenus() {
    const players = data.players;

    const chunks = [];
    for (let i = 0; i < players.length; i += 25) {
        chunks.push(players.slice(i, i + 25));
    }

    const rows = [];

    for (let i = 0; i < chunks.length; i++) {
        const select = new StringSelectMenuBuilder()
            .setCustomId(`select_active_${i}`)
            .setPlaceholder(`Active Players (Page ${i + 1})`)
            .setMinValues(0)
            .setMaxValues(chunks[i].length)
            .addOptions(
                chunks[i].map(name => ({
                    label: name,
                    value: name
                }))
            );

        rows.push(new ActionRowBuilder().addComponents(select));
    }

    return rows;
}

// =========================
//  WIZARD STATE
// =========================
const wizards = new Map();

// =========================
//  COMMAND DEFINITIONS
// =========================
const commands = [
    new SlashCommandBuilder().setName("round").setDescription("Start loot round"),
    new SlashCommandBuilder().setName("undo_round").setDescription("Undo last round"),
    new SlashCommandBuilder().setName("dashboard").setDescription("Show loot dashboard"),
    new SlashCommandBuilder().setName("players").setDescription("List all players"),

    new SlashCommandBuilder()
        .setName("add_player")
        .setDescription("Add player to rotation")
        .addStringOption(opt =>
            opt.setName("name").setDescription("Player name").setRequired(true))
        .addIntegerOption(opt =>
            opt.setName("position").setDescription("Insert position").setRequired(true)),

    new SlashCommandBuilder()
        .setName("remove_player")
        .setDescription("Remove player from rotation")
        .addStringOption(opt =>
            opt.setName("name").setDescription("Player name").setRequired(true))
].map(c => c.toJSON());

// =========================
//  REGISTER COMMANDS
// =========================
async function registerCommands() {
    const rest = new REST({ version: "10" }).setToken(TOKEN);
    await rest.put(
        Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID),
        { body: commands }
    );
    console.log("Commands registered.");
}

// =========================
//  CLIENT
// =========================
const client = new Client({
    intents: [GatewayIntentBits.Guilds]
});

client.once("ready", () => {
    console.log(`Logged in as ${client.user.tag}`);
});

// =========================
//  INTERACTION HANDLER
// =========================
client.on("interactionCreate", async (interaction) => {
    try {

        // ============================
        //  /round
        // ============================
        if (interaction.isChatInputCommand() && interaction.commandName === "round") {
            const modal = new ModalBuilder()
                .setCustomId("modal_round_name")
                .setTitle("Round Name");

            const input = new TextInputBuilder()
                .setCustomId("round_name")
                .setStyle(TextInputStyle.Short)
                .setLabel("Enter round name")
                .setRequired(true);

            modal.addComponents(new ActionRowBuilder().addComponents(input));

            await interaction.showModal(modal);
            return;
        }

        // ============================
        //  ROUND NAME SUBMIT
        // ============================
        if (interaction.isModalSubmit() && interaction.customId === "modal_round_name") {
            const name = interaction.fields.getTextInputValue("round_name");

            wizards.set(interaction.user.id, {
                roundName: name,
                itemCounts: null,
                activePlayers: []
            });

            const btn = new ButtonBuilder()
                .setCustomId("open_item_counts")
                .setLabel("Enter item counts")
                .setStyle(ButtonStyle.Primary);

            await interaction.reply({
                content: `Round **${name}** created.\nClick to enter drops.`,
                components: [new ActionRowBuilder().addComponents(btn)],
                flags: 64
            });
            return;
        }

        // ============================
        //  OPEN ITEM COUNTS
        // ============================
        if (interaction.isButton() && interaction.customId === "open_item_counts") {
            const wiz = wizards.get(interaction.user.id);
            if (!wiz)
                return interaction.reply({ content: "Wizard expired.", flags: 64 });

            const modal = new ModalBuilder()
                .setCustomId("modal_item_counts")
                .setTitle("Item Drops");

            function field(id, label) {
                return new ActionRowBuilder().addComponents(
                    new TextInputBuilder()
                        .setCustomId(id)
                        .setLabel(label)
                        .setPlaceholder("0")
                        .setStyle(TextInputStyle.Short)
                );
            }

            modal.addComponents(
                field("awakening", "Awakening"),
                field("chaos_crystal", "Crystal of Chaos"),
                field("feather_of_condor", "Feather of Condor"),
                field("flame_of_condor", "Flame of Condor"),
                field("warsoul", "Warsoul")
            );

            await interaction.showModal(modal);
            return;
        }

        // ============================
        //  ITEM COUNTS SUBMIT
        // ============================
        if (interaction.isModalSubmit() && interaction.customId === "modal_item_counts") {
            const wiz = wizards.get(interaction.user.id);
            if (!wiz)
                return interaction.reply({ content: "Wizard expired.", flags: 64 });

            function num(id) {
                const t = interaction.fields.getTextInputValue(id) || "0";
                return Math.max(0, parseInt(t, 10) || 0);
            }

            wiz.itemCounts = {
                awakening: num("awakening"),
                chaos_crystal: num("chaos_crystal"),
                feather_of_condor: num("feather_of_condor"),
                flame_of_condor: num("flame_of_condor"),
                warsoul: num("warsoul")
            };

            // build candidate embed:
            const embed = new EmbedBuilder()
                .setTitle(`Round Overview – ${wiz.roundName}`)
                .setColor(0x00aeff)
                .setDescription("**Next players in rotation:**")
                .addFields(
                    ITEM_KEYS.map(k => {
                        const count = wiz.itemCounts[k];
                        const next = nextPlayers(k).join(", ") || "No players";

                        return {
                            name: `${ITEM_LABELS[k]} (${count})`,
                            value: next
                        };
                    })
                );

            const rows = buildActivePlayersSelectMenus();

            const btn = new ButtonBuilder()
                .setCustomId("preview_round")
                .setLabel("Preview assignments")
                .setStyle(ButtonStyle.Primary);

            rows.push(new ActionRowBuilder().addComponents(btn));

            await interaction.reply({
                embeds: [embed],
                components: rows
            });
            return;
        }

        // ============================
        // ACTIVE PLAYERS SELECT
        // ============================
        if (interaction.isStringSelectMenu() &&
            interaction.customId.startsWith("select_active_")) {

            const wiz = wizards.get(interaction.user.id);
            if (!wiz) return interaction.deferUpdate();

            wiz.activePlayers = [
                ...new Set([...wiz.activePlayers, ...interaction.values])
            ];

            wizards.set(interaction.user.id, wiz);
            await interaction.deferUpdate();
            return;
        }

        // ============================
        // PREVIEW ASSIGNMENTS
        // ============================
        if (interaction.isButton() && interaction.customId === "preview_round") {
            const wiz = wizards.get(interaction.user.id);
            if (!wiz)
                return interaction.reply({ content: "Wizard expired.", flags: 64 });

            saveSnapshot();

            const sim = JSON.parse(JSON.stringify(data));
            const results = {};

            for (const key of ITEM_KEYS) {
                const count = wiz.itemCounts[key];
                if (count > 0) {
                    results[key] =
                        assignItemToPlayers(sim, key, count, wiz.activePlayers, wiz.roundName);
                }
            }

            wiz.preview = results;
            wizards.set(interaction.user.id, wiz);

            const embed = new EmbedBuilder()
                .setTitle("Preview")
                .setColor(0x00aeff);

            for (const key of ITEM_KEYS) {
                if (wiz.itemCounts[key] === 0) continue;

                const list = results[key];
                if (!list || !list.length) {
                    embed.addFields({
                        name: ITEM_LABELS[key],
                        value: "No eligible players"
                    });
                    continue;
                }

                embed.addFields({
                    name: `${ITEM_LABELS[key]} (${wiz.itemCounts[key]})`,
                    value: list.map(x => `${x.name} x${x.count}`).join("\n")
                });
            }

            const confirm = new ButtonBuilder()
                .setCustomId("confirm_round")
                .setLabel("Confirm Round")
                .setStyle(ButtonStyle.Success);

            const cancel = new ButtonBuilder()
                .setCustomId("cancel_round")
                .setLabel("Cancel")
                .setStyle(ButtonStyle.Danger);

            await interaction.update({
                embeds: [embed],
                components: [
                    new ActionRowBuilder().addComponents(confirm, cancel)
                ]
            });

            return;
        }

        // ============================
        // CONFIRM ROUND
        // ============================
        if (interaction.isButton() && interaction.customId === "confirm_round") {
            const wiz = wizards.get(interaction.user.id);
            if (!wiz)
                return interaction.reply({ content: "Wizard expired.", flags: 64 });

            for (const key of ITEM_KEYS) {
                const count = wiz.itemCounts[key];
                if (count > 0) {
                    assignItemToPlayers(data, key, count, wiz.activePlayers, wiz.roundName);
                }
            }

            wizards.delete(interaction.user.id);
            saveData();

            await interaction.update({
                content: `Round **${wiz.roundName}** confirmed!`,
                embeds: [],
                components: []
            });

            return;
        }

        // ============================
        // CANCEL ROUND
        // ============================
        if (interaction.isButton() && interaction.customId === "cancel_round") {
            wizards.delete(interaction.user.id);

            await interaction.update({
                content: "Round cancelled.",
                embeds: [],
                components: []
            });
            return;
        }

        // ============================
        // UNDO ROUND
        // ============================
        if (interaction.isChatInputCommand() &&
            interaction.commandName === "undo_round") {

            const snap = loadSnapshot();
            if (!snap)
                return interaction.reply("No snapshot available.");

            data = snap;
            saveData();
            await interaction.reply("Undo complete.");
            return;
        }

        // ============================
        // DASHBOARD
        // ============================
        if (interaction.isChatInputCommand() && interaction.commandName === "dashboard") {

            // Build full player list split into chunks
            const players = data.players;
            const embeds = [];

            const chunkSize = 25;
            for (let i = 0; i < players.length; i += chunkSize) {
                const chunk = players.slice(i, i + chunkSize);

                const lines = chunk.map((name, idx) => {
                    const globalIndex = i + idx + 1;
                    return `${globalIndex}. ${name}`;
                });

                embeds.push(
                    new EmbedBuilder()
                        .setTitle(`Player Rotation (${i + 1} to ${i + chunk.length})`)
                        .setColor(0x0099ff)
                        .setDescription(lines.join("\n"))
                );
            }

            // MAIN DASHBOARD (items overview)
            const main = new EmbedBuilder()
                .setTitle("Next players & Recent winners")
                .setColor(0x00aeff)
                .setDescription("Next players in rotation and recent winners:");

            for (const key of ITEM_KEYS) {
                const item = data.itemTypes[key];

                const next = nextPlayers(key); // list of next 4
                const hist = item.history.slice().reverse()
                    .slice(0, 8)
                    .map(x => `${x.name} – ${x.round}`)
                    .join("\n") || "No history";

                main.addFields({
                    name: ITEM_LABELS[key],
                    value: `**Next:** ${next.join(", ")}\n**Recent:**\n${hist}`
                });
            }

            // Put main dashboard LAST
            embeds.push(main);

            await interaction.reply({ embeds });
            return;
        }

        // ============================
        // PLAYERS
        // ============================
        if (interaction.isChatInputCommand() &&
            interaction.commandName === "players") {

            const list = data.players.map((name, i) => `${i + 1}. ${name}`).join("\n");

            const embed = new EmbedBuilder()
                .setTitle("Players")
                .setColor(0x00aeff)
                .setDescription(list);

            await interaction.reply({ embeds: [embed] });
            return;
        }

        // ============================
        // ADD PLAYER
        // ============================
        if (interaction.isChatInputCommand() &&
            interaction.commandName === "add_player") {

            const name = interaction.options.getString("name");
            let pos = interaction.options.getInteger("position");

            if (data.players.includes(name))
                return interaction.reply("Player already exists.");

            if (pos < 1) pos = 1;
            if (pos > data.players.length + 1) pos = data.players.length + 1;

            data.players.splice(pos - 1, 0, name);

            // shift indices
            for (const key of ITEM_KEYS) {
                const item = data.itemTypes[key];
                if (item.index >= pos - 1)
                    item.index++;
            }

            saveData();
            await interaction.reply(`Player **${name}** added at position ${pos}.`);
            return;
        }

        // ============================
        // REMOVE PLAYER
        // ============================
        if (interaction.isChatInputCommand() &&
            interaction.commandName === "remove_player") {

            const name = interaction.options.getString("name");
            const idx = data.players.indexOf(name);

            if (idx === -1)
                return interaction.reply("Player not found.");

            data.players.splice(idx, 1);

            for (const key of ITEM_KEYS) {
                const item = data.itemTypes[key];
                if (item.index > idx)
                    item.index--;
                if (item.index >= data.players.length)
                    item.index = 0;
            }

            saveData();
            await interaction.reply(`Player **${name}** removed from rotation.`);
            return;
        }

    } catch (err) {
        console.error("Error:", err);
        if (!interaction.replied) {
            await interaction.reply({ content: "An unexpected error occurred.", flags: 64 });
        }
    }
});

// =========================
//  START BOT
// =========================
(async () => {
    await registerCommands();
    await client.login(TOKEN);
})();